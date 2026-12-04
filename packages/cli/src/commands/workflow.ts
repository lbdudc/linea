import path from 'node:path';
import fs from 'node:fs';
import { flagString, parseFlags } from '../core/args.js';
import { splalm } from '../core/client.js';
import { findContext } from '../core/context.js';
import { pendingProductsOf, readOrigin } from '../core/gitops.js';
import { excludeFromGit } from '../core/editor.js';
import { listLocalLines } from '../core/workspace.js';
import { defaultDataDir, displayPath } from '../core/workdir.js';
import type { SplalmLineSummary, SplalmProductDetail } from '../core/types.js';
import { cloneProductInto, namespaceFor, webUiOf } from './bridge.js';
import { commandNamed } from './lookup.js';
import type { SplKind } from '@lbdudc/linea-core';
import { createModularLineHere, createPlainLineHere, createProjectLineHere, resolvePackage } from './modules.js';
import { unsentPackages } from './lineSync.js';
import { createProductFromSpec } from './product.js';
import type { Command, Session } from './types.js';
import { table } from './util.js';

/**
 * The commands that used to ask you which side you were on (`--cloud`, a mode, a second command to bring it down): they look at both
 * LINEA and your machine, and do the whole thing. Signed in, a new line or product is made on LINEA and comes to your folder; signed out,
 * or offline (`mode offline`, or `--offline` for one command), it is made here, and `push` puts it on LINEA when you are ready.
 */

const workdirOf = (session: Session): string => session.workdir ?? defaultDataDir();
const LOCATION = /^(gitlab|github):/;

/** Whether this command may talk to the server: signed in, and not told `--local`. */
import { modeOf, online, shortServer } from '../core/mode.js';
export { online };

// ---------------------------------------------------------------- line list

interface Row {
  name: string;
  here?: string;
  linea?: { id: string; version: string };
}

const splList: Command = {
  name: 'line list',
  where: 'both',
  worksHere: true,
  summary: 'Your lines: the ones on this machine and the ones on LINEA, side by side',
  usage: 'line list [--local]',
  flags: ['--local'],
  run: async ({ session, data }) => {
    const rows = new Map<string, Row>();
    const byLineId = new Map<string, Row>();
    for (const l of listLocalLines(workdirOf(session))) {
      const row: Row = { name: l.name, here: l.dir };
      rows.set(l.name, row);
      const origin = readOrigin(l.dir);
      if (origin?.lineId) byLineId.set(origin.lineId, row);
    }

    let note = '';
    if (!online(session))
      note =
        modeOf(session) === 'offline'
          ? 'Offline: only the lines on this machine. mode server shows the lines of LINEA too.'
          : `Not signed in to ${shortServer(session.baseUrl)}: only the lines on this machine. login shows the lines of LINEA too.`;
    else {
      try {
        for (const l of (await splalm.get('/api/lines/enrolled')) as SplalmLineSummary[]) {
          const row = byLineId.get(l._id) ?? rows.get(l.name) ?? { name: l.name };
          row.linea = { id: l._id, version: l.version };
          rows.set(row.name, row);
        }
      } catch {
        note = 'LINEA did not answer: only this machine is listed.';
      }
    }

    const all = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
    data?.(all);
    if (!all.length) return ['No lines yet.', 'Make one with: line new <name>', ...(note ? [note] : [])].join('\n');
    const where = (r: Row) => (r.here && r.linea ? 'here + LINEA' : r.here ? 'here only' : 'LINEA only');
    const hints = [
      ...(all.some((r) => r.linea && !r.here) ? ['get <name> brings one'] : []),
      ...(all.some((r) => r.here && !r.linea) ? ['push uploads one made here'] : []),
    ];
    return [
      ...table(all.map((r) => [r.name, where(r), r.linea ? `v${r.linea.version}` : ''])),
      ...(hints.length || note ? [''] : []),
      ...(hints.length ? [hints.join('  ·  ')] : []),
      ...(note ? [note] : []),
    ].join('\n');
  },
};

// ---------------------------------------------------------------- line new

const KINDS: SplKind[] = ['modular', 'project', 'plain'];

