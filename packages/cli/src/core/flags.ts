import type { Command } from '../commands/types.js';

/** One flag of a command, read from the strings of `Command.flags` (`--kind plain|project|modular`, `--repo (the git host)`). */
export interface FlagSpec {
  name: string;
  /** what it takes: `folder`, `a|b|c` */
  arg?: string;
  desc?: string;
  /** the values it can have, when they are a fixed list (`plain|project|modular`) */
  values?: string[];
}

export function parseFlagSpec(text: string): FlagSpec {
  const note = /\(([^)]*)\)\s*$/.exec(text);
  const head = (note ? text.slice(0, note.index) : text).trim();
  const [name = '', ...rest] = head.split(/\s+/);
  const arg = rest.join(' ') || undefined;
  const values = arg && /^[\w.-]+(\|[\w.-]+)+$/.test(arg) ? arg.split('|') : undefined;
  return { name, ...(arg ? { arg } : {}), ...(note?.[1] ? { desc: note[1] } : {}), ...(values ? { values } : {}) };
}

export const flagsOf = (cmd: Command): FlagSpec[] => (cmd.flags ?? []).map(parseFlagSpec);

/** Flags every command takes. */
export const GLOBAL_FLAGS: FlagSpec[] = [
  { name: '--json', desc: 'data for a program, not text' },
  { name: '--offline', desc: 'this machine only, for this command' },
  { name: '--help', desc: 'explain the command' },
];
