import path from 'node:path';
import { findContext } from '../core/context.js';
import { drawGraph, graphData, plainText, withoutMetamodels, type DepGraph } from '../core/depgraph.js';
import { graphDetail } from '../core/details/graph.js';
import { localPackageDetail } from '../core/details/package.js';
import { splDetail } from '../core/details/spl.js';
import type { DetailView } from '../core/detail.js';
import { compositionGraph, lineGraph, packageGraph } from '../core/graphs.js';
import { listLocalPackages, splsUsing } from '../core/workspace.js';
import { displayPath } from '../core/workdir.js';
import { paintSpans, shellColours } from '../ui/style.js';
import type { Command, CommandContext, DialogSpan } from './types.js';
import { resolveLineDir, workdirOf } from './util.js';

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
    return show(ctx, `${name}: what it uses`, `spl graph ${name}`, graph, [], splDetail(ctx.session, dir, 'modules'));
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
      return show(ctx, `${pkg.name}: what it requires`, `${kind} graph ${pkg.name}`, graph, extra, localPackageDetail(workdir, pkg, 'requires'));
    },
  };
}

export const graphCommands: Command[] = [splGraph, packageGraphCommand('module'), packageGraphCommand('metamodel')];

export { compositionGraph, lineGraph, packageGraph };