const splNew: Command = {
  name: 'line new',
  where: 'both',
  worksHere: true,
  summary: 'Create a line: modular, project or plain',
  description:
    'Three kinds, as in the web interface: modular (made of modules: the default), project (a feature model plus the metamodels you choose) and plain (a feature model alone). ' +
    'A module or metamodel is named by its location (gitlab:… / github:…) or by its name, looked for on the git host and then in your workspace. ' +
    'Signed in, it is made on LINEA and comes to your folder; offline it is made here. In the window, `line new` alone guides you.',
  usage: 'line new [name] [--kind modular|project|plain] [--project] [--plain] [--modules a,b] [--metamodels a,b] [--desc text] [--namespace id|group/path]',
  flags: [
    '--kind modular|project|plain (what it is made of)',
    '--project (the same as --kind project)',
    '--plain (the same as --kind plain)',
    '--modules a,b (modular: names or gitlab:g/m, github:o/m)',
    '--metamodels a,b (project: the metamodels it uses)',
    '--desc text',
    '--namespace id|group/path (the group it is made under, on LINEA)',
    '--version x.y.z',
  ],
  examples: ['line new gis', 'line new gis --modules auth,gitlab:acme/maps', 'line new sensors --project --metamodels datamodel,sensor', 'line new demo --plain --offline'],
  run: async (ctx) => {
    const { session } = ctx;
    const { positional, flags } = parseFlags(ctx.args, {
      value: { kind: undefined, modules: undefined, metamodels: undefined, desc: undefined, version: undefined, namespace: undefined },
      bool: { project: undefined },
      optional: { plain: undefined },
    });
    const name = positional[0];
    if (!name) {
      if (ctx.wizard) {
        ctx.wizard('spl');
        return '';
      }
      return 'Usage: line new <name> [--kind modular|project|plain] [--modules a,b] [--metamodels a,b]';
    }
    const plain = flags['plain'] === undefined ? undefined : (flagString(flags, 'plain') ?? '');
    const ignored = plain ? ` (--plain takes no models: "${plain}" is not used. For a line with metamodels: line new ${name} --project --metamodels …)` : '';
    const modules = (flagString(flags, 'modules') ?? '').split(',').filter(Boolean);
    const metamodels = (flagString(flags, 'metamodels') ?? '').split(',').filter(Boolean);

    const said = flagString(flags, 'kind')?.toLowerCase();
    if (said !== undefined && !KINDS.includes(said as SplKind)) throw new Error(`--kind is one of ${KINDS.join(', ')}, not "${said}".`);
    const asked = [said, plain !== undefined ? 'plain' : undefined, flags['project'] || metamodels.length ? 'project' : undefined].filter(Boolean) as SplKind[];
    if (new Set(asked).size > 1) throw new Error(`A line is one kind: ${[...new Set(asked)].join(' and ')} were both asked for.`);
    const kind: SplKind = asked[0] ?? 'modular';
    if (kind !== 'modular' && modules.length) throw new Error(`Only a line made of modules has modules: drop --modules, or make it with line new ${name}${kind === 'project' ? ' (and the metamodels come with its modules)' : ''}.`);
    if (kind !== 'project' && metamodels.length) throw new Error(`Only a project has metamodels of its own: line new ${name} --project --metamodels ${metamodels.join(',')}`);
    const packages = kind === 'project' ? metamodels : modules;

    if (!online(session)) {
      // on this machine: the same thing, in a folder, and the window moves into it
      const here = modeOf(session) === 'offline' ? 'Offline: it is only on this machine. After `mode server` (and login), push uploads it to LINEA.' : `Not signed in to ${shortServer(session.baseUrl)}: it is only on this machine. After login, push uploads it to LINEA.`;
      if (kind === 'plain') return `${createPlainLineHere(session, name, ctx.updateSession)}${ignored}
${here}`;
      const tracked = trackSession(ctx);
      const make = kind === 'project' ? createProjectLineHere : createModularLineHere;
      const out = [make(session, name, tracked.ctx.updateSession)];
      const failed: string[] = [];
      for (const p of packages) {
        try {
          out.push(String(await commandNamed('line add').run({ ...tracked.now(), args: [p] })));
        } catch (e) {
          failed.push(p);
          const message = (e as Error).message;
          out.push(message.startsWith(p) ? `✗ ${message}` : `✗ ${p}: ${message}`);
        }
      }
      out.push(here);
      if (failed.length) {
        out.push(`${name} was made, without ${failed.join(', ')}: add ${failed.length > 1 ? 'them' : 'it'} with line add once fixed.`);
        throw new Error(out.join('\n'));
      }
      return out.join('\n');
    }

    // on LINEA, and then here
    const packageKind = kind === 'project' ? 'metamodel' : 'module';
    const found = await Promise.all(packages.map((p) => resolvePackage(session, packageKind, p, { hostOnly: true })));
    const local = found.filter((p) => !LOCATION.test(p.location));
    if (local.length) {
      throw new Error(`LINEA can only use ${packageKind}s of the git host (gitlab:group/project, github:owner/repo), not ${local.map((p) => p.location).join(', ')}. ` +
        `Publish them (${packageKind} publish <name> --to <group or owner>), or make the line here with --offline.`);
    }
    const namespace = await namespaceFor(flagString(flags, 'namespace'));
    const ranges = Object.fromEntries(found.map((p) => [p.location, p.range]));
    await splalm.post('/api/lines', {
      name,
      version: flagString(flags, 'version') ?? '1.0.0',
      description: flagString(flags, 'desc') ?? name,
      kind,
      ...(kind === 'project' ? { metamodels: ranges } : {}),
      ...(kind === 'modular' ? { modular: true, modules: ranges } : {}),
      ...(namespace === undefined ? {} : { parentNamespaceId: namespace }),
    });
    return commandNamed('get').run({ ...ctx, args: [name] });
  },
};

