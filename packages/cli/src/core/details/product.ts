import fs from 'node:fs';
import path from 'node:path';
import { describeProductModels } from '../../commands/modules.js';
import type { DialogRow, Session } from '../../commands/types.js';
import { staticTab, type DetailTab, type DetailView } from '../detail.js';
import { readOrigin } from '../gitops.js';
import { isModularLine, localProductDir, readLocalProductSpec } from '../workspace.js';
import { productScope } from '../api/server.js';
import { once, productServerTabs } from './server.js';
import { textLines } from './text.js';
import { selectedFeatures } from '../selection.js';

/** A product of a line of your workspace: what it was made with, its models. */
export function productDetail(session: Session, lineDir: string, name: string, tab?: string): DetailView {
  const dir = localProductDir(lineDir, name);
  const origin = readOrigin(dir);
  const spec = fs.existsSync(path.join(dir, '.linea', 'spec.json')) ? readLocalProductSpec(dir) : undefined;
  const features = selectedFeatures(dir, spec);
  const rows: DialogRow[] = [
    ...(spec ? [{ label: 'version', value: `v${spec.basicData?.version ?? '?'}`, tone: 'info' as const }] : []),
    { label: 'Line', value: path.basename(lineDir) },
    { label: 'folder', value: dir },
    ...(spec ? [{ label: 'languages', value: spec.basicData?.languages?.length ? spec.basicData.languages.join(', ') : '—' }, { label: 'features', items: features }] : [{ label: 'spec', value: 'none yet: LINEA has not generated it (product features selects them)', tone: 'dim' as const }]),
    origin ? { label: 'LINEA', value: origin.webUrl, tone: 'ok' } : { label: 'LINEA', value: 'not there yet (push the line, then get it)', tone: 'dim' },
  ];
  const tabs: DetailTab[] = [staticTab('overview', 'Overview', { rows })];
  if (isModularLine(lineDir)) {
    tabs.push({
      id: 'models',
      label: 'Models',
      load: async () => ({ lines: textLines(await describeProductModels({ ...session, cwd: lineDir }, name)) }),
    });
  }
  const scope = once(() => productScope(dir, name, lineDir, path.basename(lineDir)));
  tabs.push(...productServerTabs(scope));
  return {
    kind: 'product',
    title: `product ${name}`,
    command: `product show ${name}`,
    ...(origin?.webUrl ? { webUrl: origin.webUrl } : {}),
    ...(tab ? { tab } : {}),
    tabs,
  };
}
