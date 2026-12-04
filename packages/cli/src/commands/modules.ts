import fs from 'node:fs';
import path from 'node:path';
import { FEATURE_METAMODEL, LOCK_PATH, ModuleCheckError, SPL_MANIFEST_PATH, parseSplManifest, serializeLock, serializeSplManifest, type Diagnostic, type SplKind } from '@lbdudc/linea-core';
import { findContext } from '../core/context.js';
import { storedGit } from '../core/credentials.js';
import { COMPOSED_MODEL_PATH, createLocalLine, healthLocalProduct, listLocalLines, listLocalProducts, localLineKind, localProductDir } from '../core/workspace.js';
import {
  checkLocalLine,
  checkLocalPackage,
  checkLocalProductModels,
  createLocalModularLine,
  getLocalLineModules,
  listLocalPackages,
  locationOf,
  setLocalLineModules,
} from '../core/workspace.js';
import { displayPath } from '../core/workdir.js';
import { hostLocationOf, readOrigin } from '../core/gitops.js';
import { gitSettings, hostLabel, localCopyOf, remotePackages } from '../core/git.js';
import type { PackageKind, PackageSummary } from '@lbdudc/linea-git';
import type { Command, Session } from './types.js';
import { requireLine, resolveProductName, workdirOf } from './util.js';
import { changeLine } from './lineSync.js';

/**
 * The three kinds of line, as LINEA has them: `plain` (the feature metamodel only), `project` (the metamodels its user chose, besides the
 * feature metamodel) and `modular` (made of modules, which bring their metamodels). A folder whose `spl.json` cannot be read is plain.
 */
export function lineKind(lineDir: string): SplKind {
  try {
    return localLineKind(lineDir);
  } catch {
    return 'plain';
  }
}

/** How each kind is called to the person. */
export const KIND_LABEL: Record<SplKind, string> = { plain: 'plain', project: 'project: metamodels', modular: 'made of modules' };

/** Whether the products of a line have models of metamodels (a project's or the modules'), and not only a feature selection. */
export const hasPackages = (lineDir: string): boolean => lineKind(lineDir) !== 'plain';

export const plainLine = (lineDir: string, what: string): Error =>
  new Error(`${path.basename(lineDir)} is a plain line: it has no modules or metamodels${what}. Make a project (line new <name> --project) or one made of modules (line new <name>).`);

const requireLineWithPackages = (session: Session): string => {
  const lineDir = requireLine(session);
  if (!hasPackages(lineDir)) throw plainLine(lineDir, '');
  return lineDir;
};

/** The feature metamodel every line has: it is not one the user chose, and it cannot be taken out. */
export const isFeatureMetamodel = (location: string): boolean => /(^|[/:])featuremodel$/.test(location);

const readManifest = (lineDir: string) => parseSplManifest({ content: fs.readFileSync(path.join(lineDir, SPL_MANIFEST_PATH), 'utf8') });

/** The metamodels a project names directly (location -> range), besides the feature metamodel. */
export const projectMetamodels = (lineDir: string): Record<string, string> =>
  Object.fromEntries(Object.entries(readManifest(lineDir).metamodels).filter(([location]) => !isFeatureMetamodel(location)));

/**
 * Sets the metamodels of a project (what `setLocalLineModules` is for the modules of a modular line): they are resolved and checked
 * together, and only when they fit are `spl.json` and the lockfile kept. Throws `ModuleCheckError` when they do not.
 */
