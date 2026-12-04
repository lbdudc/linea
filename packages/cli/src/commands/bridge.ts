import fs from 'node:fs';
import path from 'node:path';
import {
  adoptFolder,
  checkoutsAt,
  cloneLine,
  cloneProduct,
  fetchCheckout,
  hasUnsent,
  pullCheckout,
  pushCheckout,
  type Checkout,
  type OriginBase,
} from '@lbdudc/linea-git';
import { flagString, parseFlags } from '../core/args.js';
import { splalm } from '../core/client.js';
import { findContext, type FolderContext } from '../core/context.js';
import { gitProviderOf, gitSettings } from '../core/git.js';
import {
  accessHint,
  changedCount,
  cloneUrlOf,
  helperCommand,
  isAuthFailure,
  isRepo,
  pendingProductsOf,
  readOrigin,
  repoState,
  writeOrigin,
  type RepoState,
} from '../core/gitops.js';
import { hasPackages, lineKind, projectMetamodels } from './modules.js';
import { whyNoAccess } from '../core/credentialHelper.js';
import { defaultDataDir, displayPath, resolvePath } from '../core/workdir.js';
import type { SplalmLine, SplalmLineSummary, SplalmProductDetail, SplalmProductSummary } from '../core/types.js';
import { commandNamed } from './lookup.js';
import { needsServerText, online } from '../core/mode.js';
import type { Command, Session } from './types.js';
import { excludeFromGit } from '../core/editor.js';
import { readLocalProductSpec } from '../core/workspace.js';
import { resolveNamed } from './util.js';

const workdirOf = (session: Session): string => session.workdir ?? defaultDataDir();

// ---------------------------------------------------------------- what is where

/** What a command acts on, from where you stand: the product you are in; else the line and its products; else the lines of the workspace. */
export function checkoutsInScope(session: Session, folder: FolderContext = findContext(session.cwd ?? process.cwd())): Checkout[] {
  return checkoutsAt(folder.product || folder.line ? (session.cwd ?? process.cwd()) : folder.workspace ?? workdirOf(session), workdirOf(session));
}

type Copy = { name: string; dir: string; kind: Checkout['kind'] | 'module' | 'metamodel' };

/**
 * The copies `get` (with no name) updates and `status` tells about: in a module or metamodel, that one; in a line or product, as
 * `checkoutsInScope`; at the workspace, its lines and its copies of the host's modules and metamodels.
 */
function copiesToUpdate(session: Session): Copy[] {
  const here = findContext(session.cwd ?? process.cwd());
  const isCopy = (dir: string) => isRepo(dir) && Boolean(readOrigin(dir));
  if (here.package) return isCopy(here.package.dir) ? [here.package] : [];
  const lines = checkoutsInScope(session, here);
  if (here.line || here.product) return lines;
  const root = here.workspace ?? workdirOf(session);
  const packages = (['module', 'metamodel'] as const).flatMap((kind) => {
    const dir = path.join(root, `${kind}s`);
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => ({ name, dir: path.join(dir, name), kind })).filter((c) => isCopy(c.dir)) : [];
  });
  return [...lines, ...packages];
}

// ---------------------------------------------------------------- clone

/** The address of the LINEA web client, from what the server says about login (`redirectUri` is `<client>/login`). */
export async function webUiOf(): Promise<{ webUi?: string; provider: 'gitlab' | 'github' | 'local' }> {
  try {
    const cfg = (await splalm.get('/api/users/config')) as { primary?: string; hosts?: Array<{ id: string; redirectUri?: string }> };
    const main = cfg.hosts?.find((host) => host.id === cfg.primary) ?? cfg.hosts?.[0];
    return { webUi: main?.redirectUri?.replace(/\/login\/?$/, ''), provider: main?.id === 'github' || main?.id === 'local' ? main.id : 'gitlab' };
  } catch {
    return { provider: 'gitlab' };
  }
}

