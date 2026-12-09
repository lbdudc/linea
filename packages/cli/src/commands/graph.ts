import path from 'node:path';
import { drawGraph, graphData, plainText, withoutMetamodels, type DepGraph } from '../core/depgraph.js';
import { graphDetail } from '../core/details/graph.js';
import { localPackageDetail } from '../core/details/package.js';
import { splDetail } from '../core/details/spl.js';
import type { DetailView } from '../core/detail.js';
import { compositionGraph, lineGraph, packageGraph } from '../core/graphs.js';
import type { LocalPackage } from '../core/workspace.js';
import { linesUsing, noLineUses } from '../core/gitops.js';
import { paintSpans, shellColours } from '../ui/style.js';
import type { CommandContext, DialogSpan } from './types.js';
import { workdirOf } from './util.js';

/** What the graph says in the window (a panel to scroll) and in a shell (coloured when it can be), and `--json`. */
function show(ctx: CommandContext, title: string, command: string, full: DepGraph, extra: string[] = [], general?: DetailView): string {
  const { session, data, detail } = ctx;
  const graph = ctx.args.includes('--no-metamodels') ? withoutMetamodels(full) : full;
  data?.(graphData(graph));
  const width = Math.max(60, (process.stdout.columns ?? 100) - 2);
  const tree = ctx.args.includes('--tree');
  const drawn = drawGraph(graph, session.interactive ? 100 : width, { tree });
  const lines: DialogSpan[][] = [...drawn.lines];
  // the graph is a tab of the general dialog of the thing (its page, with its other tabs); the flags that change the drawing use a dialog of their own
  const plain = !tree && !ctx.args.includes('--no-metamodels');
  const inGeneral = general && plain && general.tabs.some((t) => t.id === general.tab);
  detail?.(inGeneral ? general : graphDetail({ title, command, workdir: workdirOf(session), graph, ...(tree ? { tree } : {}), extra }));
  const body = session.interactive ? plainText(lines) : paintSpans(lines, shellColours(session.json));
  return [body, ...(extra.length ? ['', ...extra] : [])].join('\n');
}

export const GRAPH_FLAGS = ['--tree (with --tab graph: an indented tree, not boxes)', '--no-metamodels (with --tab graph: only the modules)'];

export async function lineGraphView(ctx: CommandContext, dir: string): Promise<string> {
  const name = path.basename(dir);
  let graph: DepGraph;
  try {
    graph = await lineGraph(workdirOf(ctx.session), dir);
  } catch (e) {
    return `✗ ${name}: ${(e as Error).message.split('\n')[0]}`;
  }
  if (graph.nodes.length <= 1) return `${name} uses no modules or metamodels yet. Add one with: add <module>`;
  return show(ctx, `${name}: what it uses`, `ln show ${name} --tab graph`, graph, [], splDetail(ctx.session, dir, 'modules'));
}

export function packageGraphView(ctx: CommandContext, pkg: LocalPackage): string {
  const workdir = workdirOf(ctx.session);
  const graph = packageGraph(workdir, pkg);
  const users = linesUsing(workdir, pkg);
  const extra = [`used by: ${users.length ? users.join(', ') : noLineUses(pkg.kind)}`];
  if (graph.nodes.length <= 1) return [`${pkg.name} requires nothing.`, ...extra].join('\n');
  return show(ctx, `${pkg.name}: what it requires`, `${pkg.kind} show ${pkg.name} --tab graph`, graph, extra, localPackageDetail(workdir, pkg, 'requires'));
}

export { compositionGraph, lineGraph, packageGraph };
