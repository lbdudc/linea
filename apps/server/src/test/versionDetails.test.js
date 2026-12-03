import { test, expect, vi } from 'vitest';
import LogRepository from '../model/repositories/LogRepository.js';

test('a version is described by its last attempt, with the SPL version it started with', async () => {
  const repository = new LogRepository();
  const at = (second) => new Date(Date.UTC(2026, 0, 1, 0, 0, second));
  const logs = [
    { version: '0.0.1', message: 'log.checking_selection', createdAt: at(0), lineVersion: '1.0.0' },
    { version: '0.0.1', message: 'x', createdAt: at(5), lineVersion: '1.0.0' },
    { version: '0.0.1', message: 'log.checking_selection', createdAt: at(30), lineVersion: '1.1.0' },
    { version: '0.0.1', message: 'x', createdAt: at(34), lineVersion: '1.2.0', userId: { username: 'ana' } },
  ];
  vi.spyOn(repository.model, 'find').mockReturnValue({ sort: () => ({ populate: () => ({ lean: async () => logs }) }) });

  expect((await repository.findVersionDetails('p'))['0.0.1']).toMatchObject({ startedAt: at(30), durationMs: 4000, lineVersion: '1.1.0', author: 'ana' });
});
