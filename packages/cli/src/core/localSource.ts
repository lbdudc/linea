import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createFsFiles, type PackageFiles, type PackageSource } from '@lbdudc/linea-core';

const run = promisify(execFile);

/**
 * The packages of a LINEA that keeps its repositories itself (`local:group/name`), read with git over HTTP from its server (`<url>/…​.git`):
 * the host's library reads them on the server's disk, which a terminal does not have. A version is a tag `vX.Y.Z`.
 */
export function localPackageSource({ url, token, username }: { url: string; token: string; username?: string }): PackageSource {
  const opened = new Map<string, Promise<PackageFiles>>();
  let cache: string | undefined;

  const repositoryOf = (location: string): string => {
    const repository = location.replace(/^local:/, '');
    if (!repository || repository.split('/').some((part) => !/^[A-Za-z0-9_][\w.-]*$/.test(part))) {
      throw new Error(`"${location}" is not a package location (local:group/name).`);
    }
    return `${url.replace(/\/+$/, '')}/${repository}.git`;
  };

  // the token goes in the environment: not in the arguments, which other users of the machine can read, nor in a file
  const git = async (args: string[]): Promise<string> => {
    const header = `Authorization: Basic ${Buffer.from(`${username ?? 'git'}:${token}`).toString('base64')}`;
    const { stdout } = await run('git', args, {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '', GIT_CONFIG_KEY_1: 'http.extraHeader', GIT_CONFIG_VALUE_1: header },
    });
    return stdout;
  };

  /** version -> commit, of the tags `vX.Y.Z` (the commit of an annotated tag is on its `^{}` line, which comes after it) */
  const tags = async (location: string): Promise<Map<string, string>> => {
    const found = new Map<string, string>();
    for (const line of (await git(['ls-remote', '--tags', repositoryOf(location)])).split('\n')) {
      const match = /^([0-9a-f]+)\trefs\/tags\/v(\d+\.\d+\.\d+)(\^\{\})?$/.exec(line);
      if (match) found.set(match[2]!, match[1]!);
    }
    return found;
  };

  const clone = async (location: string, version: string): Promise<PackageFiles> => {
    if (!cache) {
      cache = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-packages-'));
      const dir = cache;
      process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    }
    const dir = fs.mkdtempSync(path.join(cache, 'p-'));
    await git(['clone', '--quiet', '--depth', '1', '--branch', `v${version}`, repositoryOf(location), dir]);
    return createFsFiles({ dir });
  };

  return {
    listVersions: async ({ location }) => [...(await tags(location)).keys()],
    revision: async ({ location, version }) => (await tags(location)).get(version),
    open: ({ location, version }) => {
      const key = `${location}@${version}`;
      let files = opened.get(key);
      if (!files) {
        files = clone(location, version);
        opened.set(key, files);
        files.catch(() => opened.delete(key));
      }
      return files;
    },
  };
}