/**
 * Where on the git host a new line is made (its `parentNamespaceId`), as the web form chooses it: the one asked for (an id or a path such
 * as `linea/spls`), else the host's `defaultNamespace` when this person may use it. Without one the server makes a top-level group, which
 * most accounts may not create: GitLab refuses it, and the server says only "gitlab_error".
 */
export async function namespaceFor(asked: string | undefined): Promise<number | string | undefined> {
  if (asked && (/^\d+$/.test(asked) || /^account:/.test(asked))) return /^\d+$/.test(asked) ? Number(asked) : asked;
  let preferred = asked;
  let host: string | undefined;
  if (!preferred) {
    try {
      const cfg = (await splalm.get('/api/users/config')) as { primary?: string; hosts?: Array<{ id: string; defaultNamespace?: string | null }> };
      const main = cfg.hosts?.find((h) => h.id === cfg.primary) ?? cfg.hosts?.[0];
      host = main?.id;
      preferred = main?.defaultNamespace ?? undefined;
    } catch {
      return undefined;
    }
    if (!preferred) return undefined;
  }
  const all = (await splalm.get(`/api/lines/namespaces${host ? `?host=${encodeURIComponent(host)}` : ''}`)) as Array<{ id: number | string; fullPath: string }>;
  const found = all.find((n) => String(n.id) === preferred || n.fullPath.toLowerCase() === preferred!.toLowerCase());
  if (found) return found.id;
  if (asked) throw new Error(`You cannot make a line in "${asked}" on the git host. See where you can: namespaces`);
  // the host's default is not one this person may use: the server decides (and says so if the host refuses)
  return undefined;
}

/** What went wrong with a git command that the host refused: git's own words, then why (see `whyNoAccess`). Other failures as they were. */
const explained = (e: unknown, url: string): Error => {
  const error = e as Error;
  return isAuthFailure(error.message) ? new Error(`${error.message}${accessHint(error.message)}
  ${whyNoAccess(url)}`) : error;
};

/** What a clone of a line or a product remembers about where it came from. */
export { type OriginBase };

/** Clones a product of a line into the line's folder (see linea-git's `cloneProduct`); a refusal of the host says why. */
export async function cloneProductInto(lineDir: string, base: OriginBase, product: Parameters<typeof cloneProduct>[0]['product'], onProgress?: (line: string) => void): Promise<string> {
  try {
    return await cloneProduct({ lineDir, base, product, helper: helperCommand(), ...(onProgress ? { onProgress } : {}) });
  } catch (e) {
    throw explained(e, cloneUrlOf(product.repo.webUrl));
  }
}

