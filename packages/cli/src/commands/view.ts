import fs from 'node:fs';
import path from 'node:path';
import { flagString, parseFlags } from '../core/args.js';
import { findContext } from '../core/context.js';
import { displayPath, resolvePath } from '../core/workdir.js';
import type { Command } from './types.js';

const MAX_BYTES = 1_000_000;

/** The file a word means: a path from where you are, or from the root of the line, product or package you are in. */
function resolveFile(cwd: string, word: string): string | undefined {
  const folder = findContext(cwd);
  const roots = [cwd, folder.product?.dir, folder.line?.dir, folder.package?.dir].filter((d): d is string => Boolean(d));
  for (const root of roots) {
    const abs = path.isAbsolute(word) ? word : path.resolve(root, word);
    if (fs.existsSync(abs)) return abs;
  }
  const home = resolvePath(word);
  return fs.existsSync(home) ? home : undefined;
}

const view: Command = {
  name: 'view',
  summary: 'Show a file with its syntax highlighted',
  description:
    'In the window the file opens in the code panel. In a shell it is printed with colours and line numbers (neither when it is piped). ' +
    'It knows JavaScript/TypeScript, JSON, Java, HTML/Vue/XML, CSS, YAML, shell, Python, Markdown, UVL and Langium; the rest gets strings, numbers and comments.',
  usage: 'view <file>[:line] [--lines a-b] [--plain] [--numbers|--no-numbers]',
  flags: ['--lines a-b (only these lines)', '--plain (no colours)', '--numbers (line numbers, even piped)', '--no-numbers'],
  examples: ['view spl.json', 'view src/app.tsx:120', 'view model.uvl --lines 1-40', 'view Dockerfile --plain'],
  arg: 'file',
  run: async (ctx) => {
    const { session } = ctx;
    const { positional, flags } = parseFlags(ctx.args, { value: { lines: undefined } });
    const word = positional[0];
    if (!word) return 'Usage: view <file>[:line] [--lines a-b] [--plain]';
    const at = /^(.*?)(?::(\d+))?$/.exec(word)!;
    const named = at[1]!;
    const line = at[2] ? Number(at[2]) : undefined;
    const file = resolveFile(session.cwd ?? process.cwd(), named) ?? (fs.existsSync(word) ? path.resolve(word) : undefined);
    if (!file) throw new Error(`No file "${named}" here. A path from where you are, or from the root of the line or product you are in.`);
    if (fs.statSync(file).isDirectory()) return `${displayPath(file)} is a folder. open ${named} shows it in your editor; the code panel (Ctrl+O) lists its files.`;

    if (ctx.showFile && session.interactive) {
      ctx.showFile(file, line);
      return `✓ ${displayPath(file)}${line ? `:${line}` : ''} is in the code panel (Ctrl+O hides it).`;
    }

    const fd = fs.openSync(file, 'r');
    let buf: Buffer;
    try {
      buf = Buffer.alloc(MAX_BYTES + 1);
      buf = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
    } finally {
      fs.closeSync(fd);
    }
    if (buf.subarray(0, 4096).includes(0)) return `· ${displayPath(file)} is not a text file.`;
    const cut = buf.length > MAX_BYTES;
    const text = buf.subarray(0, MAX_BYTES).toString('utf8').replace(/\r\n/g, '\n').replace(/\t/g, '  ');

    const range = /^(\d+)-(\d+)$/.exec(flagString(flags, 'lines') ?? '');
    const from = range ? Number(range[1]) : 1;
    const to = range ? Number(range[2]) : Infinity;
    const tty = Boolean(process.stdout.isTTY);
    const colours = tty && !flags['plain'] && !session.json && !process.env['NO_COLOR'];
    const numbers = flags['numbers'] ? true : flags['no-numbers'] ? false : tty;

    const { highlightLines, piecesToAnsi, stopHighlighting } = await import('../ui/highlight.js');
    try {
      const all = colours ? await highlightLines(text, file) : text.split('\n').map((t) => [{ text: t, kind: 'plain' as const }]);
      // the newline that ends the file is not a line of its own
      if (all.length > 1 && all[all.length - 1]!.every((p) => p.text === '')) all.pop();
      const lines = piecesToAnsi(all, colours);
      const width = String(Math.min(lines.length, to)).length;
      const shown = lines.map((l, i) => ({ n: i + 1, l })).filter((x) => x.n >= from && x.n <= to);
      ctx.data?.({ file, lines: shown.length });
      const body = shown.map((x) => `${numbers ? `${colours ? '\x1b[2m' : ''}${String(x.n).padStart(width)} │${colours ? '\x1b[0m' : ''} ` : ''}${x.l}`).join('\n');
      return cut ? `${body}\n… (cut at ${MAX_BYTES / 1000} KB)` : body;
    } finally {
      await stopHighlighting();
    }
  },
};

export const viewCommands: Command[] = [view];
