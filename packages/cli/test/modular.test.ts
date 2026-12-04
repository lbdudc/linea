import { withFeatureMetamodel } from './helpers.js';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getCommand } from '../src/commands/registry.js';
import type { CommandContext, Session } from '../src/commands/types.js';
import { createLocalProduct, generateLocalProduct, localProductDir, readLocalModelAsUvl } from '../src/core/workspace.js';
import {
  checkLocalLine,
  checkLocalProductModels,
  createLocalModularLine,
  createLocalPackage,
  getLocalLineModules,
  listLocalPackages,
  readLocalProductModels,
  seedLocalProductModels,
  setLocalLineModules,
} from '../src/core/workspace.js';

// LOCAL mode of a line made of modules, over real folders and the real linea-core and bango (nothing is mocked).

const DATAMODEL = `grammar Datamodel

// Data model: entities, with fields that may point at other entities
entry Model: 'datamodel' name=ID? (entities+=Entity)*;

Entity: 'entity' name=ID '{' (fields+=Field)* '}';

Field: 'field' name=ID ('->' target=[Entity:ID])?;

terminal ID: /[_a-zA-Z][\\w_-]*/;
hidden terminal WS: /\\s+/;
`;

let workdir: string;
let home: string | undefined;

beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-cli-modular-'));
  withFeatureMetamodel(workdir);
  // nothing stored: these tests are about the workspace, and never ask the git host of whoever runs them
  home = process.env['LINEA_HOME'];
  process.env['LINEA_HOME'] = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-cli-modular-home-'));
});
afterEach(() => {
  fs.rmSync(workdir, { recursive: true, force: true });
  if (home === undefined) delete process.env['LINEA_HOME'];
  else process.env['LINEA_HOME'] = home;
});

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

/** A metamodel and a module that uses it and offers a model, in the workspace. */
// (the workspace also holds the feature metamodel every line is made of, and what it needs: those are not what these tests are about)
const SEEDED = ['common', 'featuremodel'];
const own = () => listLocalPackages(workdir).filter((p) => !SEEDED.includes(p.name));

function seedWorkspace() {
  const mm = createLocalPackage({ workdir, kind: 'metamodel', name: 'datamodel' });
  write(path.join(mm.dir, 'grammars', 'datamodel.langium'), DATAMODEL);

  const mod = createLocalPackage({ workdir, kind: 'module', name: 'user-management' });
  write(
    path.join(mod.dir, '.linea', 'module.json'),
    JSON.stringify({
      name: 'user-management',
      version: '0.1.0',
      requires: { modules: {}, metamodels: { [mm.location]: '^0.1.0' } },
      offers: { datamodel: 'models/datamodel.instance' },
    }),
  );
  write(path.join(mod.dir, '.linea', 'model.uvl'), 'features\n\tUserManagement\n\t\toptional\n\t\t\tProfile\n');
  write(path.join(mod.dir, 'models', 'datamodel.instance'), 'datamodel um\n\nentity UM_User {\n  field login\n}\n');
  write(path.join(mod.dir, '.linea', 'config', 'transformation.js'), 'registerMetamodelProcessor(function (ret, input) {\n  ret.data.models = input.modelsByMetamodel;\n});\n');
  write(
    path.join(mod.dir, 'code', 'server', 'users.js'),
    '/*% if (feature.Profile) { %*/\nexport const profile = true;\n/*% } %*/\nexport const models = /*%= JSON.stringify(data.models) %*/;\n',
  );
  return { mm, mod };
}

const spec = (name: string, features: string[]) => ({
  basicData: { name, version: '0.0.0', languages: ['en'] },
  dataModel: { cells: [] },
  features,
  statics: [],
});

describe('packages', () => {
  it('lists what the workspace holds, with versions', () => {
    seedWorkspace();
    expect(own().map((p) => `${p.kind}:${p.name}@${p.version}`)).toEqual([
      'module:user-management@0.1.0',
      'metamodel:datamodel@0.1.0',
    ]);
  });

  it('refuses a name that is not valid, and a folder that is taken', () => {
    expect(() => createLocalPackage({ workdir, kind: 'module', name: 'a b' })).toThrow(/not a valid name/);
    createLocalPackage({ workdir, kind: 'module', name: 'taken' });
    expect(() => createLocalPackage({ workdir, kind: 'module', name: 'taken' })).toThrow(/already exists/);
  });

  it('does not list folders that are not packages', () => {
    fs.mkdirSync(path.join(workdir, 'modules', 'junk'), { recursive: true });
    write(path.join(workdir, 'modules', 'broken', '.linea', 'module.json'), '{');
    expect(own()).toEqual([]);
  });
});

