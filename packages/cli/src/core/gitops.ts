import fs from 'node:fs';
import path from 'node:path';
import {
  GitCommandError,
  configureCredentials as configureCredentialsWith,
  credentialOptions as credentialOptionsWith,
  gitOk as gitOkLib,
  gitOkAsync as gitOkAsyncLib,
  isAuthFailure,
  isRepo,
} from '@lbdudc/linea-git';
import { listLocalLines, readOrigin } from '@lbdudc/linea-core/workspace';

/**
 * Git, as this program uses it: the operations are linea-git's (`checkout`); what is here is what is of this program: which credential
 * helper git is given (this very program), and the words that tell a person how to get access when the host says no.
 */

export {
  changedCount,
  checkGitAccess,
  cloneUrlOf,
  git,
  gitAsync,
  isAuthFailure,
  isRepo,
  repoState,
  slug,
  type GitResult,
  type RepoState,
} from '@lbdudc/linea-git';
export { readOrigin, writeOrigin, type Origin } from '@lbdudc/linea-core/workspace';

/** The products of a line that is on LINEA that were made here (signed out or offline): folders that are not a checkout of LINEA's. */
export function pendingProductsOf(lineDir: string): string[] {
  if (!readOrigin(lineDir)?.lineId) return [];
  return fs
    .readdirSync(lineDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(lineDir, e.name, '.linea', 'spec.json')))
    .map((e) => e.name)
    .filter((name) => !readOrigin(path.join(lineDir, name)) && !isRepo(path.join(lineDir, name)));
}

const NO_ACCESS =
  '\n  git has no access to the host. Sign in again (login), or give a personal access token: login --token <token or file>' +
  '\n  (GitLab: the token needs read_repository and write_repository, or api; GitHub: repo). doctor --online tests it.';

/** What to add to what git said when it is an authentication failure: how to give git access. Nothing otherwise. */
export const accessHint = (said: string): string => (isAuthFailure(said) ? NO_ACCESS : '');

/** A failure of git that was the host refusing access says how to get it. */
const hinted = (e: unknown): unknown => (e instanceof GitCommandError && e.denied ? new Error(`${e.message}${NO_ACCESS}`) : e);

/** `git`, and the output; a failure throws with what git said (and how to get access, when that was the problem). */
export function gitOk(cwd: string | undefined, args: string[]): string {
  try {
    return gitOkLib(cwd, args);
  } catch (e) {
    throw hinted(e);
  }
}

export async function gitOkAsync(cwd: string | undefined, args: string[], opts: { onProgress?: (line: string) => void } = {}): Promise<string> {
  try {
    return await gitOkAsyncLib(cwd, args, opts);
  } catch (e) {
    throw hinted(e);
  }
}

// ---------------------------------------------------------------- credentials for git

/** What to run for `credential.helper`: this program, so `git push` finds the token with no token written in any repository. */
export function helperCommand(): string {
  const slash = (p: string) => p.replace(/\\/g, '/');
  // LINEA_ENTRY: the program to run as the helper when this process is not it (a test runner, an embedding program)
  const entry = process.env['LINEA_ENTRY'] ?? process.argv[1];
  const script = entry && fs.existsSync(entry) && !/^\/\$bunfs|^B:\/~BUN/.test(slash(entry)) ? entry : undefined;
  const runs = script && path.resolve(script) !== path.resolve(process.execPath);
  // a script run by bun reads the `.env` of the folder git is in: not the place to find out which server this is
  const program = script && /\.tsx$/.test(script) ? path.join(path.dirname(script), 'credential.ts') : script; // from the sources: see credential.ts
  const parts = [process.execPath, ...(runs ? ['--no-env-file', program as string] : []), 'credential'];
  return `!${parts.map((p) => `'${slash(p)}'`).join(' ')}`;
}

/** `-c` options that make git use our credential helper for this host, for a command that has no repository yet (clone). */
export const credentialOptions = (url: string): string[] => credentialOptionsWith(url, helperCommand());

/** The same, kept in the repository's own config, so `git pull/push` there find the token as well. */
export const configureCredentials = (dir: string, url: string): void => configureCredentialsWith(dir, url, helperCommand());

/** Where on the git host a package of the workspace comes from (`module get` wrote it in its origin), as a location: `gitlab:group/project`. */
export function hostLocationOf(dir: string): string | undefined {
  const origin = readOrigin(dir);
  if (!origin?.webUrl || (origin.provider !== 'gitlab' && origin.provider !== 'github')) return undefined;
  try {
    const repoPath = new URL(origin.webUrl).pathname.replace(/^\/+|\.git$|\/+$/g, '');
    return repoPath ? `${origin.provider}:${repoPath}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The lines of the workspace that name a package: by its folder (`file:modules/x`) or, for a copy of the host's, by its place there
 * (`gitlab:group/x`). A module is named by lines made of modules, a metamodel by projects.
 */
export function linesUsing(workdir: string, pkg: { kind: 'module' | 'metamodel'; location: string; dir: string }): string[] {
  const names = new Set([pkg.location, hostLocationOf(pkg.dir)].filter(Boolean));
  return listLocalLines(workdir)
    .filter((l) => {
      try {
        const spl = JSON.parse(fs.readFileSync(path.join(l.dir, 'spl.json'), 'utf8')) as { modules?: Record<string, string>; metamodels?: Record<string, string> };
        return Object.keys((pkg.kind === 'module' ? spl.modules : spl.metamodels) ?? {}).some((location) => names.has(location));
      } catch {
        return false;
      }
    })
    .map((l) => l.name);
}

/** What `used by` says of a package no line names. */
export const noLineUses = (kind: 'module' | 'metamodel'): string => (kind === 'module' ? 'no line of this workspace' : 'no project of this workspace (lines made of modules use it through them)');
