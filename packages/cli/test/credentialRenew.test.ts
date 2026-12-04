import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renewFromServer } from '../src/core/credentialHelper.js';
import { loadState, saveState, type StoredState } from '../src/core/credentials.js';

const ENV = ['LINEA_HOME', 'LINEA_BASE_URL', 'LINEA_TOKEN', 'LINEA_MODE'];
const saved: Record<string, string | undefined> = {};
let tmp: string;

const SERVER = 'http://linea.test';
const stored = (over: Partial<StoredState> = {}): StoredState =>
  saveState({
    mode: 'server',
    baseUrl: SERVER,
    token: 'jwt-old',
    git: { server: SERVER, source: 'server', provider: 'gitlab', host: { url: 'https://gitlab.test' }, username: 'ana', token: 'git-old' },
    ...over,
  });

type Call = { url: string; method: string; auth: string | null };
function fakeFetch(answers: Record<string, (auth: string | null) => Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get('Authorization');
    calls.push({ url, method: init?.method ?? 'GET', auth });
    const route = Object.keys(answers).find((k) => url.endsWith(k));
    if (!route) throw new Error(`unexpected ${url}`);
    return answers[route]!(auth);
  }) as typeof fetch;
  return { fetch: fn, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const creds = (token: string) => ({ provider: 'gitlab', host: { url: 'https://gitlab.test' }, username: 'ana', token });

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-renew-'));
  process.env['LINEA_HOME'] = tmp;
  for (const k of ['LINEA_BASE_URL', 'LINEA_TOKEN', 'LINEA_MODE']) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('the credential helper takes the git token the server has now', () => {
  it('keeps the one the server gives over the stored one, which the host may have revoked', async () => {
    stored();
    const { fetch, calls } = fakeFetch({ '/api/users/git-credentials': () => json(creds('git-new')) });
    await renewFromServer({}, fetch);
    expect(loadState().git).toMatchObject({ token: 'git-new', server: SERVER, source: 'server' });
    expect(calls).toEqual([{ url: `${SERVER}/api/users/git-credentials`, method: 'GET', auth: 'Bearer jwt-old' }]);
  });

  it('renews an expired sign-in first, and keeps it', async () => {
    stored();
    const { fetch } = fakeFetch({
      '/api/users/git-credentials': (auth) => (auth === 'Bearer jwt-new' ? json(creds('git-new')) : json({ message: 'expired' }, 401)),
      '/api/users/loginFromServiceToken': () => json({ token: 'jwt-new' }),
    });
    await renewFromServer({}, fetch);
    expect(loadState()).toMatchObject({ token: 'jwt-new', git: { token: 'git-new' } });
  });

  it('answers with the stored one when the server cannot be reached or says no', async () => {
    stored();
    await renewFromServer({}, (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch);
    expect(loadState().git?.token).toBe('git-old');
    const { fetch } = fakeFetch({ '/api/users/git-credentials': () => json({}, 500) });
    await renewFromServer({}, fetch);
    expect(loadState().git?.token).toBe('git-old');
  });

  it('leaves alone a token the user gave, one in the environment, and the offline mode', async () => {
    const { fetch, calls } = fakeFetch({ '/api/users/git-credentials': () => json(creds('git-new')) });
    stored({ git: { server: SERVER, source: 'token', provider: 'gitlab', host: {}, username: 'ana', token: 'mine' } });
    await renewFromServer({}, fetch);
    stored();
    await renewFromServer({ GITLAB_TOKEN: 'env' }, fetch);
    stored({ mode: 'offline' });
    await renewFromServer({}, fetch);
    expect(calls).toEqual([]);
    expect(loadState().git?.token).toBe('git-old');
  });
});
