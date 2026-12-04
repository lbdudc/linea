import path from 'node:path';
import type { Session } from '../commands/types.js';
import { configureClient } from './client.js';
import { config } from './config.js';
import { loadState, resolveMode, serverOf } from './credentials.js';
import { findContext, type FolderContext } from './context.js';
import { resolveWorkdir } from './workdir.js';

/**
 * The session a command runs in: what was stored (server, user, editor) plus where you are. There is no active line; the mode (server or offline) is the one thing that is kept:
 * standing in a line makes commands about it, and its parent folder is the workspace, the way standing in a repository makes it the
 * one `git` acts on.
 */
let knownToken = '';

/** The workspace of a folder: the lines of a workspace sit directly in it, and the modules and metamodels they use next to them. */
const workdirAt = (folder: FolderContext, stored: string | undefined): string =>
  folder.workspace ?? (folder.line ? path.dirname(folder.line.dir) : resolveWorkdir(stored));

export function buildSession(opts: { cwd?: string } = {}): { session: Session; folder: FolderContext } {
  const stored = loadState();
  const baseUrl = serverOf(stored);
  const token = config.DEV_TOKEN || stored.token || '';
  configureClient({ baseUrl, token });
  knownToken = token;
  const cwd = opts.cwd ?? process.cwd();
  const folder = findContext(cwd);
  const workdir = workdirAt(folder, stored.workdir);

  return {
    folder,
    session: {
      baseUrl,
      authed: Boolean(token),
      mode: resolveMode(stored),
      user: stored.user,
      workdir,
      cwd,
      ...(stored.editor ? { editor: stored.editor } : {}),
      ...(stored.theme ? { theme: stored.theme } : {}),
    },
  };
}

/**
 * What a sign-in, a sign-out, a server, a mode or a workspace set elsewhere (a shell, another window) changed, and the workspace of the
 * folder the window is in now, for the window to take before each command: a command in the window then runs as `linea <command>` run
 * in that folder would.
 */
export function storedChanges(session: Session): Partial<Session> | undefined {
  const stored = loadState();
  const baseUrl = serverOf(stored);
  const token = config.DEV_TOKEN || stored.token || '';
  const mode = resolveMode(stored);
  const workdir = workdirAt(findContext(session.cwd ?? process.cwd()), stored.workdir);
  const moved = workdir !== session.workdir ? { workdir } : {};
  if (token === knownToken && baseUrl === session.baseUrl && mode === (session.mode ?? mode) && stored.user?.username === session.user?.username) {
    return 'workdir' in moved ? moved : undefined;
  }
  const signedElsewhere = token !== knownToken;
  knownToken = token;
  configureClient({ baseUrl, token });
  return { baseUrl, mode, authed: Boolean(token), user: stored.user, ...moved, ...(signedElsewhere ? { expired: false } : {}) };
}
