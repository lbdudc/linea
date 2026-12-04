import { test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testRender } from '@opentui/solid';
import { App } from './app.js';

// every line is made of the feature metamodel (and what it needs): a workspace of the tests holds copies of the real ones
// the folder that has metamodels/: LINEA_METAMODELS_DIR, else the linea-metamodels checkout next to this one, else the folder above it
const METAMODELS = path.join(
  process.env['LINEA_METAMODELS_DIR'] ??
    [path.resolve(import.meta.dir, '../../../linea-metamodels'), path.resolve(import.meta.dir, '../../..')].find((dir) => fs.existsSync(path.join(dir, 'metamodels'))) ??
    path.resolve(import.meta.dir, '../../../linea-metamodels'),
  'metamodels',
);
function withFeatureMetamodel(workdir: string): void {
  for (const name of ['common', 'featuremodel']) {
    if (fs.existsSync(path.join(workdir, 'metamodels', name)) || !fs.existsSync(path.join(METAMODELS, name))) continue;
    fs.mkdirSync(path.join(workdir, 'metamodels'), { recursive: true });
    fs.cpSync(path.join(METAMODELS, name), path.join(workdir, 'metamodels', name), { recursive: true });
  }
}

const cwd0 = process.cwd();
beforeAll(() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-test-'));
  process.env['LINEA_HOME'] = home;
});
// the window moves the process into the lines it makes (that is what `cd` is for): each test starts where the others did, signed out
beforeEach(() => {
  delete process.env['LINEA_TOKEN'];
});
afterEach(() => {
  process.chdir(cwd0);
});


function isolatedHome(state: Record<string, unknown> = {}): { workdir: string; restore: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-test-home-'));
  const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linea-test-workdir-')));
  // every line is made of the feature metamodel: the workspace holds it
  withFeatureMetamodel(workdir);
  fs.mkdirSync(path.join(home, '.linea'), { recursive: true });
  fs.writeFileSync(path.join(home, '.linea', 'credentials.json'), JSON.stringify({ workdir, ...state }));
  const previous = process.env['LINEA_HOME'];
  process.env['LINEA_HOME'] = home;
  return {
    workdir,
    restore: () => {
      process.chdir(cwd0);
      process.env['LINEA_HOME'] = previous;
      // the list watches folders, and Windows keeps a watched one busy for a moment after the window closes: removed in the background
      const gone = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
      for (const dir of [home, workdir]) void fs.promises.rm(dir, gone).catch(() => {});
    },
  };
}

/** The text of the prompt line: what is typed after the ❯. */
const prompt = (frame: string): string => (/│ ❯ (.*?)\s*│/.exec(frame)?.[1] ?? '').trim();
const footer = (frame: string): string => frame.split('\n').filter((l) => l.trim()).at(-1) ?? '';

test('mounts and renders the welcome panel, prompt and status line', async () => {
  const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 30 });
  await t.renderOnce();
  const frame = t.captureCharFrame();
  expect(frame).toContain('Welcome to LINEA');
  expect(frame).toContain('v9.9.9');
  expect(frame).toContain('❯');
  expect(frame).toContain('? keys');
  t.renderer.destroy();
});

test('typing "/he" surfaces the /help completion, Tab accepts it', async () => {
  const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 30 });
  await t.renderOnce();

  await t.mockInput.typeText('/he');
  await t.waitForFrame((f) => f.includes('/help'));

  t.mockInput.pressTab();
  await t.waitForFrame((f) => f.includes('/help ') && !f.includes('type / for commands'));
  t.renderer.destroy();
});

test('help lists the commands, the useful ones for where you are first', async () => {
  // the listing is grouped and longer than a small screen
  const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 160 });
  await t.renderOnce();

  await t.mockInput.typeText('help');
  t.mockInput.pressEnter();
  await t.waitForFrame((f) => f.includes('Start here') && f.includes('Commands:') && f.includes('help <command> explains one'));
  t.renderer.destroy();
});

test('a command that works on folders runs signed out, and the status line says so', async () => {
  const { restore } = isolatedHome();
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 30 });
    await t.renderOnce();
    expect(footer(t.captureCharFrame())).toContain('○ offline');

    await t.mockInput.typeText('line list --local');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('No lines yet'));
    t.renderer.destroy();
  } finally {
    restore();
  }
});

test('↑ and ↓ walk back and forth through the commands you ran, even though each one opens the menu', async () => {
  const { restore } = isolatedHome();
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
    await t.renderOnce();
    for (const line of ['doctor', 'line list --local', 'status']) {
      await t.mockInput.typeText(line);
      t.mockInput.pressEnter();
      await t.waitForFrame((f) => f.includes('❯ Try') || f.includes('? shortcuts'));
      await new Promise((r) => setTimeout(r, 60));
    }

    t.mockInput.pressArrow('up');
    await t.waitForFrame((f) => prompt(f) === 'status');
    t.mockInput.pressArrow('up');
    await t.waitForFrame((f) => prompt(f) === 'line list --local');
    t.mockInput.pressArrow('up');
    await t.waitForFrame((f) => prompt(f) === 'doctor');
    t.mockInput.pressArrow('down');
    await t.waitForFrame((f) => prompt(f) === 'line list --local');
    t.renderer.destroy();
  } finally {
    restore();
  }
});

