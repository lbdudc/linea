import { test, expect, beforeAll, afterEach, afterAll, describe } from 'vitest';
import express from 'express';
import request from 'supertest';
import User from '../model/entities/user.js';
import { setup, clear, teardown } from './setup.js';
import { generateToken } from '../rest/common/auth.js';
import { onError } from '../rest/common/onError.js';
import { configureGitHosts } from '../model/git/index.js';
import userRouter from '../rest/routers/userRouter.js';
import { sanitizeViewPrefs } from '../model/viewPrefs.js';

beforeAll(async () => { await setup(); await configureGitHosts({ file: { local: {} } }); });
afterEach(clear);
afterAll(async () => { await configureGitHosts({}); await teardown(); });

const app = express();
app.use(express.json());
app.use('/api/users', userRouter);
app.use(onError);

const signedIn = async (username) => {
  const user = await new User({ username, gitHost: 'local' }).save();
  const token = generateToken({ userId: user._id });
  await User.updateOne({ _id: user._id }, { $push: { activeSessions: { token, expiresAt: new Date(Date.now() + 3600_000) } } });
  return `Bearer ${token}`;
};

const prefs = {
  views: { featuremodel: { order: ['viz:uvl', 'viz:feature-diagram', 'form'], hidden: ['ast', 'json'], default: 'viz:uvl', labels: { 'viz:uvl': 'UVL text' } } },
  studio: { tabs: ['grammar', 'tests', 'preview'], default: 'tests', labels: { tests: 'Cases' } }
};

describe('the view preferences of a person', () => {
  test('are empty at first, and are kept as they were sent', async () => {
    const auth = await signedIn('ana');
    expect((await request(app).get('/api/users/me/view-prefs').set('Authorization', auth)).body).toEqual({});
    const put = await request(app).put('/api/users/me/view-prefs').set('Authorization', auth).send(prefs);
    expect(put.status).toBe(200);
    expect((await request(app).get('/api/users/me/view-prefs').set('Authorization', auth)).body).toEqual(prefs);
  });

  test('belong to the person who made them', async () => {
    const ana = await signedIn('ana');
    const luis = await signedIn('luis');
    await request(app).put('/api/users/me/view-prefs').set('Authorization', ana).send(prefs);
    expect((await request(app).get('/api/users/me/view-prefs').set('Authorization', luis)).body).toEqual({});
  });

  test('need a session', async () => {
    expect((await request(app).get('/api/users/me/view-prefs')).status).toBe(401);
    expect((await request(app).put('/api/users/me/view-prefs').send(prefs)).status).toBe(401);
  });

  test('are replaced as a whole, and can be cleared', async () => {
    const auth = await signedIn('ana');
    await request(app).put('/api/users/me/view-prefs').set('Authorization', auth).send(prefs);
    await request(app).put('/api/users/me/view-prefs').set('Authorization', auth).send({ studio: { default: 'grammar' } });
    expect((await request(app).get('/api/users/me/view-prefs').set('Authorization', auth)).body).toEqual({ studio: { default: 'grammar' } });
    await request(app).put('/api/users/me/view-prefs').set('Authorization', auth).send({});
    expect((await request(app).get('/api/users/me/view-prefs').set('Authorization', auth)).body).toEqual({});
  });

  test('refuse what is not a view choice, and keep what was there', async () => {
    const auth = await signedIn('ana');
    await request(app).put('/api/users/me/view-prefs').set('Authorization', auth).send(prefs);
    for (const bad of [[], { views: [] }, { views: { 'bad grammar!': {} } }, { views: { f: { order: 'text' } } }, { views: { f: { default: 'a b' } } }, { studio: { tabs: ['nope'] } }]) {
      expect((await request(app).put('/api/users/me/view-prefs').set('Authorization', auth).send(bad)).status).toBe(400);
    }
    expect((await request(app).get('/api/users/me/view-prefs').set('Authorization', auth)).body).toEqual(prefs);
  });
});

describe('sanitizeViewPrefs', () => {
  test('drops what it does not know and de-duplicates the lists', () => {
    const r = sanitizeViewPrefs({ views: { f: { order: ['text', 'text', 'form'], extra: 1 } }, junk: true });
    expect(r).toEqual({ ok: true, value: { views: { f: { order: ['text', 'form'] } } } });
  });

  test('caps the size', () => {
    expect(sanitizeViewPrefs({ views: { f: { order: Array.from({ length: 41 }, (_, i) => `v${i}`) } } }).ok).toBe(false);
    expect(sanitizeViewPrefs({ views: { f: { labels: { text: 'x'.repeat(61) } } } }).ok).toBe(false);
    expect(sanitizeViewPrefs({ views: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`g${i}`, {}])) }).ok).toBe(false);
  });
});
