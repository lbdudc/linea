import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PackageSource } from '@lbdudc/linea-core';
import { featureMetamodelFor } from '../src/commands/modules.js';
import type { Session } from '../src/commands/types.js';
import type { StoredGit } from '../src/core/credentials.js';
import { renewing, type GitSettings } from '../src/core/git.js';
import { run, withFeatureMetamodel } from './helpers.js';

// A workspace that nobody prepared: the feature metamodel comes from the git host, and a product that cannot be made leaves nothing behind.

let workdir: string;
let home: string | undefined;
beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-cli-nosetup-'));
  home = process.env['LINEA_HOME'];
  // nothing stored: no git host to read from in these tests
  process.env['LINEA_HOME'] = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-cli-nosetup-home-'));
});
afterEach(() => {
  fs.rmSync(workdir, { recursive: true, force: true });
  if (home === undefined) delete process.env['LINEA_HOME'];
  else process.env['LINEA_HOME'] = home;
});

// signed out, in a workspace with no metamodels/ (makeSession would copy the feature metamodel in)
const bare = (): Session => ({ baseUrl: 'http://unused.invalid', authed: false, workdir, cwd: workdir });
const manifest = (name: string) => JSON.parse(fs.readFileSync(path.join(workdir, name, 'spl.json'), 'utf8'));

describe('where a new line here takes the feature metamodel from', () => {
  it('the workspace when it has it, otherwise the git host (or LINEA_FEATURE_METAMODEL)', () => {
    expect(featureMetamodelFor(workdir, {})).toBe('gitlab:linea/metamodels/featuremodel');
    expect(featureMetamodelFor(workdir, { LINEA_FEATURE_METAMODEL: 'gitlab:acme/fm' })).toBe('gitlab:acme/fm');
    expect(featureMetamodelFor(workdir, { GIT_PROVIDER: 'github', LINEA_FEATURE_METAMODEL: 'gitlab:acme/fm,github:acme/fm' })).toBe('github:acme/fm');
    withFeatureMetamodel(workdir);
    expect(featureMetamodelFor(workdir, {})).toBe('file:metamodels/featuremodel');
    // a copy of the host's (metamodel get) is named as the modules of the host name it: one metamodel, not two
    fs.mkdirSync(path.join(workdir, 'metamodels', 'featuremodel', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(workdir, 'metamodels', 'featuremodel', '.linea', 'origin.json'), JSON.stringify({ kind: 'metamodel', name: 'featuremodel', provider: 'gitlab', webUrl: 'https://gitlab.test/linea/metamodels/featuremodel' }));
    expect(featureMetamodelFor(workdir, {})).toBe('gitlab:linea/metamodels/featuremodel');
  });

  it('line new of every kind writes it into spl.json, with nothing set up first', async () => {
    await run({ ...bare() }, 'line new', 'a', '--plain', '--local');
    await run({ ...bare() }, 'line new', 'b', '--project', '--local');
    await run({ ...bare() }, 'line new', 'c', '--local');
    for (const name of ['a', 'b', 'c']) {
      expect(Object.keys(manifest(name).metamodels)).toEqual(['gitlab:linea/metamodels/featuremodel']);
    }
  });
});

describe('product new', () => {
  it('leaves nothing behind when the product cannot be made, so it can be tried again', async () => {
    const s = bare();
    await run(s, 'line new', 'milps', '--plain', '--local');
    // no git host here: the feature metamodel of the line cannot be read, and the product cannot get its starting models
    await expect(run(s, 'product new', 'tienda')).rejects.toThrow();
    const lineDir = path.join(workdir, 'milps');
    expect(fs.existsSync(path.join(lineDir, 'tienda'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(lineDir, 'products.json'), 'utf8')).productos ?? []).toEqual([]);

    // with the feature metamodel at hand, the same command works at once (no "already exists")
    withFeatureMetamodel(workdir);
    const spl = manifest('milps');
    fs.writeFileSync(path.join(lineDir, 'spl.json'), JSON.stringify({ ...spl, metamodels: { 'file:metamodels/featuremodel': '^1.0.0' } }));
    expect(await run(s, 'product new', 'tienda')).toContain('✓ Created tienda');
  });
});

describe('a package source on the token LINEA gave', () => {
  const stored: StoredGit = { server: 'http://linea.test', source: 'server', provider: 'gitlab', host: {}, username: 'u', token: 'old' };
  const settings = (source: GitSettings['source']): GitSettings => ({ config: { provider: 'gitlab' } as GitSettings['config'], token: 'old', source });
  const fake = (calls: string[]) => (token: string): PackageSource => ({
    listVersions: async () => {
      calls.push(token);
      if (token === 'old') throw new Error('{"error":"invalid_token","error_description":"Token was revoked."}');
      return ['1.0.0'];
    },
    open: async () => ({}) as never,
  });

  it('asks the server for the current token once when the host says it was revoked, and goes on', async () => {
    const calls: string[] = [];
    const source = renewing(fake(calls), settings('server'), stored, async () => 'new');
    expect(await source.listVersions({ location: 'gitlab:x/y' })).toEqual(['1.0.0']);
    expect(calls).toEqual(['old', 'new']);
  });

  it('renews too when the token is refused while reading the files of a package opened before', async () => {
    let revoked = false;
    const opened: string[] = [];
    const make = (token: string): PackageSource => ({
      listVersions: async () => ['1.0.0'],
      open: async () => {
        opened.push(token);
        return {
          read: async () => {
            if (token === 'old' && revoked) throw new Error('401 Unauthorized');
            return new TextEncoder().encode(`read with ${token}`);
          },
          list: async () => ['a.txt'],
        };
      },
    });
    let asked = 0;
    const source = renewing(make, settings('server'), stored, async () => { asked++; return 'new'; });
    const files = await source.open({ location: 'gitlab:x/y', version: '1.0.0' });
    revoked = true; // the server renewed its token after the package was opened
    expect(new TextDecoder().decode((await files.read({ path: 'a.txt' }))!)).toBe('read with new');
    expect(new TextDecoder().decode((await files.read({ path: 'a.txt' }))!)).toBe('read with new');
    expect(opened).toEqual(['old', 'new']);
    expect(asked).toBe(1);
  });

  it('does not replace a token the user gave, nor ask twice', async () => {
    const mine = renewing(fake([]), settings('token'), { ...stored, source: 'token' }, async () => 'new');
    await expect(mine.listVersions({ location: 'gitlab:x/y' })).rejects.toThrow(/invalid_token/);
    let asked = 0;
    const none = renewing(fake([]), settings('server'), stored, async () => { asked++; return undefined; });
    await expect(none.listVersions({ location: 'gitlab:x/y' })).rejects.toThrow(/invalid_token/);
    await expect(none.listVersions({ location: 'gitlab:x/y' })).rejects.toThrow(/invalid_token.*\), and LINEA did not renew it: login again/);
    expect(asked).toBe(1);
    const down = renewing(fake([]), settings('server'), stored, async () => { throw new Error('Unable to connect'); });
    await expect(down.listVersions({ location: 'gitlab:x/y' })).rejects.toThrow(/LINEA's server could not be reached to renew it: is it running\?/);
  });
});
