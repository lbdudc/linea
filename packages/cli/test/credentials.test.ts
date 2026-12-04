import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadState, saveState, clearAuth } from '../src/core/credentials.js';
import { persistSession } from '../src/shell.js';
import { buildSession, storedChanges } from '../src/core/session.js';
import { packageSourceOf } from '../src/core/git.js';
import { createFsPackageSource } from '@lbdudc/linea-core';

let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-test-'));
  process.env.LINEA_HOME = home;
});

afterEach(() => {
  delete process.env.LINEA_HOME;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('credential store', () => {
  it('returns {} when nothing is stored', () => {
    expect(loadState()).toEqual({});
  });

  it('round-trips and merges patches', () => {
    saveState({ baseUrl: 'http://x', token: 't1' });
    saveState({ user: { userId: '1', username: 'alice' } });
    const s = loadState();
    expect(s.baseUrl).toBe('http://x');
    expect(s.token).toBe('t1');
    expect(s.user?.username).toBe('alice');
  });

  it('clearAuth drops token+user but keeps context', () => {
    saveState({ baseUrl: 'http://x', token: 't1', workdir: '/w', editor: 'code', user: { userId: '1', username: 'a' } });
    clearAuth();
    const s = loadState();
    expect(s.token).toBeUndefined();
    expect(s.user).toBeUndefined();
    expect(s.baseUrl).toBe('http://x');
    expect(s.workdir).toBe('/w');
    expect(s.editor).toBe('code');
  });

  it('keeps the layout of the window (panels open, widths, folded groups) over a sign-out', () => {
    saveState({ token: 't1', layout: { sidebar: false, sidebarWidth: 40, code: true, codeWidth: 70, folded: ['Modules'] } });
    clearAuth();
    expect(loadState().layout).toEqual({ sidebar: false, sidebarWidth: 40, code: true, codeWidth: 70, folded: ['Modules'] });
  });
  it('never overwrites a file it cannot read: another process may be writing it, and the sign-in would be lost', () => {
    saveState({ token: 't1', git: { server: 'http://x', source: 'server', provider: 'gitlab', host: {}, username: 'a', token: 'g' } });
    const file = path.join(home, '.linea', 'credentials.json');
    const whole = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, whole.slice(0, 20));
    saveState({ layout: { sidebar: true } });
    expect(fs.readFileSync(file, 'utf8')).toBe(whole.slice(0, 20));
    expect(() => clearAuth()).toThrow(/cannot be read/);
    fs.writeFileSync(file, whole);
    saveState({ layout: { sidebar: true } });
    expect(loadState()).toMatchObject({ token: 't1', git: { token: 'g' }, layout: { sidebar: true } });
    expect(fs.readdirSync(path.join(home, '.linea'))).toEqual(['credentials.json']);
  });

  it('a command that changes nothing kept (cd) does not write the file', () => {
    saveState({ token: 't1' });
    const file = path.join(home, '.linea', 'credentials.json');
    const before = fs.statSync(file).mtimeMs;
    fs.utimesSync(file, new Date(0), new Date(0));
    persistSession({ cwd: '/somewhere' });
    expect(fs.statSync(file).mtimeMs).toBe(0);
    expect(before).toBeGreaterThan(0);
  });

  it('says a module of the host needs the access, not that it is not a folder', async () => {
    const source = packageSourceOf(createFsPackageSource({ root: home }), home, {}, undefined);
    await expect(source.listVersions({ location: 'gitlab:linea/modules/main-component' })).rejects.toThrow(/gitlab:linea\/modules\/main-component is on the git host, linea has no access to it, and your workspace has no copy of it .*Not signed in to the git host: login/);
  });

  it('the window takes a login or a logout made in a shell meanwhile', () => {
    saveState({ mode: 'server', baseUrl: 'http://x' });
    let { session } = buildSession({ cwd: home });
    expect(session.authed).toBe(false);
    expect(storedChanges(session)).toBeUndefined();

    saveState({ token: 't1', user: { userId: '1', username: 'ana' } });
    session = { ...session, ...storedChanges(session) };
    expect(session).toMatchObject({ authed: true, user: { username: 'ana' }, mode: 'server' });
    expect(storedChanges(session)).toBeUndefined();

    clearAuth();
    session = { ...session, ...storedChanges(session) };
    expect(session.authed).toBe(false);
    expect(session.user).toBeUndefined();
  });

});
