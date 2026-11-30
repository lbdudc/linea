import fs from 'node:fs';
import path from 'node:path';
import type { PackageKind, PackageSummary } from '@lbdudc/linea-git';
import type { DialogRow } from '../../commands/types.js';
import { listFilesOf, readFileOf, repoPathOf } from '../codeview.js';
import { type DepGraph, type GraphNode } from '../depgraph.js';
import { pageView, staticTab, type DetailView, type ListItem, type Opened, type TabBody } from '../detail.js';
import { gitSettings, remotePackages } from '../git.js';
import { readOrigin } from '../gitops.js';
import { packageGraph } from '../graphs.js';
import { listLocalPackages, splsUsing, type LocalPackage } from '../workspace.js';

const MANIFEST: Record<PackageKind, string> = { module: '.linea/module.json', metamodel: 'metamodel.json' };
const LOCATION = /^(gitlab|github):/;

interface Manifest {
  requires?: { modules?: Record<string, string>; metamodels?: Record<string, string> } | Record<string, string>;
  offers?: Record<string, string>;
}

const readManifest = (pkg: Pick<LocalPackage, 'kind' | 'dir'>): Manifest => {
  try {
    return JSON.parse(fs.readFileSync(path.join(pkg.dir, MANIFEST[pkg.kind]), 'utf8')) as Manifest;
  } catch {
    return {};
  }
};

const named = (rec: Record<string, string> = {}): string[] => Object.entries(rec).map(([k, v]) => `${k.replace(/^file:(modules|metamodels)\//, '')} ${v}`);

/** The files of a package as lines to pick: the manifest first, then the rest in order. */
function filesTab(pkg: { kind: PackageKind }, target: Parameters<typeof listFilesOf>[0], open: (rel: string) => () => Promise<Opened>) {
  return async (): Promise<TabBody> => {
    const files = (await listFilesOf(target)).sort((a, b) => Number(b === MANIFEST[pkg.kind]) - Number(a === MANIFEST[pkg.kind]) || a.localeCompare(b));
    const list: ListItem[] = files.map((rel) => ({ id: rel, spans: [{ text: rel }], open: open(rel) }));
    return { list, empty: 'No files.' };
  };
}

/** What a package of your workspace is: the rows of its summary. */
export function localPackageRows(workdir: string, pkg: LocalPackage): DialogRow[] {
  const manifest = readManifest(pkg);
  const origin = readOrigin(pkg.dir);
  const users = splsUsing({ workdir, pkg });
  const needs = manifest.requires ?? {};
  const modules = pkg.kind === 'module' ? named((needs as { modules?: Record<string, string> }).modules) : [];
  const metamodels = pkg.kind === 'module' ? named((needs as { metamodels?: Record<string, string> }).metamodels) : named(needs as Record<string, string>);
  return [
    { label: 'version', value: `v${pkg.version}`, tone: 'info' },
    ...(pkg.description ? [{ label: 'about', value: pkg.description }] : []),
    { label: 'folder', value: pkg.dir },
    origin ? { label: 'from', value: origin.webUrl, tone: 'ok' as const } : { label: 'from', value: 'your workspace only (not published)', tone: 'dim' as const },
    ...(pkg.kind === 'module' ? [{ label: 'needs modules', items: modules }] : []),
    { label: 'needs metamodels', items: metamodels },
    ...(pkg.kind === 'module' ? [{ label: 'offers', items: Object.keys(manifest.offers ?? {}) }] : []),
    { label: 'used by', ...(users.length ? { items: users } : { value: pkg.kind === 'module' ? 'no SPL of this workspace' : 'modules (a metamodel is only used through them)', tone: 'dim' as const }) },
  ];
}

/** The rows of a package that lives on the git host. */
export function remotePackageRows(found: PackageSummary): DialogRow[] {
  return [
    { label: 'version', value: found.latest ? `v${found.latest}` : 'unpublished', tone: found.latest ? 'info' : 'dim' },
    ...(found.description ? [{ label: 'about', value: found.description }] : []),
    { label: 'location', value: found.location },
    { label: 'versions', items: found.versions.map((v) => `v${v}`) },
    { label: 'on', value: found.webUrl, tone: 'ok' },
    ...(found.readOnly ? [{ label: 'note', value: 'listed for use: edited and published elsewhere', tone: 'dim' as const }] : []),
    { label: 'get it', value: `get ${found.location}`, tone: 'dim' },
  ];
}