const clone: Command = {
  name: 'clone',
  summary: 'Get a line and its products from LINEA as real git clones, to work on them here',
  usage: 'clone <line>[:product] [--products all|none|a,b] [--dir folder]',
  flags: ['--products all|none|a,b', '--dir folder'],
  run: async ({ args, session, updateSession, setStatus }) => {
    const { positional, flags } = parseFlags(args, { value: { products: undefined, dir: undefined } });
    const target = positional[0];
    if (!target) return 'Usage: clone <spl>[:product] [--products all|none|a,b] [--dir folder]';
    if (!online(session)) throw new Error(needsServerText('get <line>', session));

    const [lineArg, productArg] = target.split(':') as [string, string | undefined];
    setStatus('asking LINEA for your lines…');
    const enrolled = (await splalm.get('/api/lines/enrolled')) as SplalmLineSummary[];
    const resolved = resolveNamed(enrolled.map((l) => ({ id: l._id, name: l.name })), lineArg, 'line');
    if ('error' in resolved) throw new Error(`${resolved.error} See: line list`);
    setStatus(`reading ${lineArg} on LINEA…`);
    const line = (await splalm.get(`/api/lines/${resolved.id}`)) as SplalmLine;
    if (!line.webUrl) throw new Error(`${line.name} has no repository address on the server.`);

    const all: SplalmProductSummary[] = line.products ?? [];
    const wanted = productArg
      ? [productArg]
      : (flagString(flags, 'products') ?? 'all') === 'all'
        ? all.map((p) => p.name)
        : (flagString(flags, 'products') ?? '') === 'none'
          ? []
          : (flagString(flags, 'products') ?? '').split(',').filter(Boolean);
    const unknown = wanted.filter((n) => !all.some((p) => p.name === n));
    if (unknown.length) throw new Error(`${line.name} has no product ${unknown.map((n) => `"${n}"`).join(', ')}. It has: ${all.map((p) => p.name).join(', ') || 'none'}.`);

    const root = findContext(session.cwd ?? process.cwd()).workspace ?? workdirOf(session);
    const lineDir = flagString(flags, 'dir') ? resolvePath(flagString(flags, 'dir')!) : path.join(root, line.name);
    if (!flagString(flags, 'dir')) fs.mkdirSync(root, { recursive: true });

    const { webUi, provider } = await webUiOf();
    const done: string[] = [];
    const base = { server: session.baseUrl, provider, lineId: line._id, webUi };

    if (isRepo(lineDir) && readOrigin(lineDir)?.lineId === line._id) {
      done.push(`· ${line.name} is already here (${displayPath(lineDir)})`);
    } else {
      if (fs.existsSync(lineDir) && fs.readdirSync(lineDir).length) throw new Error(`${displayPath(lineDir)} exists and is not empty.`);
      const total = 1 + wanted.filter((n) => !isRepo(path.join(lineDir, n))).length;
      setStatus(`cloning ${line.name} (1 of ${total})…`);
      try {
        await cloneLine({ dir: lineDir, base, line: { name: line.name, webUrl: line.webUrl, repoId: line.repoId }, helper: helperCommand(), onProgress: (said) => setStatus(`cloning ${line.name} (1 of ${total}): ${said}`) });
      } catch (e) {
        throw explained(e, cloneUrlOf(line.webUrl));
      }
      done.push(`✓ ${line.name}  → ${displayPath(lineDir)}`);
    }

    let n = isRepo(lineDir) && done.some((d) => d.startsWith('✓')) ? 1 : 0;
    const total = n + wanted.filter((w) => !isRepo(path.join(lineDir, w))).length;
    for (const name of wanted) {
      const product = all.find((p) => p.name === name)!;
      const dir = path.join(lineDir, name);
      if (isRepo(dir)) {
        done.push(`· ${name} is already here`);
        continue;
      }
      n++;
      setStatus(`cloning product ${name} (${n} of ${total})…`);
      await cloneProductInto(lineDir, base, product, (said) => setStatus(`cloning product ${name} (${n} of ${total}): ${said}`));
      done.push(`✓ ${name}  → ${displayPath(dir)}  (product)`);
    }
    if (all.length > wanted.length && !productArg) done.push(`  ${all.length - wanted.length} product(s) not cloned: get ${line.name}:<product>`);

    // the window moves into the line; a shell cannot move you, so it says where to go
    updateSession({ cwd: lineDir });
    if (session.interactive) process.chdir(lineDir);
    return [...done, '', session.interactive ? 'Next:  open · check · push' : `Next:  cd ${displayPath(lineDir)}   then   open · check · push`].join('\n');
  },
};

// ---------------------------------------------------------------- get