describe('a line made of modules', () => {
  it('resolves what the modules need, checks it, and writes the lockfile', async () => {
    const { mod } = seedWorkspace();
    const line = createLocalModularLine({ workdir, name: 'gis' });
    expect((await getLocalLineModules(workdir, line.dir)).modules).toEqual({});

    const { resolved } = await setLocalLineModules(workdir, line.dir, { [mod.location]: '^0.1.0' });
    expect(resolved.metamodels.map((m) => m.manifest.name)).toContain('datamodel');
    const lock = JSON.parse(fs.readFileSync(path.join(line.dir, 'linea.lock.json'), 'utf8')) as { packages: Record<string, unknown> };
    expect(Object.keys(lock.packages)).toEqual(expect.arrayContaining(['file:metamodels/datamodel', 'file:modules/user-management']));

    const view = await getLocalLineModules(workdir, line.dir);
    expect(view.packages.map((p) => p.name)).toEqual(expect.arrayContaining(['user-management', 'datamodel']));
    expect(readLocalModelAsUvl(line.dir)).toContain('Profile');
  });

  it('does not save modules that do not fit', async () => {
    const { mod } = seedWorkspace();
    write(path.join(mod.dir, 'models', 'datamodel.instance'), 'datamodel um\n\nentity A {\n  field f -> Nowhere\n}\n');
    const line = createLocalModularLine({ workdir, name: 'gis' });
    await expect(setLocalLineModules(workdir, line.dir, { [mod.location]: '^0.1.0' })).rejects.toThrow(/do not fit together/);
    expect(JSON.parse(fs.readFileSync(path.join(line.dir, 'spl.json'), 'utf8')).modules).toEqual({});
    const { report } = await checkLocalLine(workdir, line.dir, { [mod.location]: '^0.1.0' });
    expect(report.ok).toBe(false);
  });
});

describe('products of a modular line', () => {
  it('start with a model of each metamodel, are checked against the modules, and are generated with them', async () => {
    const { mod } = seedWorkspace();
    const line = createLocalModularLine({ workdir, name: 'gis' });
    await setLocalLineModules(workdir, line.dir, { [mod.location]: '^0.1.0' });

    // (a feature selection is checked against the composed feature model when the product is checked, not when it is made)
    const created = createLocalProduct({ lineDir: line.dir, spec: spec('Shop', ['Gis', 'Profile']) });

    expect(await seedLocalProductModels(workdir, line.dir, created.dir)).toContain(path.join('.linea', 'models', 'datamodel.datamodel'));
    expect((await checkLocalProductModels(workdir, line.dir, created.dir)).ok).toBe(true);

    // a model may refer to what a module offers (read-only)
    write(path.join(created.dir, '.linea', 'models', 'datamodel.datamodel'), 'datamodel shop\n\nentity Order {\n  field owner -> UM_User\n}\n');
    const checked = await checkLocalProductModels(workdir, line.dir, created.dir);
    expect(checked.ok).toBe(true);
    expect(checked.offered.map((o) => o.origin)).toEqual(['user-management']);

    // the product's feature selection is a model of its own now (the features of the spec are where it starts)
    write(path.join(created.dir, '.linea', 'models', 'featureselection.featureselection'), 'selection of Gis {\n  select UserManagement\n  select Profile\n}\n');
    const { outputDir, version } = await generateLocalProduct(line.dir, 'Shop');
    expect(version).toBe('0.0.1');
    const users = fs.readFileSync(path.join(outputDir, 'server', 'users.js'), 'utf8');
    expect(users).toContain('export const profile = true;');
    expect(users).toContain('Order');
    expect(Object.keys(readLocalProductModels(created.dir))).toContain('datamodel');

    // ...and a model that does not fit stops generation
    write(path.join(created.dir, '.linea', 'models', 'datamodel.datamodel'), 'datamodel shop\n\nentity Order {\n  field owner -> Nobody\n}\n');
    await expect(generateLocalProduct(line.dir, 'Shop')).rejects.toThrow(/does not fit its SPL/);
  });

  it('a folder that is not a line is refused: no models are seeded', async () => {
    const plain = path.join(workdir, 'plain');
    fs.mkdirSync(plain, { recursive: true });
    await expect(seedLocalProductModels(workdir, plain, path.join(plain, 'P'))).rejects.toThrow(/not a line made of modules/);
  });
});

