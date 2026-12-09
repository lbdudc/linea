import { describe, it, expect } from 'bun:test';
import { execute, type Hooks } from '../src/commands/dispatch.js';
import type { Session } from '../src/commands/types.js';
import { makeSession, useTmpDirs } from './helpers.js';

const tmpDir = useTmpDirs('linea-cli-shellwindow');
const cwd0 = process.cwd();

const hooks = (ui: string[] = []): Hooks => ({
  updateSession: () => {},
  setStatus: () => {},
  print: () => {},
  clear: () => ui.push('clear'),
  exit: () => ui.push('exit'),
});

const both = async (session: Session, tokens: string[]) => {
  const window = await execute({ tokens, session: { ...session, interactive: true }, hooks: hooks() });
  const shell = await execute({ tokens, session: { ...session, interactive: false }, hooks: hooks() });
  process.chdir(cwd0);
  return { window, shell };
};

describe('a shell and the window', () => {
  it('give the same result for the same command', async () => {
    const session = makeSession(tmpDir(), { mode: 'offline' });
    for (const tokens of [['ln', 'list'], ['module', 'list'], ['metamodel', 'list'], ['status'], ['help', 'ln', 'new'], ['ln', 'foo'], ['clone', 'x']]) {
      const { window, shell } = await both(session, tokens);
      expect({ tokens, code: shell.code, text: shell.text }).toEqual({ tokens, code: window.code, text: window.text });
    }
  });

  it('refuse in a shell what only acts on the window, and help leaves it out there', async () => {
    const session = makeSession(tmpDir(), { mode: 'offline' });
    for (const name of ['clear', 'exit', 'cd']) {
      const ui: string[] = [];
      const out = await execute({ tokens: [name], session: { ...session, interactive: false }, hooks: hooks(ui) });
      expect(out.code).toBe(2);
      expect(out.text).toMatch(new RegExp(`^✗ ${name} is for the window \\(linea with no command opens it\\)\\. \\S`));
      expect(ui).toEqual([]);
    }
    const { window, shell } = await both(session, ['help']);
    expect(window.text).toMatch(/help · keys · clear · exit/);
    expect(window.text).toMatch(/Tab completes · \? lists the keys/);
    expect(shell.text).not.toMatch(/\bclear\b|\bexit\b|· cd\b|Tab completes/);
    expect(shell.text).toMatch(/linea with no command opens the window/);
  });

  it('say cd <folder> first in a shell, where a new line does not move you', async () => {
    const tokens = ['ln', 'new', 'gis', '--plain'];
    const shell = await execute({ tokens, session: makeSession(tmpDir(), { mode: 'offline', interactive: false }), hooks: hooks() });
    expect(shell.text).toMatch(/✓ Created gis at .*\. Next: cd .*gis {3}then {3}fm show, product new <name>/);
    const window = await execute({ tokens, session: makeSession(tmpDir(), { mode: 'offline', interactive: true }), hooks: hooks() });
    process.chdir(cwd0);
    expect(window.text).toMatch(/✓ Created gis at .*\. Next: fm show, product new <name>/);
  });
});

describe('the same words, in a shell or the window', () => {
  const run = async (session: Session, line: string) => {
    const tokens = line.split(' ');
    const { window, shell } = await both(session, tokens);
    expect({ line, code: shell.code, text: shell.text }).toEqual({ line, code: window.code, text: window.text });
    return shell;
  };

  it('refuse a flag the command does not have, and take a leading slash', async () => {
    const session = makeSession(tmpDir(), { mode: 'offline' });
    const bad = await run(session, 'ln list --bogus');
    expect(bad.code).toBe(2);
    expect(bad.text).toMatch(/^✗ ln list has no flag --bogus\./);
    expect((await run(session, '/ln list')).code).toBe(0);
    expect((await run(session, 'registry list --kind nope')).text).toMatch(/^✗ --kind is module or metamodel, not "nope"/);
  });

  it('name the line a refusal is about, and point to ln delete for a line', async () => {
    const workdir = tmpDir();
    const session = makeSession(workdir, { mode: 'offline', interactive: false });
    await execute({ tokens: ['ln', 'new', 'lps', '--plain'], session, hooks: hooks() });
    await execute({ tokens: ['ln', 'new', 'modular'], session, hooks: hooks() });
    process.chdir(cwd0);
    const plain = await run({ ...session, cwd: `${workdir}/lps` }, 'remove modular');
    expect(plain.text).toMatch(/^lps is a plain line: it has no modules or metamodels to remove\./);
    const modular = await run({ ...session, cwd: `${workdir}/modular` }, 'remove modular');
    expect(modular.text).toContain('modular does not use "modular" directly. See: ln show');
    expect(modular.text).toContain('modular is a line: to delete it from this machine, ln delete modular --yes');
  });

  it('refuse a product name with other characters, and one that differs only in case', async () => {
    const workdir = tmpDir();
    const session = makeSession(workdir, { mode: 'offline', interactive: false });
    await execute({ tokens: ['ln', 'new', 'lps', '--plain'], session, hooks: hooks() });
    const inLine = { ...session, cwd: `${workdir}/lps` };
    await execute({ tokens: ['product', 'new', 'p1'], session: inLine, hooks: hooks() });
    process.chdir(cwd0);
    expect((await run(inLine, 'product new bad/name')).text).toContain('Invalid product name "bad/name": allowed characters are [a-zA-Z0-9_.-].');
    expect((await run(inLine, 'product new P1')).text).toContain('lps already has a product "p1" (names are the same whatever their case)');
    const deleting = await run(inLine, 'product delete p1');
    expect(deleting.code).toBe(1);
    expect(deleting.text).toMatch(/^✗ This deletes the product p1 .*Run it again with --yes: product delete p1 --yes$/);
  });

  it('check a line by its name from the workspace', async () => {
    const workdir = tmpDir();
    const session = makeSession(workdir, { mode: 'offline', interactive: false });
    await execute({ tokens: ['ln', 'new', 'lps', '--plain'], session, hooks: hooks() });
    process.chdir(cwd0);
    expect((await run({ ...session, cwd: workdir }, 'check lps')).text).toMatch(/^✓ The feature model of lps checks out\./);
    expect((await run({ ...session, cwd: workdir }, 'check ghost')).text).toContain('Nothing called "ghost": not a line, module or metamodel of');
  });
});
