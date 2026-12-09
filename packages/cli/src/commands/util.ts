import path from 'node:path';
import { findContext } from '../core/context.js';
import { listLocalLines, listLocalPackages, listLocalProducts, localProductDir } from '../core/workspace.js';
import { defaultDataDir } from '../core/workdir.js';
import type { Session } from './types.js';

/** Where lines, modules and metamodels live side by side. */
export const workdirOf = (session: Session): string => session.workdir ?? defaultDataDir();

export interface NamedHere {
  kind: 'product' | 'line' | 'module' | 'metamodel';
  dir: string;
}

export function namedHere(session: Session, name: string): NamedHere[] {
  const here = findContext(session.cwd ?? process.cwd());
  const workdir = here.workspace ?? workdirOf(session);
  const wanted = name.toLowerCase();
  const line = here.line;
  return [
    ...(line ? listLocalProducts(line.dir).filter((p) => p.name.toLowerCase() === wanted).map((p) => ({ kind: 'product' as const, dir: localProductDir(line.dir, p.name) })) : []),
    ...listLocalLines(workdir).filter((l) => l.name.toLowerCase() === wanted).map((l) => ({ kind: 'line' as const, dir: l.dir })),
    ...listLocalPackages(workdir).filter((p) => p.name.toLowerCase() === wanted).map((p) => ({ kind: p.kind, dir: p.dir })),
  ];
}

export const kindsOf = (found: readonly NamedHere[]): string => found.map((f) => `a ${f.kind}`).join(' and of ');

export function refuseSameName(session: Session, name: string, verb: string): void {
  const found = namedHere(session, name);
  if (found.length < 2) return;
  const here = session.cwd ?? process.cwd();
  const how = verb === 'cd' ? 'cd to the one you mean by its folder' : `go into the one you mean and run ${verb} there`;
  throw new Error(`"${name}" is the name of ${kindsOf(found)}: ${how}: ${found.map((f) => `cd ${path.relative(here, f.dir).startsWith('..') ? path.relative(here, f.dir) : `.${path.sep}${path.relative(here, f.dir)}`}`).join(' · ')}`);
}

/** The line the commands are about: the one whose folder you are in. */
export function requireLine(session: Session): string {
  const line = findContext(session.cwd ?? process.cwd()).line;
  if (!line) throw new Error('Not inside a line. Go into one (cd <line>, or in a shell cd to its folder), or bring one: get <line>.');
  return line.dir;
}

/** A product of the line you are in, by name (case does not matter). */
export function resolveProductName(lineDir: string, arg: string | undefined): string {
  if (!arg) throw new Error('Name a product (or run the command inside its folder). See: product list');
  const names = listLocalProducts(lineDir).map((p) => p.name);
  const found = names.find((n) => n === arg) ?? names.find((n) => n.toLowerCase() === arg.toLowerCase());
  if (!found) throw new Error(`No product "${arg}" in ${path.basename(lineDir)}.${names.length ? ` It has: ${names.join(', ')}.` : ' See: product new'}`);
  return found;
}

/** A line of the workspace by name, or the one you are in. */
export function resolveLineDir(session: Session, name: string | undefined): string {
  if (!name) return requireLine(session);
  const found = listLocalLines(workdirOf(session)).find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (!found) throw new Error(`No line "${name}" in ${workdirOf(session)}. See: ln list`);
  return found.dir;
}

export function resolveNamed(
  items: { id: string; name: string }[],
  arg: string,
  kind: string,
): { id: string } | { error: string } {
  if (/^\d+$/.test(arg)) {
    const item = items[Number(arg) - 1];
    return item ? { id: item.id } : { error: `No ${kind} #${arg}.` };
  }
  const byId = items.find((it) => it.id === arg);
  if (byId) return { id: byId.id };
  const matches = items.filter((it) => it.name.toLowerCase() === arg.toLowerCase());
  if (matches.length === 1) return { id: matches[0]!.id };
  if (matches.length === 0) return { error: `No ${kind} matching "${arg}".` };
  return { error: `Multiple ${kind}s named "${arg}" — use its number or id.` };
}

/** Rows of a list, one line each: the columns lined up, and nothing after the last one. */
export function table(rows: readonly (readonly string[])[]): string[] {
  const widths = rows.reduce<number[]>((w, r) => r.map((cell, i) => Math.max(w[i] ?? 0, cell.length)), []);
  return rows.map((r) => `  ${r.map((cell, i) => (i < r.length - 1 ? cell.padEnd(widths[i]!) : cell)).join('  ')}`.trimEnd());
}
