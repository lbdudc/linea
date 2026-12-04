import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createFsPackageSource, createRoutingSource, type PackageCatalog, type PackageFiles, type PackageSource } from '@lbdudc/linea-core';
import {
  createGitCatalog,
  createGitProvider,
  createPackageSource,
  gitConfigFromEnv,
  listPackages,
  listRegisteredPackages,
  type GitConfig,
  type GitProvider,
  type PackageKind,
  type PackageSummary,
} from '@lbdudc/linea-git';
import { splalm } from './client.js';
import { saveState, storedGit, type StoredGit } from './credentials.js';
import { localPackageSource } from './localSource.js';

/**
 * The CLI talks to a git host (GitLab or GitHub) through `@lbdudc/linea-git`, the same library the LINEA server uses, so a package
 * can be listed, published and used from a terminal without the server in the way. The host is told as the server is told it:
 *
 *   GIT_PROVIDER=gitlab|github
 *   GitLab:  GITLAB_HOSTNAME (and GITLAB_TOKEN)        GitHub:  GITHUB_URL / GITHUB_API_URL if not github.com (and GITHUB_TOKEN)
 *   LINEA_GIT_TOKEN  a token for either (it wins over the two above)
 *   LINEA_TRUSTED_NAMESPACES  where packages may come from (they carry scripts that run here)
 *   LINEA_REGISTRY  the repository that holds the catalog of registered packages (`gitlab:linea/registry`); with it, `list --remote`
 *                   shows what is registered there instead of every repository that has the topic
 */

export interface GitSettings {
  config: GitConfig;
  token: string;
  /** where the token comes from: the environment, what LINEA's server gave, or a personal access token the user gave */
  source: 'environment' | 'server' | 'token';
  /** the name to give git with the token, when the user chose one (`login --username`) */
  username?: string;
}

type Env = Record<string, string | undefined>;

/** What a host is called to the person. */
export const hostLabel = (provider: string | undefined): string => (provider === 'github' ? 'GitHub' : provider === 'local' ? 'LINEA git' : 'GitLab');

/** The token of the user for the host: what to say to it. `undefined` when none is set. */
export function gitToken(config: GitConfig, env: Env = process.env): string | undefined {
  return env['LINEA_GIT_TOKEN'] ?? (config.provider === 'github' ? env['GITHUB_TOKEN'] : env['GITLAB_TOKEN']);
}

/** The host the stored credentials are for, as settings (the rest of the configuration still comes from the environment). */
export function gitConfigOf(stored: StoredGit, env: Env = process.env): GitConfig {
  return gitConfigFromEnv({
    REDIRECT_URI: 'http://127.0.0.1',
    ...env,
    GIT_PROVIDER: stored.provider,
    // the repositories of a LINEA that keeps them itself are served by its server, under /git
    ...(stored.provider === 'local' && stored.host.url ? { LINEA_GIT_URL: stored.host.url } : {}),
    ...(stored.host.url ? { GITLAB_HOSTNAME: stored.host.url } : {}),
    ...(stored.host.webUrl ? { GITHUB_URL: stored.host.webUrl } : {}),
    ...(stored.host.apiUrl ? { GITHUB_API_URL: stored.host.apiUrl } : {}),
  });
}

/**
 * The host and the token, or an error that says what is missing. A token in the environment wins; without one, what the LINEA server
 * gave at `login` is used, so signing in once is enough.
 */
export function gitSettings(env: Env = process.env, stored: StoredGit | undefined = storedGit()): GitSettings {
  const config = gitConfigFromEnv({ REDIRECT_URI: 'http://127.0.0.1', ...env });
  const token = gitToken(config, env);
  // (on the local host the name is the account's: git asks for it with the token as the password)
  if (!token && stored?.token) return { config: gitConfigOf(stored, env), token: stored.token, source: stored.source, ...((stored.source === 'token' || stored.provider === 'local') && stored.username ? { username: stored.username } : {}) };
  const host = hostLabel(config.provider);
  if (!token && !env['GIT_PROVIDER'] && !env['GITLAB_HOSTNAME']) {
    throw new Error('Not signed in to the git host: login (LINEA gives your git access), or export GITLAB_HOSTNAME=https://… and GITLAB_TOKEN=… (GITHUB_TOKEN for GitHub).');
  }
  if (config.provider === 'gitlab' && !config.gitlab?.url) {
    throw new Error('GitLab is the git host but its address is not set: export GITLAB_HOSTNAME=https://… (or GIT_PROVIDER=github).');
  }
  if (!token) {
    throw new Error(
      `No ${host} token: export ${config.provider === 'github' ? 'GITHUB_TOKEN' : 'GITLAB_TOKEN'}=… (or LINEA_GIT_TOKEN) with the rights to ${config.provider === 'github' ? '`repo`' : '`api`'}, or: login --token <token or file>`,
    );
  }
  return { config, token, source: 'environment' };
}

