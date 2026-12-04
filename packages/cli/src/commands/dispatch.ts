import { handleApiError } from '../core/client.js';
import type { FolderContext } from '../core/context.js';
import { resolveCommand } from './registry.js';
import { helpText, nounHelp, usageOf } from './help.js';
import { flagsOf, GLOBAL_FLAGS } from '../core/flags.js';
import { closest } from '../core/suggest.js';
import { contextLine, modeOf, needsServerText, online } from '../core/mode.js';
import type { Command, CommandContext, Session } from './types.js';

export type Hooks = Pick<CommandContext, 'updateSession' | 'setStatus' | 'print' | 'clear' | 'exit' | 'dialog' | 'detail' | 'showFile' | 'wizard'>;

export interface Outcome {
  /** 0 ok · 1 it failed (or a check found problems) · 2 it was used wrong */
  code: 0 | 1 | 2;
  text: string;
  /** the command did not run or threw: `text` is the reason (for stderr), not a result */
  error?: true;
  data?: unknown;
  json: boolean;
  /** where the command worked, for commands of the server (see `contextLine`) */
  context?: string;
}

/** The words with the global flags taken out, and which of them were there. */
export function splitGlobals(tokens: readonly string[]): { rest: string[]; json: boolean; offline: boolean } {
  // `--local` is what `--offline` was called: it still works, and the server's own `local` host is not confused with it
  const words = ['--json', '--offline', '--local'];
  return { rest: tokens.filter((t) => !words.includes(t)), json: tokens.includes('--json'), offline: tokens.includes('--offline') || tokens.includes('--local') };
}

/**
 * Whether the command may run in the mode the session is in: a command of the server does not run offline, and one that has both
 * sides does not guess when the server is wanted but there is no sign-in (it never quietly does the other thing).
 */
export function gate(cmd: Command, session: Session): string | undefined {
  const where = cmd.where ?? (cmd.requiresAuth ? 'server' : 'machine');
  if (where === 'machine') return undefined;
  if (online(session)) return undefined;
  if (where === 'both' && (modeOf(session) === 'offline' || cmd.worksHere)) return undefined;
  return needsServerText(cmd.name, session);
}

/** Commands that say where they are working: the line is printed before them (to stderr, so what a program reads is untouched). */
export const showsContext = (cmd: Command): boolean => (cmd.where ?? (cmd.requiresAuth ? 'server' : 'machine')) !== 'machine';

/** A flag the command does not have (with the nearest one it does): it is refused, not taken for an argument or ignored. */
function unknownFlag(cmd: Command, args: readonly string[]): string | undefined {
  const known = [...flagsOf(cmd).map((f) => f.name), ...GLOBAL_FLAGS.map((f) => f.name)];
  for (const a of args) {
    if (!/^--[a-z]/i.test(a)) continue;
    const name = a.split('=')[0]!;
    if (known.includes(name) || known.includes(name.replace(/^--no-/, '--'))) continue;
    const near = closest(name.slice(2), known.map((k) => k.slice(2))).map((k) => `--${k}`);
    return `✗ ${cmd.name} has no flag ${name}.${near.length ? ` Did you mean: ${near.join(', ')}?` : ''}\n  usage: ${usageOf(cmd)}`;
  }
  return undefined;
}

const firstPositional = (args: readonly string[]): string | undefined => args.find((a) => !a.startsWith('-'));

/** Runs a line of words as a command: what both the interactive window and `linea <words>` do. */
export async function execute(opts: {
  tokens: readonly string[];
  session: Session;
  folder?: FolderContext;
  hooks: Hooks;
  /** gives the command up (see `cancellable`) */
  signal?: AbortSignal;
}): Promise<Outcome> {
  // `/line list`, `line list` and `linea line list` are the same thing
  const [first = '', ...others] = opts.tokens;
  const { rest: all, json, offline } = splitGlobals(first.startsWith('/') ? [first.slice(1), ...others].filter(Boolean) : opts.tokens);
  const session: Session = { ...opts.session, ...(json ? { json } : {}), ...(offline ? { mode: 'offline', modeOverride: true } : {}) };

  // `--help` anywhere explains the command, before anything asks for a sign-in
  const wantsHelp = all.some((t) => t === '--help' || t === '-h');
  const rest = all.filter((t) => t !== '--help' && t !== '-h');
  if (wantsHelp) return { code: 0, text: helpText(rest, session), json };

  const resolved = resolveCommand(rest);
  if ('error' in resolved) return { code: 2, text: resolved.error, error: true, json };
  if ('noun' in resolved) return { code: 2, text: nounHelp(resolved.noun), error: true, json };
  const { cmd } = resolved;
  let { args } = resolved;

  const unknown = unknownFlag(cmd, args);
  if (unknown) return { code: 2, text: unknown, error: true, json };

  if (cmd.windowOnly && !session.interactive) {
    return { code: 2, text: `✗ ${cmd.name} is for the window (linea with no command opens it). ${cmd.windowOnly}`, error: true, json };
  }

  const refused = gate(cmd, session);
  if (refused) return { code: 1, text: refused, error: true, json, context: contextLine(session) };

  // standing in a product, the product is the one meant
  if (cmd.arg === 'product' && opts.folder?.product && !firstPositional(args)) args = [opts.folder.product.name, ...args];

  let data: unknown;
  const ctx: CommandContext = {
    ...opts.hooks,
    session,
    args,
    rest: args.join(' '),
    ...(opts.signal ? { signal: opts.signal } : {}),
    data: (v) => {
      data = v;
    },
  };
  // a command that changes the session (cd, line new) changes the one it was given too, so the rest of the line sees it
  const update = opts.hooks.updateSession;
  ctx.updateSession = (patch) => {
    ctx.session = { ...ctx.session, ...patch };
    update(patch);
  };

  try {
    const text = String(await cmd.run(ctx));
    const failed = /^[✗]/.test(text.trimStart());
    const usage = /^Usage:/.test(text);
    const hint = usage ? `${text}\n  (${cmd.name} --help explains it)` : text;
    return {
      code: usage ? 2 : failed ? 1 : 0,
      text: hint,
      ...(showsContext(cmd) ? { context: contextLine(ctx.session) } : {}),
      ...(usage ? { error: true as const } : {}),
      ...(data !== undefined ? { data } : {}),
      json,
    };
  } catch (err) {
    return { code: 1, text: handleApiError(err), error: true, json };
  }
}

/** What to print for an outcome: JSON when it was asked for and the command has data; otherwise the text. */
export function render(outcome: Outcome): string {
  if (outcome.json) return JSON.stringify(outcome.data !== undefined ? outcome.data : { ok: outcome.code === 0, message: outcome.text }, null, 2);
  return outcome.text;
}