export async function setLocalLineMetamodels(workdir: string, lineDir: string, chosen: Record<string, string>) {
  const file = path.join(lineDir, SPL_MANIFEST_PATH);
  const before = fs.readFileSync(file, 'utf8');
  const spl = parseSplManifest({ content: before });
  // the feature metamodel stays whatever is chosen
  const feature = Object.fromEntries(Object.entries(spl.metamodels).filter(([location]) => isFeatureMetamodel(location)));
  fs.writeFileSync(file, serializeSplManifest({ spl: { ...spl, metamodels: { ...feature, ...chosen } } }));
  try {
    const { resolved, report } = await checkLocalLine(workdir, lineDir);
    if (!report.ok) throw new ModuleCheckError('The metamodels do not fit together', report.diagnostics);
    fs.writeFileSync(path.join(lineDir, LOCK_PATH), serializeLock({ lock: resolved.lock }));
    return { resolved, report };
  } catch (e) {
    fs.writeFileSync(file, before);
    // the composed feature model is of what is kept, not of what was tried
    await checkLocalLine(workdir, lineDir).catch(() => undefined);
    throw e;
  }
}

/** The newest change among the files of a folder (its `.git` and `node_modules` aside); 0 when it has none. */
function newestIn(dir: string): number {
  let newest = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    newest = Math.max(newest, e.isDirectory() ? newestIn(full) : fs.statSync(full).mtimeMs);
  }
  return newest;
}

/**
 * The feature model products choose from is kept composed in `.linea/composed-model.uvl`, and the model is edited by hand: when what it
 * is made of changed after it was composed (the line's own models, spl.json, the lockfile, or a package of the workspace it uses), it is
 * composed again, so `fm show`, `fm analyze` and `product features` see the model as it is now and not as the last `check` left it.
 * Throws when the model as it is now does not compose: what to fix is what `check` says.
 */
export async function refreshComposedModel(workdir: string, lineDir: string): Promise<void> {
  const cache = path.join(lineDir, COMPOSED_MODEL_PATH);
  const cachedAt = fs.existsSync(cache) ? fs.statSync(cache).mtimeMs : 0;
  const sources = [path.join(lineDir, 'models'), path.join(lineDir, SPL_MANIFEST_PATH), path.join(lineDir, LOCK_PATH)];
  try {
    const spl = parseSplManifest({ content: fs.readFileSync(path.join(lineDir, SPL_MANIFEST_PATH), 'utf8') });
    for (const location of [...Object.keys(spl.modules ?? {}), ...Object.keys(spl.metamodels ?? {})]) {
      if (location.startsWith('file:')) sources.push(path.resolve(workdir, location.slice('file:'.length)));
    }
  } catch {
    /* a line made before spl.json: its models are all there is */
  }
  const changedAt = Math.max(
    ...sources.map((p) => {
      try {
        return fs.statSync(p).isDirectory() ? newestIn(p) : fs.statSync(p).mtimeMs;
      } catch {
        return 0;
      }
    }),
  );
  if (cachedAt && changedAt <= cachedAt) return;
  const { report } = await checkLocalLine(workdir, lineDir);
  if (!report.ok) {
    // (`report` here is the result of the check; the lines that say each problem are made as `check` makes them)
    const problems = [...new Set(report.diagnostics.map((d) => describe(d)))];
    throw new ModuleCheckError([`The feature model of ${path.basename(lineDir)} as it is now has problems:`, ...problems].join('\n'), report.diagnostics);
  }
}

const describe = (d: Diagnostic): string => {
  const where = `${d.package.replace(/^file:/, '')}${d.file ? ` · ${d.file}` : ''}`;
  return `  ${d.severity === 'error' ? '✗' : '!'} ${where}: ${d.message}`;
};

const report = (diagnostics: readonly Diagnostic[]): string[] => [...new Set(diagnostics.map(describe))];

/** Failures of the packages are for people to read: say what is wrong, not where the exception came from. */
const explain = (error: unknown): string => {
  if (error instanceof ModuleCheckError) return ['✗ They do not fit together:', ...report(error.diagnostics)].join('\n');
  return (error as Error).message;
};

/**
 * Where a new line here takes the feature metamodel from (every line has it): the workspace's own copy when it has one (named by its
 * place on the git host when it is a copy of the host's, as the modules of the host name it), otherwise the git host's registry, as
 * LINEA does (`LINEA_FEATURE_METAMODEL` when it is not at the usual place), so nothing has to be set up first.
 */