const get: Command = {
  name: 'get',
  summary: 'Bring a line (or a package) from LINEA to work on; again: update it',
  description: 'Bring a line and its products from LINEA, by name or by where its repository is (or a module or metamodel of the git host), to work on here; what is here already is updated (with no name: the module or metamodel you are in, the line you are in, or at the workspace every line and every copy of a module or metamodel)',
  usage: 'get [line[:product] | gitlab:group/project | github:owner/repo | https://host/group/project] [--products all|none|a,b] [--dir folder]',
  flags: ['--products all|none|a,b', '--dir folder'],
  arg: 'spl',
  run: async (ctx) => {
    const { positional, flags } = parseFlags(ctx.args, { value: { products: undefined, dir: undefined } });
    const { session } = ctx;
    const target = positional[0];

    // no name: update what is here (`get` inside a line or a package is what `git pull` is inside a repository)
    if (!target) {
      if (copiesToUpdate(session).length) return pull.run(ctx);
      return [String(await commandNamed('line list').run({ ...ctx, args: [] })), '', 'Get one with: get <name>'].join('\n');
    }

    // a place on the git host (gitlab:group/project, or its address): one of your lines on LINEA, else a module or a metamodel to change
    const place = repoPathOf(target);
    if (place) {
      if (online(session)) {
        ctx.setStatus('asking LINEA for your lines…');
        const enrolled = (await splalm.get('/api/lines/enrolled')) as SplalmLineSummary[];
        const line = enrolled.find((l) => l.webUrl && repoPathOf(l.webUrl) === place);
        if (line) return get.run({ ...ctx, args: ctx.args.map((a) => (a === target ? line.name : a)) });
      }
      const location = /^(gitlab|github):/.test(target) ? target : `${gitProviderOf().kind === 'github' ? 'github' : 'gitlab'}:${place}`;
      const packageArgs = ctx.args.map((a) => (a === target ? location : a));
      try {
        return await commandNamed('module clone').run({ ...ctx, args: packageArgs });
      } catch (e) {
        if (!/is not a module/.test((e as Error).message)) throw e;
        try {
          return await commandNamed('metamodel clone').run({ ...ctx, args: packageArgs });
        } catch (again) {
          if (!/topics are [^;]*\bspl\b/.test((again as Error).message)) throw again;
          throw new Error(`${place} is the repository of a line, and none of your lines on LINEA is there${online(session) ? '' : ' (offline: LINEA was not asked)'}. line list shows yours; get <name> brings one.`);
        }
      }
    }

    // a name: what is not here is cloned, and what is here is updated
    const lineName = target.split(':')[0]!;
    const root = findContext(session.cwd ?? process.cwd()).workspace ?? workdirOf(session);
    const lineDir = flagString(flags, 'dir') ? resolvePath(flagString(flags, 'dir')!) : path.join(root, lineName);
    const hadIt = isRepo(lineDir) && Boolean(readOrigin(lineDir));
    if (hadIt && !online(session)) return String(await pull.run({ ...ctx, args: [], session: { ...session, cwd: lineDir } }));
    const cloned = String(await clone.run(ctx));
    if (!hadIt) return cloned;
    const pulled = String(await pull.run({ ...ctx, args: [], session: { ...session, cwd: lineDir } }));
    return [cloned.split('\n').filter((l) => l.startsWith('✓')).join('\n'), pulled].filter(Boolean).join('\n');
  },
};

// ---------------------------------------------------------------- status and pull

const describeState = (s: RepoState): string => {
  const parts = [s.branch];
  if (s.upstream) parts.push([s.ahead ? `↑${s.ahead}` : '', s.behind ? `↓${s.behind}` : ''].filter(Boolean).join(' ') || 'in sync');
  else parts.push('no upstream');
  const changes = changedCount(s);
  parts.push(changes ? `${changes} changed${s.untracked ? ` (${s.untracked} new)` : ''}` : 'clean');
  return parts.join('  ');
};

