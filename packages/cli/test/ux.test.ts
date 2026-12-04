import { seededWorkspace } from './helpers.js';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runShell } from '../src/shell.js';
import { closest, distance } from '../src/core/suggest.js';
import { parseFlagSpec } from '../src/core/flags.js';
import { appendHistory, loadHistory } from '../src/core/history.js';
import { buildDepGraph, drawGraph, graphData, hitAt, neighbour, plainText, SPL_ID } from '../src/core/depgraph.js';
import { filetypeOf, highlightLines, kindOfGroup, stopHighlighting } from '../src/ui/highlight.js';
import { langium, uvl, yaml, generic } from '../src/ui/highlighters/simple.js';
import { helpText, nounHelp } from '../src/commands/help.js';
import { allCommands, visibleCommands } from '../src/commands/registry.js';

let tmp: string;
const cwd0 = process.cwd();
const savedEnv = { ...process.env };
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linea-ux-')));
  process.env['LINEA_HOME'] = path.join(tmp, 'home');
  process.env['LINEA_MODE'] = 'offline';
  delete process.env['LINEA_TOKEN'];
  fs.mkdirSync(process.env['LINEA_HOME'], { recursive: true });
});
afterEach(() => {
  process.chdir(cwd0);
  process.env = { ...savedEnv };
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sh = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runShell(argv, { write: (s: string) => out.push(s) } as never, { write: (s: string) => err.push(s), isTTY: false } as never);
  return { code, out: out.join(''), err: err.join('') };
};

describe('did you mean', () => {
  it('measures a swapped pair of letters as one mistake', () => {
    expect(distance('prodcut', 'product')).toBe(1);
    expect(distance('lst', 'list')).toBe(1);
    expect(closest('prodct', ['product', 'push', 'status'])).toEqual(['product']);
    expect(closest('xyzzy', ['product', 'push'])).toEqual([]);
  });

  it('says the nearest command, the nearest verb, where an old name went, and the nearest flag', async () => {
    expect((await sh('prodct', 'list')).err).toContain('Did you mean: product?');
    expect((await sh('line', 'lst')).err).toContain('Did you mean: line list?');
    const moved = await sh('browse');
    expect(moved.code).toBe(2);
    expect(moved.err).toContain('is now: open --web');
    expect((await sh('fm', 'metric', 'x')).err).toContain('fm analyze --metric');
    expect((await sh('publish')).err).toContain('module publish --all');
    const flag = await sh('line', 'new', 'x', '--kiond', 'plain');
    expect(flag.code).toBe(2);
    expect(flag.err).toContain('Did you mean: --kind?');
  });
});

describe('help', () => {
  it('a command explains itself with --help before anything asks for a sign-in', async () => {
    process.env['LINEA_MODE'] = 'server';
    const r = await sh('product', 'pipeline', '--help');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/product pipeline —/);
    expect(r.out).toMatch(/with the LINEA server only/);
    const flags = await sh('line', 'new', '--help');
    expect(flags.out).toMatch(/--kind modular\|project\|plain\s+what it is made of/);
    expect(flags.out).toMatch(/Examples:/);
  });

  it('a noun alone lists its verbs, and the one page of help fits a screen without names touching their text', () => {
    expect(nounHelp('line')).toMatch(/line graph\s+The modules/);
    const page = helpText([], { baseUrl: 'http://x.invalid', authed: false, mode: 'offline', workdir: tmp, cwd: tmp });
    expect(page.split('\n').length).toBeLessThan(30);
    expect(page).toMatch(/line\s+list\|/);
    expect(page).toMatch(/module\|metamodel list\|/);
    for (const line of page.split('\n')) expect(line).not.toMatch(/\S{14,}[A-Z][a-z]+ [a-z]+ [a-z]+ [a-z]+/);
  });

  it('lists none of what was folded into another command, and every listed one has a short summary', () => {
    const listed = visibleCommands().map((c) => c.name);
    for (const gone of ['browse', 'reveal', 'copy', 'terminal', 'publish', 'server', 'fm metric', 'reconcile', 'namespaces']) expect(listed).not.toContain(gone);
    expect(listed).toEqual(expect.arrayContaining(['view', 'line graph', 'module graph', 'metamodel graph', 'admin namespaces']));
    for (const c of allCommands().filter((c) => !c.hidden)) expect(c.summary.length).toBeLessThanOrEqual(75);
  });

  it('reads the flags of a command: a name, what it takes, a note, and the values it can have', () => {
    expect(parseFlagSpec('--kind modular|project|plain (what it is made of)')).toEqual({ name: '--kind', arg: 'modular|project|plain', desc: 'what it is made of', values: ['modular', 'project', 'plain'] });
    expect(parseFlagSpec('--dir folder')).toEqual({ name: '--dir', arg: 'folder' });
    expect(parseFlagSpec('--print')).toEqual({ name: '--print' });
  });
});