test('a command is plain text: typing "line " (no slash) offers its verbs, and nothing is offered for an empty line', async () => {
  const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
  await t.renderOnce();
  // empty line: no menu
  expect(t.captureCharFrame()).not.toContain('select · Tab complete');

  await t.mockInput.typeText('line ');
  await t.waitForFrame((f) => f.includes('line list') && f.includes('line new') && f.includes('Tab complete'));
  expect(t.captureCharFrame()).not.toContain('/line list');
  t.renderer.destroy();
});

test('Enter on half a command takes the suggestion instead of running it', async () => {
  const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
  await t.renderOnce();
  await t.mockInput.typeText('stat');
  await t.waitForFrame((f) => f.includes('status'));
  t.mockInput.pressEnter();
  await t.waitForFrame((f) => prompt(f) === 'status' && !f.includes('Unknown command'));
  t.renderer.destroy();
});

test('typing "/line " offers the verbs of line, and Tab completes one', async () => {
  const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
  await t.renderOnce();

  await t.mockInput.typeText('/line ');
  await t.waitForFrame((f) => f.includes('/line list') && f.includes('/line new'));

  await t.mockInput.typeText('n');
  t.mockInput.pressTab();
  await t.waitForFrame((f) => f.includes('/line new ') && !f.includes('type / for commands'));
  t.renderer.destroy();
});

test('a command that only the server can do says to sign in', async () => {
  const { restore } = isolatedHome();
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 30 });
    await t.renderOnce();
    await t.mockInput.typeText('admin namespaces');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('admin namespaces needs the LINEA server'));
    t.renderer.destroy();
  } finally {
    restore();
  }
});

test('making a line moves the window into it, and cd moves it out again', async () => {
  const { restore, workdir } = isolatedHome();
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
    await t.renderOnce();

    await t.mockInput.typeText('line new Shop --kind plain --local');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created Shop'));
    // the status line is about the line, and what follows acts on it
    await t.waitForFrame((f) => footer(f).includes('Shop'));
    expect(fs.realpathSync(process.cwd())).toBe(path.join(workdir, 'Shop'));

    await t.mockInput.typeText('product new web');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created web'));

    // the products of the line you are in complete
    await t.mockInput.typeText('product show ');
    await t.waitForFrame((f) => f.includes('› web'));
    await t.mockInput.typeText('web');
    t.mockInput.pressEnter();
    // the window opens the product with its tabs; what it printed is in the history behind it
    await t.waitForFrame((f) => f.includes('linea product show web') && f.includes('Esc  close'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.waitForFrame((f) => f.includes('Product: web'));

    await t.mockInput.typeText('cd ..');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => footer(f).includes('not in a line'));
    expect(fs.realpathSync(process.cwd())).toBe(workdir);
    t.renderer.destroy();
  } finally {
    restore();
  }
});

test('Tab after "get " offers the lines LINEA has (asked for in the background), and those you have here', async () => {
  const { restore, workdir } = isolatedHome({ token: 'jwt', user: { userId: '1', username: 'alice' } });
  fs.mkdirSync(path.join(workdir, 'alpha', 'src', 'platform'), { recursive: true });
  const asked: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    asked.push(new URL(String(input)).pathname);
    return new Response(JSON.stringify([{ _id: '1', name: 'alpha', version: '1.0.0' }, { _id: '2', name: 'gamma', version: '1.0.0' }]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const { forgetRemoteSplNames } = await import('./core/remote.js');
    forgetRemoteSplNames();
    process.chdir(workdir);
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
    await t.renderOnce();
    expect(asked).toEqual([]); // nothing is asked for until `get ` is typed

    await t.mockInput.typeText('get ');
    // what LINEA has and you do not comes first, then what you have in both
    await t.waitForFrame((f) => f.includes('gamma') && f.includes('LINEA only') && f.includes('alpha') && f.includes('here + LINEA'));
    expect(asked).toEqual(['/api/lines/enrolled']);

    await t.mockInput.typeText('ga');
    t.mockInput.pressTab();
    await t.waitForFrame((f) => prompt(f) === 'get gamma');
    t.renderer.destroy();
  } finally {
    globalThis.fetch = originalFetch;
    restore();
  }
});

test('Tab after "cd " offers the lines by name, and the products of the line you are in', async () => {
  const { restore, workdir } = isolatedHome();
  try {
    process.chdir(workdir);
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 40 });
    await t.renderOnce();
    await t.mockInput.typeText('line new Shop --kind plain --local');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created Shop'));
    await t.mockInput.typeText('product new web');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created web'));

    await t.mockInput.typeText('cd ');
    await t.waitForFrame((f) => f.includes('product of Shop') && f.includes('line') && f.includes('up one level'));
    await t.mockInput.typeText('we');
    t.mockInput.pressTab();
    await t.waitForFrame((f) => prompt(f) === 'cd web');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('(product web)'));
    t.renderer.destroy();
  } finally {
    restore();
  }
});

