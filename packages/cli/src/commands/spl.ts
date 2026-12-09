import path from 'node:path';
import { flagString, parseFlags } from '../core/args.js';
import { splDetail } from '../core/details/spl.js';
import { readOrigin } from '../core/gitops.js';
import { COMPOSED_MODEL_PATH, deleteLocalLine, listLocalProducts } from '../core/workspace.js';
import { findContext } from '../core/context.js';
import { commandNamed } from './lookup.js';
import { displayPath } from '../core/workdir.js';
import { KIND_LABEL, describeMetamodels, describeModules, lineKind } from './modules.js';
import type { Command } from './types.js';
import { namedHere, resolveLineDir, workdirOf } from './util.js';
import { GRAPH_FLAGS, lineGraph, lineGraphView } from './graph.js';
import { drawGraph, plainText } from '../core/depgraph.js';

const show: Command = {
  name: 'ln show',
  summary: 'What a line is made of, its products, and whether LINEA has it',
  description: 'A line: what it is made of, its products, and whether LINEA has it (the one you are in, or name one of your workspace)',
  usage: 'ln show [spl] [--tab overview|products|modules|model|graph] [--tree] [--no-metamodels]',
  flags: ['--tab overview|products|modules|model|graph (the tab the window opens on; graph: what it uses and who requires what, drawn)', ...GRAPH_FLAGS],
  examples: ['ln show', 'ln show gis-apps --tab graph', 'ln show gis-apps --tab graph --tree', 'ln show --tab graph --json'],
  run: async (ctx) => {
    const { args, session, data, detail } = ctx;
    const { positional, flags: given } = parseFlags(args, { value: { tab: undefined } });
    const dir = resolveLineDir(session, positional[0]);
    const tab = flagString(given, 'tab');
    if (tab === 'graph') return lineGraphView(ctx, dir);
    detail?.(splDetail(session, dir, tab));
    const origin = readOrigin(dir);
    const products = listLocalProducts(dir);
    // (the feature model is UVL, composed from the line's own and its modules' when the line is checked)
    const type = 'UVL';
    const modelPath = path.join(dir, COMPOSED_MODEL_PATH);
    const kind = lineKind(dir);
    const info = { name: path.basename(dir), dir, kind, modular: kind === 'modular', onLinea: Boolean(origin), webUrl: origin?.webUrl, products: products.map((p) => p.name) };
    data?.(info);
    const lines = [
      `Line: ${info.name} (${KIND_LABEL[kind]})`,
      `  Folder:   ${displayPath(dir)}`,
      `  Model:    ${type}  (${displayPath(modelPath)})`,
      `  Products: ${products.length ? products.map((p) => p.name).join(', ') : '(none)'}`,
      `  LINEA:    ${origin ? origin.webUrl : 'not there yet (push uploads it)'}`,
    ];
    if (kind === 'modular') {
      lines.push('', await describeModules({ ...session, cwd: dir }));
      try {
        const graph = await lineGraph(workdirOf(session), dir);
        if (graph.nodes.length > 1) lines.push('', 'Graph:', plainText(drawGraph(graph, 100).lines));
      } catch {
        /* the modules do not resolve right now: the list above says so */
      }
    }
    if (kind === 'project') lines.push('', await describeMetamodels({ ...session, cwd: dir }));
    return lines.join('\n');
  },
};