describe('the three kinds of line', () => {
  it('line new --kind makes a modular, a project and a plain line; a project takes metamodels of the workspace', async () => {
    const ws = seededWorkspace(path.join(tmp, 'ws'));
    process.chdir(ws);
    await sh('metamodel', 'new', 'datamodel');
    const modular = await sh('line', 'new', 'a', '--kind', 'modular');
    expect(modular.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(ws, 'a', 'spl.json'), 'utf8'))).toMatchObject({ kind: 'modular' });
    process.chdir(ws);
    const project = await sh('line', 'new', 'b', '--kind', 'project', '--metamodels', 'datamodel');
    expect(project.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(ws, 'b', 'spl.json'), 'utf8'))).toMatchObject({ kind: 'project', metamodels: { 'file:metamodels/datamodel': expect.stringMatching(/^\^\d/) } });
    process.chdir(ws);
    expect((await sh('line', 'new', 'c', '--kind', 'plain')).code).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(ws, 'c', 'spl.json'), 'utf8'))).toMatchObject({ kind: 'plain' });
    process.chdir(ws);
    expect((await sh('line', 'new', 'd', '--kind', 'bogus')).out + (await sh('line', 'new', 'd', '--kind', 'bogus')).err).toContain('--kind is one of');
    const mixed = await sh('line', 'new', 'e', '--modules', 'x', '--kind', 'plain');
    expect(mixed.code).toBe(1);
    expect(mixed.out + mixed.err).toContain('Only a line made of modules has modules');
    const ghost = await sh('line', 'new', 'f', '--kind', 'project', '--metamodels', 'nope');
    expect(ghost.err).toMatch(/No metamodel "nope"/);
  });

  it('module new --requires writes what it needs, and module graph draws it', async () => {
    const ws = seededWorkspace(path.join(tmp, 'ws'));
    process.chdir(ws);
    await sh('metamodel', 'new', 'datamodel');
    await sh('module', 'new', 'users', '--requires', 'datamodel');
    await sh('module', 'new', 'auth', '--requires', 'users');
    const manifest = JSON.parse(fs.readFileSync(path.join(ws, 'modules', 'auth', '.linea', 'module.json'), 'utf8'));
    expect(manifest.requires.modules).toEqual({ 'file:modules/users': '*' });
    const graph = await sh('module', 'graph', 'auth', '--json');
    const data = JSON.parse(graph.out) as { nodes: { label: string }[]; edges: { source: string; target: string }[] };
    expect(data.nodes.map((n) => n.label).sort()).toEqual(['auth v0.1.0', 'datamodel', 'users']);
    expect(data.edges).toContainEqual({ source: '__spl__', target: 'file:modules/users', cycle: false });
    expect((await sh('module', 'new', 'bad', '--requires', 'ghost')).err).toMatch(/No module or metamodel "ghost"/);
    const text = await sh('module', 'graph', 'auth');
    expect(text.out).toMatch(/auth v0\.1\.0.*users v0\.1\.0.*datamodel/s);
    expect(text.out).toContain('used by: no line of this workspace');
  });

  it('line graph draws what a line uses, in boxes or as a tree', async () => {
    const ws = seededWorkspace(path.join(tmp, 'ws'));
    process.chdir(ws);
    await sh('module', 'new', 'users');
    await sh('line', 'new', 'gis', '--modules', 'users');
    process.chdir(path.join(ws, 'gis'));
    const boxes = await sh('line', 'graph');
    expect(boxes.code).toBe(0);
    expect(boxes.out).toMatch(/┌.*┐/);
    expect(boxes.out).toMatch(/■ gis.*● users/s);
    const tree = await sh('line', 'graph', '--tree');
    expect(tree.out).toMatch(/■ gis\n.*─ ● users/);
    const show = await sh('line', 'show');
    expect(show.out).toContain('Graph:');
  });
});