/** What the CLI cannot do against a LINEA that keeps its repositories itself: the library reads them on the server's disk, not over the network. */
export const LOCAL_HOST_LIMIT =
  "This LINEA keeps its repositories itself: get, push and clone work (they use git over HTTP), but the CLI cannot list packages or the registry from the host. Use the web app for those.";

export function gitProviderOf(settings: GitSettings = gitSettings()): GitProvider {
  if (settings.config.provider === 'local') throw new Error(LOCAL_HOST_LIMIT);
  return createGitProvider(settings.config);
}

/** The catalog of registered packages, or `undefined` when no `LINEA_REGISTRY` says where it is. */
export function catalogOf(settings: GitSettings = gitSettings()): PackageCatalog | undefined {
  const location = settings.config.registry;
  return location ? createGitCatalog({ provider: gitProviderOf(settings), token: settings.token, location }) : undefined;
}

/** The packages of one kind on the git host: the registered ones when there is a registry, otherwise every one that has the topic. */
export async function remotePackages({ settings, kind }: { settings: GitSettings; kind: PackageKind }): Promise<PackageSummary[]> {
  const provider = gitProviderOf(settings);
  const catalog = catalogOf(settings);
  if (catalog) {
    return listRegisteredPackages({ provider, token: settings.token, kind, catalog, source: createPackageSource(settings.config, { token: settings.token, userId: 'cli' }) });
  }
  return listPackages({ provider, token: settings.token, kind, config: settings.config, userId: 'cli' });
}

/**
 * Where a local line reads its packages from: the folders of the workspace (`file:modules/x`) and, when a git host is set up, the
 * host's repositories (`gitlab:group/project`, `github:owner/repo`). Without a host only the workspace is read.
 */
export function packageSourceOf(fsSource: PackageSource, workdir: string | undefined, env: Env = process.env, stored?: StoredGit): PackageSource {
  let settings: GitSettings;
  try {
    settings = gitSettings(env, stored ?? storedGit());
  } catch (e) {
    const host = withLocalCopies(workdir, undefined, (e as Error).message);
    return createRoutingSource({ sources: { file: fsSource, gitlab: host, github: host } });
  }
  if (settings.config.provider === 'local') {
    const url = (stored ?? storedGit())?.host.url ?? env['LINEA_GIT_URL'];
    if (!url) return fsSource;
    return createRoutingSource({ sources: { file: fsSource, local: localPackageSource({ url, token: settings.token, username: settings.username }) } });
  }
  const remote = renewing((token) => createPackageSource(settings.config, { token, userId: 'cli' }), settings, stored ?? storedGit());
  const host = withLocalCopies(workdir, remote);
  return createRoutingSource({ sources: { file: fsSource, gitlab: host, github: host } });
}

/** A folder of the workspace that is a copy of a package of the host (`module get`, `metamodel get` put it there). */
export interface LocalCopy {
  /** its `file:` location */
  location: string;
  dir: string;
  /** the version of its files as they are now */
  version: string;
  /** the versions the host published, oldest first, as the copy has their tags `vX.Y.Z`: the copy gives these, not its files as they are now */
  published: string[];
}

const gitIn = (dir: string, args: string[]): Promise<Buffer | undefined> =>
  new Promise((resolve) => execFile('git', args, { cwd: dir, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, out) => resolve(err ? undefined : out)));

