import fs from 'node:fs';
import path from 'node:path';
import { LOCK_PATH, SPL_MANIFEST_PATH } from '@lbdudc/linea-core';
import { pullCheckout } from '@lbdudc/linea-git';
import { handleApiError, splalm } from '../core/client.js';
import { hostLabel } from '../core/git.js';
import { gitOk, helperCommand, readOrigin } from '../core/gitops.js';
import { modeOf, online, shortServer } from '../core/mode.js';
import type { Session } from './types.js';

const ON_HOST = /^(gitlab|github):/;

type Change = { update?: true | string };

const filesOf = (lineDir: string) => [SPL_MANIFEST_PATH, LOCK_PATH].map((name) => path.join(lineDir, name));

export async function changeLine(session: Session, lineDir: string, kind: 'modular' | 'project', change: () => Promise<string>, opts: Change = {}): Promise<string> {
  const origin = readOrigin(lineDir);
  if (!origin?.lineId) return change();
  if (!online(session)) {
    const why = modeOf(session) === 'offline' ? 'Offline' : `Not signed in to ${shortServer(session.baseUrl)}`;
    return `${await change()}\n${why}: changed on this machine only. push sends it to LINEA.`;
  }
  await pullCheckout({ dir: lineDir, helper: helperCommand() }).catch(() => undefined);
  const before = filesOf(lineDir).map((file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined));
  const restore = () => filesOf(lineDir).forEach((file, i) => (before[i] === undefined ? fs.rmSync(file, { force: true }) : fs.writeFileSync(file, before[i]!)));
  const out = await change();
  const after = filesOf(lineDir).map((file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined));
  if (after.every((text, i) => text === before[i]) && !unsentPackages(lineDir)) return out;
  const spl = JSON.parse(after[0] ?? '{}') as { modules?: Record<string, string>; metamodels?: Record<string, string> };
  const packages = (kind === 'modular' ? spl.modules : spl.metamodels) ?? {};
  const onlyHere = Object.keys(packages).filter((location) => !ON_HOST.test(location));
  if (onlyHere.length) {
    restore();
    const what = kind === 'modular' ? 'module' : 'metamodel';
    throw new Error(
      `${path.basename(lineDir)} is on LINEA, and LINEA can only use ${what}s of the git host: ${onlyHere.map((l) => l.replace(/^file:/, '')).join(', ')} ${onlyHere.length > 1 ? 'are' : 'is'} only in your workspace. ` +
        `Publish ${onlyHere.length > 1 ? 'them' : 'it'} (${what} publish <name>), or change the line on this machine only: add --offline.`,
    );
  }
  try {
    await splalm.put(`/api/lines/${origin.lineId}/modules`, { [kind === 'modular' ? 'modules' : 'metamodels']: packages, ...(opts.update ? { update: opts.update } : {}) });
  } catch (e) {
    restore();
    throw new Error(`LINEA did not take the change, so nothing changed here either: ${handleApiError(e)}`);
  }
  let here = '';
  try {
    gitOk(lineDir, ['checkout', '--', SPL_MANIFEST_PATH, LOCK_PATH]);
    const pulled = await pullCheckout({ dir: lineDir, helper: helperCommand() });
    if (pulled.outcome === 'failed') here = `\n  Your copy could not follow (${(pulled.said ?? '').split('\n')[0]}): get brings it.`;
  } catch (e) {
    here = `\n  Your copy could not follow (${(e as Error).message.split('\n')[0]}): get brings it.`;
  }
  return `${out}\n✓ Also on LINEA: ${path.basename(lineDir)} on ${hostLabel(origin.provider ?? 'gitlab')} has the change.${here}`;
}

export function unsentPackages(lineDir: string): boolean {
  try {
    if (gitOk(lineDir, ['status', '--porcelain', '--', SPL_MANIFEST_PATH, LOCK_PATH]).trim()) return true;
    return Boolean(gitOk(lineDir, ['log', '--oneline', '@{upstream}..HEAD', '--', SPL_MANIFEST_PATH, LOCK_PATH]).trim());
  } catch {
    return false;
  }
}