const del: Command = {
  name: 'ln delete',
  summary: 'Delete a line from this machine (irreversible)',
  description: 'Delete a line from this machine, with all its products (irreversible). LINEA keeps its own copy',
  usage: 'ln delete [spl] --yes',
  flags: ['--yes (really delete it)'],
  run: ({ args, session, updateSession }) => {
    const target = args.find((a) => !a.startsWith('-'));
    const dir = resolveLineDir(session, target);
    const name = path.basename(dir);
    // naming it is what earns the one-step form: `--yes` alone is not enough to delete whatever folder you happen to be in
    if (!target || !args.includes('--yes')) {
      return `✗ This deletes the line ${name} and every product inside it from this machine (${displayPath(dir)}) and cannot be undone. Run it again with --yes: ln delete ${name} --yes`;
    }
    const onLinea = Boolean(readOrigin(dir));
    try {
      deleteLocalLine(dir);
    } catch (e) {
      // Windows does not delete a folder that a program (a terminal, an editor) has open
      if (/EBUSY|EPERM/.test((e as Error).message)) throw new Error(`${name} is in use (a terminal or an editor has it open, maybe this one). Leave it, close what uses it, and try again.`);
      throw e;
    }
    // the window may be standing in what was just deleted
    const here = path.resolve(session.cwd ?? process.cwd());
    if (here === dir || here.startsWith(dir + path.sep)) {
      const parent = path.dirname(dir);
      updateSession({ cwd: parent });
      if (session.interactive) process.chdir(parent);
    }
    return `✓ Deleted "${name}" from this machine.${onLinea ? ' It is still on LINEA: delete it there in the web interface, or get it again with: get ' + name : ''}`;
  },
};

const showHere: Command = {
  name: 'show',
  summary: 'The page of what you are in, or of what you name',
  description: 'The page of the product, line, module or metamodel you are in, or of the one you name. When a name is of more than one, it says so: ln show, product show, module show or metamodel show say which',
  usage: 'show [name] [--tab name] [--tree] [--no-metamodels]',
  flags: ['--tab name (the tab the window opens on: the ones of what is shown, graph among them)', ...GRAPH_FLAGS],
  examples: ['show', 'show gis', 'show map-viewer-component --tab graph'],
  run: (ctx) => {
    const { args, session } = ctx;
    const { positional } = parseFlags(args, { value: { tab: undefined } });
    const name = positional[0];
    const here = findContext(session.cwd ?? process.cwd());
    if (!name) {
      if (here.product) return commandNamed('product show').run({ ...ctx, args: [here.product.name, ...args] });
      if (here.line) return commandNamed('ln show').run(ctx);
      if (here.package) return commandNamed(`${here.package.kind} show`).run({ ...ctx, args: [here.package.name, ...args] });
      return 'Name what to show (show <name>), or go into it. See: ln list · module list · metamodel list';
    }
    const found = namedHere(session, name).map((f) => (f.kind === 'line' ? 'ln' : f.kind));
    if (!found.length) throw new Error(`No line, product, module or metamodel called "${name}" here. See: ln list · product list · module list · metamodel list`);
    if (found.length > 1) throw new Error(`"${name}" is the name of more than one thing here: say which with ${found.map((k) => `${k} show ${name}`).join(' or ')}.`);
    return commandNamed(`${found[0]} show`).run(ctx);
  },
};

const deleteNamed: Command = {
  name: 'delete',
  summary: 'Delete a line, product, module or metamodel from this machine',
  description: 'Delete the line, product, module or metamodel you name from this machine (irreversible). When a name is of more than one, it says so: ln delete, product delete, module delete or metamodel delete say which',
  usage: 'delete <name> --yes',
  flags: ['--yes (really delete it)'],
  examples: ['delete gis --yes', 'delete shop --yes'],
  run: (ctx) => {
    const name = ctx.args.find((a) => !a.startsWith('-'));
    if (!name) return 'Usage: delete <name> --yes   (name it, even the one you are in)';
    const found = namedHere(ctx.session, name).map((f) => (f.kind === 'line' ? 'ln' : f.kind));
    if (!found.length) throw new Error(`No line, product, module or metamodel called "${name}" here. See: ln list · product list · module list · metamodel list`);
    if (found.length > 1) throw new Error(`"${name}" is the name of more than one thing here: say which with ${found.map((k) => `${k} delete ${name} --yes`).join(' or ')}.`);
    return commandNamed(`${found[0]} delete`).run(ctx);
  },
};

export const splCommands: Command[] = [show, del, showHere, deleteNamed];
