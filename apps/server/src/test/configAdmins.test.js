import { test, expect, vi } from 'vitest';
import { parseDeployConfig, toConfigYaml } from '../config/deployConfig.js';
import { planImport, applyImport, rollbackImport } from '../config/importConfig.js';

const current = (accounts) => ({
  instance: async () => ({ values: {}, meta: {} }),
  gitHosts: async () => ({ hosts: [], primary: 'local' }),
  plugins: async () => [],
  pluginSettings: async () => ({ values: {} }),
  accounts: async () => accounts,
});

test('the administrators go out and come back in', () => {
  const text = toConfigYaml({ plugins: [], admins: ['local:dev', 'gitlab:ana'] });
  expect(parseDeployConfig(text).admins).toEqual(['local:dev', 'gitlab:ana']);
});

test('an import only grants, and rolling it back takes away what it gave', async () => {
  const accounts = [{ id: '1', name: 'local:dev', admin: true }, { id: '2', name: 'local:ana', admin: false }];
  const plan = await planImport({ text: 'admins: ["local:ana", "local:ghost"]', current: current(accounts) });
  expect(plan.changes.map((change) => change.id)).toEqual(['local:ana']);
  expect(plan.notes).toHaveLength(1);

  const admin = vi.fn();
  await applyImport(plan, { admin });
  expect(admin).toHaveBeenCalledWith('2', true);

  await rollbackImport(plan.changes, { admin });
  expect(admin).toHaveBeenLastCalledWith('2', false);
});