const status: Command = {
  name: 'status',
  summary: 'Branch, changes and what to push or get, for what you are in',
  description: 'Where your copies stand: branch, changes, what to push or get (the line you are in and its products, the module or metamodel you are in, or at the workspace all of them: what get updates)',
  usage: 'status [--fetch]',
  flags: ['--fetch'],
  run: async ({ args, session, data, setStatus }) => {
    const scope = copiesToUpdate(session);
    if (!scope.length) {
      const here = findContext(session.cwd ?? process.cwd());
      if (here.line) return `${here.line.name} is only on this machine: it is not a git copy of anything yet. push uploads it to LINEA.`;
      if (here.package) return `${here.package.name} was made here: it is not a copy of the git host's. ${here.package.kind} publish puts it there.`;
      return `No copies here. Get a line with: get <line>, or a module or metamodel with: module get <name>, metamodel get <name>   (looking in ${displayPath(here.workspace ?? workdirOf(session))})`;
    }
    const rows: { checkout: Copy; state: RepoState }[] = [];
    const lines: string[] = [];
    const pending: { name: string; line: string }[] = [];
    const width = Math.max(20, ...scope.map((c) => c.name.length + (c.kind === 'product' ? 2 : 0))) + 1;
    for (const checkout of scope) {
      if (args.includes('--fetch')) {
        setStatus(`asking the host about ${checkout.name}…`);
        await fetchCheckout({ dir: checkout.dir, helper: helperCommand() });
      }
      const state = repoState(checkout.dir);
      rows.push({ checkout, state });
      lines.push(`${checkout.kind === 'product' ? '  ' : ''}${checkout.name.padEnd(checkout.kind === 'product' ? width - 2 : width)} ${checkout.kind.padEnd(9)} ${describeState(state)}`);
      if (checkout.kind !== 'spl') continue;
      for (const name of pendingProductsOf(checkout.dir)) {
        pending.push({ name, line: checkout.name });
        lines.push(`  ${name.padEnd(width - 2)} ${'product'.padEnd(9)} not on LINEA yet`);
      }
    }
    data?.([...rows.map(({ checkout, state }) => ({ name: checkout.name, kind: checkout.kind, ...state })), ...pending.map((p) => ({ ...p, kind: 'product', onLinea: false }))]);
    const todo: string[] = [];
    const changed = (kinds: readonly string[]) => rows.some(({ checkout, state }) => kinds.includes(checkout.kind) && (changedCount(state) || state.ahead));
    if (pending.length || changed(['spl', 'product'])) todo.push(pending.length ? 'push  (send your changes, and make on LINEA what is not there yet)' : 'push  (send your changes)');
    if (changed(['module', 'metamodel'])) todo.push('module publish / metamodel publish  (in the one you changed)');
    if (rows.some(({ state }) => state.behind)) todo.push('get  (bring what changed on LINEA)');
    return [...lines, ...(todo.length ? ['', `Next: ${todo.join(' · ')}`] : [])].join('\n');
  },
};

const pull: Command = {
  name: 'pull',
  summary: 'Update your copies from the host (fast-forward only; it stops where yours diverged)',
  usage: 'pull',
  run: async ({ session, setStatus }) => {
    const scope = copiesToUpdate(session);
    if (!scope.length) return 'Nothing here to update. Get a line with: get <line>, or a module or metamodel with: module get <name>, metamodel get <name>';
    const out: string[] = [];
    let failed = false;
    let denied = false;
    let why = '';
    let n = 0;
    for (const c of scope) {
      n++;
      const where = scope.length > 1 ? ` (${n} of ${scope.length})` : '';
      setStatus(`updating ${c.name}${where}…`);
      const res = await pullCheckout({ dir: c.dir, helper: helperCommand(), onProgress: (said) => setStatus(`updating ${c.name}${where}: ${said}`) });
      if (res.changesAndBehind) out.push(`! ${c.name}: has changes of yours and the host moved: push or commit them first`);
      if (res.outcome === 'failed') {
        failed = true;
        const said = res.said ?? '';
        // the host said no: that is one thing to fix, said once, not once per copy
        if (res.denied) {
          if (!denied) why = whyNoAccess(readOrigin(c.dir)?.webUrl ?? '');
          denied = true;
          out.push(`✗ ${c.name}: the host did not accept your access (git said: ${said.split(/\r?\n/).slice(-1)[0]})`);
        } else {
          out.push(`✗ ${c.name}: ${said.split('\n').slice(-2).join(' ')}`);
        }
      } else {
        out.push(res.outcome === 'updated' ? `✓ ${c.name}: updated (${res.commits} new commit(s))` : `· ${c.name}: already up to date`);
      }
    }
    return [failed ? '✗ Some copies could not be updated:' : '✓ Up to date.', ...out, ...(denied ? [why, accessHint('Authentication failed').trimStart()] : [])].join('\n');
  },
};

