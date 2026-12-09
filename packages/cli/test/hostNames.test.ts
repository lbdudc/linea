import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PackageKind, PackageSummary } from '@lbdudc/linea-git';
import { resolvePackage, setHostPackages } from '../src/commands/modules.js';
import type { Session } from '../src/commands/types.js';
import { createLocalPackage } from '../src/core/workspace.js';
import { getCommand } from '../src/commands/registry.js';
import { makeCtx } from './helpers.js';

// `add gismodel`: a name is looked for on the git host first (only those can go to LINEA), then in the workspace; a location is
// taken as it is. The host is GitLab or GitHub, whichever the CLI is set up for.

const ENV = ['LINEA_HOME', 'GIT_PROVIDER', 'GITLAB_HOSTNAME', 'GITLAB_TOKEN', 'GITHUB_TOKEN', 'LINEA_GIT_TOKEN'];
let saved: Record<string, string | undefined>;
let workdir: string;
let asked: PackageKind[];

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  process.env['LINEA_HOME'] = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-cli-names-home-'));
  Object.assign(process.env, { GIT_PROVIDER: 'gitlab', GITLAB_HOSTNAME: 'http://gitlab.test', GITLAB_TOKEN: 'glpat-test' });
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-cli-names-'));
  asked = [];
});
afterEach(() => {
  setHostPackages();
  fs.rmSync(workdir, { recursive: true, force: true });
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const session = (): Session => ({ baseUrl: 'http://unused.invalid', authed: false, workdir, cwd: workdir });
const pkg = (kind: PackageKind, location: string, latest: string | null = '1.0.0'): PackageSummary =>
  ({ id: 1, host: location.split(':')[0], kind, location, name: location.split('/').pop()!, path: location.split(':')[1], description: '', webUrl: '', versions: latest ? [latest] : [], latest }) as PackageSummary;
const host = (...found: PackageSummary[]) =>
  setHostPackages(async (kind) => {
    asked.push(kind);
    return found.filter((p) => p.kind === kind);
  });

describe('a package given by name', () => {
  it('is the one of the git host, even when the workspace has a copy, pinned to its latest major', async () => {
    host(pkg('metamodel', 'gitlab:linea/metamodels/gismodel', '2.0.0'), pkg('module', 'gitlab:linea/modules/gismodel'));
    createLocalPackage({ workdir, kind: 'metamodel', name: 'gismodel' });
    const found = await resolvePackage(session(), 'metamodel', 'gismodel');
    expect(found).toMatchObject({ location: 'gitlab:linea/metamodels/gismodel', range: '^2.0.0', label: 'gismodel' });
    expect(found.note).toContain('from GitLab: gitlab:linea/metamodels/gismodel v2.0.0');
    // a range given wins
    expect((await resolvePackage(session(), 'metamodel', 'gismodel', { range: '~2.0.0' })).range).toBe('~2.0.0');
  });

  it('is the copy of the workspace when the host does not have it, or when --workspace asks for it, and says LINEA cannot use it', async () => {
    host(pkg('metamodel', 'gitlab:linea/metamodels/gismodel'));
    createLocalPackage({ workdir, kind: 'metamodel', name: 'mine' });
    createLocalPackage({ workdir, kind: 'metamodel', name: 'gismodel' });
    const mine = await resolvePackage(session(), 'metamodel', 'mine');
    expect(mine).toMatchObject({ location: 'file:metamodels/mine', range: '^0.1.0' });
    expect(mine.note).toContain('not on GitLab');
    expect(mine.note).toContain('publish it before push');
    const asked = await resolvePackage(session(), 'metamodel', 'gismodel', { workspace: true });
    expect(asked.location).toBe('file:metamodels/gismodel');
  });

  it('is refused when the host has more than one, or none with a version, or neither has it', async () => {
    host(pkg('module', 'gitlab:linea/modules/map'), pkg('module', 'gitlab:other/modules/map'), pkg('module', 'gitlab:linea/modules/draft', null));
    await expect(resolvePackage(session(), 'module', 'map')).rejects.toThrow(/more than one module called "map" on GitLab: gitlab:linea\/modules\/map, gitlab:other\/modules\/map/);
    await expect(resolvePackage(session(), 'module', 'draft')).rejects.toThrow(/is on GitLab \(gitlab:linea\/modules\/draft\) but has no version published/);
    await expect(resolvePackage(session(), 'module', 'ghost')).rejects.toThrow(/No module "ghost" on GitLab nor in your workspace\. See: module list --remote/);
  });

  it('for a line made on LINEA, is looked for on the host only', async () => {
    host();
    createLocalPackage({ workdir, kind: 'module', name: 'mine' });
    await expect(resolvePackage(session(), 'module', 'mine', { hostOnly: true })).rejects.toThrow(/No module "mine" on GitLab\. See/);
  });

  it('falls back on the workspace, saying so, when the host cannot be asked', async () => {
    setHostPackages(async () => {
      throw new Error('fetch failed');
    });
    createLocalPackage({ workdir, kind: 'module', name: 'mine' });
    expect((await resolvePackage(session(), 'module', 'mine')).note).toContain('GitLab could not be asked (fetch failed)');
    await expect(resolvePackage(session(), 'module', 'other')).rejects.toThrow(/Could not ask GitLab for the module "other": fetch failed/);
  });

  it('is looked for on GitHub when that is the host', async () => {
    Object.assign(process.env, { GIT_PROVIDER: 'github', GITHUB_TOKEN: 'ghp-test' });
    host(pkg('metamodel', 'github:acme/gismodel', '1.2.0'));
    const found = await resolvePackage(session(), 'metamodel', 'gismodel');
    expect(found).toMatchObject({ location: 'github:acme/gismodel', range: '^1.2.0' });
    expect(found.note).toContain('from GitHub');
  });

  it('with no git host set up, is the one of the workspace', async () => {
    for (const k of ['GIT_PROVIDER', 'GITLAB_HOSTNAME', 'GITLAB_TOKEN']) delete process.env[k];
    host();
    createLocalPackage({ workdir, kind: 'module', name: 'mine' });
    expect((await resolvePackage(session(), 'module', 'mine')).location).toBe('file:modules/mine');
    await expect(resolvePackage(session(), 'module', 'ghost')).rejects.toThrow(/No module "ghost" in your workspace, and no git host to look for it on/);
    expect(asked).toEqual([]);
  });
});

describe('get with the name of a module or a metamodel', () => {
  it('finds it on the host, even with no version published yet (it is cloned to work on it); one of the workspace is not cloned again', async () => {
    host(pkg('module', 'gitlab:linea/modules/draft', null));
    expect((await resolvePackage(session(), 'module', 'draft', { hostOnly: true, unpublished: true })).location).toBe('gitlab:linea/modules/draft');
    // to use it in a line it still needs a version
    await expect(resolvePackage(session(), 'module', 'draft')).rejects.toThrow(/no version published to use yet/);

    createLocalPackage({ workdir, kind: 'module', name: 'mine' });
    const said = String(await getCommand('get')!.run(makeCtx(session(), ['mine'])));
    expect(said).toMatch(/· mine is already in your workspace .*: it was made here, so there is nothing to update it from/);
    // (the host was asked once, for draft: its answer is kept a while, and cloning mine did not ask it)
    expect(asked).toEqual(['module']);
  });

  it('says what is wrong with a name the host does not have, without cloning anything', async () => {
    host();
    await expect(getCommand('get')!.run(makeCtx(session(), ['ghost', '--metamodel']))).rejects.toThrow(/No metamodel "ghost" on GitLab\. See: metamodel list --remote/);
    await expect(getCommand('get')!.run(makeCtx(session(), ['ghost']))).rejects.toThrow(/"ghost" is not a module or a metamodel of your workspace or of the git host\. As a line: get <line> needs the LINEA server/);
  });

  it('asks which when a module and a metamodel have the same name, and --module or --metamodel says it', async () => {
    host();
    createLocalPackage({ workdir, kind: 'module', name: 'shared' });
    createLocalPackage({ workdir, kind: 'metamodel', name: 'shared' });
    await expect(getCommand('get')!.run(makeCtx(session(), ['shared']))).rejects.toThrow(/"shared" is the name of a module and of a metamodel: say which with get shared --module or get shared --metamodel/);
    expect(String(await getCommand('get')!.run(makeCtx(session(), ['shared', '--metamodel'])))).toMatch(/· shared is already in your workspace .*metamodels.*: it was made here/);
    expect(String(await getCommand('get')!.run(makeCtx(session(), ['shared', '--module', '--metamodel'])))).toBe('✗ One of --line, --module or --metamodel, not more.');
    expect(asked).toEqual([]);
  });
});

describe('a package given by location', () => {
  it('is taken as it is, without asking the host', async () => {
    host();
    expect(await resolvePackage(session(), 'module', 'github:acme/x')).toEqual({ location: 'github:acme/x', range: '*', label: 'github:acme/x' });
    expect((await resolvePackage(session(), 'module', 'gitlab:g/x', { range: '^1.0.0' })).range).toBe('^1.0.0');
    expect(asked).toEqual([]);
  });
});
