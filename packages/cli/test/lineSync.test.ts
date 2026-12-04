import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { changeLine, unsentPackages } from '../src/commands/lineSync.js';
import type { Session } from '../src/commands/types.js';

setDefaultTimeout(60_000);

const realFetch = globalThis.fetch;
let tmp: string;
let bare: string;
let line: string;
let requests: { method: string; path: string; body: Record<string, unknown> }[];
let answer: (body: Record<string, unknown>) => Response;

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Ana', GIT_AUTHOR_EMAIL: 'ana@example.com', GIT_COMMITTER_NAME: 'Ana', GIT_COMMITTER_EMAIL: 'ana@example.com' } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

const spl = (modules: Record<string, string>) => `${JSON.stringify({ name: 'gis', version: '1.0.0', kind: 'modular', modules }, null, 2)}\n`;
const lock = (n: number) => `${JSON.stringify({ lockVersion: 1, packages: { n } })}\n`;

const commitOnHost = (files: Record<string, string>) => {
  const other = path.join(tmp, 'other');
  if (!fs.existsSync(other)) git(tmp, 'clone', '--quiet', bare, other);
  git(other, 'pull', '--quiet');
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(other, file), content);
  git(other, 'commit', '--quiet', '-am', 'Update the modules of the SPL');
  git(other, 'push', '--quiet');
};

const session = (over: Partial<Session> = {}): Session => ({ baseUrl: 'http://linea.test', authed: true, mode: 'server', ...over });

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linea-linesync-')));
  bare = path.join(tmp, 'gis.git');
  fs.mkdirSync(bare);
  git(bare, 'init', '--bare', '--quiet', '-b', 'main');
  const seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed);
  git(seed, 'init', '--quiet', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'spl.json'), spl({}));
  fs.writeFileSync(path.join(seed, 'linea.lock.json'), lock(0));
  git(seed, 'add', '-A');
  git(seed, 'commit', '--quiet', '-m', 'first');
  git(seed, 'push', '--quiet', pathToFileURL(bare).href, 'HEAD:refs/heads/main');
  line = path.join(tmp, 'ws', 'gis');
  git(tmp, 'clone', '--quiet', bare, line);
  fs.mkdirSync(path.join(line, '.linea'));
  fs.writeFileSync(path.join(line, '.linea', 'origin.json'), JSON.stringify({ provider: 'gitlab', lineId: 'L1', kind: 'spl', name: 'gis', webUrl: pathToFileURL(bare).href }));
  git(line, 'config', 'user.name', 'Ana');
  git(line, 'config', 'user.email', 'ana@example.com');
  fs.appendFileSync(path.join(line, '.git', 'info', 'exclude'), '.linea/origin.json\n');
  requests = [];
  answer = (body) => {
    commitOnHost({ 'spl.json': spl(body['modules'] as Record<string, string>), 'linea.lock.json': lock(1) });
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    requests.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body });
    return answer(body);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const addHere = (modules: Record<string, string>, n = 1) => async () => {
  fs.writeFileSync(path.join(line, 'spl.json'), spl(modules));
  fs.writeFileSync(path.join(line, 'linea.lock.json'), lock(n));
  return '✓ added.';
};

describe('a change of what a line of LINEA is made of', () => {
  it('goes to LINEA as the web sends it, and the copy here follows what LINEA committed', async () => {
    const out = await changeLine(session(), line, 'modular', addHere({ 'gitlab:g/map': '^1.0.0' }));
    expect(requests).toEqual([{ method: 'PUT', path: '/api/lines/L1/modules', body: { modules: { 'gitlab:g/map': '^1.0.0' } } }]);
    expect(out).toBe('✓ added.\n✓ Also on LINEA: gis on GitLab has the change.');
    expect(git(line, 'status', '--porcelain').trim()).toBe('');
    expect(git(line, 'log', '-1', '--format=%s').trim()).toBe('Update the modules of the SPL');
    expect(unsentPackages(line)).toBe(false);
  });

  it('changes nothing here when LINEA refuses it', async () => {
    const before = fs.readFileSync(path.join(line, 'spl.json'), 'utf8');
    answer = () => new Response(JSON.stringify({ message: 'the modules do not fit together' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    await expect(changeLine(session(), line, 'modular', addHere({ 'gitlab:g/map': '^1.0.0' }))).rejects.toThrow(/^LINEA did not take the change, so nothing changed here either: /);
    expect(fs.readFileSync(path.join(line, 'spl.json'), 'utf8')).toBe(before);
    expect(git(line, 'status', '--porcelain').trim()).toBe('');
  });

  it('refuses a package that is only in the workspace, before asking LINEA', async () => {
    const before = fs.readFileSync(path.join(line, 'spl.json'), 'utf8');
    await expect(changeLine(session(), line, 'modular', addHere({ 'file:modules/draw': '*' }))).rejects.toThrow(
      'gis is on LINEA, and LINEA can only use modules of the git host: modules/draw is only in your workspace. Publish it (module publish <name>), or change the line on this machine only: add --offline.',
    );
    expect(requests).toEqual([]);
    expect(fs.readFileSync(path.join(line, 'spl.json'), 'utf8')).toBe(before);
  });

  it('is made here only, and says so, signed out or offline', async () => {
    const out = await changeLine(session({ mode: 'offline' }), line, 'modular', addHere({ 'gitlab:g/map': '^1.0.0' }));
    expect(out).toBe('✓ added.\nOffline: changed on this machine only. push sends it to LINEA.');
    expect(requests).toEqual([]);
    expect(unsentPackages(line)).toBe(true);
  });

  it('sends what was changed here before, even when this change changes nothing', async () => {
    await addHere({ 'gitlab:g/map': '^1.0.0' })();
    const out = await changeLine(session(), line, 'modular', async () => '✓ Already on the newest versions.', { update: true });
    expect(requests[0]?.body).toEqual({ modules: { 'gitlab:g/map': '^1.0.0' }, update: true });
    expect(out).toContain('✓ Also on LINEA');
    expect(git(line, 'status', '--porcelain').trim()).toBe('');
  });

  it('is only here for a line that is not on LINEA', async () => {
    fs.rmSync(path.join(line, '.linea', 'origin.json'));
    expect(await changeLine(session(), line, 'modular', addHere({ 'gitlab:g/map': '^1.0.0' }))).toBe('✓ added.');
    expect(requests).toEqual([]);
  });
});

describe('a name LINEA already has', () => {
  it('is said with the line that has it', async () => {
    const { SplalmError, handleApiError } = await import('../src/core/client.js');
    expect(handleApiError(new SplalmError(409, { error: 'error_messages.already_existent_line', name: 'modular', webUrl: 'https://gitlab.test/modular' }))).toBe(
      'LINEA already has a line called "modular" (https://gitlab.test/modular): pick another name, or delete that one on LINEA first.',
    );
    expect(handleApiError(new SplalmError(409, { error: 'error_messages.already_existent_line' }))).toBe('LINEA already has a line with that name: pick another one.');
  });
});