// ---------------------------------------------------------------- push

/** Checks what is about to be sent. A project or a line made of modules, and their products, are checked; plain ones have no check to run. */
async function checkBeforePush(session: Session, c: Checkout): Promise<string | undefined> {
  const lineDir = c.kind === 'product' ? c.lineDir : c.dir;
  if (!lineDir || !hasPackages(lineDir)) return undefined;
  const local: Session = { ...session, cwd: lineDir, workdir: path.dirname(lineDir) };
  const args = c.kind === 'product' ? [c.name] : [];
  try {
    const out = String(await commandNamed('check').run({ session: local, args, rest: args.join(' '), updateSession: () => {}, setStatus: () => {}, print: () => {}, clear: () => {}, exit: () => {} }));
    return out.trimStart().startsWith('✗') ? out : undefined;
  } catch (e) {
    return `✗ ${(e as Error).message}`;
  }
}

const push: Command = {
  name: 'push',
  summary: 'Check, commit and send your changes as a merge/pull request',
  description: 'Check, commit and send your changes to LINEA as a merge/pull request (a line made here is uploaded first)',
  usage: 'push [-m message] [--direct] [--no-check]',
  flags: ['-m message', '--message text (the same as -m)', '--direct', '--no-check'],
  run: async (ctx) => {
    const { args, session, setStatus } = ctx;
    const { flags } = parseFlags(args, { value: { message: 'm' }, bool: { direct: 'd' } });
    const direct = Boolean(flags['direct']);

    // a line made here that LINEA does not have yet: sending it is what puts it there
    const here = findContext(session.cwd ?? process.cwd());
    if (here.line && !isRepo(here.line.dir)) {
      if (!online(session)) {
        return `${path.basename(here.line.dir)} is only on this machine. In server mode (mode server, then login), push uploads it to LINEA.`;
      }
      return link.run(ctx);
    }

    const scope = checkoutsInScope(session);
    if (!scope.length) return 'No line checkouts here. Get one with: get <line>';

    const out: string[] = [];
    let failed = false;
    let sent = 0;
    for (const line of scope.filter((c) => c.kind !== 'product')) {
      const pending = pendingProductsOf(line.dir);
      if (!pending.length) continue;
      if (!online(session)) {
        out.push(`! ${line.name}: ${pending.join(', ')} not on LINEA yet: push, signed in, makes ${pending.length === 1 ? 'it' : 'them'} there.`);
        continue;
      }
      const uploaded = await uploadPendingProducts(session, line.dir, setStatus);
      out.push(...uploaded.lines);
      sent += uploaded.sent;
      failed ||= uploaded.failed;
    }
    for (const c of scope) {
      if (!hasUnsent(repoState(c.dir))) continue;
      const origin = readOrigin(c.dir);
      const message = flagString(flags, 'message') ?? `Update ${c.name}`;

      if (!flags['no-check']) {
        setStatus(`checking ${c.name}…`);
        const problems = await checkBeforePush(session, c);
        if (problems) {
          failed = true;
          out.push(`✗ ${c.name}: not sent, it does not check out (--no-check sends it anyway):`, ...problems.split('\n').slice(0, 12).map((l) => `    ${l}`));
          continue;
        }
      }

      let result;
      try {
        setStatus(`sending ${c.name}…`);
        const settings = origin ? gitSettings() : undefined;
        result = await pushCheckout({
          dir: c.dir,
          message,
          direct,
          user: session.user?.username ?? 'me',
          helper: helperCommand(),
          onProgress: (said) => setStatus(`sending ${c.name}: ${said}`),
          ...(settings ? { changeRequest: { provider: gitProviderOf(settings), token: settings.token } } : {}),
        });
      } catch (e) {
        failed = true;
        out.push(`✗ ${c.name}: ${explained(e, origin?.webUrl ?? '').message}`);
        continue;
      }
      sent++;

      if (result.toDefault) out.push(`✓ ${c.name}: pushed to ${result.branch}`);
      else if (!origin) out.push(`✓ ${c.name}: pushed ${result.branch} (no merge request: this copy was not made by clone)`);
      else if (result.changeRequest && 'url' in result.changeRequest) out.push(`✓ ${c.name}: pushed ${result.branch} → ${result.changeRequest.url}`);
      else out.push(`! ${c.name}: pushed ${result.branch}, but the merge request could not be opened (${result.changeRequest && 'error' in result.changeRequest ? result.changeRequest.error : 'unknown'}). Open it from the host.`);
    }
    if (!sent && !failed) return ['Nothing to push: no changes, and nothing committed that is not on the host.', ...out].join('\n');
    return [failed ? '✗ Not everything was sent:' : '✓ Sent.', ...out].join('\n');
  },
};

