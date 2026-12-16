import { vi, test, expect, describe, afterEach, beforeAll, afterAll } from 'vitest';
import { GitLabSession } from 'gitlab-commando';
import { Container } from 'typedi';

import User from '../model/entities/user.js';
import UserService, { gitTokensDue, RENEW_AFTER_MS, JUST_RENEWED_MS } from '../model/services/UserService.js';
import { requestAccessTokenMock, getGitLabUserDataMock } from './mocks/index.js';
import { setup, clear, teardown } from './setup.js';

const userService = Container.get(UserService);
const minutesAgo = (n) => new Date(Date.now() - n * 60_000);

describe('when the tokens of the git host are due for renewal', () => {
  const now = Date.now();
  const at = (ms) => ({ gitTokenRenewedAt: new Date(now - ms) });

  test('a restore of the session renews them only when they are about to run out (or were never renewed)', () => {
    expect(gitTokensDue({}, { now })).toBe(true);
    expect(gitTokensDue(at(RENEW_AFTER_MS + 1), { now })).toBe(true);
    expect(gitTokensDue(at(RENEW_AFTER_MS - 1), { now })).toBe(false);
  });

  test('after the host refused them, they are renewed unless a renewal of a moment ago already did', () => {
    expect(gitTokensDue(at(JUST_RENEWED_MS + 1), { now, failed: true })).toBe(true);
    expect(gitTokensDue(at(JUST_RENEWED_MS - 1), { now, failed: true })).toBe(false);
  });
});

describe('restoring a session', () => {
  const mockHost = () => {
    const refresh = vi.spyOn(GitLabSession.prototype, 'refreshAccessToken').mockReturnValue(JSON.parse(requestAccessTokenMock));
    vi.spyOn(GitLabSession.prototype, 'getUserData').mockReturnValue(JSON.parse(getGitLabUserDataMock));
    return refresh;
  };

  test('keeps tokens renewed a while ago (renewing them would revoke them under the requests using them)', async () => {
    const refresh = mockHost();
    const user = await new User({ username: 'kept', accessToken: 'live', refreshToken: 'r', gitTokenRenewedAt: minutesAgo(10) }).save();

    const restored = await userService.loginUserFromId({ userId: user._id });

    expect(refresh).not.toHaveBeenCalled();
    expect(restored.accessToken).toBe('live');
  });

  test('renews tokens about to run out, and remembers when', async () => {
    const refresh = mockHost();
    const user = await new User({ username: 'old', accessToken: 'stale', refreshToken: 'r', gitTokenRenewedAt: minutesAgo(100) }).save();

    const restored = await userService.loginUserFromId({ userId: user._id });

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(restored.accessToken).toBe(JSON.parse(requestAccessTokenMock).access_token);
    const stored = await User.findById(user._id);
    expect(Date.now() - stored.gitTokenRenewedAt.getTime()).toBeLessThan(10_000);
  });

  test('renews them when the host refused them, but not right after a renewal', async () => {
    const refresh = mockHost();
    const refused = await new User({ username: 'refused', accessToken: 'revoked', refreshToken: 'r', gitTokenRenewedAt: minutesAgo(10) }).save();
    await userService.loginUserFromId({ userId: refused._id, body: { gitAuthFailed: true } });
    expect(refresh).toHaveBeenCalledTimes(1);

    const justRenewed = await new User({ username: 'fresh', accessToken: 'new', refreshToken: 'r', gitTokenRenewedAt: new Date() }).save();
    await userService.loginUserFromId({ userId: justRenewed._id, gitAuthFailed: true });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

beforeAll(setup);
afterEach(async () => { vi.restoreAllMocks(); await clear(); });
afterAll(teardown);
