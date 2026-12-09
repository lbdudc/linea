import fs from 'node:fs';
import path from 'node:path';
import { clonePackage, publishFolder, type PackageKind, type PackageSummary } from '@lbdudc/linea-git';
import { flagString, parseFlags } from '../core/args.js';
import { findContext } from '../core/context.js';
import { helperCommand, linesUsing, noLineUses, readOrigin } from '../core/gitops.js';
import { gitProviderOf, gitSettings, hostLabel, remotePackages } from '../core/git.js';
import { bumpPackageVersion, changeProductFeatures, nextVersion, readLocalProductSpec } from '../core/workspace.js';
import { createLocalPackage, listLocalPackages, updateLocalLineLock } from '../core/workspace.js';
import { displayPath, resolvePath } from '../core/workdir.js';
import { modeOf, shortServer } from '../core/mode.js';
import { localPackageDetail, remotePackageDetail } from '../core/details/package.js';
import { commandNamed } from './lookup.js';
import type { Command } from './types.js';
import { GRAPH_FLAGS, packageGraphView } from './graph.js';
import { namedHere, requireLine, table, workdirOf } from './util.js';
import { hasPackages, lineKind, plainLine, refreshComposedModel, resolvePackage } from './modules.js';
import { changeLine } from './lineSync.js';

const readLock = (lineDir: string): Record<string, unknown> => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(lineDir, 'linea.lock.json'), 'utf8')) as { packages?: Record<string, unknown> }).packages ?? {};
  } catch {
    return {};
  }
};
import { removeFromProductSelection, selectedFeatures, unknownFeatures, writeProductSelection } from '../core/selection.js';

interface PackageRow {
  name: string;
  version?: string;
  here: boolean;
  remote?: string;
}

const MANIFEST: Record<PackageKind, string> = { module: '.linea/module.json', metamodel: 'metamodel.json' };
const LOCATION = /^(gitlab|github):(.+)$/;

const matches = (search: string | undefined, ...fields: string[]): boolean =>
  !search || fields.some((f) => f.toLowerCase().includes(search.toLowerCase()));