// ---------------------------------------------------------------- link

const link: Command = {
  name: 'link',
  summary: 'Upload a line made here to LINEA: it is created there, and this folder becomes its checkout',
  usage: 'link [--desc text] [--namespace id]',
  flags: ['--desc text', '--namespace id'],
  run: async ({ args, session, setStatus }) => {
    const { flags } = parseFlags(args, { value: { desc: undefined, namespace: undefined } });
    if (!online(session)) throw new Error(needsServerText('link', session));
    const folder = findContext(session.cwd ?? process.cwd());
    const lineDir = folder.line?.dir;
    if (!lineDir) throw new Error('Run it inside the line you made here.');
    if (readOrigin(lineDir)) return `${path.basename(lineDir)} is already on LINEA (it was cloned from there): push sends changes.`;
    if (isRepo(lineDir)) throw new Error(`${displayPath(lineDir)} is a git repository of its own: make the line on LINEA with line new <name> (signed in) and push it there with git.`);
    const name = path.basename(lineDir);

    const kind = lineKind(lineDir);
    // what LINEA is told the line is made of: the modules of a modular one, the metamodels of a project (it adds the feature metamodel itself)
    let packages: Record<string, string> = {};
    if (kind === 'modular') {
      const spl = JSON.parse(fs.readFileSync(path.join(lineDir, 'spl.json'), 'utf8')) as { modules?: Record<string, string>; version?: string };
      packages = spl.modules ?? {};
    } else if (kind === 'project') {
      packages = projectMetamodels(lineDir);
    }
    const local = Object.keys(packages).filter((m) => m.startsWith('file:'));
    if (local.length) {
      const what = kind === 'project' ? 'metamodel' : 'module';
      throw new Error(`LINEA can only use ${what}s that are on the git host, and ${local.join(', ')} ${local.length === 1 ? 'is' : 'are'} only in your workspace: publish ${local.length === 1 ? 'it' : 'them'} first (${what} publish <name> --to <group or owner>) and use ${local.length === 1 ? 'its' : 'their'} gitlab:/github: location (line add <location>).`);
    }
    setStatus(`making ${name} on LINEA…`);
    const created = (await splalm.post('/api/lines', {
      name,
      version: '1.0.0',
      description: flagString(flags, 'desc') ?? name,
      // (what the server takes: the kind of line, and the modules of a modular one or the metamodels of a project)
      kind,
      ...(kind === 'modular' ? { modules: packages } : {}),
      ...(kind === 'project' ? { metamodels: packages } : {}),
      ...(await namespaceFor(flagString(flags, 'namespace')).then((id) => (id === undefined ? {} : { parentNamespaceId: id }))),
    })) as SplalmLine;

    // the new repository has the scaffold of a line: what is here goes on top of it, and the result is what LINEA has
    let adopted;
    try {
      adopted = await adoptFolder({
        dir: lineDir,
        url: cloneUrlOf(created.webUrl),
        name,
        helper: helperCommand(),
        onProgress: (what, said) => setStatus(`${what === 'getting' ? 'getting the new repository of' : 'uploading'} ${name}: ${said}`),
      });
    } catch (e) {
      throw explained(e, created.webUrl);
    }
    const { webUi, provider } = await webUiOf();
    // the folder became a repository just now: what checking makes in it is not for the repository
    excludeFromGit(lineDir, '.linea/composed-model.uvl');
    writeOrigin(lineDir, { kind: 'spl', name, server: session.baseUrl, provider, lineId: created._id, projectId: created.repoId, webUrl: created.webUrl, defaultBranch: adopted.defaultBranch, webUi });
    const products = await uploadPendingProducts(session, lineDir, setStatus);
    const done = [
      `✓ ${name} is on LINEA (${adopted.copied} file(s) uploaded): ${created.webUrl}`,
      `  This folder is its checkout now: status · push · get work here.`,
      ...products.lines,
    ].join('\n');
    if (products.failed) throw new Error(`${done}\n  push, again, uploads what was not.`);
    return done;
  },
};