describe('the dependency graph', () => {
  const packages = [
    { kind: 'module' as const, name: 'auth', version: '1.0.0', location: 'a', requiredBy: ['spl'] },
    { kind: 'module' as const, name: 'maps', version: '1.0.0', location: 'm', requiredBy: ['spl'] },
    { kind: 'module' as const, name: 'users', version: '1.0.0', location: 'u', requiredBy: ['a', 'm'] },
    { kind: 'metamodel' as const, name: 'datamodel', version: '1.0.0', location: 'd', requiredBy: ['u', 'm'] },
  ];

  it('marks what the line chose, what was brought in, and leaves out an arrow another path already says', () => {
    const g = buildDepGraph({ splName: 'gis', packages, chosen: { a: '^1.0.0', m: '*' } });
    const status = Object.fromEntries(g.nodes.map((n) => [n.label, n.status]));
    expect(status).toMatchObject({ gis: 'spl', auth: 'chosen', maps: 'chosen', users: 'missing', datamodel: 'resolved' });
    // maps → datamodel is said by maps → users → datamodel
    expect(g.edges.find((e) => e.source === 'm' && e.target === 'd')?.redundant).toBe(true);
    expect(graphData(g).edges.some((e) => e.source === 'm' && e.target === 'd')).toBe(false);
  });

  it('says where each node is, moves between them with the arrows, and finds the one under a click', () => {
    const g = buildDepGraph({ splName: 'gis', packages, chosen: { a: '*', m: '*' } });
    const boxes = drawGraph(g, 120, { selected: 'u' });
    expect(boxes.hits.map((h) => h.id).sort()).toEqual(['__spl__', 'a', 'd', 'm', 'u'].sort());
    // only the selected node is drawn on its colour
    const inverse = boxes.lines.flat().filter((s) => s.inverse);
    expect(inverse.map((s) => s.text.trim())).toEqual(['◆ users v1.0.0']);
    // right is the next layer, down the next box of the same layer, left goes back
    expect(neighbour(boxes.hits, SPL_ID, 'right', 'layers')).toMatch(/^[am]$/);
    expect(neighbour(boxes.hits, 'a', 'down', 'layers')).toBe('m');
    expect(neighbour(boxes.hits, 'm', 'up', 'layers')).toBe('a');
    expect(neighbour(boxes.hits, 'u', 'left', 'layers')).toMatch(/^[am]$/);
    expect(neighbour(boxes.hits, 'u', 'right', 'layers')).toBe('d');
    expect(neighbour(boxes.hits, 'd', 'right', 'layers')).toBe('d');
    const at = boxes.hits.find((h) => h.id === 'u')!;
    expect(hitAt(boxes.hits, at.line + 1, at.col + 2)).toBe('u');
    expect(hitAt(boxes.hits, at.line + 1, at.col + at.width)).not.toBe('u');

    // the tree: a line each, a package named again is not a second place
    const tree = drawGraph(g, 30, { selected: 'm' });
    expect(tree.style).toBe('tree');
    expect(tree.hits.filter((h) => h.id === 'u')).toHaveLength(1);
    expect(neighbour(tree.hits, SPL_ID, 'down', 'tree')).toBe('a');
    expect(neighbour(tree.hits, 'u', 'left', 'tree')).toBe('a');
    expect(neighbour(tree.hits, 'a', 'right', 'tree')).toBe('u');
  });

  it('draws layers of boxes when they fit, a tree when they do not, and names a cycle', () => {
    const g = buildDepGraph({ splName: 'gis', packages, chosen: { a: '*', m: '*' } });
    const boxes = drawGraph(g, 120);
    expect(boxes.style).toBe('layers');
    expect(plainText(boxes.lines)).toMatch(/■ gis.*● auth.*◆ users.*○ datamodel/s);
    const narrow = drawGraph(g, 30);
    expect(narrow.style).toBe('tree');
    expect(plainText(narrow.lines)).toMatch(/└─ ● maps v1.0.0\n {3}└─ ◆ users v1.0.0 {2}↩ above/);

    const cycle = buildDepGraph({ splName: 'x', chosen: { a: '*' }, messages: ['Circular requirement: a@1.0.0 -> b@1.0.0 -> a@1.0.0'] });
    expect(cycle.cycle).toBe(true);
    expect(cycle.nodes.find((n) => n.id === 'b')?.status).toBe('cycle');
    expect(plainText(drawGraph(cycle, 100).lines)).toContain('closes the circle');
    expect(buildDepGraph({ splName: 'empty' }).nodes).toEqual([]);
  });
});

