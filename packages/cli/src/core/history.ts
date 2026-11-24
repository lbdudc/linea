import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The commands you typed in the window, kept between runs (`~/.linea/history`, newest last). Never what carries a secret. */
const LIMIT = 500;
const file = (): string => path.join(process.env['LINEA_HOME'] ?? os.homedir(), '.linea', 'history');
const secret = /--(token|password)\b|LINEA_PASSWORD/;

export function loadHistory(): string[] {
  try {
    return fs.readFileSync(file(), 'utf8').split('\n').filter(Boolean).slice(-LIMIT);
  } catch {
    return [];
  }
}

/** Adds a command to what is kept (the last one is not repeated). Never throws: a history that cannot be written is not a failure. */
export function appendHistory(line: string): void {
  if (!line.trim() || secret.test(line)) return;
  try {
    const all = loadHistory();
    if (all[all.length - 1] === line) return;
    const next = [...all, line].slice(-LIMIT);
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), `${next.join('\n')}\n`, { mode: 0o600 });
  } catch {
    /* not kept */
  }
}