test('startup never touches the network, even with a token stored from an earlier sign-in', async () => {
  const { restore } = isolatedHome({
    token: 'fake-jwt-from-an-earlier-sign-in',
    user: { userId: '1', username: 'alice' },
  });

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
    fetchCalls++;
    throw new Error(`unexpected network call on startup: ${String(args[0])}`);
  }) as unknown as typeof fetch;

  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 100, height: 30 });
    await t.renderOnce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(footer(t.captureCharFrame())).toContain('signed in as alice');
    expect(fetchCalls).toBe(0);
    t.renderer.destroy();
  } finally {
    globalThis.fetch = originalFetch;
    restore();
  }
});

test('wide window: the side panel lists the lines, their products and the workspace packages; narrow: no panel', async () => {
  const home = isolatedHome();
  try {
    const spl = path.join(home.workdir, 'gis');
    fs.mkdirSync(path.join(spl, 'shop', '.linea'), { recursive: true });
    fs.mkdirSync(path.join(spl, 'src', 'platform'), { recursive: true });
    fs.writeFileSync(path.join(spl, 'spl.json'), JSON.stringify({ name: 'gis' }));
    fs.writeFileSync(path.join(spl, 'shop', '.linea', 'spec.json'), JSON.stringify({ spec: { basicData: { name: 'shop' }, features: [] } }));
    fs.mkdirSync(path.join(home.workdir, 'modules', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(home.workdir, 'modules', 'auth', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'auth', '.linea', 'module.json'), JSON.stringify({ name: 'auth', version: '1.0.0' }));
    process.chdir(spl);

    const wide = await testRender(() => <App version="9.9.9" />, { width: 130, height: 30 });
    await wide.renderOnce();
    const frame = wide.captureCharFrame();
    expect(frame).toContain('Lines (1)');
    expect(frame).toContain('▸ gis');
    expect(frame).toContain('shop');
    wide.renderer.destroy();

    const narrow = await testRender(() => <App version="9.9.9" />, { width: 100, height: 30 });
    await narrow.renderOnce();
    expect(narrow.captureCharFrame()).not.toContain('Lines (1)');
    narrow.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('the side panel is clickable, can be hidden (Ctrl+B), and a code panel shows the files of what is picked (Ctrl+O)', async () => {
  const home = isolatedHome();
  try {
    const spl = path.join(home.workdir, 'gis');
    fs.mkdirSync(path.join(spl, 'src', 'platform'), { recursive: true });
    fs.writeFileSync(path.join(spl, 'spl.json'), JSON.stringify({ name: 'gis' }));
    fs.mkdirSync(path.join(home.workdir, 'modules', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(home.workdir, 'modules', 'auth', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'auth', '.linea', 'module.json'), JSON.stringify({ name: 'auth', version: '1.0.0' }));
    process.chdir(home.workdir);

    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    const rowOf = (needle: string): number => t.captureCharFrame().split('\n').findIndex((l) => l.includes(needle));
    expect(rowOf('auth')).toBeGreaterThan(-1);

    // a click on a module goes there, the way `cd auth` does
    await t.mockMouse.click(4, rowOf('auth'));
    await t.waitForFrame((f) => f.includes('❯ cd auth'));

    // the code panel shows the files of where you are: the module's manifest, opened first
    t.mockInput.pressKey('o', { ctrl: true });
    await t.waitForFrame((f) => f.includes('module.json') && f.includes('"version"'));

    // and the list goes away
    t.mockInput.pressKey('b', { ctrl: true });
    await t.waitForFrame((f) => !f.includes('Lines ('));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('the analysis dialog looks like a terminal: the command after a prompt, and what it found, one thing to a line', async () => {
  const { Dialog } = await import('./ui/Dialog.js');
  const t = await testRender(
    () => (
      <Dialog
        onClose={() => {}}
        view={{
          title: 'Feature model analysis (BDD)',
          command: 'fm analyze',
          rows: [
            { label: 'satisfiable', value: 'yes', tone: 'ok' },
            { label: 'configurations', value: '1,024', tone: 'info' },
            { label: 'dead features', items: ['Legacy', 'Old'], tone: 'err' },
            { label: 'variability', value: '0.5', ratio: 0.5 },
          ],
        }}
      />
    ),
    { width: 100, height: 24 },
  );
  await t.renderOnce();
  const frame = t.captureCharFrame();
  expect(frame).toContain('❯ linea fm analyze');
  expect(frame).toMatch(/satisfiable\s+yes/);
  expect(frame).toMatch(/configurations\s+1,024/);
  expect(frame).toContain('Legacy  Old');
  expect(frame).toContain('████████░░░░░░░░');
  expect(frame).toContain('Esc or Enter to close');
  t.renderer.destroy();
});

test('the list folds by a click on its heading, moves with the keys (Ctrl+E), and the layout is remembered', async () => {
  const home = isolatedHome();
  try {
    const spl = path.join(home.workdir, 'gis');
    fs.mkdirSync(path.join(spl, 'src', 'platform'), { recursive: true });
    fs.writeFileSync(path.join(spl, 'spl.json'), JSON.stringify({ name: 'gis' }));
    for (const m of ['auth', 'billing']) {
      fs.mkdirSync(path.join(home.workdir, 'modules', m), { recursive: true });
      fs.mkdirSync(path.join(home.workdir, 'modules', m, '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', m, '.linea', 'module.json'), JSON.stringify({ name: m, version: '1.0.0' }));
    }
    process.chdir(home.workdir);

    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    const rowOf = (needle: string): number => t.captureCharFrame().split('\n').findIndex((l) => l.includes(needle));
    expect(rowOf('▾ Modules (2)')).toBeGreaterThan(-1);
    expect(rowOf('billing')).toBeGreaterThan(-1);

    // a click on the heading folds the group
    await t.mockMouse.click(4, rowOf('▾ Modules (2)'));
    await t.waitForFrame((f) => f.includes('▸ Modules (2)') && !f.includes('billing'));
    await t.mockMouse.click(4, rowOf('▸ Modules (2)'));
    await t.waitForFrame((f) => f.includes('▾ Modules (2)') && f.includes('billing'));

    // the keys: the prompt lets go, the list starts at its first thing (gis), Down moves to the next (auth), Enter goes there
    t.mockInput.pressKey('e', { ctrl: true });
    t.mockInput.pressArrow('down');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('❯ cd auth'));
    t.renderer.destroy();

    // hide the list and fold a group; a later window comes up the same
    const second = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await second.renderOnce();
    second.mockInput.pressKey('b', { ctrl: true });
    await second.waitForFrame((f) => !f.includes('Lines ('));
    await new Promise((r) => setTimeout(r, 600));
    second.renderer.destroy();

    const third = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await third.renderOnce();
    expect(third.captureCharFrame()).not.toContain('Lines (');
    third.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('the list follows the folders: a module made from outside shows up without a command', async () => {
  const home = isolatedHome();
  try {
    const spl = path.join(home.workdir, 'gis');
    fs.mkdirSync(path.join(spl, 'src', 'platform'), { recursive: true });
    fs.writeFileSync(path.join(spl, 'spl.json'), JSON.stringify({ name: 'gis' }));
    fs.mkdirSync(path.join(home.workdir, 'modules', 'auth'), { recursive: true });
    fs.mkdirSync(path.join(home.workdir, 'modules', 'auth', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'auth', '.linea', 'module.json'), JSON.stringify({ name: 'auth', version: '1.0.0' }));
    process.chdir(home.workdir);

    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    expect(t.captureCharFrame()).not.toContain('payments');

    // the editor (or git) adds a module, and a new line, next to the ones listed
    fs.mkdirSync(path.join(home.workdir, 'modules', 'payments'), { recursive: true });
    fs.mkdirSync(path.join(home.workdir, 'modules', 'payments', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'payments', '.linea', 'module.json'), JSON.stringify({ name: 'payments', version: '1.0.0' }));
    await t.waitForFrame((f) => f.includes('payments'), { timeoutMs: 4000 } as never).catch(async () => {
      // frames are only made when something asks for one: look again a few times
      for (let i = 0; i < 20 && !t.captureCharFrame().includes('payments'); i++) {
        await new Promise((r) => setTimeout(r, 150));
        await t.renderOnce();
      }
    });
    expect(t.captureCharFrame()).toContain('payments');
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('line new with no name guides you: the kind, the name, what it is made of (with its graph), and the command it runs', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    for (const m of ['users', 'maps']) fs.mkdirSync(path.join(home.workdir, 'modules', m, '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', '.linea', 'module.json'), JSON.stringify({ name: 'users', version: '1.0.0', requires: { modules: {}, metamodels: {} }, offers: {} }));
    fs.writeFileSync(path.join(home.workdir, 'modules', 'maps', '.linea', 'module.json'), JSON.stringify({ name: 'maps', version: '1.0.0', requires: { modules: { 'file:modules/users': '*' }, metamodels: {} }, offers: {} }));
    process.chdir(home.workdir);

    const t = await testRender(() => <App version="9.9.9" />, { width: 120, height: 50 });
    await t.renderOnce();
    await t.mockInput.typeText('line new');
    t.mockInput.pressEnter();
    // the three kinds, as in the web interface
    await t.waitForFrame((f) => f.includes('What is it made of?') && f.includes('Modular') && f.includes('Project') && f.includes('Plain'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Name of the modular line'));
    await t.mockInput.typeText('gis');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Choose the modules') && f.includes('maps') && f.includes('users'));
    // Tab chooses: maps brings users in, and the graph shows both
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('[x] maps') && f.includes('users v1.0.0') && f.includes('■ gis'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('It will run:') && f.includes('line new gis --kind modular --modules maps'));
    t.mockInput.pressEnter();
    // it ran: the line is there, and the window is in it
    await t.waitForFrame((f) => footer(f).includes('gis'));
    expect(JSON.parse(fs.readFileSync(path.join(home.workdir, 'gis', 'spl.json'), 'utf8'))).toMatchObject({ kind: 'modular' });
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('typing a dash offers the flags of the command, a flag with a few values offers them, and the usage stays under the prompt', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 120, height: 40 });
    await t.renderOnce();
    await t.mockInput.typeText('line new gis --k');
    await t.waitForFrame((f) => f.includes('› --kind') && f.includes('what it is made of'));
    t.mockInput.pressTab();
    // the values of the flag
    await t.waitForFrame((f) => f.includes('› modular') && f.includes('project') && f.includes('plain'));
    t.mockInput.pressTab();
    // nothing left to offer: the line says how the command is used
    await t.waitForFrame((f) => f.includes('line new [name] [--kind modular|project|plain]'));
    // Esc  closes a menu first, and clears the line on the second press
    await t.mockInput.typeText('--');
    await t.waitForFrame((f) => f.includes('› --'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.renderOnce();
    await t.waitForFrame((f) => !f.includes('Tab complete · Enter run'));
    expect(t.captureCharFrame()).toContain('line new gis --kind modular --');
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.renderOnce();
    await t.waitForFrame((f) => !f.includes('line new gis --kind modular --'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('the code panel takes the keys with Ctrl+T: move in the tree, open a file, wrap lines, and Esc gives the keys back', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    const spl = path.join(home.workdir, 'gis');
    fs.mkdirSync(path.join(spl, 'src'), { recursive: true });
    fs.writeFileSync(path.join(spl, 'spl.json'), JSON.stringify({ name: 'gis', kind: 'plain' }));
    fs.writeFileSync(path.join(spl, 'notes.md'), '# Notes\n' + 'a very long line that does not fit in the panel '.repeat(6) + '\n');
    process.chdir(spl);
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    t.mockInput.pressKey('o', { ctrl: true });
    await t.waitForFrame((f) => f.includes('spl.json') && f.includes('notes.md'));
    t.mockInput.pressKey('t', { ctrl: true });
    await t.waitForFrame((f) => f.includes('w wrap off'));
    // the first row is notes.md: open it, then move to spl.json and back
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('# Notes') || f.includes('Notes'));
    t.mockInput.pressKey('w');
    await t.waitForFrame((f) => f.includes('w wrap on'));
    t.mockInput.pressKey('w');
    await t.waitForFrame((f) => f.includes('w wrap off'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.renderOnce();
    await t.waitForFrame((f) => !f.includes('w wrap'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('product new with no name lists the features of the line to tick, and runs product new with them', async () => {
  const { checkLocalLine } = await import('./core/workspace.js');
  const home = isolatedHome({ mode: 'offline' });
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 120, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('line new Shop --kind plain');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created Shop'));
    const lineDir = path.join(home.workdir, 'Shop');
    fs.writeFileSync(path.join(lineDir, 'models', 'featuremodel.featuremodel'), 'featuremodel Shop feature Shop {\n  optional {\n    feature Cart\n    feature Wishlist\n  }\n}\n');
    await checkLocalLine(home.workdir, lineDir);
    await t.mockInput.typeText('product new');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Name of the product'));
    await t.mockInput.typeText('web');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('features it selects') && f.includes('Cart') && f.includes('Wishlist'));
    t.mockInput.pressTab();
    t.mockInput.pressArrow('down');
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('[x] Cart') && f.includes('[x] Wishlist'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('product new web --features Cart,Wishlist'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created web'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('the slash menu is a short list of groups, not every command: a group row shows its verbs and Tab opens it', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 120, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('/');
    await t.waitForFrame((f) => f.includes('/line new') && f.includes('type to narrow'));
    const menu = t.captureCharFrame();
    // verbs are not rows of their own at this level
    expect(menu).not.toContain('/line delete');
    expect(menu).toContain('type to narrow');
    // typing the noun narrows to what is suggested here and the group; the group opens with Tab
    await t.mockInput.typeText('line');
    await t.waitForFrame((f) => f.includes('/line ›') && f.includes('list · new · show'));
    t.mockInput.pressArrow('down');
    await t.waitForFrame((f) => f.includes('Tab open the group'));
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('/line list') && f.includes('/line new'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('Tab after a command lists the names it takes: lines for line show, modules for line add and module show, words for mode', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    fs.mkdirSync(path.join(home.workdir, 'gis'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'gis', 'spl.json'), JSON.stringify({ name: 'gis', kind: 'modular', modules: { 'file:modules/users': '*' }, metamodels: {} }));
    fs.mkdirSync(path.join(home.workdir, 'modules', 'users', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', '.linea', 'module.json'), JSON.stringify({ name: 'users', version: '1.0.0', requires: { modules: {}, metamodels: {} }, offers: {} }));
    const t = await testRender(() => <App version="9.9.9" />, { width: 120, height: 45 });
    await t.renderOnce();
    const clear = async () => {
      t.mockInput.pressKey('u', { ctrl: true });
      await t.renderOnce();
    };
    await t.mockInput.typeText('line show');
    t.mockInput.pressTab();
    await t.waitForFrame((f) => /gis +line ·/.test(f));
    await clear();
    await t.mockInput.typeText('line add ');
    await t.waitForFrame((f) => /users +module v1\.0\.0/.test(f));
    await clear();
    await t.mockInput.typeText('module show ');
    await t.waitForFrame((f) => /users +module v1\.0\.0/.test(f));
    await clear();
    await t.mockInput.typeText('mode ');
    await t.waitForFrame((f) => /[› ]server\s*│?\s*\n.*[› ]offline|[› ]server +[│ ]*\n/.test(f) || (f.includes('↑↓ select') && /server/.test(f.split('\n').slice(-12).join('\n'))));
    await clear();
    await t.mockInput.typeText('help li');
    await t.waitForFrame((f) => f.includes('↑↓ select') && /[› ]line\b/.test(f.split('\n').slice(-12).join('\n')));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('buttons under the conversation do what the command does: a list, the guided line, and the graph of the line you are in', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    fs.mkdirSync(path.join(home.workdir, 'modules', 'users', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', '.linea', 'module.json'), JSON.stringify({ name: 'users', version: '1.0.0', requires: { modules: {}, metamodels: {} }, offers: {} }));
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 45 });
    await t.renderOnce();
    const click = async (label: string) => {
      const lines = t.captureCharFrame().split('\n');
      const row = lines.findIndex((l) => l.includes(label));
      expect(row).toBeGreaterThan(-1);
      await t.mockMouse.click(lines[row]!.indexOf(label) + 1, row);
    };
    await click('≡ lines');
    await t.waitForFrame((f) => f.includes('No lines yet'));
    await click('+ line');
    await t.waitForFrame((f) => f.includes('What is it made of?'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.renderOnce();
    // inside a line the buttons are about it: its graph opens in a panel
    await t.mockInput.typeText('line new gis --modules users');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('◈ graph') && f.includes('✓ check'));
    await click('◈ graph');
    await t.waitForFrame((f) => f.includes('Line gis') && f.includes('users'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('a node of the graph opens its module in tabs: summary, files (a file goes to the code panel), and Esc comes back', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    fs.mkdirSync(path.join(home.workdir, 'modules', 'users', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', '.linea', 'module.json'), JSON.stringify({ name: 'users', version: '1.0.0', description: 'who logs in', requires: { modules: {}, metamodels: {} }, offers: {} }));
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', 'README.md'), '# users\n');
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('line new gis --modules users');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('◈ graph'));
    await t.mockInput.typeText('line graph');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Line gis') && f.includes('←↑↓→  move'));
    // the first node that is not the line is selected: Enter  opens it
    await t.waitForFrame((f) => f.includes('full view of users'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Line gis › module users') && f.includes('who logs in'));
    // Tab goes to the next tab; the files are listed and Enter on one shows it in the code panel
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('Requires') && f.includes('requires nothing'));
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('README.md'));
    // Esc goes back to the graph, then closes
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.waitForFrame((f) => f.includes('←↑↓→  move') && !f.includes('module users'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.renderOnce();
    expect(t.captureCharFrame()).not.toContain('←↑↓→  move');
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('a click on a node of the graph opens it, and Enter on a file of its Files tab shows the file in the code panel', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    fs.mkdirSync(path.join(home.workdir, 'modules', 'users', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', '.linea', 'module.json'), JSON.stringify({ name: 'users', version: '1.0.0', requires: { modules: {}, metamodels: {} }, offers: {} }));
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', 'README.md'), '# users module readme\n');
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('line new gis --modules users');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('◈ graph'));
    await t.mockInput.typeText('line graph');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('←↑↓→  move'));
    // the box of the featuremodel metamodel, by its text
    const lines = t.captureCharFrame().split('\n');
    const row = lines.findIndex((l, i) => i > 2 && l.includes('featuremodel v') && l.includes('○') && !l.includes('▸ featuremodel'));
    expect(row).toBeGreaterThan(-1);
    await t.mockMouse.click(lines[row]!.indexOf('featuremodel v') + 2, row);
    // a click picks the node: its panel shows in the same dialog; Enter (or a second click) opens its full page
    await t.waitForFrame((f) => f.includes('full view of featuremodel'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('metamodel featuremodel'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.waitForFrame((f) => f.includes('←↑↓→  move'));
    // the module: click it, Tab to the files, ↓ to README.md, Enter: the code panel shows it
    const again = t.captureCharFrame().split('\n');
    const usersRow = again.findIndex((l, i) => i > 2 && l.includes('● users v'));
    expect(usersRow).toBeGreaterThan(-1);
    await t.mockMouse.click(again[usersRow]!.indexOf('● users v') + 3, usersRow);
    await t.waitForFrame((f) => f.includes('full view of users'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('module users') && f.includes('Files'));
    t.mockInput.pressTab();
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('README.md'));
    t.mockInput.pressArrow('down');
    await t.renderOnce();
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('users module readme') && !f.includes('Used by'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('i on the list opens a line with tabs: overview, its products (Enter  opens one), its modules as a graph, and its feature model', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    fs.mkdirSync(path.join(home.workdir, 'modules', 'users', '.linea'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'modules', 'users', '.linea', 'module.json'), JSON.stringify({ name: 'users', version: '1.0.0', requires: { modules: {}, metamodels: {} }, offers: {} }));
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('line new gis --modules users');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('✓ check'));
    await t.mockInput.typeText('product new shop');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created shop'));
    // the list: Ctrl+E, the first thing is the line, i
    t.mockInput.pressKey('e', { ctrl: true });
    t.mockInput.pressKey('i');
    await t.waitForFrame((f) => f.includes('Line gis') && f.includes('Overview') && f.includes('Products 1'));
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('shop') && f.includes('Enter  open'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Line gis › product shop') && f.includes('Overview'));
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    await t.waitForFrame((f) => f.includes('Line gis') && !f.includes('› product'));
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('←↑↓→  move'));
    t.mockInput.pressTab();
    await t.waitForFrame((f) => f.includes('features') && f.includes('constraints'));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('a line opened with the server on shows its merge requests and issues, and approves, comments and closes from the window', async () => {
  const { restore, workdir } = isolatedHome({ token: 'jwt', user: { userId: '1', username: 'alice' }, mode: 'server' });
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const mr = { number: 7, title: 'Sync users', description: 'brings users 1.1', state: 'opened', author: 'bot', sourceBranch: 'sync', targetBranch: 'main', labels: [], reviewers: [], createdAt: new Date().toISOString(), mergedAt: null, webUrl: 'https://x/mr/7', hasConflicts: false, commentCount: 0, approvals: { required: 1, given: [] } };
  const issue = { number: 3, title: 'Login fails', description: 'it does', state: 'opened', author: 'ann', assignees: [], labels: ['bug'], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), webUrl: 'https://x/i/3', commentCount: 0 };
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const call = `${init?.method ?? 'GET'} ${url.pathname}`;
    calls.push(call);
    if (call === 'GET /api/lines/enrolled') return json([{ _id: 'L1', name: 'gis', version: '1.0.0' }]);
    if (call === 'GET /api/lines/L1/mrs') return json({ items: [mr], page: 1, perPage: 50, hasMore: false });
    if (call === 'GET /api/lines/L1/mrs/7') return json(mr);
    if (call === 'POST /api/lines/L1/mrs/7/approve') return json({ approved: true });
    if (call === 'GET /api/lines/L1/issues') return json({ items: [issue], page: 1, perPage: 50, hasMore: false });
    if (call === 'GET /api/lines/L1/issues/3') return json(issue);
    if (call === 'GET /api/lines/L1/issues/3/comments') return json([]);
    if (call === 'POST /api/lines/L1/issues/3/comments') return json({ id: 1, author: 'alice', body: 'looks good', createdAt: new Date().toISOString() }, 201);
    if (call === 'PATCH /api/lines/L1/issues/3') return json({ ...issue, state: 'closed' });
    return json({ error: 'error_messages.not_found' }, 404);
  }) as typeof fetch;
  try {
    process.chdir(workdir);
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('line new gis --kind plain --local');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Created gis'));
    await t.mockInput.typeText('line show');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('linea line show gis') && f.includes('Merge requests'));
    // tab 3 is the merge requests: Overview, Products, Feature model, Merge requests
    t.mockInput.pressKey('4');
    await t.waitForFrame((f) => f.includes('!7') && f.includes('Sync users'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('brings users 1.1') && f.includes('a  approve'));
    t.mockInput.pressKey('a');
    await t.waitForFrame((f) => f.includes('Approved !7'));
    expect(calls).toContain('POST /api/lines/L1/mrs/7/approve');
    t.mockInput.pressEscape();
    await Bun.sleep(150);
    t.mockInput.pressKey('5');
    await t.waitForFrame((f) => f.includes('#3') && f.includes('Login fails'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('it does') && f.includes('c  comment'));
    t.mockInput.pressKey('c');
    await t.waitForFrame((f) => f.includes('Comment on #3'));
    await t.mockInput.typeText('looks good');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('Commented on #3'));
    expect(calls).toContain('POST /api/lines/L1/issues/3/comments');
    t.mockInput.pressKey('x');
    await t.waitForFrame((f) => f.includes('Close #3? (y/N)'));
    t.mockInput.pressKey('y');
    await t.waitForFrame((f) => f.includes('Closed #3'));
    expect(calls).toContain('PATCH /api/lines/L1/issues/3');
    t.renderer.destroy();
  } finally {
    globalThis.fetch = originalFetch;
    restore();
  }
});

test('the dialog is big, the selected tab is the highlighted one, and everything can be clicked: tabs, the wheel, and the keys of the footer', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    for (const m of ['users', 'billing']) {
      fs.mkdirSync(path.join(home.workdir, 'modules', m, '.linea'), { recursive: true });
      fs.writeFileSync(path.join(home.workdir, 'modules', m, '.linea', 'module.json'), JSON.stringify({ name: m, version: '1.0.0', requires: { modules: {}, metamodels: {} }, offers: {} }));
    }
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 45 });
    await t.renderOnce();
    await t.mockInput.typeText('line new gis --modules users,billing');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('◈ graph'));
    await t.mockInput.typeText('line show');
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('linea line show gis') && f.includes('Feature model'));
    // big: it reaches near the bottom of the window
    const lines = t.captureCharFrame().split('\n');
    expect(lines.findIndex((l) => l.includes('Esc  close'))).toBeGreaterThan(38);
    // a click on the Products tab: it is the tab that is highlighted (the others are not)
    const row = lines.findIndex((l) => l.includes('Overview') && l.includes('Products'));
    await t.mockMouse.click(lines[row]!.indexOf('Products') + 2, row);
    await t.waitForFrame((f) => f.includes('No products yet'));
    const spans = t.captureSpans().lines[row]!.spans;
    // the selected tab is the one in the brand colour (the others are muted)
    const brand = spans.find((x) => x.text.includes('Products'))!.fg.toInts();
    const overview = spans.find((x) => x.text.includes('Overview'))!.fg.toInts();
    expect(overview[2] === brand[2] && overview[0] === brand[0]).toBe(false);
    expect(spans.find((x) => x.text.includes('Products'))!.attributes & 1).toBe(1);
    // the keys of the footer are buttons: a click on "Tab next tab" goes to the next tab
    const foot = t.captureCharFrame().split('\n');
    const f = foot.findIndex((l) => l.includes('next tab'));
    await t.mockMouse.click(foot[f]!.indexOf('next tab') + 1, f);
    await t.waitForFrame((f2) => f2.includes('linea line show gis') && /Modules\s+3/.test(f2) === false);
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('dragging the divider resizes the list by the distance the pointer travelled, in either direction', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    const dividerColumn = (): number => {
      const row = t.captureCharFrame().split('\n')[3] ?? '';
      return row.indexOf('│');
    };
    const before = dividerColumn();
    expect(before).toBeGreaterThan(10);
    await t.mockMouse.drag(before, 3, before + 12, 3);
    await t.renderOnce();
    expect(dividerColumn()).toBe(before + 12);
    await t.mockMouse.drag(before + 12, 3, before + 4, 3);
    await t.renderOnce();
    expect(dividerColumn()).toBe(before + 4);
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('only the conversation can be selected with the mouse: a drag over the panels selects nothing', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    const lines = t.captureCharFrame().split('\n');
    // a drag over the words of the welcome in the conversation selects them
    const chatRow = lines.findIndex((l) => l.includes('Welcome to LINEA'));
    const col = lines[chatRow]!.indexOf('Welcome');
    await t.mockMouse.drag(col, chatRow, col + 12, chatRow);
    await t.renderOnce();
    expect(t.renderer.hasSelection).toBe(true);
    t.renderer.clearSelection();
    // and one over the list at the left selects nothing
    const listRow = lines.findIndex((l) => l.includes('lines ('));
    await t.mockMouse.drag(2, listRow, 20, listRow);
    await t.renderOnce();
    expect(t.renderer.hasSelection).toBe(false);
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('a line a button put in the prompt does not come back after another command runs', async () => {
  const home = isolatedHome({ mode: 'offline' });
  try {
    fs.mkdirSync(path.join(home.workdir, 'gis'), { recursive: true });
    fs.writeFileSync(path.join(home.workdir, 'gis', 'spl.json'), JSON.stringify({ name: 'gis', kind: 'plain' }));
    process.chdir(home.workdir);
    const t = await testRender(() => <App version="9.9.9" />, { width: 150, height: 40 });
    await t.renderOnce();
    const click = async (label: string) => {
      const lines = t.captureCharFrame().split('\n');
      const row = lines.map((l, i) => (l.includes(label) ? i : -1)).filter((i) => i >= 0).at(-1) ?? -1;
      await t.mockMouse.click(lines[row]!.indexOf(label) + 1, row);
    };
    await click('/ commands');
    await t.waitForFrame((f) => f.includes('❯ /'));
    // clicking a line in the list runs cd, and the prompt is empty afterwards
    // (the list entry is the first row with that name)
    const listRow = t.captureCharFrame().split('\n').findIndex((l) => l.includes('● gis') || l.includes('▸ gis'));
    await t.mockMouse.click(5, listRow);
    await t.waitForFrame((f) => f.includes('❯ cd gis'));
    await t.waitForFrame((f) => /❯ Try/.test(f) && !/│ ❯ \//.test(f));
    t.renderer.destroy();
  } finally {
    home.restore();
  }
});

test('module get with the name of a module of the host runs on Enter, and does not put its location in the line', async () => {
  const home = isolatedHome();
  const remote = await import('./core/remote.js');
  const { spyOn } = await import('bun:test');
  const catalog = spyOn(remote, 'remoteCatalog').mockReturnValue({
    modules: [{ name: 'main-component', location: 'gitlab:linea/modules/main-component' }],
    metamodels: [{ name: 'datamodel', location: 'gitlab:linea/metamodels/datamodel' }],
  });
  try {
    const t = await testRender(() => <App version="9.9.9" />, { width: 120, height: 40 });
    await t.renderOnce();
    await t.mockInput.typeText('module get main-component');
    await t.waitForFrame((f) => f.includes('module on the git host') && f.includes('Enter run'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('No module "main-component"'));
    expect(prompt(t.captureCharFrame())).not.toContain('gitlab:');
    await t.mockInput.typeText('metamodel get datamodel');
    await t.waitForFrame((f) => f.includes('metamodel on the git host') && f.includes('Enter run'));
    t.mockInput.pressEnter();
    await t.waitForFrame((f) => f.includes('No metamodel "datamodel"'));
    expect(prompt(t.captureCharFrame())).not.toContain('gitlab:');
    t.renderer.destroy();
  } finally {
    catalog.mockRestore();
    home.restore();
  }
});
