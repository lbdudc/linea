/**
 * Highlighters for what tree-sitter has no grammar for here: UVL (feature models), Langium grammars, YAML, and a generic one for the
 * rest (strings, numbers, comments, the usual keywords). Each gives ranges `[start, end, kind]` over the text, as tree-sitter does.
 */
export type SyntaxKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'type' | 'function' | 'property' | 'tag' | 'attribute' | 'operator' | 'constant' | 'punct';
export type Range = [start: number, end: number, kind: SyntaxKind];

const scan = (text: string, re: RegExp, kind: SyntaxKind | ((m: RegExpExecArray) => SyntaxKind | undefined), out: Range[], group = 0): void => {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === '') {
      re.lastIndex++;
      continue;
    }
    const k = typeof kind === 'function' ? kind(m) : kind;
    // `group`: the part of the match that is the token (the rest is context)
    const offset = group ? m[0].indexOf(m[group]!) : 0;
    if (k) out.push([m.index + offset, m.index + offset + (group ? m[group]!.length : m[0].length), k]);
  }
};

const STRINGS = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;
const NUMBERS = /\b\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;

/** Strings, numbers and comments: the part every language has. `comments` says how this one writes them. */
export function generic(text: string, comments: { line?: string[]; block?: boolean } = { line: ['//', '#'], block: true }, words: readonly string[] = []): Range[] {
  const out: Range[] = [];
  scan(text, NUMBERS, 'number', out);
  if (words.length) scan(text, new RegExp(`\\b(?:${words.join('|')})\\b`, 'g'), 'keyword', out);
  scan(text, STRINGS, 'string', out);
  // comments last: they win over what is inside them
  if (comments.block) scan(text, /\/\*[\s\S]*?\*\//g, 'comment', out);
  for (const marker of comments.line ?? []) {
    const esc = marker.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    // a `#` or `//` only starts a comment at the start of a line or after a space (not inside a URL or a colour)
    scan(text, new RegExp(`(?:^|[ \\t])(${esc}[^\\n]*)`, 'gm'), 'comment', out, 1);
  }
  return out;
}

const UVL_KEYWORDS = ['features', 'constraints', 'imports', 'include', 'namespace', 'mandatory', 'optional', 'or', 'alternative', 'as', 'cardinality'];
const UVL_TYPES = ['Boolean', 'Integer', 'String', 'Real'];

export function uvl(text: string): Range[] {
  const out: Range[] = [];
  // feature names: what stands at the start of an indented line, or in quotes
  scan(text, /^[ \t]*("[^"\n]*"|[A-Za-z_][\w.]*)(?=[ \t]*(\{|$|\n))/gm, 'function', out, 1);
  scan(text, NUMBERS, 'number', out);
  scan(text, new RegExp(`\\b(?:${UVL_TYPES.join('|')})\\b`, 'g'), 'type', out);
  scan(text, new RegExp(`^[ \\t]*(${UVL_KEYWORDS.join('|')})\\b`, 'gm'), 'keyword', out, 1);
  scan(text, /\{[^}\n]*\}/g, 'attribute', out);
  scan(text, /<=>|=>|[&|!]|==|!=|<=|>=|[<>]/g, 'operator', out);
  scan(text, /\[\s*\d+(?:\s*\.\.\s*(?:\d+|\*))?\s*\]/g, 'constant', out);
  scan(text, /"[^"\n]*"/g, 'string', out);
  scan(text, /\/\/[^\n]*/g, 'comment', out);
  return out;
}

const LANGIUM_KEYWORDS = ['grammar', 'import', 'terminal', 'fragment', 'hidden', 'returns', 'entry', 'interface', 'type', 'infers', 'infer', 'current', 'extends', 'with', 'true', 'false', 'bigint', 'boolean', 'date', 'number', 'string'];

export function langium(text: string): Range[] {
  const out: Range[] = [];
  scan(text, new RegExp(`\\b(?:${LANGIUM_KEYWORDS.join('|')})\\b`, 'g'), 'keyword', out);
  // the name of a rule or terminal where it is defined
  scan(text, /^[ \t]*(?:entry[ \t]+|fragment[ \t]+|terminal[ \t]+(?:fragment[ \t]+)?|interface[ \t]+|type[ \t]+)?([A-Z_]\w*)(?=[ \t]*(?:returns|infers|extends|:|\{|=))/gm, 'function', out, 1);
  scan(text, /\b[A-Z]\w*\b/g, 'type', out);
  scan(text, /[=+?*!|&:;<>(){}\[\],.]|=>|\+=|\?=/g, 'operator', out);
  scan(text, /\/(?![/*])(?:\\.|[^/\\\n])+\//g, 'string', out);
  scan(text, STRINGS, 'string', out);
  scan(text, /\/\*[\s\S]*?\*\//g, 'comment', out);
  scan(text, /\/\/[^\n]*/g, 'comment', out);
  return out;
}

export function yaml(text: string): Range[] {
  const out: Range[] = [];
  scan(text, /\b(?:true|false|null|yes|no|on|off|~)\b/gi, 'constant', out);
  scan(text, NUMBERS, 'number', out);
  scan(text, STRINGS, 'string', out);
  scan(text, /^[ \t]*-?[ \t]*([\w.\-/@ ]+?|"[^"\n]*"|'[^'\n]*')(?=[ \t]*:(?:[ \t]|$))/gm, 'property', out, 1);
  scan(text, /(?:^|[ \t])(&\w+|\*\w+|!\w+)/gm, 'attribute', out, 1);
  scan(text, /(?:^|[ \t])(#[^\n]*)/gm, 'comment', out, 1);
  return out;
}

const WORDS = ['if', 'else', 'elif', 'for', 'while', 'return', 'function', 'class', 'import', 'from', 'as', 'const', 'let', 'var', 'def', 'in', 'not', 'and', 'or', 'true', 'false', 'null', 'none', 'new', 'try', 'catch', 'finally', 'select', 'from', 'where', 'insert', 'into', 'update', 'delete', 'create', 'table', 'join', 'on', 'group', 'order', 'by', 'limit', 'values', 'set'];
const SQL_WORDS = ['select', 'from', 'where', 'insert', 'into', 'update', 'delete', 'create', 'alter', 'drop', 'table', 'index', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'order', 'by', 'limit', 'values', 'set', 'and', 'or', 'not', 'null', 'primary', 'key', 'foreign', 'references', 'as', 'distinct', 'having', 'union', 'view'];
const DOCKER_WORDS = ['FROM', 'RUN', 'CMD', 'COPY', 'ADD', 'ENV', 'ARG', 'WORKDIR', 'EXPOSE', 'ENTRYPOINT', 'VOLUME', 'USER', 'LABEL', 'AS'];

/** What to use for a file with no grammar: by its filetype, the way it writes comments and its few common words. */
export function fallback(filetype: string | undefined): (text: string) => Range[] {
  switch (filetype) {
    case 'yaml':
      return yaml;
    case 'sql':
      return (t) => generic(t, { line: ['--'], block: true }, SQL_WORDS.flatMap((w) => [w, w.toUpperCase()]));
    case 'dockerfile':
      return (t) => generic(t, { line: ['#'] }, DOCKER_WORDS);
    case 'ini':
    case 'toml':
      return (t) => {
        const out = generic(t, { line: ['#', ';'] });
        scan(t, /^[ \t]*([\w.\-]+)(?=[ \t]*=)/gm, 'property', out, 1);
        scan(t, /^[ \t]*(\[[^\]\n]+\])/gm, 'type', out, 1);
        return out;
      };
    default:
      return (t) => generic(t, { line: ['//', '#'], block: true }, WORDS);
  }
}