export async function localCopyOf(workdir: string, location: string): Promise<LocalCopy | undefined> {
  const m = LOCATION_RE.exec(location);
  if (!m) return undefined;
  const repoPath = m[2]!.replace(/\.git$|\/+$/g, '').toLowerCase();
  const name = repoPath.split('/').pop()!;
  const folders = createFsPackageSource({ root: workdir });
  for (const kind of ['modules', 'metamodels']) {
    const at = `file:${kind}/${name}`;
    const dir = path.join(workdir, kind, name);
    try {
      const origin = JSON.parse(fs.readFileSync(path.join(dir, '.linea', 'origin.json'), 'utf8')) as { provider?: string; webUrl?: string };
      const there = origin.webUrl ? new URL(origin.webUrl).pathname.replace(/^\/+|\.git$|\/+$/g, '').toLowerCase() : undefined;
      if (origin.provider !== m[1] || there !== repoPath) continue;
      const [version] = await folders.listVersions({ location: at });
      if (!version) continue;
      const tags = (await gitIn(dir, ['tag', '--list', 'v*']))?.toString() ?? '';
      const published = tags.split(/\r?\n/).map((t) => /^v(\d+\.\d+\.\d+)$/.exec(t.trim())?.[1]).filter((v): v is string => Boolean(v));
      published.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      return { location: at, dir, version, published };
    } catch {
      continue;
    }
  }
  return undefined;
}

/** A published version of a copy, as its tag has it (the commit the host has): not the files of the folder as they are now. */
function taggedFiles(dir: string, version: string): PackageFiles {
  const tag = `v${version}`;
  return {
    read: async ({ path: file }) => gitIn(dir, ['show', `${tag}:${file}`]).then((out) => out && new Uint8Array(out)),
    list: async ({ dir: sub }) => {
      const out = (await gitIn(dir, ['ls-tree', '-r', '--name-only', tag, ...(sub ? ['--', sub] : [])]))?.toString() ?? '';
      return out.split(/\r?\n/).filter(Boolean);
    },
  };
}

const LOCATION_RE = /^(gitlab|github):(.+)$/;

/**
 * The packages of the host, and when the host cannot answer (no sign-in, a revoked token, no network) the copy of the workspace: a line
 * whose modules and metamodels are here works without the host, with the versions the host published.
 */
export function withLocalCopies(workdir: string | undefined, remote: PackageSource | undefined, noAccess?: string): PackageSource {
  const fallback = async <T>(location: string, fromHost: (() => Promise<T>) | undefined, fromCopy: (copy: LocalCopy) => Promise<T>): Promise<T> => {
    let failure: unknown;
    if (fromHost) {
      try {
        return await fromHost();
      } catch (e) {
        failure = e;
      }
    }
    const copy = workdir ? await localCopyOf(workdir, location) : undefined;
    if (copy?.published.length) return fromCopy(copy);
    if (copy) throw new Error(`${location} could not be read from the git host, and your copy of it (${copy.location.slice('file:'.length)}) has none of its published versions (no tag vX.Y.Z): sign in to use what the host has.`);
    if (failure) throw failure;
    const get = /\/metamodels\//.test(location) ? `metamodel get ${location}` : /\/modules\//.test(location) ? `module get ${location}` : `module get ${location} or metamodel get ${location}`;
    throw new Error(`${location} is on the git host, linea has no access to it, and your workspace has no copy of it (signed in, ${get} brings one). ${noAccess ?? ''}`.trim());
  };
  const published = (copy: LocalCopy, version: string): string => {
    if (copy.published.includes(version)) return version;
    throw new Error(`${copy.location.slice('file:'.length)} has no v${version}: it is not published (sign in to use what the host has).`);
  };
  const fromCopy = (location: string, version: string) => fallback(location, undefined, async (copy) => taggedFiles(copy.dir, published(copy, version)));
  const open = async (location: string, version: string): Promise<PackageFiles> => {
    const files = await fallback(location, remote && (() => remote.open({ location, version })), async (copy) => taggedFiles(copy.dir, published(copy, version)));
    if (!remote) return files;
    let copy: Promise<PackageFiles> | undefined;
    const orCopy = <T>(fromHost: Promise<T>, read: (files: PackageFiles) => Promise<T>): Promise<T> =>
      fromHost.catch(async (e) => read(await (copy ??= fromCopy(location, version)).catch(() => Promise.reject(e))));
    return {
      read: (args) => orCopy(files.read(args), (c) => c.read(args)),
      list: (args) => orCopy(files.list(args), (c) => c.list(args)),
      ...(files.prefetch ? { prefetch: (paths: string[]) => files.prefetch!(paths) } : {}),
    };
  };
  return {
    listVersions: ({ location }) => fallback(location, remote && (() => remote.listVersions({ location })), async (copy) => copy.published),
    open: ({ location, version }) => open(location, version),
    revision: ({ location, version }) =>
      fallback(location, remote?.revision && (() => remote.revision!({ location, version })), async (copy) =>
        (await gitIn(copy.dir, ['rev-list', '-n', '1', `v${published(copy, version)}`]))?.toString().trim() || undefined,
      ).catch(() => undefined),
  };
}

