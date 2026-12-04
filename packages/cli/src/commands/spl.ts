import path from 'node:path';
import { flagString, parseFlags } from '../core/args.js';
import { splDetail } from '../core/details/spl.js';
import { readOrigin } from '../core/gitops.js';
import { COMPOSED_MODEL_PATH, deleteLocalLine, listLocalProducts } from '../core/workspace.js';
import { displayPath } from '../core/workdir.js';
import { KIND_LABEL, describeMetamodels, describeModules, lineKind } from './modules.js';
import type { Command } from './types.js';
import { resolveLineDir, workdirOf } from './util.js';
import { lineGraph } from './graph.js';
import { drawGraph, plainText } from '../core/depgraph.js';

const show: Command = {
  name: 'line show',
  summary: 'What a line is made of, its products, and whether LINEA has it',
  description: 'A line: what it is made of, its products, and whether LINEA has it (the one you are in, or name one of your workspace)',
  usage: 'line show [spl] [--tab overview|products|modules|model]',
  flags: ['--tab overview|products|modules|model (the tab the window opens on)'],
  run: async ({ args, session, data, detail }) => {
    const { positional, flags: given } = parseFlags(args, { value: { tab: undefined } });
    const dir = resolveLineDir(session, positional[0]);
    detail?.(splDetail(session, dir, flagString(given, 'tab')));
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
  name: 'line delete',
  summary: 'Delete a line from this machine (irreversible)',
  description: 'Delete a line from this machine, with all its products (irreversible). LINEA keeps its own copy',
  usage: 'line delete [spl] --yes',
  flags: ['--yes (really delete it)'],
  run: ({ args, session, updateSession }) => {
    const target = args.find((a) => !a.startsWith('-'));
    const dir = resolveLineDir(session, target);
    const name = path.basename(dir);
    // naming it is what earns the one-step form: `--yes` alone is not enough to delete whatever folder you happen to be in
    if (!target || !args.includes('--yes')) {
      return `✗ This deletes the line ${name} and every product inside it from this machine (${displayPath(dir)}) and cannot be undone. Run it again with --yes: line delete ${name} --yes`;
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

export const splCommands: Command[] = [show, del];
