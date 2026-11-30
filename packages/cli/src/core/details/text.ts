import type { DialogSpan } from '../../commands/types.js';

/** Text as lines to read in a tab: `Heading:` lines are brighter, an indented line is as it is. */
export const textLines = (text: string): DialogSpan[][] =>
  text.split('\n').map((line) => (line === '' ? [] : [{ text: line, ...(/^\S.*:$/.test(line) ? { tone: 'brand' as const } : {}) }]));