describe('highlighting', () => {
  it('knows the kind of a file by its name', () => {
    expect(filetypeOf('src/app.tsx')).toBe('typescriptreact');
    expect(filetypeOf('a/b/model.uvl')).toBe('uvl');
    expect(filetypeOf('grammar.langium')).toBe('langium');
    expect(filetypeOf('Dockerfile')).toBe('dockerfile');
    expect(filetypeOf('config.yml')).toBe('yaml');
    expect(filetypeOf('App.vue')).toBe('html');
    expect(filetypeOf('data.xml')).toBe('html');
    expect(filetypeOf('run.sh')).toBe('bash');
    expect(filetypeOf('notes.txt')).toBeUndefined();
    expect(kindOfGroup('keyword.control')).toBe('keyword');
    expect(kindOfGroup('string.special.key')).toBe('property');
    expect(kindOfGroup('spell')).toBeUndefined();
  });

  it('colours UVL, Langium, YAML and the rest by their own rules', () => {
    const kinds = (ranges: [number, number, string][], text: string) => ranges.map(([s, e, k]) => `${k}:${text.slice(s, e)}`);
    const model = 'features\n\tShop {abstract}\n\t\tmandatory\n\t\t\tCart\nconstraints\n\tCart => Shop // c';
    expect(kinds(uvl(model), model)).toEqual(expect.arrayContaining(['keyword:features', 'function:Shop', 'attribute:{abstract}', 'keyword:mandatory', 'keyword:constraints', 'operator:=>', 'comment:// c']));
    const grammar = "grammar Shop\nentry Model: items+=Item*;\nterminal ID: /[a-z]+/;\n// c";
    expect(kinds(langium(grammar), grammar)).toEqual(expect.arrayContaining(['keyword:grammar', 'keyword:entry', 'function:Model', 'keyword:terminal', 'comment:// c']));
    const doc = 'name: shop # c\nport: 80\nok: true';
    expect(kinds(yaml(doc), doc)).toEqual(expect.arrayContaining(['property:name', 'property:port', 'number:80', 'constant:true', 'comment:# c']));
    const other = 'a = "x" # c\nurl = http://x//y';
    expect(kinds(generic(other), other)).toEqual(expect.arrayContaining(['string:"x"', 'comment:# c']));
    // a `//` inside an address is not a comment
    expect(kinds(generic(other), other)).not.toContain('comment://y');
  });

  it('splits a file into lines of coloured pieces (tree-sitter for what has a grammar)', async () => {
    try {
      const ts = await highlightLines('const a = "x"; // c\nlet b = 2;', 'a.ts');
      expect(ts).toHaveLength(2);
      expect(ts[0]!.map((p) => `${p.kind}:${p.text}`)).toEqual(expect.arrayContaining(['keyword:const', 'string:"x"', 'comment:// c']));
      expect(ts[1]!.map((p) => p.kind)).toContain('number');
      expect(ts.flat().map((p) => p.text).join('')).toBe('const a = "x"; // c' + 'let b = 2;');
      const json = await highlightLines('{"a": [1, true]}', 'a.json');
      expect(json[0]!.map((p) => p.kind)).toEqual(expect.arrayContaining(['property', 'number']));
      const java = await highlightLines('class A { int f() { return 1; } }', 'A.java');
      expect(java[0]!.map((p) => p.kind)).toEqual(expect.arrayContaining(['keyword', 'number']));
      const yml = await highlightLines('name: shop # c\nok: true', 'a.yaml');
      expect(yml[0]!.map((p) => `${p.kind}:${p.text}`)).toEqual(expect.arrayContaining(['property:name', 'comment:# c']));
      expect(yml[1]!.map((p) => p.kind)).toContain('constant');
      // no grammar and no rules of its own: plain text stays plain
      expect((await highlightLines('hello world', 'a.txt'))[0]).toEqual([{ text: 'hello world', kind: 'plain' }]);
    } finally {
      await stopHighlighting();
    }
  });

  it('starts tree-sitter again after a start that failed (a renderer that goes destroys the client while it starts)', async () => {
    const core = await import('@opentui/core');
    await stopHighlighting();
    await core.destroyTreeSitterClient();
    const doomed = core.getTreeSitterClient();
    const start = doomed.initialize.bind(doomed);
    doomed.initialize = () => {
      const starting = start();
      void core.destroyTreeSitterClient();
      return starting;
    };
    const kinds = async (): Promise<string[]> => (await highlightLines('{"a": 1}', 'a.json'))[0]!.map((p) => p.kind);
    try {
      expect(await kinds()).not.toContain('property');
      expect(await kinds()).toContain('property');
    } finally {
      await stopHighlighting();
    }
  });

  it('view prints a file with its line numbers when asked, and a range of it; the window opens it in the panel', async () => {
    const ws = seededWorkspace(path.join(tmp, 'ws'));
    fs.writeFileSync(path.join(ws, 'a.json'), '{\n  "a": 1,\n  "b": 2\n}\n');
    process.chdir(ws);
    const all = await sh('view', 'a.json', '--numbers');
    expect(all.code).toBe(0);
    expect(all.out.trimEnd()).toBe('1 │ {\n2 │   "a": 1,\n3 │   "b": 2\n4 │ }');
    expect((await sh('view', 'a.json', '--lines', '2-3', '--numbers')).out.trimEnd()).toBe('2 │   "a": 1,\n3 │   "b": 2');
    expect((await sh('view', 'a.json')).out.trimEnd()).toBe('{\n  "a": 1,\n  "b": 2\n}');
    expect((await sh('view', 'missing.ts')).err).toMatch(/No file "missing.ts"/);
    expect((await sh('view', '.')).out).toMatch(/is a folder/);
    fs.writeFileSync(path.join(ws, 'bin.dat'), Buffer.from([1, 0, 2]));
    expect((await sh('view', 'bin.dat')).out).toMatch(/not a text file/);
    // in the window it goes to the code panel
    const shown: [string, number | undefined][] = [];
    const { execute } = await import('../src/commands/dispatch.js');
    const outcome = await execute({
      tokens: ['view', 'a.json:3'],
      session: { baseUrl: 'http://x.invalid', authed: false, mode: 'offline', workdir: ws, cwd: ws, interactive: true },
      hooks: { updateSession: () => {}, setStatus: () => {}, print: () => {}, clear: () => {}, exit: () => {}, showFile: (f, l) => shown.push([f, l]) },
    });
    expect(outcome.code).toBe(0);
    expect(shown).toEqual([[path.join(ws, 'a.json'), 3]]);
  });
});

