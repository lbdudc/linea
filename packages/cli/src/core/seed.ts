import fs from 'node:fs';
import path from 'node:path';

/**
 * Every line that is made of modules or metamodels needs the feature metamodel (and `common`, which it needs) in the workspace. They
 * come from your git host (`get`); on a machine that has the metamodels repository checked out (`LINEA_METAMODELS_DIR`) they are
 * copied from there, so a new workspace works offline at once.
 */
const SEEDED = ['common', 'featuremodel'];

const sourceDirs = (): string[] => {
  const dir = process.env['LINEA_METAMODELS_DIR'];
  return dir ? [path.join(dir, 'metamodels'), dir] : [];
};

export const hasFeatureMetamodel = (workdir: string): boolean => fs.existsSync(path.join(workdir, 'metamodels', 'featuremodel'));

/** Copies what is missing from the metamodels repository, when there is one. Returns the names copied. */
export function seedFeatureMetamodel(workdir: string): string[] {
  const copied: string[] = [];
  for (const name of SEEDED) {
    const target = path.join(workdir, 'metamodels', name);
    if (fs.existsSync(target)) continue;
    const from = sourceDirs().map((d) => path.join(d, name)).find((d) => fs.existsSync(path.join(d, 'metamodel.json')));
    if (!from) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(from, target, { recursive: true });
    copied.push(name);
  }
  return copied;
}
