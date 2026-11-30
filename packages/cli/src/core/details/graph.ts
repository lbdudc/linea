import type { DialogRow } from '../../commands/types.js';
import type { DepGraph } from '../depgraph.js';
import type { DetailView, Opened } from '../detail.js';
import { describeGraphNode, openGraphNode } from './package.js';

/** A graph to pick a node from: Enter on a node opens the module or metamodel it is. */
export function graphDetail(opts: { title: string; command: string; workdir: string; graph: DepGraph; tree?: boolean; extra?: string[]; openRoot?: () => Promise<Opened> }): DetailView {
  const { graph, workdir } = opts;
  const rows: DialogRow[] = [
    { label: 'packages', value: String(graph.nodes.length - 1), tone: 'info' },
    ...(graph.cycle ? [{ label: 'circular requirement', value: 'yes', tone: 'err' as const }] : []),
  ];
  return {
    kind: 'graph',
    title: opts.title,
    command: opts.command,
    tabs: [
      {
        id: 'graph',
        label: 'Graph',
        load: async () => ({
          rows,
          graph: {
            graph,
            ...(opts.tree ? { tree: true } : {}),
            ...(opts.extra?.length ? { extra: opts.extra } : {}),
            describe: (node) => describeGraphNode(workdir, node),
            open: (node) => (node.type === 'spl' && opts.openRoot ? opts.openRoot() : openGraphNode(workdir, node)),
          },
        }),
      },
    ],
  };
}