/** What is said of a node of a graph while it is selected (the full page is one key away). */
export async function describeGraphNode(workdir: string, node: GraphNode): Promise<DialogRow[]> {
  if (node.type === 'spl') return [{ label: 'about', value: `${node.label}: the SPL this graph starts from`, tone: 'dim' }];
  const local = listLocalPackages(workdir).find((p) => p.location === node.id);
  if (local) return localPackageRows(workdir, local);
  if (LOCATION.test(node.id)) {
    const found = (await remotePackages({ settings: gitSettings(), kind: node.type })).find((p) => p.location === node.id.replace(/@[^@/]*$/, ''));
    if (found) return remotePackageRows(found);
  }
  return [{ label: 'where', value: `${node.id} (not in your workspace nor on the git host)`, tone: 'warn' }];
}

/** A package of your workspace: what it is, what it needs, its files, who uses it. */
export function localPackageDetail(workdir: string, pkg: LocalPackage, tab?: string): DetailView {
  const origin = readOrigin(pkg.dir);
  const users = splsUsing({ workdir, pkg });
  const rows = localPackageRows(workdir, pkg);
  const graph = (): DepGraph => packageGraph(workdir, pkg);
  return {
    kind: pkg.kind,
    title: `${pkg.kind} ${pkg.name}`,
    command: `${pkg.kind} show ${pkg.name}`,
    ...(origin?.webUrl ? { webUrl: origin.webUrl } : {}),
    ...(tab ? { tab } : {}),
    tabs: [
      staticTab('summary', 'Summary', { rows }),
      {
        id: 'requires',
        label: 'Requires',
        load: async () => {
          const g = graph();
          return g.nodes.length <= 1 ? { empty: `${pkg.name} requires nothing.` } : { graph: { graph: g, open: (node: GraphNode) => openGraphNode(workdir, node), describe: (node: GraphNode) => describeGraphNode(workdir, node) } };
        },
      },
      { id: 'files', label: 'Files', load: filesTab(pkg, { kind: 'local', title: pkg.name, dir: pkg.dir }, (rel) => async () => ({ kind: 'file', dir: pkg.dir, rel })) },
      staticTab('usedby', 'Used by', { list: users.map((name) => ({ id: name, spans: [{ text: name }] })), empty: pkg.kind === 'module' ? 'No SPL of this workspace uses it.' : 'A metamodel is only used through modules.' }, users.length),
    ],
  };
}

const textPage = (kind: PackageKind, location: string, rel: string): DetailView =>
  pageView({
    kind: 'item',
    title: rel,
    command: `view ${location}:${rel}`,
    body: async () => {
      const file = await readFileOf({ kind: 'remote', title: location, repo: repoPathOf(location), ref: 'main' }, rel);
      if (file.binary) return { empty: 'A binary file.' };
      return { lines: file.text.split('\n').slice(0, 800).map((text) => [{ text }]) };
    },
  });

/** A package that lives on the git host and is not here: what it is, its versions, its files. */
export function remotePackageDetail(found: PackageSummary, tab?: string): DetailView {
  const rows = remotePackageRows(found);
  return {
    kind: found.kind,
    title: `${found.kind} ${found.name}`,
    command: `${found.kind} show ${found.location}`,
    webUrl: found.webUrl,
    ...(tab ? { tab } : {}),
    tabs: [
      staticTab('summary', 'Summary', { rows }),
      { id: 'files', label: 'Files', load: filesTab(found, { kind: 'remote', title: found.name, repo: repoPathOf(found.location), ref: 'main' }, (rel) => async () => ({ kind: 'view', view: textPage(found.kind, found.location, rel) })) },
    ],
  };
}

/** Where Enter on a node of a graph goes: the package, here or on the git host. */
export async function openGraphNode(workdir: string, node: GraphNode): Promise<Opened> {
  if (node.type === 'spl') return { kind: 'message', text: `${node.label} is the root of this graph.`, tone: 'dim' };
  const local = listLocalPackages(workdir).find((p) => p.location === node.id);
  if (local) return { kind: 'view', view: localPackageDetail(workdir, local) };
  if (LOCATION.test(node.id)) {
    try {
      const found = (await remotePackages({ settings: gitSettings(), kind: node.type })).find((p) => p.location === node.id.replace(/@[^@/]*$/, ''));
      if (found) return { kind: 'view', view: remotePackageDetail(found) };
    } catch (e) {
      return { kind: 'message', text: `The git host did not answer: ${(e as Error).message.split('\n')[0]}`, tone: 'err' };
    }
  }
  return { kind: 'message', text: `${node.label} is not in your workspace nor on the git host (${node.id}).`, tone: 'warn' };
}