export function featureMetamodelFor(workdir: string, env: Record<string, string | undefined> = process.env): string {
  const copy = path.join(workdir, 'metamodels', 'featuremodel');
  if (fs.existsSync(copy)) return hostLocationOf(copy) ?? locationOf('metamodel', 'featuremodel');
  const given = String(env['LINEA_FEATURE_METAMODEL'] ?? '').split(',').map((l) => l.trim()).filter(Boolean);
  const provider = (env['GIT_PROVIDER'] ?? storedGit()?.provider ?? 'gitlab').toLowerCase();
  return given.find((l) => l.startsWith(`${provider}:`)) ?? given[0] ?? FEATURE_METAMODEL.location;
}

/** Makes a new line here use the feature metamodel from where `featureMetamodelFor` says (linea-core writes the workspace's location). */
function pointFeatureMetamodel(workdir: string, lineDir: string): void {
  const location = featureMetamodelFor(workdir);
  const file = path.join(lineDir, SPL_MANIFEST_PATH);
  const spl = parseSplManifest({ content: fs.readFileSync(file, 'utf8') });
  if (location in spl.metamodels) return;
  const metamodels = Object.fromEntries(Object.entries(spl.metamodels).filter(([l]) => !isFeatureMetamodel(l)));
  fs.writeFileSync(file, serializeSplManifest({ spl: { ...spl, metamodels: { ...metamodels, [location]: FEATURE_METAMODEL.range } } }));
}

/** A new line of any kind here, with the feature metamodel from where it is (see `featureMetamodelFor`). */
function createLineHere(session: Session, name: string, kind: SplKind) {
  const workdir = workdirOf(session);
  const line = kind === 'modular' ? createLocalModularLine({ workdir, name }) : createLocalLine({ workdir, name, kind });
  pointFeatureMetamodel(workdir, line.dir);
  return line;
}

const nextIn = (session: Session, dir: string, steps: string): string => (session.interactive ? `Next: ${steps}` : `Next: cd ${displayPath(dir)}   then   ${steps}`);

/** A line made of modules, here: a folder in the workspace. The window moves into it. */
export function createModularLineHere(session: Session, name: string, updateSession: (patch: Partial<Session>) => void): string {
  const line = createLineHere(session, name, 'modular');
  updateSession({ cwd: line.dir });
  if (session.interactive) process.chdir(line.dir);
  return `✓ Created ${line.name} at ${displayPath(line.dir)}. ${nextIn(session, line.dir, 'line add <module>, product new <name>')}`;
}

/** A classic line (its own platform: a feature model and nothing else; the data model, the sensors and the rest are metamodels of modules), here. */
export function createPlainLineHere(session: Session, name: string, updateSession: (patch: Partial<Session>) => void): string {
  const line = createLineHere(session, name, 'plain');
  updateSession({ cwd: line.dir });
  if (session.interactive) process.chdir(line.dir);
  return `✓ Created ${line.name} at ${displayPath(line.dir)}. ${nextIn(session, line.dir, 'fm show, product new <name>')}`;
}

/** A project (the feature metamodel and the metamodels its user chooses, no modules), here. The window moves into it. */
export function createProjectLineHere(session: Session, name: string, updateSession: (patch: Partial<Session>) => void): string {
  const line = createLineHere(session, name, 'project');
  updateSession({ cwd: line.dir });
  if (session.interactive) process.chdir(line.dir);
  return `✓ Created ${line.name} (a project) at ${displayPath(line.dir)}. ${nextIn(session, line.dir, 'line add <metamodel>, product new <name>')}`;
}

