import type { DialogView } from '../commands/types.js';

export const KEYS_HELP = [
  'Keyboard shortcuts:',
  '  /          the commands, the most useful for where you are first',
  '  ?          this list',
  '  Enter      run the command, or take the highlighted suggestion',
  '  Tab        complete the command, its argument or its flag (type - for the flags)',
  '  ↑ / ↓      move through the suggestions · recall earlier commands when there are none',
  '  Esc        close the suggestions, then clear the line · give up an analysis that is running',
  '  Ctrl+R     search the commands you typed before (Enter takes one, Esc leaves)',
  '  Ctrl+U     clear the current line',
  '  Ctrl+W     delete the previous word',
  '  Ctrl+L     clear the screen',
  '  Ctrl+B     hide or show the list of lines, modules and metamodels (click one to select it; drag its edge to resize)',
  '  Ctrl+E     use the keys on the list: ↑ ↓ move, Enter selects, ← → or Space fold a group, Esc comes back',
  '             on the list, i opens the page of what is under the cursor: tabs (Tab, ← →) for its parts, Enter opens a line, o its page in a browser',
  '  Ctrl+O     hide or show the code panel (the files of what you picked)',
  '  Ctrl+T     keys on the code panel: ↑↓ ← → Enter in the tree, PgUp/PgDn scroll, w wraps lines, d diff, Esc leaves',
  '  Ctrl+F     search the files of the code panel (names, and the text of what is here) · Esc leaves it',
  '  Ctrl+K     show this list',
  '  Ctrl+C     quit',
].join('\n');

/** The keys as a panel over the window, the way a result is shown. */
export const keysDialog = (): DialogView => ({
  title: 'Keyboard shortcuts',
  command: 'keys',
  rows: [],
  lines: KEYS_HELP.split('\n').slice(1).map((l) => [{ text: l, tone: /^\s+\S+\s{2,}/.test(l) ? 'plain' : 'dim' }]),
});