/** The path of a repository on the git host, from a location (`gitlab:group/project`) or its web address; lower case, to compare. */
function repoPathOf(given: string): string | undefined {
  const location = /^(gitlab|github):(.+)$/.exec(given);
  if (location) return location[2]!.replace(/\.git$|\/+$/g, '').toLowerCase();
  if (!/^https?:\/\//.test(given)) return undefined;
  try {
    return new URL(given).pathname.replace(/^\/+|\.git$|\/+$/g, '').toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** Makes each product LINEA does not have yet there, and uploads its folder, which becomes its checkout. */
async function uploadPendingProducts(session: Session, lineDir: string, setStatus: (msg: string | null) => void): Promise<{ lines: string[]; sent: number; failed: boolean }> {
  const pending = pendingProductsOf(lineDir);
  if (!pending.length) return { lines: [], sent: 0, failed: false };
  const origin = readOrigin(lineDir)!;
  const { webUi, provider } = await webUiOf();
  const lines: string[] = [];
  let sent = 0;
  let failed = false;
  for (const name of pending) {
    const dir = path.join(lineDir, name);
    let product: SplalmProductDetail | undefined;
    try {
      setStatus(`making ${name} on LINEA…`);
      product = (await splalm.post('/api/products', { lineId: origin.lineId, spec: readLocalProductSpec(dir) })) as SplalmProductDetail;
      const adopted = await adoptFolder({
        dir,
        url: cloneUrlOf(product.repo.webUrl),
        name,
        helper: helperCommand(),
        onProgress: (what, said) => setStatus(`${what === 'getting' ? 'getting the new repository of' : 'uploading'} ${name}: ${said}`),
      });
      writeOrigin(dir, { kind: 'product', name, server: origin.server ?? session.baseUrl, provider, lineId: origin.lineId, webUi, productId: product._id, projectId: product.repo.id, webUrl: product.repo.webUrl, defaultBranch: adopted.defaultBranch });
      excludeFromGit(lineDir, `/${name}/`);
      sent++;
      lines.push(`✓ ${name}: made on LINEA and uploaded (${adopted.copied} file(s)): ${product.repo.webUrl}`);
    } catch (e) {
      failed = true;
      lines.push(`✗ ${name}: not uploaded: ${(product ? explained(e, product.repo.webUrl) : (e as Error)).message.split('\n')[0]}`);
    }
  }
  return { lines, sent, failed };
}

/** `clone`, `pull` and `link` are what `get` and `push` do: they are not commands of their own. */
export const bridgeCommands: Command[] = [get, status, push];