/** The metamodels of a project: the ones it names, and everything they bring in. (What `line show` adds to a project.) */
export async function describeMetamodels(session: Session): Promise<string> {
  const lineDir = requireLine(session);
  const direct = Object.entries(projectMetamodels(lineDir));
  if (!direct.length) return 'No metamodels yet (besides the feature model). Add one with: line add <metamodel> [range]   (metamodel list shows those of your git host too)';
  const view = await getLocalLineModules(workdirOf(session), lineDir);
  const rows = view.packages.map((p) => `  metamodel  ${p.name}  v${p.version}  ← ${p.requiredBy.map((r) => r.replace(/^file:/, '')).join(', ')}`);
  return ['Direct metamodels:', ...direct.map(([location, range]) => `  ${location.replace(/^file:metamodels\//, '')}  ${range}`), '', 'Resolved (dependencies first):', ...rows].join('\n');
}

/** The modules of a modular line: the ones it names, and everything they bring in. (What `line show` adds to a line made of modules.) */
export async function describeModules(session: Session): Promise<string> {
  const lineDir = requireLine(session);
  const view = await getLocalLineModules(workdirOf(session), lineDir);
  const direct = Object.entries(view.modules);
  if (!direct.length) return 'No modules yet. Add one with: line add <module> [range]   (module list shows those of your git host too)';
  const rows = view.packages.map(
    (p) => `  ${p.kind === 'module' ? 'module   ' : 'metamodel'}  ${p.name}  v${p.version}  ← ${p.requiredBy.map((r) => r.replace(/^file:/, '')).join(', ')}`,
  );
  return ['Direct modules:', ...direct.map(([location, range]) => `  ${location.replace(/^file:modules\//, '')}  ${range}`), '', 'Resolved (dependencies first):', ...rows].join('\n');
}

/** A package named by where it is: `gitlab:group/project`, `github:owner/repo` or `file:modules/x`. */
const LOCATION = /^(gitlab|github|file):/;

/** The packages of the git host, asked once per kind for a while: `line new` adds several in a row. */
const hostPackages = new Map<PackageKind, { at: number; found: Promise<PackageSummary[]> }>();
let listOnHost = (kind: PackageKind): Promise<PackageSummary[]> => remotePackages({ settings: gitSettings(), kind });
function packagesOnHost(kind: PackageKind): Promise<PackageSummary[]> {
  const kept = hostPackages.get(kind);
  if (kept && Date.now() - kept.at < 30_000) return kept.found;
  const found = listOnHost(kind);
  hostPackages.set(kind, { at: Date.now(), found });
  // a failure is not kept: the next one asks again
  found.catch(() => hostPackages.delete(kind));
  return found;
}

/** For tests: what the git host has (undefined: ask it again), and nothing of what it said before is kept. */
export function setHostPackages(fn?: (kind: PackageKind) => Promise<PackageSummary[]>): void {
  listOnHost = fn ?? ((kind) => remotePackages({ settings: gitSettings(), kind }));
  hostPackages.clear();
}

export interface ResolvedPackage {
  /** what goes into spl.json */
  location: string;
  range: string;
  /** what to call it to the person */
  label: string;
  /** said after the result: where it was taken from */
  note?: string;
}

class AmbiguousName extends Error {}

/**
 * What a name given to `line add` / `line new` is. A location is taken as it is. A bare name is looked for on the git host first (GitLab or
 * GitHub: the one the CLI is set up for), because only those can go to LINEA with `push`, and in the workspace when the host does not have
 * it. `workspace` takes the copy of the workspace (one being worked on); `hostOnly` does not look there (a line made on LINEA);
 * `unpublished` takes a package of the host that has no version yet too (to clone it and work on it, not to use it).
 */
