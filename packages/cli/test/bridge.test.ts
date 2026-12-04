import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn , setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildLineScaffold } from '@lbdudc/linea-core';
import { GitLabProvider } from '@lbdudc/linea-git';
import { answer, credentialHelper, parseRequest } from '../src/core/credentialHelper.js';
import { clearAuth, loadState } from '../src/core/credentials.js';
import { gitSettings } from '../src/core/git.js';
import { cloneUrlOf, configureCredentials, helperCommand, readOrigin, slug } from '../src/core/gitops.js';
import { getCommand } from '../src/commands/registry.js';
import { withFeatureMetamodel } from './helpers.js';
import type { CommandContext, Session } from '../src/commands/types.js';
import { runShell } from '../src/shell.js';

// `linea clone / status / pull / push` against real git: the remotes are bare repositories on disk, the server and the host API are stubbed.

// real git, one process per call: slow on some machines
setDefaultTimeout(60_000);

const ENV = ['LINEA_HOME', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_PROVIDER', 'GITLAB_HOSTNAME', 'GITLAB_TOKEN', 'GITHUB_TOKEN', 'LINEA_GIT_TOKEN'];
const saved: Record<string, string | undefined> = {};
const cwd0 = process.cwd();
const realFetch = globalThis.fetch;
let tmp: string;

beforeAll(() => {
  for (const k of ENV) saved[k] = process.env[k];
});
afterAll(() => {
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

/** A bare repository `<tmp>/remote/<name>.git` with one commit of these files on `main`, and the address the host would show for it. */
function remote(name: string, files: Record<string, string>): { bare: string; webUrl: string } {
  const bare = path.join(tmp, 'remote', `${name}.git`);
  fs.mkdirSync(bare, { recursive: true });
  git(bare, 'init', '--bare', '--quiet', '-b', 'main');
  const seed = path.join(tmp, 'seed', name);
  fs.mkdirSync(seed, { recursive: true });
  git(seed, 'init', '--quiet', '-b', 'main');
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, file)), { recursive: true });
    fs.writeFileSync(path.join(seed, file), content);
  }
  git(seed, 'add', '-A');
  git(seed, 'commit', '--quiet', '-m', 'first');
  git(seed, 'push', '--quiet', pathToFileURL(bare).href, 'HEAD:refs/heads/main');
  return { bare, webUrl: pathToFileURL(path.join(tmp, 'remote', name)).href };
}

/** The files of a line "gis" as the server keeps it now: spl.json (its kind and what it asks for) and its feature model, the products' index. */
const lineFiles = (kind: 'plain' | 'modular' = 'modular', extra: Record<string, string> = {}): Record<string, string> => ({
  ...Object.fromEntries(buildLineScaffold({ name: 'gis', kind, featureMetamodel: 'file:metamodels/featuremodel', ci: 'gitlab' }).map((f) => [f.path, f.content])),
  'products.json': '{"productos":[]}',
  ...extra,
});

const branches = (bare: string): string[] => git(bare, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean);