describe('commands', () => {
  // signed out, so nothing is made on LINEA: the folders are what is worked on
  const session = (patch: Partial<Session> = {}): Session => ({ baseUrl: '', authed: false, workdir, cwd: workdir, ...patch });
  const run = async (name: string, args: string[], s: Session) => {
    const patches: Partial<Session>[] = [];
    const ctx: CommandContext = {
      args,
      rest: args.join(' '),
      session: s,
      updateSession: (patch) => {
        patches.push(patch);
        Object.assign(s, patch);
      },
      setStatus: () => undefined,
      print: () => undefined,
      clear: () => undefined,
      exit: () => undefined,
    };
    const output = await getCommand(name)!.run(ctx);
    return { output, patches };
  };

  it('drive the whole flow: packages, a modular line, modules, a check', async () => {
    const s = session();
    expect((await run('module list', [], s)).output).toContain('No modules');
    await run('metamodel new', ['sensors', 'Sensors'], s);
    await run('module new', ['monitoring'], s);
    expect((await run('metamodel list', [], s)).output).toMatch(/^ {2}sensors\s+here only\s+v0\.1\.0$/m);

    // the module needs the metamodel (edited by hand, as a user would)
    const manifest = path.join(workdir, 'modules', 'monitoring', '.linea', 'module.json');
    const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    parsed.requires.metamodels['file:metamodels/sensors'] = '^0.1.0';
    fs.writeFileSync(manifest, JSON.stringify(parsed));

    const made = await run('line new', ['stations', '--local'], s);
    expect(made.output).toContain('Created stations');
    // the session is in the new line: that is what the commands that follow are about
    expect(s.cwd).toBe(path.join(workdir, 'stations'));

    expect((await run('line show', [], s)).output).toContain('No modules yet');
    expect((await run('line add', ['monitoring'], s)).output).toContain('✓ monitoring added');
    const listed = (await run('line show', [], s)).output;
    expect(listed).toContain('monitoring  ^0.1.0');
    expect(listed).toContain('metamodel  sensors  v0.1.0');
    expect((await run('check', [], s)).output).toContain('✓ The modules fit together');

    expect((await run('line remove', ['monitoring'], s)).output).toContain('✓ monitoring removed');
    expect((await run('line add', ['ghost'], s).catch((e) => String(e)))).toContain('No module "ghost"');
  });

  it('explain a module that does not fit, and fail (exit 1) so a script does not take it as done', async () => {
    const { mod } = seedWorkspace();
    write(path.join(mod.dir, 'models', 'datamodel.instance'), 'datamodel um\n\nentity A {\n  field f -> Nowhere\n}\n');
    const s = session();
    await run('line new', ['stations', '--local'], s);
    const said = await run('line add', ['user-management'], s).then(() => 'did not fail', (e) => String(e));
    expect(said).toContain('✗ They do not fit together');
    expect(said).toContain('Nowhere');
    expect(JSON.parse(fs.readFileSync(path.join(workdir, 'stations', 'spl.json'), 'utf8')).modules).toEqual({});
  });

  it('drive a project: a line of metamodels the user chooses, with no modules', async () => {
    const { mm } = seedWorkspace();
    const s = session();
    const made = await run('line new', ['stations', '--project', '--metamodels', 'datamodel', '--local'], s);
    expect(made.output).toContain('Created stations (a project)');
    expect(made.output).toContain('✓ datamodel added');
    const lineDir = path.join(workdir, 'stations');
    expect(s.cwd).toBe(lineDir);

    // spl.json says what it is: a project, its metamodels (the feature metamodel always among them), no modules
    const spl = JSON.parse(fs.readFileSync(path.join(lineDir, 'spl.json'), 'utf8'));
    expect(spl.kind).toBe('project');
    expect(spl.metamodels[mm.location]).toBe('^0.1.0');
    expect(Object.keys(spl.metamodels).some((l) => l.endsWith('featuremodel'))).toBe(true);
    expect(spl.modules).toEqual({});

    const shown = (await run('line show', [], s)).output;
    expect(shown).toContain('Line: stations (project: metamodels)');
    expect(shown).toContain('datamodel  ^0.1.0');
    expect((await run('check', [], s)).output).toContain('✓ The metamodels fit together');

    // its products start with a model of each metamodel, as those of a modular line do
    await run('product new', ['shop'], s);
    expect(readLocalProductModels(localProductDir(lineDir, 'shop'))).toHaveProperty('datamodel');
    expect((await run('product show', ['shop'], s)).output).toContain('datamodel');

    // modules are for a modular line; the feature metamodel is not one to take out
    await expect(run('line remove', ['featuremodel'], s)).rejects.toThrow(/part of every line/);
    expect((await run('line add', ['ghost'], s).catch((e) => String(e)))).toContain('No metamodel "ghost"');
    expect((await run('line remove', ['datamodel'], s)).output).toContain('✓ datamodel removed');
    expect(JSON.parse(fs.readFileSync(path.join(lineDir, 'spl.json'), 'utf8')).metamodels).not.toHaveProperty(mm.location);
  });

  it('keep a project as it was when a metamodel does not fit', async () => {
    const broken = createLocalPackage({ workdir, kind: 'metamodel', name: 'broken' });
    write(path.join(broken.dir, 'grammars', 'broken.langium'), 'grammar Broken\nentry Model: this is not langium;\n');
    const s = session();
    await run('line new', ['stations', '--project', '--local'], s);
    const file = path.join(workdir, 'stations', 'spl.json');
    const before = fs.readFileSync(file, 'utf8');
    await expect(run('line add', ['broken'], s)).rejects.toThrow(/✗ They do not fit together/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('line new --project makes the line with the metamodels that fit, and fails naming the ones that do not', async () => {
    const { mm } = seedWorkspace();
    const broken = createLocalPackage({ workdir, kind: 'metamodel', name: 'broken' });
    write(path.join(broken.dir, 'grammars', 'broken.langium'), 'grammar Broken\nentry Model: this is not langium;\n');
    const s = session();
    const said = await run('line new', ['stations', '--project', '--metamodels', 'broken,datamodel', '--local'], s).then(() => 'did not fail', (e) => String(e));
    expect(said).toContain('Created stations (a project)');
    expect(said).toContain('✗ broken:');
    expect(said).toContain('✓ datamodel added');
    expect(said).toContain('stations was made, without broken');
    const metamodels = JSON.parse(fs.readFileSync(path.join(workdir, 'stations', 'spl.json'), 'utf8')).metamodels;
    expect(metamodels).toHaveProperty(mm.location);
    expect(Object.keys(metamodels).some((l) => l.endsWith('broken'))).toBe(false);
  });

  it('make each kind of line, and refuse a mix of kinds', async () => {
    const s = session();
    await run('line new', ['a', '--kind', 'plain', '--local'], { ...s });
    await run('line new', ['b', '--kind', 'project', '--local'], { ...s });
    await run('line new', ['c', '--local'], { ...s });
    const kind = (n: string) => JSON.parse(fs.readFileSync(path.join(workdir, n, 'spl.json'), 'utf8')).kind;
    expect([kind('a'), kind('b'), kind('c')]).toEqual(['plain', 'project', 'modular']);

    await expect(run('line new', ['d', '--plain', '--project', '--local'], session())).rejects.toThrow(/one kind/);
    await expect(run('line new', ['d', '--project', '--modules', 'auth', '--local'], session())).rejects.toThrow(/Only a line made of modules has modules/);
    await expect(run('line new', ['d', '--kind', 'modular', '--metamodels', 'datamodel', '--local'], session())).rejects.toThrow(/one kind/);
    await expect(run('line new', ['d', '--kind', 'other', '--local'], session())).rejects.toThrow(/--kind is one of/);
    expect(fs.existsSync(path.join(workdir, 'd'))).toBe(false);
  });

  it('refuse to work on a line that is not made of modules', async () => {
    const s = session();
    await run('line new', ['plain', '--kind', 'plain', '--local'], s); // a classic line, and the session is in it
    await expect(run('line remove', ['monitoring'], s)).rejects.toThrow(/plain is a plain line: it has no modules or metamodels to remove/);
    await expect(run('line add', ['monitoring'], s)).rejects.toThrow(/plain line/);
  });
});