export async function resolvePackage(
  session: Session,
  kind: PackageKind,
  name: string,
  opts: { range?: string; workspace?: boolean; hostOnly?: boolean; unpublished?: boolean } = {},
): Promise<ResolvedPackage> {
  if (LOCATION.test(name)) return { location: name, range: opts.range ?? '*', label: name };
  const workdir = workdirOf(session);
  const local = () => listLocalPackages(workdir).find((p) => p.kind === kind && p.name === name);
  const fromWorkspace = async (pkg: { location: string; version: string; dir: string }, why: string): Promise<ResolvedPackage> => {
    const onHost = hostLocationOf(pkg.dir);
    const latest = onHost ? (await localCopyOf(workdir, onHost))?.published.at(-1) : undefined;
    if (onHost && latest) {
      return { location: onHost, range: opts.range ?? `^${latest}`, label: name, note: `  (${why}: ${onHost} v${latest}, read from its copy in your workspace)` };
    }
    return {
      location: pkg.location,
      range: opts.range ?? `^${pkg.version}`,
      label: name,
      note: `  (${why}: the copy in your workspace, ${pkg.location}. LINEA cannot use it: publish it before push.)`,
    };
  };

  if (opts.workspace) {
    const pkg = local();
    if (!pkg) throw new Error(`No ${kind} "${name}" in ${path.join(workdir, `${kind}s`)}. See: ${kind} list`);
    return fromWorkspace(pkg, 'asked for');
  }

  // no git host set up (not signed in, no token): only the workspace can have it
  let settings: ReturnType<typeof gitSettings> | undefined;
  let noHost: string | undefined;
  try {
    settings = gitSettings();
    if (settings.config.provider === 'local') noHost = 'this LINEA keeps its repositories itself, and the CLI cannot list them';
  } catch (e) {
    noHost = (e as Error).message.split('\n')[0];
  }
  if (noHost) {
    const pkg = opts.hostOnly ? undefined : local();
    if (pkg) return fromWorkspace(pkg, 'no git host to look on');
    throw new Error(`No ${kind} "${name}"${opts.hostOnly ? '' : ' in your workspace'}, and no git host to look for it on.\n  ${noHost.replace(/\.$/, '')}.\n  Or give its location: gitlab:… / github:…`);
  }

  const host = hostLabel(settings!.config.provider);
  let unreachable: string | undefined;
  let unpublished: string[] = [];
  try {
    const all = await packagesOnHost(kind);
    const named = all.filter((p) => p.name === name);
    const matches = named.length ? named : all.filter((p) => p.name.toLowerCase() === name.toLowerCase());
    const usable = matches.filter((p) => !p.unavailable && (p.latest || opts.unpublished));
    unpublished = matches.filter((p) => !usable.includes(p)).map((p) => p.location);
    if (usable.length > 1) {
      throw new AmbiguousName(
        `There is more than one ${kind} called "${name}" on ${host}: ${usable.map((p) => p.location).join(', ')}. Say which with its location (gitlab:… / github:…).`,
      );
    }
    const [one] = usable;
    if (one) {
      return { location: one.location, range: opts.range ?? (one.latest ? `^${one.latest}` : '*'), label: name, note: `  (from ${host}: ${one.location} ${one.latest ? `v${one.latest}` : 'no version published yet'})` };
    }
  } catch (e) {
    if (e instanceof AmbiguousName) throw e;
    unreachable = (e as Error).message;
  }

  if (!opts.hostOnly) {
    const pkg = local();
    if (pkg) return fromWorkspace(pkg, unreachable ? `${host} could not be asked (${unreachable.split('\n')[0]})` : `not on ${host}`);
  }
  if (unreachable) throw new Error(`Could not ask ${host} for the ${kind} "${name}": ${unreachable}`);
  if (unpublished.length) throw new Error(`The ${kind} "${name}" is on ${host} (${unpublished.join(', ')}) but has no version published to use yet.`);
  throw new Error(
    `No ${kind} "${name}" on ${host}${opts.hostOnly ? '' : ' nor in your workspace'}. See: ${kind} list --remote${opts.hostOnly ? '' : ` (and ${kind} list)`}`,
  );
}