let server: Record<string, unknown>;
let requests: { method: string; path: string; body: unknown }[];
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linea-bridge-')));
  process.env['LINEA_HOME'] = path.join(tmp, 'home');
  fs.mkdirSync(path.join(process.env['LINEA_HOME'], '.linea'), { recursive: true });
  fs.writeFileSync(path.join(process.env['LINEA_HOME'], '.linea', 'credentials.json'), JSON.stringify({ token: 'jwt', user: { userId: '1', username: 'ana' }, workdir: path.join(tmp, 'ws') }));
  Object.assign(process.env, { GIT_AUTHOR_NAME: 'Ana', GIT_AUTHOR_EMAIL: 'ana@example.com', GIT_COMMITTER_NAME: 'Ana', GIT_COMMITTER_EMAIL: 'ana@example.com' });
  Object.assign(process.env, { GIT_PROVIDER: 'gitlab', GITLAB_HOSTNAME: 'http://gitlab.test', GITLAB_TOKEN: 'glpat-test' });
  // the workspace holds the feature metamodel every line is made of
  fs.mkdirSync(path.join(tmp, 'ws'), { recursive: true });
  withFeatureMetamodel(path.join(tmp, 'ws'));
  server = {};
  requests = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const pathname = new URL(String(input)).pathname;
    requests.push({ method: init?.method ?? 'GET', path: pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const body = server[pathname];
    return body === undefined
      ? new Response(JSON.stringify({ message: `no ${pathname}` }), { status: 404 })
      : new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  process.chdir(cwd0);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sh = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runShell(
    argv,
    { write: (s: string) => out.push(s) } as unknown as NodeJS.WriteStream,
    { write: (s: string) => err.push(s), isTTY: false } as unknown as NodeJS.WriteStream,
  );
  return { code, out: out.join(''), err: err.join('') };
};

/** A line "gis" with a product "shop" on the host, as the server describes them. */
function publishLine(opts: { spl?: Record<string, string> } = {}) {
  const spl = remote('gis', opts.spl ?? lineFiles());
  const shop = remote('shop', { '.linea/spec.json': '{"basicData":{"name":"shop","version":"0.0.0"},"features":["Gis"]}', '.linea/models/featureselection.featureselection': 'selection of Gis {\n}\n', 'README.md': '# shop\n' });
  server['/api/lines/enrolled'] = [{ _id: 'line1', name: 'gis', version: '1.0.0' }];
  server['/api/lines/line1'] = {
    _id: 'line1', name: 'gis', version: '1.0.0', description: '', models: [], repoId: 11, namespaceId: 1,
    webUrl: spl.webUrl, webIdeUrl: '', members: [],
    products: [{ _id: 'prod1', name: 'shop', version: '0.0.0', line: 'gis', createdAt: '', repo: { id: 22, webUrl: shop.webUrl } }],
  };
  server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login', clientId: 'x', url: 'http://gitlab.test' }] };
  return { spl, shop };
}

describe('clone', () => {
  it('clones the line and its products as repositories, and remembers where they came from', async () => {
    publishLine();
    const r = await sh('get', 'gis');
    expect(r.err.replace(/^[●◐○] .*\n/, '')).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/✓ gis/);
    expect(r.out).toMatch(/✓ shop .*\(product\)/);

    const ws = path.join(tmp, 'ws');
    expect(fs.existsSync(path.join(ws, 'gis', '.git'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'gis', 'shop', '.git'))).toBe(true);
    expect(readOrigin(path.join(ws, 'gis'))).toMatchObject({ kind: 'spl', lineId: 'line1', projectId: 11, defaultBranch: 'main', webUi: 'http://localhost:9000' });
    expect(readOrigin(path.join(ws, 'gis', 'shop'))).toMatchObject({ kind: 'product', productId: 'prod1', projectId: 22 });

    // what is local to the checkout stays out of the repositories: the origin files, and the product inside the line's folder
    expect(git(path.join(ws, 'gis'), 'status', '--porcelain').trim()).toBe('');
    expect(git(path.join(ws, 'gis', 'shop'), 'status', '--porcelain').trim()).toBe('');

    // asking for what is here updates it
    expect((await sh('get', 'gis')).out).toMatch(/already up to date/);
  });

  it('clones one product, or none, and says which products do not exist', async () => {
    publishLine();
    const none = await sh('get', 'gis', '--products', 'none');
    expect(none.out).toMatch(/1 product\(s\) not cloned/);
    expect(fs.existsSync(path.join(tmp, 'ws', 'gis', 'shop'))).toBe(false);
    expect((await sh('get', 'gis:shop')).out).toMatch(/✓ shop/);
    expect(fs.existsSync(path.join(tmp, 'ws', 'gis', 'shop', '.git'))).toBe(true);
    const bad = await sh('get', 'gis:nope');
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/has no product "nope"/);
  });

  it('gets a line by where its repository is: the location on the git host, or its address', async () => {
    publishLine();
    server['/api/lines/enrolled'] = [{ _id: 'line1', name: 'gis', version: '1.0.0', webUrl: 'http://gitlab.test/linea/spls/gis/gis' }];
    const byLocation = await sh('get', 'gitlab:linea/spls/gis/gis', '--products', 'none');
    expect(byLocation.code).toBe(0);
    expect(byLocation.out).toMatch(/✓ gis/);
    expect(readOrigin(path.join(tmp, 'ws', 'gis'))).toMatchObject({ kind: 'spl', lineId: 'line1' });
    expect((await sh('get', 'http://gitlab.test/linea/spls/gis/gis.git')).out).toMatch(/✓ shop .*\(product\)/);
  });

  it('says so when the repository is of a line that is not one of yours', async () => {
    publishLine();
    const found = spyOn(GitLabProvider.prototype, 'findRepository').mockResolvedValue({
      id: 99, name: 'other', path: 'linea/spls/other/other', description: '', webUrl: 'http://gitlab.test/linea/spls/other/other',
      webIdeUrl: '', namespaceId: 1, topics: ['spl'], defaultBranch: 'main',
    } as never);
    try {
      const r = await sh('get', 'gitlab:linea/spls/other/other');
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/linea\/spls\/other\/other is the repository of a line, and none of your lines on LINEA is there/);
      expect(fs.existsSync(path.join(tmp, 'ws', 'other'))).toBe(false);
    } finally {
      found.mockRestore();
    }
  });

  it('refuses when signed out or when the line is not yours', async () => {
    publishLine();
    expect((await sh('get', 'other')).err).toMatch(/No line matching "other"/);
    expect((await sh('clone')).code).toBe(2);
  });
});

describe('get does not hold everything up', () => {
  it('lets the event loop run while it clones (the window keeps drawing), and says what it is doing as it goes', async () => {
    publishLine();
    const events: string[] = [];
    // a timer that is due at once: a clone that blocks would let it fire only when everything is done
    setTimeout(() => events.push('tick'), 0);
    const session: Session = { baseUrl: 'http://unused.invalid', authed: true, workdir: path.join(tmp, 'ws'), cwd: tmp };
    const ctx: CommandContext = {
      args: ['gis'], rest: 'gis', session,
      updateSession: (p) => Object.assign(session, p),
      setStatus: (m) => { if (m) events.push(`status: ${m}`); },
      print: () => {}, clear: () => {}, exit: () => {},
    };
    const out = String(await getCommand('get')!.run(ctx));
    events.push('done');

    expect(out).toMatch(/✓ gis/);
    expect(events.indexOf('tick')).toBeGreaterThan(-1);
    expect(events.indexOf('tick')).toBeLessThan(events.indexOf('done'));
    // which of the clones it is on, out of how many
    const said = events.filter((e) => e.startsWith('status: '));
    expect(said.some((e) => /cloning gis \(1 of 2\)/.test(e))).toBe(true);
    expect(said.some((e) => /cloning product shop \(2 of 2\)/.test(e))).toBe(true);
  });
});