/** `newmodular` makes the line the active one through `updateSession`; the call that follows has to see it. */
function trackSession(ctx: Parameters<Command['run']>[0]) {
  let session = ctx.session;
  const traced = {
    ...ctx,
    updateSession: (patch: Partial<Session>) => {
      session = { ...session, ...patch };
      ctx.updateSession(patch);
    },
  };
  return { ctx: traced, now: () => ({ ...traced, session }) };
}

// ---------------------------------------------------------------- product new

const productNew: Command = {
  name: 'product new',
  where: 'both',
  worksHere: true,
  summary: 'Create a product from a name and its features, or a spec file',
  description: 'Create a product: a name and the features it selects, or a spec file. In a line that is on LINEA it is made there and comes to your folder; signed out or offline it is made here, and push makes it on LINEA later',
  usage: 'product new <name> [--features A,B] [--version x.y.z] [--local]   |   product new --from <spec.json>',
  flags: ['--from spec.json', '--features A,B', '--version x.y.z', '--local'],
  run: async (ctx) => {
    const { args, session, setStatus } = ctx;
    const { positional, flags } = parseFlags(args, { value: { from: undefined, features: undefined, version: undefined } });
    const from = flagString(flags, 'from');
    let spec: unknown;
    if (from) {
      if (!fs.existsSync(from)) throw new Error(`File not found: ${from}`);
      try {
        spec = JSON.parse(fs.readFileSync(from, 'utf8'));
      } catch (e) {
        throw new Error(`Could not parse ${from} as JSON: ${(e as Error).message}`);
      }
    } else {
      const name = positional[0];
      if (!name) {
        if (ctx.wizard && findContext(session.cwd ?? process.cwd()).line) {
          ctx.wizard('product');
          return '';
        }
        return 'Usage: product new <name> [--features A,B]   |   product new --from <spec.json>';
      }
      spec = {
        basicData: { name, version: flagString(flags, 'version') ?? '0.0.0', languages: ['en'], SRID: '4326' },
        dataModel: { cells: [] },
        features: (flagString(flags, 'features') ?? '').split(',').filter(Boolean),
        statics: [],
      };
    }

    // in a line that is on LINEA: the product is made there, and its copy comes into the line's folder
    const lineDir = findContext(session.cwd ?? process.cwd()).line?.dir;
    const origin = lineDir ? readOrigin(lineDir) : undefined;
    if (online(session) && lineDir && origin?.lineId) {
      if (unsentPackages(lineDir)) {
        throw new Error(`${path.basename(lineDir)} has changes to what it is made of (spl.json, linea.lock.json) that LINEA does not have: a product made there now would not have them. Send them first: push --direct (or push, and merge the merge request it opens)`);
      }
      setStatus('making the product on LINEA…');
      const product = (await splalm.post('/api/products', { lineId: origin.lineId, spec })) as SplalmProductDetail;
      const { webUi, provider } = await webUiOf();
      setStatus(`cloning ${product.spec.basicData.name}…`);
      const dir = await cloneProductInto(lineDir, { server: origin.server ?? session.baseUrl, provider, lineId: origin.lineId, webUi }, {
        _id: product._id,
        name: product.spec.basicData.name,
        repo: { id: product.repo.id, webUrl: product.repo.webUrl },
      });
      return `✓ Created ${product.spec.basicData.name} on LINEA, and it is here: ${displayPath(dir)}\nNext:  cd ${displayPath(dir)}   then   open · check · generate`;
    }
    const made = await createProductFromSpec(session, spec);
    if (!lineDir || !origin?.lineId) return made;
    for (const name of pendingProductsOf(lineDir)) excludeFromGit(lineDir, `/${name}/`);
    const why = modeOf(session) === 'offline' ? 'Offline' : `Not signed in to ${shortServer(session.baseUrl)}`;
    return `${made}\n${why}: LINEA does not have it yet. push, signed in, makes it there and uploads it (the line's own push leaves it out).`;
  },
};

export const workflowCommands: Command[] = [splList, splNew, productNew];
