import type { Command, Session } from './types.js';
import { getCommand, visibleCommands } from './registry.js';
import { guideState, tipsFor } from '../core/guide.js';
import { flagsOf, GLOBAL_FLAGS } from '../core/flags.js';
import { contextLine } from '../core/mode.js';
import { KEYS_HELP, keysDialog } from '../ui/keys.js';

/** The groups `help` shows, in order: a name is a command on its own, or a noun whose verbs follow it (`ln` → `ln list|show|…`). */
export const GROUPS: { title: string; names: string[] }[] = [
  { title: 'Work', names: ['get', 'status', 'push', 'show', 'open', 'view', 'check', 'generate', 'delete', 'publish', 'cd'] },
  { title: 'Lines', names: ['ln', 'add', 'remove', 'update'] },
  { title: 'Products', names: ['product'] },
  { title: 'Feature model', names: ['fm'] },
  { title: 'Modules', names: ['module', 'metamodel'] },
  { title: 'Account', names: ['login', 'logout', 'whoami', 'remote', 'mode', 'config'] },
  { title: 'More', names: ['registry', 'doctor', 'init', 'admin'] },
  { title: 'Session', names: ['help', 'keys', 'clear', 'exit'] },
];

/** Usage as it is typed in a shell or in the window: with no leading slash (the window takes it either way). */
export const usageOf = (c: Command): string => (c.usage ?? c.name).replace(/(^|\s)\/(?=[a-z])/g, '$1');

const noun = (c: Command): string => c.name.split(' ')[0]!;
const verbOf = (c: Command): string => c.name.split(' ').slice(1).join(' ');
const whereOf = (c: Command): 'server' | 'both' | 'machine' => c.where ?? (c.requiresAuth ? 'server' : 'machine');