describe('status, push and pull', () => {
  it('sends changes on a branch, with a merge request, and not on the default branch', async () => {
    const { spl } = publishLine();
    await sh('get', 'gis');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);

    expect((await sh('status')).out).toMatch(/gis\s+spl\s+main\s+in sync\s+clean/);
    fs.writeFileSync(path.join(lineDir, 'NOTES.md'), 'hello\n');
    fs.writeFileSync(path.join(lineDir, 'models', 'featuremodel.featuremodel'), 'featuremodel Gis feature Gis {\n  optional {\n    feature Extra\n  }\n}\n');
    const status = await sh('status');
    expect(status.out).toMatch(/2 changed \(1 new\)/);
    expect(status.out).toMatch(/Next: push/);

    const request = spyOn(GitLabProvider.prototype, 'createOrRenameChangeRequest').mockResolvedValue({
      number: 7, webUrl: 'http://gitlab.test/g/gis/-/merge_requests/7', title: 'x', state: 'opened', sourceBranch: 'b', targetBranch: 'main',
    } as never);
    try {
      const pushed = await sh('push', '-m', 'Add an extra feature');
      expect(pushed.err.replace(/^[●◐○] .*\n/, '')).toBe('');
      expect(pushed.code).toBe(0);
      expect(pushed.out).toMatch(/✓ gis: pushed linea\/ana\/add-an-extra-feature-\d+ → http:\/\/gitlab\.test\/g\/gis\/-\/merge_requests\/7/);

      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]![0]).toMatchObject({ token: 'glpat-test', id: 11, title: 'Add an extra feature', targetBranch: 'main' });

      // the host has the branch, the default branch is untouched, and a second push has nothing to send
      expect(branches(spl.bare).some((b) => b.startsWith('linea/ana/add-an-extra-feature-'))).toBe(true);
      expect(git(spl.bare, 'log', '--format=%s', 'main').trim()).toBe('first');
      expect(git(spl.bare, 'log', '--format=%s', branches(spl.bare).find((b) => b.startsWith('linea/'))!).split('\n')[0]).toBe('Add an extra feature');
      expect((await sh('push')).out).toMatch(/Nothing to push/);
    } finally {
      request.mockRestore();
    }
  });

  it('--direct pushes to the default branch and opens nothing', async () => {
    const { spl } = publishLine();
    await sh('get', 'gis');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);
    fs.writeFileSync(path.join(lineDir, 'NOTES.md'), 'direct\n');
    const request = spyOn(GitLabProvider.prototype, 'createOrRenameChangeRequest');
    try {
      const r = await sh('push', '--direct', '-m', 'Straight in');
      expect(r.out).toMatch(/✓ gis: pushed to main/);
      expect(request).not.toHaveBeenCalled();
      expect(git(spl.bare, 'log', '--format=%s', 'main').split('\n')[0]).toBe('Straight in');
    } finally {
      request.mockRestore();
    }
  });

  it('a product is pushed on its own from inside it, with its own project', async () => {
    const { shop } = publishLine();
    await sh('get', 'gis');
    const productDir = path.join(tmp, 'ws', 'gis', 'shop');
    process.chdir(productDir);
    fs.writeFileSync(path.join(productDir, 'README.md'), '# shop, changed\n');
    const request = spyOn(GitLabProvider.prototype, 'createOrRenameChangeRequest').mockResolvedValue({ number: 1, webUrl: 'http://gitlab.test/mr/1' } as never);
    try {
      const r = await sh('push', '-m', 'Docs');
      expect(r.out).toMatch(/✓ shop: pushed linea\/ana\/docs-/);
      expect(request.mock.calls[0]![0]).toMatchObject({ id: 22 });
      expect(branches(shop.bare).some((b) => b.startsWith('linea/ana/docs-'))).toBe(true);
    } finally {
      request.mockRestore();
    }
  });

  it('does not send the cache that checking leaves in the line', async () => {
    publishLine({
      spl: lineFiles(),
    });
    await sh('get', 'gis', '--products', 'none');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);
    expect((await sh('check')).out).toMatch(/✓ The modules fit together/);
    expect(fs.existsSync(path.join(lineDir, '.linea', 'composed-model.uvl'))).toBe(true);
    // checking made a file, and git does not see it
    expect(git(lineDir, 'status', '--porcelain').trim()).toBe('');
  });

  it('does not send a line whose modules do not check out, unless told to', async () => {
    const { spl } = publishLine({
      spl: lineFiles(),
    });
    await sh('get', 'gis', '--products', 'none');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);
    // a module that is nowhere
    const manifest = JSON.parse(fs.readFileSync(path.join(lineDir, 'spl.json'), 'utf8'));
    fs.writeFileSync(path.join(lineDir, 'spl.json'), JSON.stringify({ ...manifest, modules: { 'file:modules/ghost': '^1.0.0' } }));

    const request = spyOn(GitLabProvider.prototype, 'createOrRenameChangeRequest').mockResolvedValue({ number: 1, webUrl: 'http://gitlab.test/mr/1' } as never);
    try {
      const blocked = await sh('push', '-m', 'Add ghost');
      expect(blocked.out).toMatch(/✗ gis: not sent, it does not check out/);
      expect(blocked.code).toBe(1);
      expect(branches(spl.bare)).toEqual(['main']);

      const forced = await sh('push', '-m', 'Add ghost', '--no-check');
      expect(forced.code).toBe(0);
      expect(branches(spl.bare).length).toBe(2);
    } finally {
      request.mockRestore();
    }
  });

  it('pull brings what changed on the host, and says when it cannot go forward', async () => {
    const { spl } = publishLine();
    await sh('get', 'gis', '--products', 'none');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);
    expect((await sh('get')).out).toMatch(/already up to date/);

    // somebody else pushes
    const other = path.join(tmp, 'other');
    git(tmp, 'clone', '--quiet', pathToFileURL(spl.bare).href, other);
    fs.writeFileSync(path.join(other, 'THEIRS.md'), 'x\n');
    git(other, 'add', '-A');
    git(other, 'commit', '--quiet', '-m', 'theirs');
    git(other, 'push', '--quiet', 'origin', 'HEAD:main');

    expect((await sh('status', '--fetch')).out).toMatch(/↓1/);
    const pulled = await sh('get');
    expect(pulled.out).toMatch(/✓ gis: updated \(1 new commit/);
    expect(fs.existsSync(path.join(lineDir, 'THEIRS.md'))).toBe(true);

    // now both moved: no merge is made for you
    fs.writeFileSync(path.join(lineDir, 'MINE.md'), 'y\n');
    git(lineDir, 'add', '-A');
    git(lineDir, 'commit', '--quiet', '-m', 'mine');
    fs.writeFileSync(path.join(other, 'THEIRS2.md'), 'x\n');
    git(other, 'add', '-A');
    git(other, 'commit', '--quiet', '-m', 'theirs 2');
    git(other, 'push', '--quiet', 'origin', 'HEAD:main');
    const diverged = await sh('get');
    expect(diverged.out).toMatch(/✗ gis:/);
  });

  it('status from the workspace lists the lines, and says when there is none', async () => {
    publishLine();
    process.chdir(tmp);
    expect((await sh('status')).out).toMatch(/No copies here. Get a line with: get <line>/);
    await sh('get', 'gis');
    process.chdir(path.join(tmp, 'ws'));
    const r = await sh('status', '--json');
    expect(JSON.parse(r.out)).toMatchObject([{ name: 'gis', kind: 'spl', branch: 'main' }]);
  });
});