/** The entry of spl.json that a name given to `line remove` means: its location, or the one whose last part is that name. */
function entryNamed(session: Session, lineDir: string, entries: Record<string, string>, name: string): string {
  if (name in entries) return name;
  const last = (location: string) => location.replace(/\/+$/, '').split(/[/:]/).pop() ?? location;
  const found = Object.keys(entries).filter((location) => last(location).toLowerCase() === name.toLowerCase());
  if (found.length > 1) throw new Error(`"${name}" could be ${found.join(' or ')}: say which with its location. See: line show`);
  if (found[0]) return found[0];
  const isLine = listLocalLines(workdirOf(session)).some((l) => l.name.toLowerCase() === name.toLowerCase());
  throw new Error(`${path.basename(lineDir)} does not use "${name}" directly. See: line show${isLine ? `
  ${name} is a line: to delete it from this machine, line delete ${name} --yes` : ''}`);
}

/** What `line add` of what a line has already says, instead of adding it again. */
const alreadyIn = (lineDir: string, pkg: ResolvedPackage, current: Record<string, string>): string | undefined =>
  current[pkg.location] === pkg.range ? `· ${pkg.label} is already in ${path.basename(lineDir)} (${pkg.location} ${pkg.range}). line update takes newer versions; line add ${pkg.label} <range> changes its range.` : undefined;

const withNote = (text: string, pkg: ResolvedPackage): string => [text, ...(pkg.note ? [pkg.note] : [])].join('\n');

/** `line add` in a project: a metamodel (by name, found on the git host or in the workspace, or by its location). */
async function addMetamodel(session: Session, lineDir: string, name: string, opts: { range?: string; workspace?: boolean }): Promise<string> {
  if (name === 'featuremodel' || isFeatureMetamodel(name)) return 'Every line already has the feature metamodel: there is nothing to add.';
  const pkg = await resolvePackage(session, 'metamodel', name, opts);
  if (isFeatureMetamodel(pkg.location)) return 'Every line already has the feature metamodel: there is nothing to add.';
  const current = projectMetamodels(lineDir);
  const already = alreadyIn(lineDir, pkg, current);
  if (already) return already;
  const next = { ...current, [pkg.location]: pkg.range };
  try {
    const { resolved } = await setLocalLineMetamodels(workdirOf(session), lineDir, next);
    return withNote(`✓ ${pkg.label} added. The project now uses ${resolved.metamodels.length} metamodel(s); the lockfile is up to date.`, pkg);
  } catch (e) {
    throw new Error(explain(e));
  }
}

/** `line remove` in a project: one of the metamodels it names. */
async function removeMetamodel(session: Session, lineDir: string, name: string): Promise<string> {
  if (name === 'featuremodel' || isFeatureMetamodel(name)) throw new Error('The feature metamodel is part of every line: it cannot be removed.');
  const current = projectMetamodels(lineDir);
  const location = entryNamed(session, lineDir, current, name);
  const { [location]: _removed, ...rest } = current;
  try {
    await setLocalLineMetamodels(workdirOf(session), lineDir, rest);
    return `✓ ${name} removed${location !== name ? ` (${location})` : ''}.`;
  } catch (e) {
    throw new Error(explain(e));
  }
}

const addmodule: Command = {
  name: 'line add',
  summary: 'Add a module (or a metamodel to a project); what it needs comes with it',
  description: 'Add a module to a line made of modules, or a metamodel to a project: by name (looked for on the git host, then in your workspace; --workspace takes your copy) or by location (gitlab:… / github:…); what it needs comes with it. On a line that is on LINEA too, signed in, it changes it there as well',
  usage: 'line add <module|metamodel> [range] [--workspace]',
  flags: ['--workspace (take the copy of your workspace, not the one of the git host)'],
  run: async ({ args, session }) => {
    const workspace = args.includes('--workspace');
    const [name, range] = args.filter((a) => a !== '--workspace');
    if (!name) return 'Usage: line add <module|metamodel> [range] [--workspace]';
    const opts = { workspace, ...(range ? { range } : {}) };
    const here = requireLine(session);
    if (lineKind(here) === 'project') return changeLine(session, here, 'project', () => addMetamodel(session, here, name, opts));
    if (lineKind(here) === 'plain') throw plainLine(here, ' to add to');
    const lineDir = here;
    const workdir = workdirOf(session);
    const pkg = await resolvePackage(session, 'module', name, opts);
    const current = (await getLocalLineModules(workdir, lineDir)).modules;
    const already = alreadyIn(lineDir, pkg, current);
    if (already) return already;
    const next = { ...current, [pkg.location]: pkg.range };
    return changeLine(session, lineDir, 'modular', async () => {
      try {
        const { resolved } = await setLocalLineModules(workdir, lineDir, next);
        return withNote(`✓ ${pkg.label} added. The line now uses ${resolved.modules.length} module(s) and ${resolved.metamodels.length} metamodel(s); the lockfile is up to date.`, pkg);
      } catch (e) {
        throw new Error(explain(e));
      }
    });
  },
};

