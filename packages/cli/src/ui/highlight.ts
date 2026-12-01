import fs from 'node:fs';
import path from 'node:path';
import { theme } from './theme.js';
import { fallback, langium, uvl, type Range, type SyntaxKind } from './highlighters/simple.js';

export type { SyntaxKind } from './highlighters/simple.js';

/** A piece of a line, in one kind of colour. */
export interface Piece {
  text: string;
  kind: SyntaxKind;
}

/** Where the grammars of tree-sitter are: `assets/tree-sitter` of the package (next to `dist` when built). */
function grammarsDir(): string {
  for (const rel of ['../../assets/tree-sitter', '../assets/tree-sitter']) {
    const dir = path.resolve(import.meta.dir, rel);
    if (fs.existsSync(dir)) return dir;
  }
  return path.resolve(import.meta.dir, '../../assets/tree-sitter');
}

/** The grammars tree-sitter can use: the ones that come with @opentui/core, and the ones in `assets/tree-sitter`. */
const PARSED = new Set(['javascript', 'javascriptreact', 'typescript', 'typescriptreact', 'markdown', 'json', 'java', 'html', 'css', 'bash', 'python', 'yaml']);
const OWN = ['json', 'java', 'html', 'css', 'bash', 'python', 'yaml'];
/** Grammars whose queries list the general capture first and the specific one after it (the later wins); in the others the first does. */
const LAST_WINS = new Set(['yaml']);

const BY_EXTENSION: Record<string, string> = {
  uvl: 'uvl',
  langium: 'langium',
  yml: 'yaml',
  yaml: 'yaml',
  vue: 'html',
  svelte: 'html',
  xml: 'html',
  xsd: 'html',
  svg: 'html',
  xhtml: 'html',
  scss: 'css',
  less: 'css',
  jsonc: 'json',
  json5: 'json',
  webmanifest: 'json',
  sh: 'bash',
  zsh: 'bash',
  bash: 'bash',
  sql: 'sql',
  toml: 'toml',
  ini: 'ini',
  properties: 'ini',
  conf: 'ini',
  env: 'ini',
  cjs: 'javascript',
  mjs: 'javascript',
  mts: 'typescript',
  cts: 'typescript',
};

/** What a file is, by its name: the kind of text it holds (`typescript`, `uvl`, `yaml`…), or nothing for plain text. */
export function filetypeOf(file: string): string | undefined {
  const base = path.basename(file);
  if (/^Dockerfile(\..+)?$/i.test(base)) return 'dockerfile';
  if (/^\.env(\..+)?$/.test(base)) return 'ini';
  const ext = path.extname(base).slice(1).toLowerCase();
  if (BY_EXTENSION[ext]) return BY_EXTENSION[ext];
  const map: Record<string, string> = { js: 'javascript', jsx: 'javascriptreact', ts: 'typescript', tsx: 'typescriptreact', md: 'markdown', markdown: 'markdown', json: 'json', java: 'java', html: 'html', htm: 'html', css: 'css', py: 'python', pyi: 'python' };
  return map[ext];
}

// ---------------------------------------------------------------- tree-sitter

interface Client {
  highlightOnce(content: string, filetype: string): Promise<{ highlights?: [number, number, string][]; warning?: string; error?: string }>;
}
let client: Promise<Client | undefined> | undefined;

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/** Starts tree-sitter the first time it is needed (loading it takes a moment); `undefined` when it cannot start, and the next call tries again. */
function treeSitter(): Promise<Client | undefined> {
  client ??= (async () => {
    try {
      const core = await import('@opentui/core');
      const dir = grammarsDir();
      core.addDefaultParsers(
        OWN.map((l) => ({
          filetype: l,
          wasm: path.join(dir, l, `tree-sitter-${l}.wasm`),
          queries: { highlights: [path.join(dir, l, 'highlights.scm')], ...(l === 'html' ? { injections: [path.join(dir, l, 'injections.scm')] } : {}) },
        })),
      );
      const c = core.getTreeSitterClient();
      c.on('error', () => {});
      c.on('warning', () => {});
      await withTimeout(c.initialize(), 10_000);
      return c as unknown as Client;
    } catch {
      // not kept: a start can fail for the moment (the last renderer to go destroys the client, even while it starts)
      client = undefined;
      return undefined;
    }
  })();
  return client;
}

/** Lets tree-sitter's worker go: the process cannot end while it is up. */
export async function stopHighlighting(): Promise<void> {
  if (!client) return;
  try {
    const core = await import('@opentui/core');
    await core.destroyTreeSitterClient();
  } catch {
    /* it was not up */
  }
  client = undefined;
}