describe('what you typed before', () => {
  it('is kept between runs, without repeats or secrets', () => {
    expect(loadHistory()).toEqual([]);
    appendHistory('line list');
    appendHistory('line list');
    appendHistory('login gitlab --token abc');
    appendHistory('check');
    expect(loadHistory()).toEqual(['line list', 'check']);
  });
});

describe('graph without metamodels', () => {
  it('--no-metamodels leaves them out of the drawing and of --json', async () => {
    const ws = seededWorkspace(path.join(tmp, 'ws'));
    process.chdir(ws);
    await sh('metamodel', 'new', 'datamodel');
    await sh('module', 'new', 'users', '--requires', 'datamodel');
    const all = JSON.parse((await sh('module', 'graph', 'users', '--json')).out) as { nodes: unknown[] };
    const modules = JSON.parse((await sh('module', 'graph', 'users', '--json', '--no-metamodels')).out) as { nodes: unknown[] };
    expect(all.nodes).toHaveLength(2);
    expect(modules.nodes).toHaveLength(1);
  });
});

describe('the feature metamodel of a new workspace', () => {
  it('init copies it from the metamodels repository when there is one, and a new line takes it from the git host when there is not', async () => {
    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    process.chdir(empty);
    process.env['LINEA_METAMODELS_DIR'] = path.join(tmp, 'nowhere');
    expect((await sh('init', path.join(tmp, 'w1'))).out).toMatch(/feature metamodel is not here: a new line takes it from the git host/);
    process.chdir(path.join(tmp, 'w1'));
    expect((await sh('line', 'new', 'x')).code).toBe(0);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, 'w1', 'x', 'spl.json'), 'utf8')).metamodels)).toEqual(['gitlab:linea/metamodels/featuremodel']);

    const repo = path.join(tmp, 'linea-metamodels');
    for (const name of ['common', 'featuremodel']) {
      fs.mkdirSync(path.join(repo, 'metamodels', name), { recursive: true });
      fs.writeFileSync(path.join(repo, 'metamodels', name, 'metamodel.json'), JSON.stringify({ name, version: '0.1.0' }));
    }
    process.env['LINEA_METAMODELS_DIR'] = repo;
    const made = await sh('init', path.join(tmp, 'w2'));
    expect(made.out).toMatch(/Copied the feature metamodel \(common, featuremodel\)/);
    process.chdir(path.join(tmp, 'w2'));
    expect((await sh('line', 'new', 'x')).code).toBe(0);
  });
});