const rmmodule: Command = {
  name: 'line remove',
  summary: 'Remove a module (or a metamodel from a project)',
  description: 'Remove a module from a line made of modules, or a metamodel from a project, by name or by location. On a line that is on LINEA too, signed in, it changes it there as well',
  usage: 'line remove <module|metamodel>',
  run: async ({ args, session }) => {
    const name = args[0];
    if (!name) return 'Usage: line remove <module|metamodel>';
    const here = requireLine(session);
    if (lineKind(here) === 'project') return changeLine(session, here, 'project', () => removeMetamodel(session, here, name));
    if (lineKind(here) === 'plain') throw plainLine(here, ' to remove');
    const lineDir = here;
    const workdir = workdirOf(session);
    const current = (await getLocalLineModules(workdir, lineDir)).modules;
    const location = entryNamed(session, lineDir, current, name);
    const { [location]: _removed, ...rest } = current;
    return changeLine(session, lineDir, 'modular', async () => {
      try {
        await setLocalLineModules(workdir, lineDir, rest);
        return `✓ ${name} removed${location !== name ? ` (${location})` : ''}.`;
      } catch (e) {
        throw new Error(explain(e));
      }
    });
  },
};

const check: Command = {
  name: 'check',
  summary: 'Check a line, product, module or metamodel: here, or by name',
  description: 'Check a line, a product, a module or a metamodel: the one you are in, or name it',
  usage: 'check [line|product|module|metamodel]',
  arg: 'product',
  run: async (ctx) => {
    const { args, session, data } = ctx;
    const workdir = workdirOf(session);
    const folder = findContext(session.cwd ?? process.cwd());
    const target = args.find((a) => !a.startsWith('-'));
    const lineDir = folder.line?.dir;
    const isProduct = Boolean(target && lineDir && listLocalProducts(lineDir).some((p) => p.name === target));

    // a package: the one you name (when it is not a product of the line you are in), or the one you stand in
    const localPackages = listLocalPackages(workdir);
    const asPackage = target
      ? isProduct
        ? undefined
        : localPackages.find((p) => p.name === target)
      : folder.package && !folder.line
        ? localPackages.find((p) => p.dir === folder.package!.dir) ?? { kind: folder.package.kind, name: folder.package.name, version: '?', dir: folder.package.dir, location: '', description: '' }
        : undefined;
    if (asPackage) {
      const result = await checkLocalPackage(path.dirname(path.dirname(asPackage.dir)), asPackage.kind, asPackage.name);
      data?.({ kind: asPackage.kind, name: asPackage.name, ...result });
      return [
        result.ok ? `✓ ${asPackage.kind} ${asPackage.name} v${asPackage.version} checks out.` : `✗ ${asPackage.kind} ${asPackage.name} has problems:`,
        `  brings in ${result.resolved.modules} module(s) and ${result.resolved.metamodels} metamodel(s)`,
        ...report(result.diagnostics),
      ].join('\n');
    }

    const namedLine = target && !isProduct ? listLocalLines(workdir).find((l) => l.name.toLowerCase() === target.toLowerCase()) : undefined;
    if (namedLine) return check.run({ ...ctx, args: [], session: { ...session, cwd: namedLine.dir } });
    if (target && !lineDir) throw new Error(`Nothing called "${target}": not a line, module or metamodel of ${displayPath(workdir)}.`);
    const line = requireLine(session);
    if (target && !isProduct) {
      throw new Error(`Nothing called "${target}": not a product of ${path.basename(line)}, nor a line, module or metamodel of ${displayPath(workdir)}.`);
    }

    // a plain line has no modules to check, and its products are checked against its feature model: composed anew from the file (what
    // `fm show`, `product features` and the products choose from), since that file is edited by hand
    if (!hasPackages(line)) {
      const { report: composed } = await checkLocalLine(workdir, line);
      if (!target) {
        data?.({ ok: composed.ok, diagnostics: composed.diagnostics });
        return [
          composed.ok ? `✓ The feature model of ${path.basename(line)} checks out.` : `✗ The feature model of ${path.basename(line)} has problems:`,
          ...report(composed.diagnostics),
          ...(composed.ok ? ['  Check a product with: check <product>'] : []),
        ].join('\n');
      }
      const h = await healthLocalProduct(line, target);
      data?.({ product: target, ok: h.valid, error: h.error });
      return h.valid ? `✓ The features of ${target} fit the line.` : `✗ ${target}: ${h.error ?? 'invalid'}${h.errorType ? ` [${h.errorType}]` : ''}`;
    }

    if (target) {
      const result = await checkLocalProductModels(workdir, line, localProductDir(line, target));
      const needs = result.metamodels.map((m) => `${m.name} (${m.name in result.models ? 'has a model' : 'MISSING'})`).join(', ');
      data?.({ product: target, ok: result.ok, diagnostics: result.diagnostics });
      return [
        result.ok ? `✓ The models of ${target} are valid and fit its line.` : `✗ The models of ${target} have problems:`,
        `  Needs a model of: ${needs || 'nothing'}`,
        ...report(result.diagnostics),
      ].join('\n');
    }

    const { resolved, report: result } = await checkLocalLine(workdir, line);
    data?.({ ok: result.ok, diagnostics: result.diagnostics });
    const what = lineKind(line) === 'project' ? 'metamodels' : 'modules';
    return [
      result.ok ? `✓ The ${what} fit together.` : `✗ The ${what} have problems:`,
      `  ${resolved.modules.length} module(s), ${resolved.metamodels.length} metamodel(s); products need a model of: ${result.metamodels.map((m) => m.name).join(', ') || 'nothing'}`,
      ...report(result.diagnostics),
    ].join('\n');
  },
};

