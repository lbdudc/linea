import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureClient } from '../src/core/client.js';
import * as remote from '../src/core/remote.js';
import { forgetRemoteSplNames, refreshRemoteSplNames } from '../src/core/remote.js';
import { buildSuggestions } from '../src/ui/Prompt.js';

const realFetch = globalThis.fetch;
let tmp: string;

beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-completion-'));
  configureClient({ baseUrl: 'http://linea.test', token: 'jwt' });
  globalThis.fetch = (async () =>
    new Response(JSON.stringify([
      { _id: '1', name: 'gis', version: '1.0.0', webUrl: 'https://gitlab.test/linea/spls/gis/gis' },
      { _id: '2', name: 'shop', version: '1.0.0', webUrl: 'https://gitlab.test/linea/spls/shop/shop' },
    ]), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
  forgetRemoteSplNames();
  await refreshRemoteSplNames();
});
afterEach(() => {
  globalThis.fetch = realFetch;
  forgetRemoteSplNames();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const offered = (value: string) => buildSuggestions(value, [], { cwd: tmp, workdir: tmp, remote: ['gis', 'shop'] }).list.map((s) => s.label);

describe('completing get', () => {
  it('offers the lines by name, and by where their repository is once a location or an address is typed', () => {
    expect(offered('get ')).toEqual(expect.arrayContaining(['gis', 'shop']));
    expect(offered('get gitlab:')).toEqual(['gitlab:linea/spls/gis/gis', 'gitlab:linea/spls/shop/shop']);
    expect(offered('get gitlab:linea/spls/sh')).toEqual(['gitlab:linea/spls/shop/shop']);
    expect(offered('get https://')).toEqual(['https://gitlab.test/linea/spls/gis/gis', 'https://gitlab.test/linea/spls/shop/shop']);
  });
});

describe('completing remove and update', () => {
  it('offers what the line uses by its name, not by where it is', () => {
    const line = path.join(tmp, 'lines', 'gis');
    fs.mkdirSync(line, { recursive: true });
    fs.writeFileSync(path.join(line, 'spl.json'), JSON.stringify({ name: 'gis', modules: { 'gitlab:linea/modules/map-viewer': '^1.0.0', 'file:../../modules/users': '*' } }));
    const at = (value: string) => buildSuggestions(value, [], { cwd: line, workdir: tmp, remote: [] }).list.map((s) => s.label);
    expect(at('remove ')).toEqual(['map-viewer', 'users']);
    expect(at('update ma')).toEqual(['map-viewer']);
  });
});

describe('completing get with a module or a metamodel', () => {
  it('offers the names of the host after the lines, so the name typed is what runs, not its location', () => {
    const catalog = spyOn(remote, 'remoteCatalog').mockReturnValue({
      modules: [{ name: 'main-component', location: 'gitlab:linea/modules/main-component' }, { name: 'map-viewer-component', location: 'gitlab:linea/modules/map-viewer-component' }],
      metamodels: [{ name: 'datamodel', location: 'gitlab:linea/metamodels/datamodel' }],
    });
    try {
      const typed = buildSuggestions('get main-component', [], { cwd: tmp, workdir: tmp, remote: [] });
      expect(typed.list[0]).toMatchObject({ label: 'main-component', token: 'main-component' });
      expect(typed.token).toBe('main-component');
      expect(offered('get ma')).toEqual(['main-component', 'map-viewer-component']);
      expect(offered('get data')).toEqual(['datamodel']);
      expect(offered('get ')).toEqual(['gis', 'shop', 'main-component', 'map-viewer-component', 'datamodel']);
      catalog.mockReturnValue({ modules: [{ name: 'map-viewer', location: 'gitlab:linea/modules/map-viewer' }, { name: 'map', location: 'gitlab:linea/modules/map' }], metamodels: [] });
      expect(offered('get map')[0]).toBe('map');
    } finally {
      catalog.mockRestore();
    }
  });
});

describe('completing flags', () => {
  it('offers the flags every command takes after its own, and --offline only where it changes something', () => {
    expect(offered('ln new gis --of')).toEqual(['--offline']);
    const all = offered('ln new gis --');
    expect(all.slice(0, 2)).toEqual(['--kind', '--project']);
    expect(all.slice(-3)).toEqual(['--json', '--offline', '--help']);
    expect(offered('ln new gis --offline --')).not.toContain('--offline');
    expect(offered('doctor --')).toEqual(expect.arrayContaining(['--json', '--offline', '--help']));
    expect(offered('admin namespaces --')).toEqual(['--json', '--help']);
  });
});