const KIND_OF: [RegExp, SyntaxKind][] = [
  [/^(comment|spell)/, 'comment'],
  [/^(string\.escape|escape)/, 'constant'],
  [/^(property|field|variable\.member|string\.special\.key|label|parameter\.key)/, 'property'],
  [/^(string|character|text\.literal)/, 'string'],
  [/^(number|float)/, 'number'],
  [/^(keyword|conditional|repeat|include|exception|storage|define)/, 'keyword'],
  [/^(type|constructor|namespace|module|class)/, 'type'],
  [/^(function|method)/, 'function'],
  [/^(tag)/, 'tag'],
  [/^(attribute|annotation|decorator)/, 'attribute'],
  [/^(operator)/, 'operator'],
  [/^(constant|boolean)/, 'constant'],
  [/^(punctuation)/, 'punct'],
];

export const kindOfGroup = (group: string): SyntaxKind | undefined => {
  if (group === 'spell' || group === 'nospell') return undefined;
  for (const [re, kind] of KIND_OF) if (re.test(group)) return kind;
  return undefined;
};

/** tree-sitter's ranges as ours. On the same range the first capture wins (the ones after it are looser guesses); a narrower range wins over the one around it. */
function fromTreeSitter(text: string, highlights: readonly [number, number, string][], lastWins = false): Range[] {
  const ranges: (Range & { order: number })[] = [];
  highlights.forEach(([s, e, g], i) => {
    const kind = kindOfGroup(g);
    // the queries say `(identifier) @type (#match? "^[A-Z]")`, and the predicate is not applied here: do it, or every name is a type
    const word = text.slice(s, e);
    if ((g === 'type' || g === 'constructor') && !/^[A-Z]/.test(word)) return;
    if (g === 'constant' && !/^[A-Z_][A-Z0-9_]*$/.test(word)) return;
    if (kind && e > s) ranges.push(Object.assign([s, e, kind] as Range, { order: i }));
  });
  // painted from the widest to the narrowest, and among equals from the last to the first
  return ranges.sort((a, b) => b[1] - b[0] - (a[1] - a[0]) || (lastWins ? a.order - b.order : b.order - a.order));
}

// ---------------------------------------------------------------- pieces

/** The ranges of a file's text: by tree-sitter when it has a grammar, by our own highlighters otherwise. */
async function rangesOf(text: string, file: string): Promise<Range[]> {
  const ft = filetypeOf(file);
  if (ft === 'uvl') return uvl(text);
  if (ft === 'langium') return langium(text);
  if (ft && PARSED.has(ft)) {
    const c = await treeSitter();
    if (c) {
      try {
        const r = await withTimeout(c.highlightOnce(text, ft), 5000);
        if (r.highlights?.length) return fromTreeSitter(text, r.highlights, LAST_WINS.has(ft));
      } catch {
        /* no grammar after all: the generic one */
      }
    }
  }
  return fallback(ft)(text);
}

/** The lines of `text`, each as pieces with the kind of colour of each. */
export async function highlightLines(text: string, file: string): Promise<Piece[][]> {
  const ranges = await rangesOf(text, file);
  const kinds: SyntaxKind[] = new Array<SyntaxKind>(text.length).fill('plain');
  for (const [s, e, k] of ranges) kinds.fill(k, Math.max(0, s), Math.min(text.length, e));
  const lines: Piece[][] = [];
  let line: Piece[] = [];
  let run = '';
  let runKind: SyntaxKind = 'plain';
  const flush = (): void => {
    if (run) line.push({ text: run, kind: runKind });
    run = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\n') {
      flush();
      lines.push(line);
      line = [];
      continue;
    }
    if (kinds[i] !== runKind) {
      flush();
      runKind = kinds[i]!;
    }
    run += ch;
  }
  flush();
  lines.push(line);
  return lines;
}

/** The colour of a kind of code, in the theme in use. */
export const colorOfKind = (kind: SyntaxKind): string => (kind === 'plain' ? theme.fg : theme.syntax[kind]);

const rgb = (hex: string): string => `${parseInt(hex.slice(1, 3), 16)};${parseInt(hex.slice(3, 5), 16)};${parseInt(hex.slice(5, 7), 16)}`;

/** Lines of pieces as text for a shell: with colours (ANSI, 24-bit) when `on`. */
export function piecesToAnsi(lines: readonly Piece[][], on: boolean): string[] {
  return lines.map((l) => l.map((p) => (on && p.kind !== 'plain' ? `\x1b[38;2;${rgb(colorOfKind(p.kind))}m${p.text}\x1b[0m` : p.text)).join(''));
}