describe('link', () => {
  /** What the host has after the server made a line: a repository with the scaffold. */
  const scaffold = (name: string) => {
    const made = remote(name, { 'README.md': `# ${name}\n`, 'products.json': '{"productos":[]}' });
    server['/api/lines'] = { _id: 'line9', name, repoId: 9, webUrl: made.webUrl };
    server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login' }] };
    return made;
  };

  it('uploads a line made here and its products, and makes each folder its checkout', async () => {
    const made = scaffold('mine');
    const product = remote('local-product', { 'README.md': '# local-product\n', '.linea/spec.json': '{"basicData":{"name":"local-product","version":"0.0.0"}}' });
    server['/api/products'] = { _id: 'prod5', spec: { basicData: { name: 'local-product' } }, repo: { id: 55, webUrl: product.webUrl } };
    fs.mkdirSync(path.join(tmp, 'ws'), { recursive: true });
    process.chdir(path.join(tmp, 'ws'));
    expect((await sh('line', 'new', 'mine', '--kind', 'plain', '--local')).code).toBe(0);
    const lineDir = path.join(tmp, 'ws', 'mine');
    process.chdir(lineDir);
    expect((await sh('product', 'new', 'local-product')).code).toBe(0);

    const r = await sh('push');
    expect(r.err.replace(/^[●◐○] .*\n/, '')).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/✓ mine is on LINEA/);
    expect(r.out).toMatch(/✓ local-product: made on LINEA and uploaded \(\d+ file\(s\)\)/);
    expect(requests.find((q) => q.method === 'POST' && q.path === '/api/products')!.body).toMatchObject({ lineId: 'line9', spec: { basicData: { name: 'local-product' } } });
    expect(git(path.join(lineDir, 'local-product'), 'status', '--porcelain').trim()).toBe('');
    expect(readOrigin(path.join(lineDir, 'local-product'))).toMatchObject({ kind: 'product', productId: 'prod5', projectId: 55, lineId: 'line9' });

    // the host has the local platform on top of its scaffold, and not the product
    const files = git(made.bare, 'ls-tree', '-r', '--name-only', 'main').split('\n');
    expect(files).toContain('README.md');
    expect(files.some((f) => f.startsWith('src/platform/'))).toBe(true);
    expect(files.some((f) => f.includes('local-product'))).toBe(false);
    expect(git(made.bare, 'log', '--format=%s', 'main').split('\n')[0]).toBe('Upload mine from the command line');

    // the folder is the checkout: a repository, in step with the host, with where it came from
    expect(git(lineDir, 'status', '--porcelain').trim()).toBe('');
    expect(readOrigin(lineDir)).toMatchObject({ kind: 'spl', lineId: 'line9', projectId: 9, defaultBranch: 'main' });
    expect((await sh('status')).out).toMatch(/mine\s+spl\s+main\s+in sync\s+clean/);
    expect((await sh('push')).out).toMatch(/Nothing to push/);
  });

  it('does not upload a line that uses modules the host does not have', async () => {
    scaffold('gis');
    process.chdir(tmp);
    fs.mkdirSync(path.join(tmp, 'gis'));
    fs.writeFileSync(path.join(tmp, 'gis', 'spl.json'), JSON.stringify({ name: 'gis', version: '1.0.0', modules: { 'file:modules/draw': '^0.1.0' } }));
    fs.mkdirSync(path.join(tmp, 'gis', 'src', 'platform'), { recursive: true });
    process.chdir(path.join(tmp, 'gis'));
    const r = await sh('push');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/file:modules\/draw is only in your workspace: publish it first/);
  });
});