function commandsFor(kind: PackageKind): Command[] {
  const noun = kind;
  const plural = `${kind}s`;

  const list: Command = {
    name: `${noun} list`,
    where: 'both',
    worksHere: true,
    summary: `Your ${plural}: those of your workspace and of the git host, side by side`,
    usage: `${noun} list [search] [--remote] [--local]`,
    flags: ['--remote (only the git host)', '--local (only your workspace)'],
    run: async ({ args, session, data }) => {
      const { positional, flags } = parseFlags(args);
      const search = positional[0];
      if (flags['remote']) {
        const settings = gitSettings();
        const found = (await remotePackages({ settings, kind })).filter((p) => matches(search, p.name, p.description, p.location));
        data?.(found);
        const registry = settings.config.registry;
        if (!found.length) {
          return registry
            ? `No ${plural}${search ? ` matching "${search}"` : ''} in the registry ${registry}. Add one with: registry add <location>`
            : `No ${plural}${search ? ` matching "${search}"` : ''} on ${hostLabel(settings.config.provider)} (a repository counts when it has the topic linea-${kind}).`;
        }
        return [...table(found.map((p) => [p.name, p.unavailable ? 'unreachable' : p.latest ? `v${p.latest}` : 'unpublished'])), '', `${noun} show <name> for details  ·  get <name> to change one`].join('\n');
      }
      const local = listLocalPackages(workdirOf(session)).filter((p) => p.kind === kind && matches(search, p.name, p.description));
      const rows = new Map<string, PackageRow>(local.map((p) => [p.name.toLowerCase(), { name: p.name, version: p.version, here: true }]));
      let host = 'the git host';
      let note = '';
      let asked = false;
      if (modeOf(session) === 'offline') note = `Offline: only the ${plural} of this machine. mode server shows the git host's too.`;
      else {
        let settings: ReturnType<typeof gitSettings> | undefined;
        try {
          settings = gitSettings();
        } catch {
          note = `Not signed in to ${shortServer(session.baseUrl)}: only the ${plural} of this machine. login shows the git host's too.`;
        }
        if (settings && settings.config.provider !== 'local') {
          host = hostLabel(settings.config.provider);
          asked = true;
          try {
            for (const p of await remotePackages({ settings, kind })) {
              if (!matches(search, p.name, p.description, p.location)) continue;
              const row = rows.get(p.name.toLowerCase()) ?? { name: p.name, here: false };
              row.remote = p.unavailable ? 'unreachable' : (p.latest ?? 'unpublished');
              rows.set(p.name.toLowerCase(), row);
            }
          } catch {
            note = `${host} did not answer: only the ${plural} of this machine.`;
          }
        }
      }
      const all = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
      data?.(all);
      if (!all.length) {
        const places = `${displayPath(workdirOf(session))}${asked && !note ? ` or on ${host}` : ''}`;
        return [`No ${plural} in ${places}${search ? ` matching "${search}"` : ''}. Create one with: ${noun} new <name>`, ...(note ? [note] : [])].join('\n');
      }
      const where = (r: PackageRow) => (r.here && r.remote ? `here + ${host}` : r.here ? 'here only' : `${host} only`);
      const version = (r: PackageRow) => (r.version ? `v${r.version}` : r.remote && /^\d/.test(r.remote) ? `v${r.remote}` : (r.remote ?? ''));
      const hints = [`${noun} show <name> for details`, ...(all.some((r) => r.remote && !r.here) ? ['get <name> brings one'] : [])];
      return [...table(all.map((r) => [r.name, where(r), version(r)])), '', hints.join('  ·  '), ...(note ? [note] : [])].join('\n');
    },
  };

  const show: Command = {
    name: `${noun} show`,
    summary: `One ${noun}: its versions, what it requires${kind === 'module' ? ', what it offers' : ''} and who uses it`,
    usage: `${noun} show <name|location> [--tab summary|requires|files|usedby|graph] [--tree] [--no-metamodels]`,
    flags: ['--tab summary|requires|files|usedby|graph (the tab the window opens on; graph: what it requires and which lines use it, drawn)', ...GRAPH_FLAGS],
    run: async (ctx) => {
      const { args, session, data, detail } = ctx;
      const { positional: words, flags: given } = parseFlags(args, { value: { tab: undefined } });
      const tab = flagString(given, 'tab');
      const target = words[0] ?? findContext(session.cwd ?? process.cwd()).package?.name;
      if (!target) return `Usage: ${noun} show <name|location>`;
      if (LOCATION.test(target)) {
        if (tab === 'graph') throw new Error(`The graph is of a ${noun} of your workspace: get ${target} first, then ${noun} show <name> --tab graph.`);
        const settings = gitSettings();
        const found = (await remotePackages({ settings, kind })).find((p) => p.location === target);
        if (!found) throw new Error(`No ${noun} at ${target} on the git host. See: ${noun} list --remote`);
        data?.(found);
        detail?.(remotePackageDetail(found, tab));
        return describeRemote(found);
      }
      const pkg = listLocalPackages(workdirOf(session)).find((p) => p.kind === kind && p.name === target);
      if (!pkg) throw new Error(`No ${noun} "${target}" in ${displayPath(workdirOf(session))}. See: ${noun} list`);
      if (tab === 'graph') return packageGraphView(ctx, pkg);
      const manifest = JSON.parse(fs.readFileSync(path.join(pkg.dir, MANIFEST[kind]), 'utf8')) as { requires?: unknown; offers?: Record<string, string> };
      const requires = manifest.requires as { modules?: Record<string, string>; metamodels?: Record<string, string> } | Record<string, string> | undefined;
      const reqModules = kind === 'module' ? ((requires as { modules?: Record<string, string> })?.modules ?? {}) : {};
      const reqMetamodels = kind === 'module' ? ((requires as { metamodels?: Record<string, string> })?.metamodels ?? {}) : ((requires as Record<string, string>) ?? {});
      const origin = readOrigin(pkg.dir);
      const users = linesUsing(workdirOf(session), pkg);
      detail?.(localPackageDetail(workdirOf(session), pkg, tab));
      data?.({ ...pkg, requires, offers: manifest.offers, usedBy: users, origin });
      const list = (rec: Record<string, string>) => Object.entries(rec).map(([k, v]) => `${k} ${v}`).join(', ') || 'nothing';
      return [
        `${kind} ${pkg.name}  v${pkg.version}${pkg.description ? `  — ${pkg.description}` : ''}`,
        `  folder:   ${displayPath(pkg.dir)}`,
        ...(origin ? [`  from:     ${origin.webUrl}`] : ['  from:     your workspace only (not published: publish it with: ' + `${noun} publish --to <group or owner>)`]),
        ...(kind === 'module' ? [`  needs:    modules: ${list(reqModules)}`, `            metamodels: ${list(reqMetamodels)}`, `  offers:   ${Object.keys(manifest.offers ?? {}).join(', ') || 'nothing'}`] : [`  needs:    ${list(reqMetamodels)}`]),
        `  used by:  ${users.length ? users.join(', ') : noLineUses(kind)}`,
      ].join('\n');
    },
  };

  const create: Command = {
    name: `${noun} new`,
    summary: `Create a ${noun} in your workspace`,
    usage: `${noun} new [name] [--requires a,b] [--desc text]`,
    flags: [`--requires a,b (what it needs: ${kind === 'module' ? 'modules and metamodels' : 'metamodels'} of your workspace, or gitlab:… / github:… locations)`, '--desc text'],
    examples: [`${noun} new ${kind === 'module' ? 'auth' : 'sensors'}`, `${noun} new ${kind === 'module' ? 'reports --requires users,datamodel' : 'sensors --requires common'}`],
    run: (ctx) => {
      const { args, session } = ctx;
      const { positional, flags } = parseFlags(args, { value: { requires: undefined, desc: undefined } });
      const name = positional[0];
      if (!name) {
        if (ctx.wizard) {
          ctx.wizard(kind);
          return '';
        }
        return `Usage: ${noun} new <name> [--requires a,b] [--desc text]`;
      }
      const workdir = workdirOf(session);
      const description = flagString(flags, 'desc') ?? positional.slice(1).join(' ');
      const wanted = (flagString(flags, 'requires') ?? '').split(',').filter(Boolean);
      // what it needs is checked before anything is written
      const local = listLocalPackages(workdir);
      const needs = wanted.map((w) => {
        if (LOCATION.test(w) || w.startsWith('file:')) return { word: w, location: w, kind: (/metamodels?\//.test(w) ? 'metamodel' : 'module') as PackageKind };
        const found = local.find((p) => p.name === w);
        if (!found) throw new Error(`No module or metamodel "${w}" in ${displayPath(workdir)}. See: module list, metamodel list (--remote for the git host)`);
        return { word: w, location: found.location, kind: found.kind };
      });
      if (kind === 'metamodel' && needs.some((n) => n.kind === 'module')) throw new Error('A metamodel can only require metamodels.');
      const pkg = createLocalPackage({ workdir, kind, name, description: description || undefined });
      if (needs.length) {
        const file = path.join(pkg.dir, MANIFEST[kind]);
        const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as { requires: Record<string, unknown> };
        if (kind === 'module') {
          manifest.requires = {
            modules: Object.fromEntries(needs.filter((n) => n.kind === 'module').map((n) => [n.location, '*'])),
            metamodels: Object.fromEntries(needs.filter((n) => n.kind === 'metamodel').map((n) => [n.location, '*'])),
          };
        } else manifest.requires = Object.fromEntries(needs.map((n) => [n.location, '*']));
        fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
      }
      return `✓ Created ${kind} ${pkg.name} (v${pkg.version}) at ${displayPath(pkg.dir)}${needs.length ? `, needing ${needs.map((n) => n.word).join(', ')}` : ''}.\n  Edit it (open ${pkg.name}), check it (check ${pkg.name}), see what it needs (${noun} show ${pkg.name} --tab graph), ${kind === 'module' ? 'use it from a line (add ' + pkg.name + '), ' : ''}publish it (${noun} publish ${pkg.name} --to <group or owner>).`;
    },
  };

  const del: Command = {
    name: `${noun} delete`,
    summary: `Delete a ${noun} from your workspace (irreversible)`,
    usage: `${noun} delete <name> --yes`,
    flags: ['--yes (really delete it)'],
    run: ({ args, session }) => {
      const { positional, flags } = parseFlags(args);
      const name = positional[0];
      if (!name) return `Usage: ${noun} delete <name> --yes`;
      const workdir = workdirOf(session);
      const pkg = listLocalPackages(workdir).find((p) => p.kind === kind && p.name === name);
      if (!pkg) throw new Error(`No ${noun} "${name}" in ${displayPath(workdir)}. See: ${noun} list`);
      const users = linesUsing(workdir, pkg);
      if (users.length) return `✗ ${name} is used by ${users.join(', ')}: take it out of them first (remove ${name}).`;
      if (!flags['yes']) return `✗ This deletes ${displayPath(pkg.dir)} from this machine and cannot be undone. Run it again with --yes: ${noun} delete ${name} --yes`;
      fs.rmSync(pkg.dir, { recursive: true, force: true });
      return `✓ Deleted ${kind} ${name} from this machine (the git host keeps its copy, if it was published).`;
    },
  };

  const clone: Command = {
    name: `${noun} clone`,
    hidden: true,
    summary: `Get a ${noun} of the git host into your workspace, to change it: by name (looked for on the git host) or by location (what get runs for a module or a metamodel)`,
    usage: `${noun} clone <name|gitlab:group/project|github:owner/repo> [--dir folder]`,
    flags: ['--dir folder'],
    run: async (ctx) => {
      const { args, session, setStatus } = ctx;
      const { positional, flags } = parseFlags(args, { value: { dir: undefined } });
      const given = positional[0];
      if (!given) return `Usage: ${noun} clone <name|gitlab:group/project|github:owner/repo> [--dir folder]   (${noun} list --remote shows them)`;
      let location = given;
      if (!LOCATION.test(given)) {
        // a name: the one of the git host (one of the workspace is here already: there is nothing to clone)
        const here = listLocalPackages(workdirOf(session)).find((p) => p.kind === kind && p.name.toLowerCase() === given.toLowerCase());
        if (here && !readOrigin(here.dir)) return `· ${here.name} is already in your workspace (${displayPath(here.dir)}): it was made here, so there is nothing to update it from`;
        if (here) return commandNamed('get').run({ ...ctx, args: [], session: { ...session, cwd: here.dir } });
        setStatus(`looking for ${given} on the git host…`);
        location = (await resolvePackage(session, kind, given, { hostOnly: true, unpublished: true })).location;
      }
      const m = LOCATION.exec(location)!;
      const settings = gitSettings();
      setStatus(`cloning ${m[2]}…`);
      const got = await clonePackage({
        provider: gitProviderOf(settings),
        token: settings.token,
        kind,
        repoPath: m[2]!,
        workdir: workdirOf(session),
        ...(flagString(flags, 'dir') ? { dest: resolvePath(flagString(flags, 'dir')!) } : {}),
        helper: helperCommand(),
        onProgress: (said) => setStatus(`cloning ${m[2]}: ${said}`),
      });
      if (got.status === 'present') return commandNamed('get').run({ ...ctx, args: [], session: { ...session, cwd: got.dir } });
      return `✓ ${kind} ${got.name} → ${displayPath(got.dir)}${got.publishRoot ? `\n  ${noun} publish puts it back under ${got.publishRoot}` : ''}\n  Edit it, then: check ${got.name}  ·  ${noun} publish ${got.name} --bump patch`;
    },
  };

  const publish: Command = {
    name: `${noun} publish`,
    summary: `Check a ${noun} and publish its version to the git host`,
    usage: `${noun} publish [name] [--all] [--bump patch|minor|major] [--to group-or-owner] [--dry-run] [--no-check]`,
    flags: ['--all (every one of your workspace, as they are)', '--bump patch|minor|major', '--to group-or-owner (GitLab: a group that exists; GitHub: the owner)', '--dry-run (say what would be published)', '--no-check'],
    examples: [`${noun} publish auth --bump minor --to my-group`, `${noun} publish --all --to my-group --dry-run`],
    run: async (ctx) => {
      const { session } = ctx;
      const { positional, flags } = parseFlags(ctx.args, { value: { bump: undefined, to: undefined } });
      const workdir = workdirOf(session);
      if (flags['all']) {
        const to = flagString(flags, 'to');
        if (!to) return `Usage: ${noun} publish --all --to <group or owner> [--dry-run]`;
        const settings = gitSettings();
        const published = await publishFolder({ provider: gitProviderOf(settings), token: settings.token, dir: workdir, root: to, kinds: [kind], dryRun: Boolean(flags['dry-run']), skipPublished: true, log: () => {} });
        if (!published.length) return `Nothing to publish: no ${noun} in ${displayPath(workdir)}.`;
        const mark = { published: '✓ published', 'already-published': '· already published', 'dry-run': '… would publish' } as const;
        return [...published.map((p) => `  ${mark[p.status]}  ${p.kind} ${p.name} v${p.version}  → ${p.path}`), '', flags['dry-run'] ? 'Dry run: nothing was written.' : 'Raise the version in a manifest to publish a new version of it.'].join('\n');
      }
      const name = positional[0] ?? findContext(session.cwd ?? process.cwd()).package?.name;
      if (!name) return `Usage: ${noun} publish <name> | --all [--bump patch|minor|major] [--to group-or-owner]`;
      const pkg = listLocalPackages(workdir).find((p) => p.kind === kind && p.name === name);
      if (!pkg) throw new Error(`No ${noun} "${name}" in ${displayPath(workdir)}. See: ${noun} list`);
      const dryRun = Boolean(flags['dry-run']);

      const root = flagString(flags, 'to') ?? readOrigin(pkg.dir)?.publishRoot;
      if (!root) {
        throw new Error(`Say where to publish it: ${noun} publish ${name} --to <group or owner>   (GitLab: a group that exists; GitHub: your user or organisation).`);
      }

      const bump = flagString(flags, 'bump');
      const next = bump ? nextVersion(pkg.version, bump) : pkg.version;

      if (!flags['no-check']) {
        const verdict = await commandNamed('check').run({ ...ctx, args: [name] });
        if (String(verdict).trimStart().startsWith('✗')) return `✗ Not published: ${name} does not pass its check (--no-check publishes anyway).\n${verdict}`;
      }
      if (bump && !dryRun) bumpPackageVersion({ dir: pkg.dir, kind, part: bump });

      const settings = gitSettings();
      const lines: string[] = [];
      const published = await publishFolder({
        provider: gitProviderOf(settings),
        token: settings.token,
        dir: path.dirname(path.dirname(pkg.dir)),
        root,
        kinds: [kind],
        only: name,
        dryRun,
        skipPublished: true,
        log: (line) => lines.push(line),
      });
      const p = published[0];
      if (!p) return `Nothing published: ${name} is not in ${displayPath(path.dirname(pkg.dir))}.`;
      const version = bump && dryRun ? `${pkg.version} → ${next}` : p.version;
      if (p.status === 'dry-run') return `… would publish ${kind} ${name} v${version} → ${p.path}\nDry run: nothing was written.`;
      if (p.status === 'already-published') return `· ${kind} ${name} v${p.version} is already published: raise the version (--bump patch) to publish a new one.`;
      return `✓ Published ${kind} ${name} v${p.version} → ${p.path}\n  Use it: add ${settings.config.provider}:${p.path}`;
    },
  };

  return [list, show, create, del, clone, publish];
}

function describeRemote(p: PackageSummary): string {
  return [
    `${p.kind} ${p.name}  ${p.latest ? `v${p.latest}` : 'unpublished'}${p.description ? `  — ${p.description}` : ''}`,
    `  location: ${p.location}`,
    `  versions: ${p.versions.map((v) => `v${v}`).join(', ') || 'none'}`,
    `  on:       ${p.webUrl}`,
    ...(p.readOnly ? ['  (listed for use: edited and published elsewhere)'] : []),
  ].join('\n');
}

// ---------------------------------------------------------------- update, product features

const splUpdate: Command = {
  name: 'update',
  summary: 'Take the newest versions the line allows and pin them',
  description: 'Take the newest versions the line’s ranges allow for its modules, and pin them. On a line that is on LINEA too, signed in, it changes it there as well',
  usage: 'update [module]',
  run: async ({ args, session, data }) => {
    const lineDir = requireLine(session);
    if (!hasPackages(lineDir)) throw plainLine(lineDir, ' to update');
    const only = args.find((a) => !a.startsWith('-'));
    const named = only ? Object.keys(readLock(lineDir)).find((location) => location === only || location.endsWith(`/${only}`) || location.endsWith(`:${only}`)) : undefined;
    return changeLine(
      session,
      lineDir,
      lineKind(lineDir) === 'project' ? 'project' : 'modular',
      async () => {
        const { changes, resolved } = await updateLocalLineLock(workdirOf(session), lineDir, only);
        data?.(changes);
        if (!changes.length) return `✓ Already on the newest versions (${resolved.modules.length} module(s), ${resolved.metamodels.length} metamodel(s)).`;
        const word = (c: { from?: string; to?: string }) => (c.from && c.to ? `${c.from} → ${c.to}` : c.to ? `new ${c.to}` : `dropped (was ${c.from})`);
        return [`✓ ${changes.length} change(s) pinned in linea.lock.json:`, ...changes.map((c) => `  ${c.location.replace(/^file:/, '')}  ${word(c)}`), '', 'Check them with: check'].join('\n');
      },
      { update: named ?? true },
    );
  },
};

const productFeatures: Command = {
  name: 'product features',
  summary: 'Show the features a product selects, or change them ',
  usage: 'product features [product] [--add A,B] [--remove C]',
  flags: ['--add A,B', '--remove C'],
  arg: 'product',
  run: async ({ args, session, data }) => {
    const { positional, flags } = parseFlags(args, { value: { add: undefined, remove: undefined } });
    const lineDir = requireLine(session);
    const name = positional[0];
    if (!name) return 'Usage: product features <product> [--add A,B] [--remove C]';
    const add = (flagString(flags, 'add') ?? '').split(',').filter(Boolean);
    const remove = (flagString(flags, 'remove') ?? '').split(',').filter(Boolean);
    if (!add.length && !remove.length) {
      const current = selectedFeatures(path.join(lineDir, name), readLocalProductSpec(path.join(lineDir, name)));
      data?.(current);
      return [`${name} selects ${current.length} feature(s):`, ...current.map((f) => `  ${f}`), '', 'See what exists with: fm show   ·   change with: product features ' + name + ' --add A,B --remove C'].join('\n');
    }
    // what is added has to be in the line's feature model (as the file is now, not as the last check left it)
    await refreshComposedModel(workdirOf(session), lineDir);
    const unknown = unknownFeatures(lineDir, add);
    if (unknown.length) throw new Error(`The feature model of ${path.basename(lineDir)} has no ${unknown.join(', ')}. See what exists with: fm show`);
    const { features: next, changed, spec: saved } = changeProductFeatures({ lineDir, name, add, remove });
    // the selection model follows the spec
    writeProductSelection(lineDir, path.join(lineDir, name), add);
    removeFromProductSelection(lineDir, path.join(lineDir, name), remove);
    const selected = selectedFeatures(path.join(lineDir, name), { features: next });
    data?.(selected);
    return changed ? `✓ ${name} (v${saved.basicData?.version}) now selects: ${selected.join(', ') || 'nothing'}.` : `· ${name} already selects that: nothing changed.`;
  },
};

const publishNamed: Command = {
  name: 'publish',
  summary: 'Check a module or metamodel and publish its version to the git host',
  description: 'Publish the module or metamodel you are in, or the one you name; --all publishes every module and metamodel of the workspace. When a module and a metamodel share the name, it says so: module publish or metamodel publish say which',
  usage: 'publish [name] [--all] [--bump patch|minor|major] [--to group-or-owner] [--dry-run] [--no-check]',
  flags: ['--all (every module and metamodel of your workspace, as they are)', '--bump patch|minor|major', '--to group-or-owner (GitLab: a group that exists; GitHub: the owner)', '--dry-run (say what would be published)', '--no-check'],
  examples: ['publish', 'publish auth --bump minor --to my-group', 'publish --all --to my-group --dry-run'],
  run: async (ctx) => {
    if (ctx.args.includes('--all')) return [String(await commandNamed('module publish').run(ctx)), String(await commandNamed('metamodel publish').run(ctx))].join('\n');
    const name = parseFlags(ctx.args, { value: { bump: undefined, to: undefined } }).positional[0];
    const here = findContext(ctx.session.cwd ?? process.cwd()).package;
    if (!name) {
      if (here) return commandNamed(`${here.kind} publish`).run(ctx);
      return 'Usage: publish <name> | --all [--bump patch|minor|major] [--to group-or-owner]   (or run it inside the module or metamodel)';
    }
    const found = namedHere(ctx.session, name).filter((f) => f.kind === 'module' || f.kind === 'metamodel').map((f) => f.kind);
    if (!found.length) throw new Error(`No module or metamodel called "${name}" in your workspace. See: module list · metamodel list`);
    if (found.length > 1) throw new Error(`"${name}" is the name of a module and of a metamodel: say which with module publish ${name} or metamodel publish ${name}.`);
    return commandNamed(`${found[0]} publish`).run(ctx);
  },
};

export const packageCommands: Command[] = [...commandsFor('module'), ...commandsFor('metamodel'), splUpdate, productFeatures, publishNamed];
