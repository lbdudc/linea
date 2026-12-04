import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createFsPackageSource } from '@lbdudc/linea-core';
import { localCopyOf, packageSourceOf, withLocalCopies } from '../src/core/git.js';
import { makeSession, run, useTmpDirs } from './helpers.js';

const tmpDir = useTmpDirs('linea-cli-copies', { seed: true });
const ENV = ['GIT_PROVIDER', 'GITLAB_HOSTNAME', 'GITLAB_TOKEN', 'GITHUB_TOKEN', 'LINEA_GIT_TOKEN'];
const saved: Record<string, string | undefined> = {};
const cwd0 = process.cwd();
beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k];
  else process.env[k] = saved[k];
  process.chdir(cwd0);
});

/** A workspace with `modules/draw`, a copy of gitlab:reg/modules/draw that `module get` would have made (its v0.1.0 published, unless not). */
async function workspace(origin = 'https://gitlab.test/reg/modules/draw', { published = true } = {}) {
  const workdir = tmpDir();
  const session = makeSession(workdir, { mode: 'offline' });
  expect(await run(session, 'module new', 'draw')).toMatch(/✓/);
  const dir = path.join(workdir, 'modules', 'draw');
  fs.writeFileSync(path.join(dir, '.linea', 'origin.json'), JSON.stringify({ kind: 'module', name: 'draw', provider: 'gitlab', webUrl: origin }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'first');
  if (published) git('tag', 'v0.1.0');
  return { workdir, session, dir, git };
}

describe('a package of the host, with no access to the host', () => {
  it('is read from its copy in the workspace', async () => {
    const { workdir } = await workspace();
    expect(await localCopyOf(workdir, 'gitlab:reg/modules/draw')).toEqual({ location: 'file:modules/draw', dir: path.join(workdir, 'modules', 'draw'), version: '0.1.0', published: ['0.1.0'] });
    const source = packageSourceOf(createFsPackageSource({ root: workdir }), workdir, {}, undefined);
    const versions = await source.listVersions({ location: 'gitlab:reg/modules/draw' });
    expect(versions).toEqual(['0.1.0']);
    const files = await source.open({ location: 'gitlab:reg/modules/draw', version: '0.1.0' });
    expect(await files.read({ path: '.linea/module.json' })).toBeDefined();
  });

  it('is not taken from a folder of the same name that is a copy of another repository', async () => {
    const { workdir } = await workspace('https://gitlab.test/someone-else/draw');
    const source = packageSourceOf(createFsPackageSource({ root: workdir }), workdir, {}, undefined);
    await expect(source.listVersions({ location: 'gitlab:reg/modules/draw' })).rejects.toThrow(
      /gitlab:reg\/modules\/draw is on the git host, linea has no access to it, and your workspace has no copy of it \(signed in, module get gitlab:reg\/modules\/draw brings one\)\. Not signed in to the git host: login/,
    );
  });

  it('is used when the host fails too (a revoked token, no network)', async () => {
    const { workdir } = await workspace();
    const env = { GIT_PROVIDER: 'gitlab', GITLAB_HOSTNAME: 'http://127.0.0.1:9', GITLAB_TOKEN: 'glpat-x' };
    const source = packageSourceOf(createFsPackageSource({ root: workdir }), workdir, env, undefined);
    expect(await source.listVersions({ location: 'gitlab:reg/modules/draw' })).toEqual(['0.1.0']);
  });

  it('is read from when the host opens a package and then refuses its files (a token that expired, LINEA not there to renew it)', async () => {
    const { workdir } = await workspace();
    const refused = () => Promise.reject(new Error('unauthorized'));
    const host = { listVersions: async () => ['0.1.0'], open: async () => ({ read: refused, list: refused }), revision: refused };
    const source = withLocalCopies(workdir, host);
    const files = await source.open({ location: 'gitlab:reg/modules/draw', version: '0.1.0' });
    expect(await files.read({ path: '.linea/module.json' })).toBeDefined();
    expect(await files.list({ dir: '.linea' })).toContain('.linea/module.json');
    expect(await source.revision!({ location: 'gitlab:reg/modules/draw', version: '0.1.0' })).toMatch(/^[0-9a-f]{40}$/);
    const elsewhere = await withLocalCopies(workdir, host).open({ location: 'gitlab:reg/modules/other', version: '0.1.0' });
    await expect(elsewhere.read({ path: 'x' })).rejects.toThrow('unauthorized');
  });

  it('lets a line add it by name, as the location of the host, and check without signing in', async () => {
    const { workdir, session } = await workspace();
    expect(await run(session, 'line new', 'gis', '--local')).toMatch(/✓ Created gis/);
    const lineDir = path.join(workdir, 'gis');
    session.cwd = lineDir;
    process.chdir(lineDir);
    try {
      const added = await run(session, 'line add', 'draw');
      expect(added).toMatch(/gitlab:reg\/modules\/draw v0\.1\.0, read from its copy in your workspace/);
      expect(added).not.toMatch(/✗|no access|LINEA cannot use it/);
      expect(JSON.parse(fs.readFileSync(path.join(lineDir, 'spl.json'), 'utf8')).modules).toEqual({ 'gitlab:reg/modules/draw': '^0.1.0' });
      expect(await run(session, 'check')).toMatch(/✓/);
    } finally {
      process.chdir(cwd0);
    }
  });

  it('gives the versions the host published, as their tags have them, when the copy has moved on past them', async () => {
    const { workdir, dir, git } = await workspace();
    const manifest = path.join(dir, '.linea', 'module.json');
    const tagged = fs.readFileSync(manifest, 'utf8');
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(tagged), version: '0.2.0' }));
    git('commit', '-qam', 'not published');
    const source = packageSourceOf(createFsPackageSource({ root: workdir }), workdir, {}, undefined);
    expect(await source.listVersions({ location: 'gitlab:reg/modules/draw' })).toEqual(['0.1.0']);
    const files = await source.open({ location: 'gitlab:reg/modules/draw', version: '0.1.0' });
    expect(new TextDecoder().decode(await files.read({ path: '.linea/module.json' }))).toBe(tagged);
    expect(await files.list({ dir: '.linea' })).toContain('.linea/module.json');
    expect(await source.revision!({ location: 'gitlab:reg/modules/draw', version: '0.1.0' })).toMatch(/^[0-9a-f]{40}$/);
    await expect(source.open({ location: 'gitlab:reg/modules/draw', version: '0.2.0' })).rejects.toThrow(/has no v0\.2\.0: it is not published/);
  });

  it('is not taken from a copy that has none of the published versions', async () => {
    const { workdir, session } = await workspace(undefined, { published: false });
    const source = packageSourceOf(createFsPackageSource({ root: workdir }), workdir, {}, undefined);
    await expect(source.listVersions({ location: 'gitlab:reg/modules/draw' })).rejects.toThrow(/your copy of it \(modules\/draw\) has none of its published versions \(no tag vX\.Y\.Z\): sign in/);
    expect(await run(session, 'line new', 'gis', '--local')).toMatch(/✓ Created gis/);
    const lineDir = path.join(workdir, 'gis');
    session.cwd = lineDir;
    process.chdir(lineDir);
    try {
      expect(await run(session, 'line add', 'draw')).toMatch(/file:modules\/draw\. LINEA cannot use it: publish it before push/);
    } finally {
      process.chdir(cwd0);
    }
  });
});
