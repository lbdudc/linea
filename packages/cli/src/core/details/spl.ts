import path from 'node:path';
import type { DialogRow, Session } from '../../commands/types.js';
import type { GraphNode } from '../depgraph.js';
import { workdirOf } from '../../commands/util.js';
import { staticTab, type DetailView, type ListItem } from '../detail.js';
import { readOrigin } from '../gitops.js';
import { lineGraph } from '../graphs.js';
import { COMPOSED_MODEL_PATH, isModularLine, listLocalProducts, localProductDir, readLocalModelAsUvl, readLocalProductSpec } from '../workspace.js';
import { viewUvl } from '../uvlview.js';
import { lineScope } from '../api/server.js';
import { lineServerTabs, once } from './server.js';
import { describeGraphNode, openGraphNode } from './package.js';
import { productDetail } from './product.js';

/** A line of your workspace: what it is made of, its products, its modules as a graph, its feature model. */
export function splDetail(session: Session, dir: string, tab?: string): DetailView {
  const name = path.basename(dir);
  const origin = readOrigin(dir);
  const modular = isModularLine(dir);
  const products = listLocalProducts(dir);
  const workdir = workdirOf(session);
  const rows: DialogRow[] = [
    { label: 'made of', value: modular ? 'modules and metamodels' : 'its own feature model', tone: 'info' },
    { label: 'folder', value: dir },
    { label: 'model', value: path.join(dir, COMPOSED_MODEL_PATH), tone: 'dim' },
    { label: 'products', ...(products.length ? { items: products.map((p) => p.name) } : { value: 'none yet · product new <name>', tone: 'dim' as const }) },
    origin ? { label: 'LINEA', value: origin.webUrl, tone: 'ok' } : { label: 'LINEA', value: 'not there yet (push uploads it)', tone: 'dim' },
  ];
  const productItems = (): ListItem[] =>
    products.map((p) => {
      let features = '';
      try {
        const spec = readLocalProductSpec(localProductDir(dir, p.name));
        features = `${Array.isArray(spec.features) ? spec.features.length : 0} features`;
      } catch {
        features = 'no spec yet';
      }
      return {
        id: p.name,
        spans: [{ text: p.name.padEnd(24) }, { text: `${p.version ? `v${p.version}` : ''}`.padEnd(10), tone: 'info' }, { text: features, tone: 'dim' }],
        open: async () => ({ kind: 'view', view: productDetail(session, dir, p.name) }),
      };
    });
  const scope = once(() => lineScope(dir, name));
  return {
    kind: 'spl',
    title: `Line ${name}`,
    command: `line show ${name}`,
    ...(origin?.webUrl ? { webUrl: origin.webUrl } : {}),
    ...(tab ? { tab } : {}),
    tabs: [
      staticTab('overview', 'Overview', { rows }),
      { id: 'products', label: 'Products', count: products.length, load: async () => ({ list: productItems(), empty: 'No products yet. Make one with: product new <name>' }) },
      ...(modular
        ? [
            {
              id: 'modules',
              label: 'Modules',
              load: async () => {
                const graph = await lineGraph(workdir, dir);
                if (graph.nodes.length <= 1) return { empty: `${name} uses no modules or metamodels yet. Add one with: line add <module>` };
                return {
                  graph: { graph, describe: (node: GraphNode) => describeGraphNode(workdir, node), open: (node: { type: string }) => (node.type === 'spl' ? Promise.resolve({ kind: 'message' as const, text: `${name} is the root of this graph.`, tone: 'dim' as const }) : openGraphNode(workdir, node as never)) },
                };
              },
            },
          ]
        : []),
      {
        id: 'model',
        label: 'Feature model',
        load: async () => {
          const view = viewUvl(readLocalModelAsUvl(dir));
          return {
            rows: [
              { label: 'features', value: String(view.features), tone: 'info' },
              { label: 'constraints', value: String(view.constraints), tone: view.constraints ? 'warn' : 'dim' },
            ],
            lines: [view.legend, [], ...view.lines],
          };
        },
      },
      ...lineServerTabs(scope),
    ],
  };
}
