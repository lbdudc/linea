import fs from 'node:fs';
import path from 'node:path';
import { buildDepGraph, type DepGraph } from './depgraph.js';
import { getLocalLineModules, listLocalPackages } from './workspace.js';

/** The graph of what an SPL (modular or project) uses, from its folder and your workspace. */
export async function lineGraph(workdir: string, lineDir: string): Promise<DepGraph> {
  const view = await getLocalLineModules(workdir, lineDir);
  const chosen: Record<string, string> = {};
  for (const p of view.packages) if (p.requiredBy.includes('spl')) chosen[p.location] = view.modules[p.location] ?? '*';
  return buildDepGraph({ splName: path.basename(lineDir), packages: view.packages, chosen });
}

interface Manifest {
  version?: string;
  requires?: { modules?: Record<string, string>; metamodels?: Record<string, string> } | Record<string, string>;
}

/** What a package of your workspace requires (locations), whatever its kind. */
function requiresOf(dir: string, kind: 'module' | 'metamodel'): string[] {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, kind === 'module' ? '.linea/module.json' : 'metamodel.json'), 'utf8')) as Manifest;
    const r = m.requires ?? {};
    return kind === 'module' ? [...Object.keys((r as { modules?: object }).modules ?? {}), ...Object.keys((r as { metamodels?: object }).metamodels ?? {})] : Object.keys(r as Record<string, string>);
  } catch {
    return [];
  }
}

/** The graph of something made of `roots` (locations or names of your workspace): what they need, all the way down. `chosen` are the roots. */
export function compositionGraph(workdir: string, rootName: string, roots: readonly string[]): DepGraph {
  const local = listLocalPackages(workdir);
  const byLocation = new Map(local.map((p) => [p.location, p]));
  const asLocation = (word: string): string => (/^(file|gitlab|github):/.test(word) ? word : (local.find((p) => p.name === word)?.location ?? word));
  const found = new Map<string, { kind: 'module' | 'metamodel'; name: string; version: string | null; location: string; requiredBy: string[] }>();
  const visit = (location: string, by: string): void => {
    const known = byLocation.get(location);
    const entry = found.get(location) ?? { kind: known?.kind ?? (/metamodels?\//.test(location) ? 'metamodel' : 'module'), name: known?.name ?? location.replace(/^(file|gitlab|github):/, '').split('/').pop() ?? location, version: known?.version ?? null, location, requiredBy: [] };
    if (!entry.requiredBy.includes(by)) entry.requiredBy.push(by);
    const again = found.has(location);
    found.set(location, entry);
    // what lives on the git host is not read here: it is a leaf
    if (again || !known) return;
    for (const next of requiresOf(known.dir, known.kind)) visit(next, location);
  };
  const chosen: Record<string, string> = {};
  for (const word of roots) {
    const location = asLocation(word);
    chosen[location] = '*';
    visit(location, 'spl');
  }
  return buildDepGraph({ splName: rootName, packages: [...found.values()], chosen });
}

/** What a module or metamodel of your workspace needs, all the way down. */
export function packageGraph(workdir: string, pkg: { kind: 'module' | 'metamodel'; name: string; location: string }): DepGraph {
  const root = listLocalPackages(workdir).find((p) => p.location === pkg.location);
  const graph = compositionGraph(workdir, `${pkg.name}${root ? ` v${root.version}` : ''}`, root ? requiresOf(root.dir, root.kind) : []);
  // the package itself is the root of the drawing: what it requires is not "chosen" by it
  for (const n of graph.nodes) if (n.status === 'chosen') n.status = 'missing';
  return graph;
}