/** What the host says when the token is no longer good: LINEA's server renews its OAuth token, and the copy kept here is revoked with it. */
const isRevoked = (e: unknown): boolean => /invalid_token|revoked|401|unauthori[sz]ed/i.test(String((e as Error)?.message ?? e));

/**
 * A package source that, when the host refuses the token LINEA's server gave, asks the server for the current one once, keeps it, and
 * tries again. The files of a package are read after it is opened, so a refusal there is the same: the package is opened again with the
 * new token and the read is tried again. A token the user gave (`login --token`) or one from the environment is theirs to change: it is
 * not replaced.
 */
export function renewing(
  make: (token: string) => PackageSource,
  settings: GitSettings,
  stored: StoredGit | undefined,
  renew: (stored: StoredGit) => Promise<string | undefined> = renewServerToken,
): PackageSource {
  let source = make(settings.token);
  // asked at most once per command, and shared by every call that meets the refusal at the same time
  let renewal: Promise<boolean> | undefined;
  let unreachable = false;
  const renewOnce = (): Promise<boolean> =>
    (renewal ??= (async () => {
      const fresh = stored
        ? await renew(stored).catch(() => {
            unreachable = true;
            return undefined;
          })
        : undefined;
      if (fresh) source = make(fresh);
      return Boolean(fresh);
    })());
  const notRenewed = (e: unknown): Error =>
    new Error(
      `The git host refused the access LINEA gave you (it expires: ${(e as Error)?.message ?? e}), and ${unreachable ? "LINEA's server could not be reached to renew it: is it running?" : 'LINEA did not renew it: login again'} (or login --token <token>).`,
    );
  const canRenew = (e: unknown) => settings.source === 'server' && Boolean(stored) && isRevoked(e);

  const attempt = async <T>(call: (s: PackageSource) => Promise<T>): Promise<T> => {
    const used = source;
    try {
      return await call(used);
    } catch (e) {
      if (!canRenew(e)) throw e;
      // another call may have renewed it already: then this one only has to use the new source
      if (used === source && !(await renewOnce())) throw notRenewed(e);
      if (used === source) throw e;
      return call(source);
    }
  };

  const openFiles = async (args: { location: string; version: string }): Promise<PackageFiles> => {
    let opened = await attempt((s) => s.open(args));
    let openedWith = source;
    const again = async <T>(call: (f: PackageFiles) => Promise<T>): Promise<T> => {
      try {
        return await call(opened);
      } catch (e) {
        if (!canRenew(e)) throw e;
        if (openedWith === source && !(await renewOnce())) throw notRenewed(e);
        if (openedWith === source) throw e;
        opened = await source.open(args);
        openedWith = source;
        return call(opened);
      }
    };
    return {
      read: (a) => again((f) => f.read(a)),
      list: (a) => again((f) => f.list(a)),
      prefetch: (paths) => opened.prefetch?.(paths),
    };
  };

  return {
    listVersions: (args) => attempt((s) => s.listVersions(args)),
    open: openFiles,
    revision: (args) => attempt(async (s) => s.revision?.(args)),
  };
}

/** The git token LINEA's server has now for this person (`/api/users/git-credentials`), kept for the next commands too. */
async function renewServerToken(stored: StoredGit): Promise<string | undefined> {
  const creds = (await splalm.get('/api/users/git-credentials')) as Omit<StoredGit, 'server' | 'source'> | null;
  if (!creds?.token) return undefined;
  saveState({ git: { ...creds, server: stored.server, source: 'server' } });
  return creds.token;
}