/** Words laid out in lines no wider than `width`, the next lines hanging under the first word after the label. */
function wrap(label: string, labelWidth: number, items: string[], sep: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const item of items) {
    const next = line ? `${line}${sep}${item}` : item;
    if (line && labelWidth + next.length > width) {
      lines.push(line + sep.trimEnd());
      line = item;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.map((l, i) => `${i === 0 ? label.padEnd(labelWidth) : ' '.repeat(labelWidth)}${l}`);
}

/** The verbs of one noun, as `ln list|show|new`; two nouns with the same verbs (`module`, `metamodel`) share the row. */
function nounRows(names: string[], byNoun: Map<string, Command[]>): string[] {
  const items: string[] = [];
  const done = new Set<string>();
  for (const n of names) {
    if (done.has(n)) continue;
    const cmds = byNoun.get(n);
    if (!cmds?.length) continue;
    const verbs = cmds.map(verbOf).join('|');
    const twins = names.filter((m) => m !== n && !done.has(m) && byNoun.get(m)?.map(verbOf).join('|') === verbs);
    for (const t of twins) done.add(t);
    done.add(n);
    items.push(`${[n, ...twins].join('|')} ${verbs}`);
  }
  return items;
}

const detail = (c: Command): string => {
  const lines = [`${c.name} — ${c.summary}`];
  if (c.description) lines.push('', c.description);
  lines.push('', `  usage     ${usageOf(c)}`);
  if (c.aliases?.length) lines.push(`  also      ${c.aliases.join(', ')}`);
  const where = whereOf(c);
  if (where === 'server') lines.push('  works     with the LINEA server only (mode server, login)');
  else if (where === 'both') lines.push('  works     on the LINEA server (server mode) or on this machine (offline), by the mode you are in');
  const flags = flagsOf(c);
  if (flags.length) {
    lines.push('', 'Flags:');
    const width = Math.max(...flags.map((f) => `${f.name}${f.arg ? ` ${f.arg}` : ''}`.length)) + 2;
    for (const f of flags) lines.push(`  ${`${f.name}${f.arg ? ` ${f.arg}` : ''}`.padEnd(width)}${f.desc ?? ''}`.trimEnd());
  }
  if (c.examples?.length) lines.push('', 'Examples:', ...c.examples.map((e) => `  ${e}`));
  lines.push('', `Every command also takes: ${GLOBAL_FLAGS.map((f) => f.name).join(' ')}`);
  return lines.join('\n');
};

/** What a noun alone (`linea spl`) shows: its verbs, one line each. */
export function nounHelp(nounName: string): string {
  const cmds = visibleCommands().filter((c) => c.name.startsWith(`${nounName} `));
  const width = Math.max(...cmds.map((c) => c.name.length)) + 2;
  return [`${nounName}:`, ...cmds.map((c) => `  ${c.name.padEnd(width)}${c.summary}`), '', `${nounName} <verb> --help explains one.`].join('\n');
}

/** Markdown of every command, for the README: `linea help --markdown`. */
export function commandReference(): string {
  const rows = visibleCommands().map((c) => `| \`${usageOf(c).replace(/\|/g, '\\|')}\` | ${c.summary.replace(/\|/g, '\\|')} |`);
  return ['| Command | What it does |', '| --- | --- |', ...rows].join('\n');
}

/** `help`, `help <command>`, `<command> --help`: the same text wherever it is asked for. */
export function helpText(words: string[], session: Session, columns = 96): string {
  const shown = visibleCommands().filter((c) => session.interactive || !c.windowOnly);
  if (words.length) {
    const lower = words.map((a) => a.replace(/^\//, '').toLowerCase());
    const exact = getCommand(lower.join(' ')) ?? getCommand(lower[0]!);
    const family = shown.filter((c) => c.name.startsWith(`${lower[0]} `));
    if (exact && !exact.hidden && (lower.length > 1 ? exact.name === lower.join(' ') || exact.name === lower[0] : true)) return detail(exact);
    if (family.length) return nounHelp(lower[0]!);
    return `✗ No command called "${lower.join(' ')}". help lists them.`;
  }

  const state = guideState(session);
  const tips = tipsFor(state);
  const out: string[] = [contextLine(session), ''];
  const where = state.product ? `in the product ${state.product.name}` : state.line ? `in the line ${state.line.name}` : state.pkg ? `in the ${state.pkg.kind} ${state.pkg.name}` : 'outside a line';
  out.push(`Start here (${where}):`);
  const tw = Math.min(34, Math.max(...tips.map((t) => t.command.length)) + 2);
  for (const t of tips.slice(0, 4)) out.push(`  ${t.command.padEnd(tw)}${t.why}`);

  const byNoun = new Map<string, Command[]>();
  for (const c of shown) if (c.name.includes(' ')) byNoun.set(noun(c), [...(byNoun.get(noun(c)) ?? []), c]);
  const known = new Set(shown.map((c) => c.name.split(' ')[0]!));
  const titleWidth = Math.max(...GROUPS.map((g) => g.title.length)) + 2;
  out.push('', 'Commands:');
  const listed = new Set<string>();
  for (const g of GROUPS) {
    const singles = g.names.filter((n) => known.has(n) && !byNoun.has(n) && getCommand(n));
    const nouns = g.names.filter((n) => byNoun.has(n));
    const items = [...(singles.length ? [singles.join(' · ')] : []), ...nounRows(nouns, byNoun)];
    for (const n of [...singles, ...nouns]) listed.add(n);
    if (!items.length) continue;
    // the singles go on one row; each noun gets a row of its own
    const rows = items.flatMap((item, i) => wrap(i === 0 ? g.title : '', titleWidth + 2, [item], '', columns).map((l) => `  ${l}`));
    out.push(...rows);
  }
  const rest = [...new Set(shown.map((c) => noun(c)))].filter((n) => !listed.has(n));
  if (rest.length) out.push(...wrap('Other', titleWidth + 2, rest, ' · ', columns).map((l) => `  ${l}`));
  out.push('', 'check, open, get, push, status and generate act on where you are, or on what you name (check gis, open shop, get maps).', session.interactive ? 'help <command> explains one · <command> --help too · Tab completes · ? lists the keys' : 'help <command> explains one · <command> --help too · linea with no command opens the window');
  return out.join('\n');
}

const help: Command = {
  name: 'help',
  aliases: ['h'],
  summary: 'List the commands, or explain one',
  usage: 'help [command]',
  examples: ['help', 'help ln', 'help ln new'],
  flags: ['--markdown (every command, as markdown)'],
  run: ({ args, session }) => (args.includes('--markdown') ? commandReference() : helpText(args, session)),
};

const keys: Command = {
  name: 'keys',
  aliases: ['?'],
  summary: 'The keyboard shortcuts of the window',
  usage: 'keys',
  run: ({ dialog }) => {
    if (!dialog) return KEYS_HELP;
    dialog(keysDialog());
    return '';
  },
};

const clear: Command = {
  name: 'clear',
  aliases: ['cls'],
  summary: 'Clear the screen',
  windowOnly: 'Your shell clears its own (clear, cls).',
  run: ({ clear: doClear }) => {
    doClear();
    return '';
  },
};

const exit: Command = {
  name: 'exit',
  aliases: ['quit', 'q'],
  summary: 'Quit linea',
  windowOnly: 'A command in a shell ends by itself.',
  run: ({ exit: doExit }) => {
    doExit();
    return 'Bye.';
  },
};

export const helpCommands: Command[] = [help, keys, clear, exit];
