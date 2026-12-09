import { describe, it, expect } from 'bun:test';
import { getCommand, allCommands, visibleCommands, resolveCommand, NOUNS } from '../src/commands/registry.js';

describe('command registry', () => {
  it('resolves the commands people use, by name', () => {
    for (const name of ['help', 'login', 'get', 'push', 'status', 'open', 'check', 'generate', 'cd', 'ln new', 'ln list', 'product new', 'fm show', 'module publish']) {
      expect(getCommand(name)?.name).toBe(name);
    }
  });

  it('resolves aliases', () => {
    expect(getCommand('?')?.name).toBe('keys');
    expect(getCommand('h')?.name).toBe('help');
    expect(getCommand('q')?.name).toBe('exit');
  });

  it('has unique command names, and a summary for each', () => {
    const names = allCommands().map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of allCommands()) expect(c.summary.length).toBeGreaterThan(0);
  });

  it('has no modes and no old names: a command acts on the folder you are in, and on LINEA when it says so', () => {
    for (const c of allCommands()) expect(c).not.toHaveProperty('modes');
    for (const old of ['lines', 'use', 'newline', 'create', 'model', 'products', 'zip', 'health', 'ask', 'agents', 'run', 'clone', 'pull', 'link', 'web', 'repo', 'profile', 'line modules', 'product models', 'product conflicts', 'product update', 'fm edit']) {
      expect(getCommand(old)).toBeUndefined();
    }
  });

  it('keeps the commands other commands run out of the lists', () => {
    const folded = ['module clone', 'metamodel clone', 'fm metric', 'browse', 'reveal', 'copy', 'terminal', 'server'];
    const listed = visibleCommands().map((c) => c.name);
    for (const name of folded) {
      expect(getCommand(name)?.hidden).toBe(true);
      expect(listed).not.toContain(name);
    }
    for (const name of ['ln show', 'product show', 'open', 'get']) expect(listed).toContain(name);
  });

  it('asks to be signed in only for what only the server can do', () => {
    const needing = allCommands().filter((c) => c.requiresAuth).map((c) => c.name).sort();
    expect(needing).toEqual(['admin namespaces', 'admin reconcile', 'product changes', 'product deployment', 'product logs', 'product pipeline', 'product rollback']);
  });

  it('takes the longest name, and says what a noun can do when the verb is wrong', () => {
    expect(resolveCommand(['ln', 'list'])).toMatchObject({ cmd: { name: 'ln list' }, args: [] });
    expect(resolveCommand(['product', 'show', 'shop'])).toMatchObject({ cmd: { name: 'product show' }, args: ['shop'] });
    expect(resolveCommand(['product', 'models', 'shop'])).toEqual({ error: expect.stringContaining('is now: product show') });
    const wrong = resolveCommand(['ln', 'bogus']);
    expect((wrong as { error: string }).error).toMatch(/Unknown: ln bogus\./);
    expect((wrong as { error: string }).error).toContain('list, new');
    expect(resolveCommand(['ln', 'add', 'maps'])).toEqual({ error: expect.stringContaining('"ln add" is now: add') });
    expect(resolveCommand(['add', 'maps'])).toMatchObject({ cmd: { name: 'add' }, args: ['maps'] });
    expect(resolveCommand(['ln', 'lst'])).toEqual({ error: expect.stringContaining('Did you mean: ln list?') });
    expect(resolveCommand(['product'])).toMatchObject({ noun: 'product' });
    expect(resolveCommand(['prodct', 'list'])).toEqual({ error: expect.stringContaining('Did you mean: product?') });
    expect(resolveCommand(['nonsense'])).toHaveProperty('error');
    expect(NOUNS).toEqual(expect.arrayContaining(['ln', 'product', 'fm', 'module', 'metamodel']));
  });
});