/** The models of a product of a project or a line made of modules, and the metamodels it still needs one of. (What `product show` adds.) */
export async function describeProductModels(session: Session, product?: string): Promise<string> {
  const lineDir = requireLineWithPackages(session);
  const name = resolveProductName(lineDir, product);
  const productDir = localProductDir(lineDir, name);
  const result = await checkLocalProductModels(workdirOf(session), lineDir, productDir);
  const rows = result.metamodels.map((m) => {
    const file = `models/${m.name}.${m.extension}`;
    const problems = result.diagnostics.filter((d) => d.file === file && d.severity === 'error').length;
    const state = !(m.name in result.models) ? 'missing' : problems ? `${problems} error(s)` : 'ok';
    return `  ${m.name}  ${displayPath(path.join(productDir, '.linea', file))}  [${state}]`;
  });
  const offered = result.offered.map((o) => `  ${o.origin} offers a ${o.metamodel} model (read-only): ${o.package.replace(/^file:/, '')}/${o.file}`);
  return [
    rows.length ? 'Models:' : 'This line needs no models.',
    ...rows,
    ...(offered.length ? ['', 'Offered by the modules:', ...offered] : []),
    '',
    `Edit the files, then: check ${name}`,
  ].join('\n');
}

export const moduleCommands: Command[] = [addmodule, rmmodule, check];