describe('one step each way', () => {
  it('line new, signed in, makes the line on LINEA and brings it to the folder', async () => {
    const made = remote('fresh', { 'README.md': '# fresh\n', 'spl.json': '{"name":"fresh","version":"1.0.0","modules":{}}', 'src/platform/model.uvl': 'features\n\tFresh\n' });
    server['/api/lines'] = { _id: 'line7', name: 'fresh', repoId: 7, webUrl: made.webUrl };
    server['/api/lines/enrolled'] = [{ _id: 'line7', name: 'fresh', version: '1.0.0' }];
    server['/api/lines/line7'] = { _id: 'line7', name: 'fresh', version: '1.0.0', repoId: 7, webUrl: made.webUrl, products: [] };
    server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login' }] };

    const r = await sh('line', 'new', 'fresh', '--modules', 'gitlab:registry/modules/draw');
    expect(r.err.replace(/^[●◐○] .*\n/, '')).toBe('');
    expect(r.code).toBe(0);
    // one command: it was made on LINEA (a modular line, with the module asked for), and it is here as a clone
    const created = requests.find((q) => q.method === 'POST' && q.path === '/api/lines')!;
    expect(created.body).toMatchObject({ name: 'fresh', kind: 'modular', modules: { 'gitlab:registry/modules/draw': '*' } });
    expect(readOrigin(path.join(tmp, 'ws', 'fresh'))).toMatchObject({ kind: 'spl', lineId: 'line7' });
    expect(r.out).toMatch(/✓ fresh/);
  });

  it('line new --kind project, signed in, sends the kind and the metamodels, and refuses ones that are only here', async () => {
    const made = remote('sens', { 'README.md': '# sens\n', 'spl.json': '{"name":"sens","version":"1.0.0","kind":"project","metamodels":{},"modules":{}}' });
    server['/api/lines'] = { _id: 'line8', name: 'sens', repoId: 8, webUrl: made.webUrl };
    server['/api/lines/enrolled'] = [{ _id: 'line8', name: 'sens', version: '1.0.0' }];
    server['/api/lines/line8'] = { _id: 'line8', name: 'sens', version: '1.0.0', repoId: 8, webUrl: made.webUrl, products: [] };
    server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login' }] };

    server['/api/v4/projects'] = [];
    const local = await sh('line', 'new', 'sens', '--kind', 'project', '--metamodels', 'datamodel');
    expect(local.code).toBe(1);
    expect(local.err).toMatch(/No metamodel "datamodel" on GitLab/);
    delete server['/api/v4/projects'];
    expect(requests.some((q) => q.method === 'POST' && q.path === '/api/lines')).toBe(false);

    const r = await sh('line', 'new', 'sens', '--kind', 'project', '--metamodels', 'gitlab:registry/metamodels/datamodel,gitlab:registry/metamodels/sensor');
    expect(r.err.replace(/^[●◐○] .*\n/, '')).toBe('');
    expect(r.code).toBe(0);
    const created = requests.find((q) => q.method === 'POST' && q.path === '/api/lines')!;
    expect(created.body).toMatchObject({ name: 'sens', kind: 'project', metamodels: { 'gitlab:registry/metamodels/datamodel': '*', 'gitlab:registry/metamodels/sensor': '*' } });
    expect((created.body as { modules?: unknown }).modules).toBeUndefined();
  });

  it('line new tells LINEA the kind: a project with its metamodels, a plain line with nothing else', async () => {
    const made = remote('proj', { 'README.md': '# proj\n', 'spl.json': '{"name":"proj","version":"1.0.0","kind":"project","metamodels":{},"modules":{}}' });
    server['/api/lines'] = { _id: 'line8', name: 'proj', repoId: 8, webUrl: made.webUrl };
    server['/api/lines/enrolled'] = [{ _id: 'line8', name: 'proj', version: '1.0.0' }];
    server['/api/lines/line8'] = { _id: 'line8', name: 'proj', version: '1.0.0', repoId: 8, webUrl: made.webUrl, products: [] };
    server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login' }] };

    const r = await sh('line', 'new', 'proj', '--project', '--metamodels', 'gitlab:linea/metamodels/datamodel');
    expect(r.code).toBe(0);
    const created = requests.find((q) => q.method === 'POST' && q.path === '/api/lines')!;
    expect(created.body).toMatchObject({ name: 'proj', kind: 'project', metamodels: { 'gitlab:linea/metamodels/datamodel': '*' } });
    expect(created.body).not.toHaveProperty('modules');

    // a name is looked for on the git host only (LINEA cannot use one of this machine): one it does not have makes nothing
    requests.length = 0;
    server['/api/v4/projects'] = [];
    const refused = await sh('line', 'new', 'other', '--metamodels', 'datamodel');
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/No metamodel "datamodel" on GitLab\. See: metamodel list --remote/);
    expect(requests.some((q) => q.method === 'POST')).toBe(false);
  });

  it('line new makes the line in the group the host is set to, as the web form does (not a top-level group)', async () => {
    const made = remote('lps', { 'README.md': '# lps\n', 'spl.json': '{"name":"lps","version":"1.0.0","kind":"plain","metamodels":{},"modules":{}}' });
    server['/api/lines'] = { _id: 'line10', name: 'lps', repoId: 10, webUrl: made.webUrl };
    server['/api/lines/enrolled'] = [{ _id: 'line10', name: 'lps', version: '1.0.0' }];
    server['/api/lines/line10'] = { _id: 'line10', name: 'lps', version: '1.0.0', repoId: 10, webUrl: made.webUrl, products: [] };
    server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login', defaultNamespace: 'linea/spls' }] };
    server['/api/lines/namespaces'] = [{ id: 3479, fullPath: 'linea/spls/other' }, { id: 3209, fullPath: 'linea/spls' }, { id: 3170, fullPath: 'modularspl/splalm' }];

    const r = await sh('line', 'new', 'lps', '--plain');
    expect(r.code).toBe(0);
    const created = requests.find((q) => q.method === 'POST' && q.path === '/api/lines')!;
    expect(created.body).toMatchObject({ name: 'lps', kind: 'plain', parentNamespaceId: 3209 });

    // a group named by its path is found by it; one this person may not use is refused before anything is made
    requests.length = 0;
    await sh('line', 'new', 'lps2', '--plain', '--namespace', 'modularspl/splalm'); // (the fake host has no repository to bring after it: only what LINEA is asked matters here)
    expect(requests.find((q) => q.method === 'POST' && q.path === '/api/lines')!.body).toMatchObject({ parentNamespaceId: 3170 });
    requests.length = 0;
    const refused = await sh('line', 'new', 'lps3', '--plain', '--namespace', 'nowhere/at-all');
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/cannot make a line in "nowhere\/at-all"/);
    expect(requests.some((q) => q.method === 'POST')).toBe(false);
  });

  it('line new with --local, or with a module only this machine has, stays here, or says what to do', async () => {
    const local = await sh('line', 'new', 'mine', '--local');
    expect(local.code).toBe(0);
    expect(requests.some((q) => q.method === 'POST')).toBe(false);
    expect(local.out).toMatch(/Created/);

    server['/api/v4/projects'] = [];
    const refused = await sh('line', 'new', 'other', '--modules', 'draw');
    expect(refused.code).toBe(1);
    expect(refused.err).toMatch(/No module "draw" on GitLab/);
    expect(requests.some((q) => q.method === 'POST')).toBe(false);
  });

  it('line list puts the lines of this machine and of LINEA side by side', async () => {
    publishLine();
    server['/api/lines/enrolled'] = [
      { _id: 'line1', name: 'gis', version: '1.0.0' },
      { _id: 'line5', name: 'elsewhere', version: '2.0.0' },
    ];
    await sh('get', 'gis', '--products', 'none');
    expect((await sh('line', 'new', 'only-here', '--local')).code).toBe(0);

    const list = await sh('line', 'list');
    expect(list.out).toMatch(/gis\s+here \+ LINEA\s+v1\.0\.0/);
    expect(list.out).toMatch(/only-here\s+here only\n/);
    expect(list.out).toMatch(/elsewhere\s+LINEA only\s+v2\.0\.0\n/);
    expect(list.out).toMatch(/get <name> brings one  ·  push uploads one made here/);
    // one line each: nothing but the name, where it is and the version
    for (const row of list.out.split('\n').filter((l) => /^ {2}\S/.test(l))) expect(row.length).toBeLessThan(60);

    // --local does not ask the server
    requests.length = 0;
    const offline = await sh('line', 'list', '--local');
    expect(requests).toEqual([]);
    expect(offline.out).not.toMatch(/elsewhere/);

    expect(JSON.parse((await sh('line', 'list', '--json')).out).map((r: { name: string }) => r.name)).toEqual(['elsewhere', 'gis', 'only-here']);
  });

  it('in server mode with no sign-in, get updates a line that is here and line new makes one here, saying so', async () => {
    publishLine();
    expect((await sh('get', 'gis', '--products', 'none')).code).toBe(0);
    fs.writeFileSync(path.join(process.env['LINEA_HOME']!, '.linea', 'credentials.json'), JSON.stringify({ mode: 'server', workdir: path.join(tmp, 'ws') }));
    requests.length = 0;

    const again = await sh('get', 'gis');
    expect(again.code).toBe(0);
    expect(again.err).not.toMatch(/signed in/);
    expect(requests).toEqual([]);

    const made = await sh('line', 'new', 'solo', '--plain');
    expect(made.code).toBe(0);
    expect(made.out).toMatch(/✓ Created solo/);
    expect(made.out).toMatch(/Not signed in to \S+: it is only on this machine\. After login, push uploads it to LINEA\./);
    expect(requests).toEqual([]);
  });

  it('line list, in server mode with no sign-in, lists the lines of this machine and says login adds those of LINEA', async () => {
    expect((await sh('line', 'new', 'only-here', '--local')).code).toBe(0);
    fs.writeFileSync(path.join(process.env['LINEA_HOME']!, '.linea', 'credentials.json'), JSON.stringify({ mode: 'server', workdir: path.join(tmp, 'ws') }));
    requests.length = 0;
    const r = await sh('line', 'list');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/only-here\s+here only\n/);
    expect(r.out).toMatch(/Not signed in to .*: only the lines on this machine\. login shows the lines of LINEA too\./);
    expect(requests).toEqual([]);
  });

  it('line list says so when LINEA does not answer', async () => {
    delete server['/api/lines/enrolled'];
    const r = await sh('line', 'list');
    expect(r.out).toMatch(/LINEA did not answer/);
  });

  it('product new, signed out in a line that is on LINEA, makes it here, and push makes it on LINEA once signed in', async () => {
    publishLine();
    await sh('get', 'gis', '--products', 'none');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);
    const credentials = path.join(process.env['LINEA_HOME']!, '.linea', 'credentials.json');
    const signedIn = fs.readFileSync(credentials, 'utf8');
    fs.writeFileSync(credentials, JSON.stringify({ mode: 'server', workdir: path.join(tmp, 'ws') }));
    requests.length = 0;

    const made = await sh('product', 'new', 'web', '--features', 'Gis');
    expect(made.err).not.toMatch(/✗/);
    expect(made.code).toBe(0);
    expect(made.out).toMatch(/Not signed in to \S+: LINEA does not have it yet\. push, signed in, makes it there and uploads it/);
    expect(requests).toEqual([]);
    expect(fs.readFileSync(path.join(lineDir, '.git', 'info', 'exclude'), 'utf8')).toMatch(/^\/web\/$/m);
    expect((await sh('status')).out).toMatch(/web\s+product\s+not on LINEA yet/);
    expect((await sh('product', 'list')).out).toMatch(/web\s+v0\.0\.0\s+not on LINEA yet/);
    expect((await sh('push')).out).toMatch(/! gis: web not on LINEA yet: push, signed in, makes it there\./);
    expect(git(lineDir, 'status', '--porcelain').trim()).toBe('');

    fs.writeFileSync(credentials, signedIn);
    const product = remote('web', { '.linea/spec.json': '{"basicData":{"name":"web","version":"0.0.0"}}' });
    server['/api/products'] = { _id: 'prod9', spec: { basicData: { name: 'web' } }, repo: { id: 33, webUrl: product.webUrl } };
    const pushed = await sh('push');
    expect(pushed.out).toMatch(/✓ web: made on LINEA and uploaded/);
    expect(requests.find((q) => q.method === 'POST' && q.path === '/api/products')!.body).toMatchObject({ lineId: 'line1', spec: { basicData: { name: 'web' }, features: ['Gis'] } });
    expect(readOrigin(path.join(lineDir, 'web'))).toMatchObject({ kind: 'product', productId: 'prod9', projectId: 33, lineId: 'line1' });
    expect(git(product.bare, 'ls-tree', '-r', '--name-only', 'main')).toMatch(/^\.linea\/models\//m);
    expect((await sh('status')).out).not.toMatch(/not on LINEA yet/);
  });

  it('product new, in a line that is on LINEA, makes the product there and brings it into the folder', async () => {
    publishLine();
    await sh('get', 'gis', '--products', 'none');
    const lineDir = path.join(tmp, 'ws', 'gis');
    process.chdir(lineDir);

    const made = remote('web', { '.linea/spec.json': '{"basicData":{"name":"web","version":"0.0.0"},"features":["Gis"]}' });
    server['/api/products'] = { _id: 'prod9', spec: { basicData: { name: 'web', version: '0.0.0' }, features: ['Gis'] }, repo: { id: 33, webUrl: made.webUrl } };
    const r = await sh('product', 'new', 'web', '--features', 'Gis');
    expect(r.err.replace(/^[●◐○] .*\n/, '')).toBe('');
    expect(r.out).toMatch(/✓ Created web on LINEA, and it is here/);
    expect(requests.find((q) => q.method === 'POST' && q.path === '/api/products')!.body).toMatchObject({ lineId: 'line1', spec: { basicData: { name: 'web' }, features: ['Gis'] } });
    expect(readOrigin(path.join(lineDir, 'web'))).toMatchObject({ kind: 'product', productId: 'prod9', projectId: 33 });
    // it is a repository of its own that the line's git leaves alone, so one push sends each where it belongs
    expect(git(lineDir, 'status', '--porcelain').trim()).toBe('');
  });

  it('push of a line that is only here uploads it; with --local it says what to do', async () => {
    const made = remote('draft', { 'README.md': '# draft\n' });
    server['/api/lines'] = { _id: 'line3', name: 'draft', repoId: 3, webUrl: made.webUrl };
    server['/api/users/config'] = { primary: 'gitlab', hosts: [{ id: 'gitlab', redirectUri: 'http://localhost:9000/login' }] };
    fs.mkdirSync(path.join(tmp, 'ws'), { recursive: true });
    process.chdir(path.join(tmp, 'ws'));
    expect((await sh('line', 'new', 'draft', '--local', '--kind', 'plain')).code).toBe(0);
    process.chdir(path.join(tmp, 'ws', 'draft'));

    const refused = await sh('push', '--local');
    expect(refused.out).toMatch(/draft is only on this machine/);
    expect(requests.some((q) => q.method === 'POST')).toBe(false);

    const sent = await sh('push');
    expect(sent.out).toMatch(/✓ draft is on LINEA/);
    expect(readOrigin(path.join(tmp, 'ws', 'draft'))).toMatchObject({ lineId: 'line3' });
  });

  it('get with no name updates the lines you have (the one you are in, else those of the workspace); with none, it lists what there is', async () => {
    publishLine();
    // nothing here yet: it says what there is to get
    expect((await sh('get')).out).toMatch(/Get one with: get <name>/);

    await sh('get', 'gis', '--products', 'none');
    process.chdir(path.join(tmp, 'ws', 'gis'));
    expect((await sh('get')).out).toMatch(/gis: already up to date/);
    process.chdir(tmp);
    expect((await sh('get')).out).toMatch(/gis: already up to date/);
  });
});