describe('the same verbs for every noun', () => {
  it('spl, product, module and metamodel all list, show, new, delete, check and open', () => {
    const names = new Set(visibleCommands().map((c) => c.name));
    for (const noun of ['line', 'product', 'module', 'metamodel']) {
      for (const verb of ['list', 'show', 'new', 'delete', 'check', 'open']) expect(names.has(`${noun} ${verb}`)).toBe(true);
    }
    // what is of one noun only stays under it
    for (const name of ['line add', 'line update', 'product features', 'product generate', 'module publish', 'metamodel publish', 'line graph', 'module graph']) expect(names.has(name)).toBe(true);
  });

  it('a noun verb does what the bare one does where you are, and says the noun in its help', async () => {
    const ws = seededWorkspace(path.join(tmp, 'ws'));
    process.chdir(ws);
    await sh('line', 'new', 'gis');
    process.chdir(path.join(ws, 'gis'));
    expect((await sh('line', 'check')).out).toBe((await sh('check')).out);
    expect((await sh('line', 'check', '--help')).out).toMatch(/^line check —/);
    await sh('module', 'new', 'users');
    expect((await sh('module', 'delete', 'users')).out).toMatch(/Run it again with --yes/);
    expect((await sh('module', 'delete', 'users', '--yes')).out).toMatch(/Deleted module users/);
    expect(fs.existsSync(path.join(ws, 'modules', 'users'))).toBe(false);
  });
});
