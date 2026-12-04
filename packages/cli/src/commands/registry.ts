import type { Command } from './types.js';
import { helpCommands } from './help.js';
import { authCommands } from './auth.js';
import { remoteCommands } from './remote.js';
import { modeCommands } from './mode.js';
import { configCommands } from './config.js';
import { fmCommands } from './fm.js';
import { splCommands } from './spl.js';
import { productCommands } from './product.js';
import { serverCommands } from './server.js';
import { moduleCommands } from './modules.js';
import { bridgeCommands } from './bridge.js';
import { packageCommands } from './packages.js';
import { catalogCommands } from './catalog.js';
import { workflowCommands } from './workflow.js';
import { openCommands } from './open.js';
import { graphCommands } from './graph.js';
import { viewCommands } from './view.js';
import { nounCommands } from './nouns.js';
import { systemCommands } from './system.js';
import { setupCommands } from './setup.js';
import { setLookup } from './lookup.js';
import { closest } from '../core/suggest.js';

const commands: Command[] = [
  ...helpCommands,
  ...authCommands,
  ...remoteCommands,
  ...modeCommands,
  ...configCommands,
  ...setupCommands,
  ...bridgeCommands,
  ...workflowCommands,
  ...splCommands,
  ...moduleCommands,
  ...fmCommands,
  ...productCommands,
  ...packageCommands,
  ...graphCommands,
  ...catalogCommands,
  ...openCommands,
  ...viewCommands,
  ...systemCommands,
  ...serverCommands,
];

// the same verbs for every noun (line check, product open, module get…): forwards to the bare ones
commands.push(...nounCommands(commands));

// what each command takes as its first word, for completion (Tab after `line show ` lists your lines)
const ARGS: Record<string, Command['arg'] | null> = {
  'line show': 'line', 'line delete': 'line', 'line graph': 'line', 'line open': 'line', 'line check': null,
  'line add': 'module+', 'line remove': 'splmodule', 'line update': 'splmodule',
  'module show': 'module', 'module delete': 'module', 'module check': 'module', 'module graph': 'module', 'module open': 'module', 'module publish': 'module', 'module get': 'hostmodule',
  'metamodel show': 'metamodel', 'metamodel delete': 'metamodel', 'metamodel check': 'metamodel', 'metamodel graph': 'metamodel', 'metamodel open': 'metamodel', 'metamodel publish': 'metamodel', 'metamodel get': 'hostmetamodel',
  open: 'target', help: 'command', 'product show': 'product',
};
const CHOICES: Record<string, string[]> = {
  mode: ['server', 'offline'],
  config: ['workspace', 'editor', 'server', 'theme'],
  login: ['gitlab', 'github', 'local'],
  'remote use': ['gitlab', 'github', 'local'],
  'remote link': ['gitlab', 'github'],
  'remote unlink': ['gitlab', 'github'],
  'admin reconcile': ['spls', 'products'],
};
for (const c of commands) {
  if (c.name in ARGS) {
    const arg = ARGS[c.name];
    if (arg) c.arg = arg;
    else delete c.arg;
  }
  if (CHOICES[c.name]) {
    c.choices = CHOICES[c.name]!;
    // the choices are the first word: a folder argument (`config <folder>`) is no longer completed
    if (c.name === 'config') delete c.arg;
  }
}

const byName = new Map<string, Command>();
for (const cmd of commands) {
  byName.set(cmd.name, cmd);
  for (const alias of cmd.aliases ?? []) byName.set(alias, cmd);
}
setLookup((name) => byName.get(name));

export function getCommand(name: string): Command | undefined {
  return byName.get(name);
}

export function allCommands(): Command[] {
  return commands;
}

/** The commands that are listed (help, completion): the ones that are not folded into another. */
export function visibleCommands(): Command[] {
  return commands.filter((c) => !c.hidden);
}

/** The nouns commands are grouped under: `line list`, `product show`… */
export const NOUNS = [...new Set(commands.filter((c) => c.name.includes(' ') && !c.hidden).map((c) => c.name.split(' ')[0]!))];

/**
 * Names that no longer exist, and what to type instead. The commands behind some of them are still inside (other commands use them),
 * but typing the old name only says where it went.
 */
export const RENAMED: Record<string, string> = {
  spl: 'line   (line list, line new, line show…)',
  server: 'config server <url>',
  browse: 'open --web   (or open --repo for the git host)',
  www: 'open --web',
  web: 'open --web',
  repo: 'open --repo',
  reveal: 'open --folder',
  folder: 'open --folder',
  explorer: 'open --folder',
  finder: 'open --folder',
  terminal: 'open --terminal',
  term: 'open --terminal',
  copy: 'open --path',
  path: 'open --path',
  publish: 'module publish --all --to <group or owner>',
  'fm metric': 'fm analyze --metric <name>',
  'fm edit': 'open fm',
  clone: 'get <line>',
  pull: 'get',
  link: 'push',
  profile: 'remote',
  online: 'mode server',
  offline: 'mode offline',
  me: 'whoami',
  account: 'whoami',
  'line modules': 'line show',
  'product models': 'product show',
  'product conflicts': 'product show',
  'product update': 'product features',
  'module clone': 'module get <name|gitlab:group/project>',
  'metamodel clone': 'metamodel get <name|github:owner/repo>',
  reconcile: 'admin reconcile <spls|products>',
  namespaces: 'admin namespaces',
};

export type Resolved =
  | { cmd: Command; args: string[] }
  | { noun: string; verbs: string[] }
  | { error: string };

/** The names a person may type: listed commands only. */
const typeable = (): Command[] => commands.filter((c) => !c.hidden);

/**
 * The command a line of words means: the longest name wins (`line list` before `spl`). A noun alone gives its verbs; a word that is
 * not a command gives where it went (`RENAMED`) or the nearest names.
 */
export function resolveCommand(tokens: readonly string[]): Resolved {
  const [first, second] = tokens.map((t) => t.toLowerCase());
  if (!first) return { error: 'Type a command. help lists them.' };
  const find = (name: string): Command | undefined => {
    const c = byName.get(name);
    return c && !c.hidden ? c : undefined;
  };
  if (second) {
    const two = find(`${first} ${second}`);
    if (two) return { cmd: two, args: tokens.slice(2) as string[] };
    const moved = RENAMED[`${first} ${second}`];
    if (moved) return { error: `✗ "${first} ${second}" is now: ${moved}` };
  }
  const verbsOf = (noun: string): string[] => typeable().filter((c) => c.name.startsWith(`${noun} `)).map((c) => c.name);
  const one = find(first);
  if (one) return { cmd: one, args: tokens.slice(1) as string[] };
  if (NOUNS.includes(first)) {
    const verbs = verbsOf(first);
    if (!second || second.startsWith('-')) return { noun: first, verbs };
    const near = closest(second, verbs.map((v) => v.slice(first.length + 1)));
    return { error: `✗ Unknown: ${first} ${second}.${near.length ? ` Did you mean: ${near.map((n) => `${first} ${n}`).join(', ')}?` : ''}\n  ${first}: ${verbs.map((v) => v.slice(first.length + 1)).join(', ')}` };
  }
  const moved = RENAMED[first];
  if (moved) return { error: `✗ "${first}" is now: ${moved}` };
  const names = [...new Set(typeable().flatMap((c) => [c.name.split(' ')[0]!, ...(c.aliases ?? [])]))];
  const near = closest(first, names);
  return { error: `✗ Unknown command: ${first}.${near.length ? ` Did you mean: ${near.join(', ')}?` : ''} help lists the commands.` };
}