describe('web and repo', () => {
  it('say where the line and its products are, from where they were cloned', async () => {
    const { spl } = publishLine();
    await sh('get', 'gis');
    process.chdir(path.join(tmp, 'ws', 'gis'));
    expect((await sh('open', '--web', '--print')).out.trim()).toBe('http://localhost:9000/lines/line1');
    expect((await sh('open', 'shop', '--web', '--print')).out.trim()).toBe('http://localhost:9000/products/prod1');
    expect((await sh('open', '--repo', '--print')).out.trim()).toBe(spl.webUrl);
    process.chdir(path.join(tmp, 'ws', 'gis', 'shop'));
    expect((await sh('open', '--web', '--print')).out.trim()).toBe('http://localhost:9000/products/prod1');
    process.chdir(tmp);
    expect((await sh('open', '--web', '--print')).err).toMatch(/only on this machine/);
  });
});

describe('git credentials', () => {
  it('the helper answers git for the host linea is set up for, and for nobody else', () => {
    const gitlab = { config: { provider: 'gitlab' as const, gitlab: { url: 'https://gitlab.example.com' } }, token: 'T' };
    const ask = (fields: string) => answer(fields, gitlab as never);
    expect(ask('protocol=https\nhost=gitlab.example.com\npath=g/p.git\n')).toBe('username=oauth2\npassword=T\n');
    expect(ask('protocol=https\nhost=evil.example.com\n')).toBe('');
    expect(ask('protocol=http\nhost=gitlab.example.com\n')).toBe('');
    expect(ask('protocol=https\n')).toBe('');

    const github = { config: { provider: 'github' as const, github: {} }, token: 'G' };
    expect(answer('protocol=https\nhost=github.com\n', github as never)).toBe('username=x-access-token\npassword=G\n');
    expect(parseRequest('a=1\nb=two=2\n')).toEqual({ a: '1', b: 'two=2' });
  });

  it('says nothing for store/erase, or when linea has no credentials', () => {
    expect(credentialHelper('store', 'host=x\n', () => { throw new Error('x'); })).toBe('');
    expect(credentialHelper('get', 'host=gitlab.example.com\n', () => { throw new Error('no token'); })).toBe('');
  });

  it('a clone is set up so plain git finds the token: the helper is configured for the host, after an empty one', () => {
    const dir = path.join(tmp, 'repo');
    fs.mkdirSync(dir);
    git(dir, 'init', '--quiet');
    configureCredentials(dir, 'https://gitlab.example.com/g/p.git');
    const helpers = git(dir, 'config', '--local', '--get-all', 'credential.https://gitlab.example.com.helper').split('\n').filter((_, i, all) => i < all.length - 1);
    expect(helpers[0]).toBe('');
    expect(helpers[1]).toBe(helperCommand());
    expect(helperCommand()).toMatch(/^!'[^']+'( '--no-env-file' '[^']+')? 'credential'$/);
    // for a file or an unknown scheme there is nothing to configure
    configureCredentials(dir, pathToFileURL(dir).href);
    expect(git(dir, 'config', '--local', '--list')).not.toMatch(/file:/);
  });

  it('what login stored is used when the environment has no token, and the environment wins when it has one', () => {
    for (const k of ['GIT_PROVIDER', 'GITLAB_HOSTNAME', 'GITLAB_TOKEN', 'GITHUB_TOKEN', 'LINEA_GIT_TOKEN']) delete process.env[k];
    const stored = { server: 'http://srv.test', source: 'server' as const, provider: 'github' as const, host: { webUrl: 'https://ghe.example.com', apiUrl: 'https://ghe.example.com/api/v3' }, username: 'ana', token: 'gho_stored' };
    const fromStore = gitSettings(process.env, stored);
    expect(fromStore.token).toBe('gho_stored');
    expect(fromStore.config.provider).toBe('github');
    expect(fromStore.config.github?.apiUrl).toBe('https://ghe.example.com/api/v3');

    expect(() => gitSettings(process.env, undefined)).toThrow(/GITLAB_HOSTNAME/);
    process.env['LINEA_GIT_TOKEN'] = 'env-token';
    process.env['GIT_PROVIDER'] = 'github';
    expect(gitSettings(process.env, stored).token).toBe('env-token');
  });

  it('login keeps the git access the server gives, and logout drops it', async () => {
    server['/api/users/git-credentials'] = { provider: 'github', host: { webUrl: 'https://ghe.test', apiUrl: 'https://ghe.test/api/v3' }, username: 'ana', token: 'gho_abc' };
    const { storeGitCredentials } = await import('../src/commands/auth.js');
    expect(await storeGitCredentials('http://srv.test')).toBe('GitHub');
    expect(loadState().git).toMatchObject({ provider: 'github', token: 'gho_abc' });

    clearAuth();
    expect(loadState().git).toBeUndefined();
    delete server['/api/users/git-credentials'];
    expect(await storeGitCredentials('http://srv.test')).toBeUndefined(); // the server has none: nothing is kept
    expect(loadState().git).toBeUndefined();
  });

  it('knows the address git clones from and a branch-name word', () => {
    expect(cloneUrlOf('https://gitlab.example.com/g/p')).toBe('https://gitlab.example.com/g/p.git');
    expect(cloneUrlOf('https://gitlab.example.com/g/p.git/')).toBe('https://gitlab.example.com/g/p.git');
    expect(slug('Add: a *New* feature!!')).toBe('add-a-new-feature');
    expect(slug('///')).toBe('changes');
  });
});
