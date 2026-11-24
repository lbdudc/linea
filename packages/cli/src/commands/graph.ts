import fs from 'node:fs';
import path from 'node:path';
import { findContext } from '../core/context.js';
import { buildDepGraph, drawGraph, graphData, plainText, withoutMetamodels, type DepGraph } from '../core/depgraph.js';
import { getLocalLineModules, listLocalPackages, splsUsing } from '../core/workspace.js';
import { displayPath } from '../core/workdir.js';
import { paintSpans, shellColours } from '../ui/style.js';
import type { Command, CommandContext, DialogSpan } from './types.js';
import { resolveLineDir, workdirOf } from './util.js';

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

/** What the graph says in the window (a panel to scroll) and in a shell (coloured when it can be), and `--json`. */
function show(ctx: CommandContext, title: string, command: string, full: DepGraph, extra: string[] = []): string {
  const { session, data, dialog } = ctx;
  const graph = ctx.args.includes('--no-metamodels') ? withoutMetamodels(full) : full;
  data?.(graphData(graph));
  const width = Math.max(60, (process.stdout.columns ?? 100) - 2);
  const tree = ctx.args.includes('--tree');
  const drawn = drawGraph(graph, session.interactive ? 100 : width, { tree });
  const lines: DialogSpan[][] = [...drawn.lines];
  dialog?.({
    title,
    command,
    rows: [
      { label: 'packages', value: String(graph.nodes.length - 1), tone: 'info' },
      ...(graph.cycle ? [{ label: 'circular requirement', value: 'yes', tone: 'err' as const }] : []),
    ],
    lines: [drawn.legend, [], ...lines, ...(extra.length ? [[], ...extra.map((e) => [{ text: e, tone: 'dim' as const }])] : [])],
    footer: { text: `${graph.nodes.length - 1} package(s)${graph.cycle ? ' · circular' : ''}`, tone: graph.cycle ? 'err' : 'dim' },
  });
  const body = session.interactive ? plainText(lines) : paintSpans(lines, shellColours(session.json));
  return [body, ...(extra.length ? ['', ...extra] : [])].join('\n');
}

const splGraph: Command = {
  name: 'spl graph',
  summary: 'The modules and metamodels an SPL uses, and who requires what',
  usage: 'spl graph [spl] [--tree] [--no-metamodels]',
  flags: ['--tree (an indented tree, not boxes)', '--no-metamodels (only the modules)'],
  examples: ['spl graph', 'spl graph gis-apps --tree', 'spl graph --json'],
  run: async (ctx) => {
    const dir = resolveLineDir(ctx.session, ctx.args.find((a) => !a.startsWith('-')));
    const name = path.basename(dir);
    let graph: DepGraph;
    try {
      graph = await lineGraph(workdirOf(ctx.session), dir);
    } catch (e) {
      return `✗ ${name}: ${(e as Error).message.split('\n')[0]}`;
    }
    if (graph.nodes.length <= 1) return `${name} uses no modules or metamodels yet. Add one with: spl add <module>`;
    return show(ctx, `${name}: what it uses`, `spl graph ${name}`, graph);
  },
};

function packageGraphCommand(kind: 'module' | 'metamodel'): Command {
  return {
    name: `${kind} graph`,
    summary: `What a ${kind} requires, and which SPLs use it`,
    usage: `${kind} graph [name] [--tree] [--no-metamodels]`,
    flags: ['--tree (an indented tree, not boxes)', '--no-metamodels (only the modules)'],
    run: (ctx) => {
      const workdir = workdirOf(ctx.session);
      const target = ctx.args.find((a) => !a.startsWith('-')) ?? findContext(ctx.session.cwd ?? process.cwd()).package?.name;
      if (!target) return `Usage: ${kind} graph <name>`;
      const pkg = listLocalPackages(workdir).find((p) => p.kind === kind && p.name === target);
      if (!pkg) throw new Error(`No ${kind} "${target}" in ${displayPath(workdir)}. See: ${kind} list`);
      const graph = packageGraph(workdir, pkg);
      const users = splsUsing({ workdir, pkg });
      const extra = [`used by: ${users.length ? users.join(', ') : kind === 'module' ? 'no SPL of this workspace' : 'modules (a metamodel is only used through them)'}`];
      if (graph.nodes.length <= 1) return [`${pkg.name} requires nothing.`, ...extra].join('\n');
      return show(ctx, `${pkg.name}: what it requires`, `${kind} graph ${pkg.name}`, graph, extra);
    },
  };
}

export const graphCommands: Command[] = [splGraph, packageGraphCommand('module'), packageGraphCommand('metamodel')];
