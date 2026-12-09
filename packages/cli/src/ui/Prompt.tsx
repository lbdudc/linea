import fs from 'node:fs';
import path from 'node:path';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { useKeyboard, useTerminalDimensions } from '@opentui/solid';
import type { InputRenderable, KeyEvent } from '@opentui/core';
import { getCommand, visibleCommands } from '../commands/registry.js';
import { findContext } from '../core/context.js';
import { listLocalLines, listLocalProducts } from '../core/workspace.js';
import { commandOfTip, EVERYDAY, rankCommands, type Tip } from '../core/guide.js';
import { describePlace, placesFrom } from '../core/places.js';
import { refreshRemoteSplNames, remoteCatalog, remoteSplNames, remoteSplSummaries } from '../core/remote.js';
import { listLocalPackages } from '../core/workspace.js';
import { brief, clip } from './style.js';
import { flagsOf, GLOBAL_FLAGS } from '../core/flags.js';
import { usageOf } from '../commands/help.js';
import { theme } from './theme.js';

interface Suggestion {
  label: string;
  insert: string;
  token: string;
  hint?: string;
  /** the situation calls for it */
  suggested?: boolean;
  /** a noun with several verbs, shown as one row: Tab opens it (`spl ` lists its verbs) */
  group?: boolean;
}

/**
 * The commands that start with what was typed, most useful first: the ones the situation calls for (they carry the reason, in place
 * of the general description), then the everyday ones, then the rest.
 */
export function commandSuggestions(prefix: string, tips: Tip[], lead = ''): Suggestion[] {
  const offered = visibleCommands();
  const byName = new Map(offered.map((c) => [c.name, c]));
  const why = new Map<string, string>();
  for (const t of tips) {
    const name = commandOfTip(t, (n) => byName.has(n));
    if (name && !why.has(name)) why.set(name, t.why);
  }
  const ranked = rankCommands(offered.map((c) => c.name).filter((n) => n.startsWith(prefix)), tips);
  const row = (n: string): Suggestion => ({ label: `${lead}${n}`, insert: `${lead}${n} `, token: n, hint: why.get(n) ?? brief(byName.get(n)!.summary), suggested: why.has(n) });
  // naming the command (no space yet): what the situation calls for first, then each noun once, with its verbs on the row, so the
  // menu is a dozen lines to choose a group from and not sixty commands; `spl ` then lists the verbs of that one
  if (prefix.includes(' ')) return ranked.slice(0, 30).map(row);
  const out: Suggestion[] = [];
  const grouped = new Set<string>();
  for (const n of ranked) {
    const noun = n.split(' ')[0]!;
    if (!n.includes(' ') || why.has(n)) {
      // `/` alone: the everyday ones and the groups; the rest of the single commands come as soon as a letter is typed
      if (prefix === '' && !why.has(n) && !(EVERYDAY as readonly string[]).includes(n)) continue;
      out.push(row(n));
      continue;
    }
    if (grouped.has(noun) || byName.has(noun)) continue;
    grouped.add(noun);
    const verbs = offered.filter((c) => c.name.startsWith(`${noun} `)).map((c) => c.name.slice(noun.length + 1));
    out.push({ label: `${lead}${noun} ›`, insert: `${lead}${noun} `, token: noun, hint: verbs.join(' · '), group: true });
  }
  // a command that is also a noun (`remote`, `remote use`…) says it has verbs
  return out.slice(0, 30).map((s) => {
    const verbs = offered.filter((c) => c.name.startsWith(`${s.token} `)).map((c) => c.name.slice(s.token.length + 1));
    return !s.group && verbs.length ? { ...s, hint: `${s.hint}  (+ ${verbs.join(', ')})` } : s;
  });
}

interface Named {
  name: string;
  hint?: string;
}

/** The products of the line you are in. */
function productsHere(cwd: string): Named[] {
  const line = findContext(cwd).line;
  return line ? listLocalProducts(line.dir).map((p) => ({ name: p.name, hint: `product of ${line.name}` })) : [];
}

/** Where `cd` goes, by name: the products of the line you are in, the lines of the workspace, its modules and metamodels; and `..` from inside one. */
function placesNear(cwd: string, workdir: string): Named[] {
  const folder = findContext(cwd);
  const inside = folder.product || folder.line || folder.package;
  return [...(inside ? [{ name: '..', hint: 'up one level' }] : []), ...placesFrom(cwd, workdir).map((p) => ({ name: p.name, hint: describePlace(p) }))];
}

/** What `get` can bring: what LINEA has (once it has answered) and what is here, the ones still to get first. */
/** What `get` takes by where it is: your lines on LINEA, as `gitlab:group/project` or their address, and the packages of the git host. */
function placesToGet(partial: string): Named[] {
  const address = /^https?:/i.test(partial);
  const scheme = /^github:/i.test(partial) ? 'github' : 'gitlab';
  const lines = remoteSplSummaries().flatMap((l): Named[] => {
    if (!l.webUrl) return [];
    if (address) return [{ name: l.webUrl, hint: `line ${l.name} on LINEA` }];
    try {
      return [{ name: `${scheme}:${new URL(l.webUrl).pathname.replace(/^\/+|\/+$/g, '')}`, hint: `line ${l.name} on LINEA` }];
    } catch {
      return [];
    }
  });
  if (address) return lines;
  const { modules, metamodels } = remoteCatalog();
  return [...lines, ...modules.map((m) => ({ name: m.location, hint: 'module on the git host' })), ...metamodels.map((m) => ({ name: m.location, hint: 'metamodel on the git host' }))];
}

function splsToGet(cwd: string, workdir: string, remote: readonly string[]): Named[] {
  const root = findContext(cwd).workspace ?? workdir;
  const here = new Set(listLocalLines(root).map((l) => l.name));
  const onLinea = new Set(remote);
  const local = listLocalPackages(root);
  const { modules, metamodels } = remoteCatalog();
  const onHost = [...modules.map((m) => ({ ...m, kind: 'module' })), ...metamodels.map((m) => ({ ...m, kind: 'metamodel' }))];
  return [
    ...remote.filter((n) => !here.has(n)).map((name) => ({ name, hint: 'LINEA only: bring it' })),
    ...remote.filter((n) => here.has(n)).map((name) => ({ name, hint: 'here + LINEA: update it' })),
    ...[...here].filter((n) => !onLinea.has(n)).map((name) => ({ name, hint: 'only here' })),
    ...local.map((p) => ({ name: p.name, hint: `${p.kind} v${p.version} · here` })),
    ...onHost.filter((m) => !local.some((p) => p.kind === m.kind && p.name === m.name)).map((m) => ({ name: m.name, hint: `${m.kind} on the git host: bring it · ${m.location}` })),
  ];
}

const basename = (location: string): string => location.replace(/^(file|gitlab|github):/, '').split('/').pop() ?? location;

/** The names a command takes as its first word, by what it is about (the lines and packages of your workspace, the host's, the line's own modules). */
function argSuggestions(cmd: NonNullable<ReturnType<typeof getCommand>>, where: { cwd: string; workdir: string }): Named[] | undefined {
  const root = findContext(where.cwd).workspace ?? where.workdir;
  const packages = (kind: 'module' | 'metamodel'): Named[] => listLocalPackages(root).filter((p) => p.kind === kind).map((p) => ({ name: p.name, hint: `${kind} v${p.version}${p.description ? ` · ${p.description}` : ''}` }));
  const host = (kind: 'modules' | 'metamodels'): Named[] => remoteCatalog()[kind].map((m) => ({ name: m.location, hint: `${kind === 'modules' ? 'module' : 'metamodel'} on the git host` }));
  if (cmd.choices) return cmd.choices.map((c) => ({ name: c, hint: '' }));
  if (cmd.name === 'check' || cmd.name === 'show' || cmd.name === 'delete') return [...productsHere(where.cwd), ...listLocalLines(root).map((l) => ({ name: l.name, hint: 'line' })), ...packages('module'), ...packages('metamodel')];
  switch (cmd.arg) {
    case 'line':
      return listLocalLines(root).map((l) => ({ name: l.name, hint: `line · ${l.dir}` }));
    case 'module':
      return packages('module');
    case 'metamodel':
      return packages('metamodel');
    case 'module+':
      return [...packages('module'), ...host('modules')];
    case 'splmodule': {
      // what the line you are in uses, as it names it
      const line = findContext(where.cwd).line;
      if (!line) return [];
      try {
        const spl = JSON.parse(fs.readFileSync(path.join(line.dir, 'spl.json'), 'utf8')) as { modules?: Record<string, string>; metamodels?: Record<string, string> };
        return Object.entries({ ...spl.modules, ...spl.metamodels }).map(([location, range]) => ({ name: location.replace(/\/+$/, '').split(/[/:]/).pop() ?? location, hint: `${range} · ${location}` }));
      } catch {
        return [];
      }
    }
    case 'target': {
      const line = findContext(where.cwd).line;
      return [
        ...(line ? [{ name: 'fm', hint: 'the feature model of this line' }, ...productsHere(where.cwd)] : []),
        ...listLocalLines(root).map((l) => ({ name: l.name, hint: 'line' })),
        ...packages('module'),
        ...packages('metamodel'),
      ];
    }
    case 'command':
      return [...new Set(visibleCommands().map((c) => c.name.split(' ')[0]!))].map((n) => ({ name: n, hint: '' }));
    default:
      return undefined;
  }
}

/** The command a line starts with, by the longest name (`ln new`, then `spl`), and how many words its name has. */
export function commandOf(words: readonly string[]): { cmd: NonNullable<ReturnType<typeof getCommand>>; n: number } | undefined {
  for (const n of [2, 1]) {
    if (words.length < n) continue;
    const cmd = getCommand(words.slice(0, n).join(' ').toLowerCase());
    if (cmd && !cmd.hidden) return { cmd, n };
  }
  return undefined;
}

/** Flags of the command while one is being typed (`--ki`), and the values of a flag that has a fixed few (`--kind `). */
function flagSuggestions(cmd: NonNullable<ReturnType<typeof getCommand>>, words: readonly string[], n: number, lead: string): { list: Suggestion[]; token: string } | undefined {
  const own = flagsOf(cmd);
  const flags = [...own, ...GLOBAL_FLAGS.filter((g) => !own.some((f) => f.name === g.name) && !(g.name === '--offline' && (cmd.where === 'server' || cmd.requiresAuth)))];
  const last = words[words.length - 1] ?? '';
  const before = words.slice(0, -1).join(' ');
  const previous = words.length - 2 >= n ? words[words.length - 2]! : '';
  const withValues = flags.find((f) => f.name === previous && f.values);
  if (withValues && !last.startsWith('-')) {
    const list = withValues.values!.filter((v) => v.startsWith(last)).map((v) => ({ label: v, insert: `${lead}${before} ${v} `, token: v, hint: `${previous} ${v}` }));
    return list.length ? { list, token: last } : undefined;
  }
  if (!last.startsWith('-')) return undefined;
  const used = new Set(words.filter((w) => w.startsWith('--')));
  const list = flags
    .filter((f) => f.name.startsWith(last) && !used.has(f.name))
    .map((f) => ({ label: f.name, insert: `${lead}${before} ${f.name} `, token: f.name, hint: `${f.arg ? `${f.arg}  ` : ''}${f.desc ?? ''}`.trim() }));
  return list.length ? { list, token: last } : undefined;
}

function namedSuggestions(cmd: string, partial: string, items: Named[], lead = ''): Suggestion[] {
  const p = partial.toLowerCase();
  const matches = items.filter((it) => it.name.toLowerCase().includes(p));
  // what is it exactly first, then what starts with it, then what only contains it
  const rank = (name: string): number => (name.toLowerCase() === p ? 2 : name.toLowerCase().startsWith(p) ? 1 : 0);
  matches.sort((x, y) => rank(y.name) - rank(x.name));
  return matches.slice(0, 30).map((it) => ({ label: it.name, insert: `${lead}${cmd} ${it.name} `, token: it.name, ...(it.hint ? { hint: it.hint } : {}) }));
}

function fileSuggestions(cmd: string, partial: string, lead = ''): Suggestion[] {
  const hasSep = partial.includes('/') || partial.includes('\\');
  const dir = hasSep ? path.dirname(partial) : '.';
  const base = path.basename(partial);
  const prefix = hasSep ? partial.slice(0, partial.length - base.length) : '';
  try {
    return fs
      .readdirSync(dir || '.', { withFileTypes: true })
      .filter((e) => e.name.toLowerCase().startsWith(base.toLowerCase()) && !e.name.startsWith('.'))
      .slice(0, 8)
      .map((e) => {
        const isDir = e.isDirectory();
        return {
          label: e.name + (isDir ? '/' : ''),
          insert: `${lead}${cmd} ${prefix}${e.name}${isDir ? '/' : ' '}`,
          token: e.name,
          hint: isDir ? 'dir' : 'file',
        };
      });
  } catch {
    return [];
  }
}

/**
 * What to offer for what is typed. A command is plain text (`ln list`); a leading `/` is only a way to ask for the whole menu, and is
 * kept in what is inserted when it was typed. Nothing is offered for an empty line.
 */
export function buildSuggestions(value: string, tips: Tip[], where: { cwd: string; workdir: string; remote: readonly string[] }): { list: Suggestion[]; token: string } {
  const slash = value.startsWith('/');
  const lead = slash ? '/' : '';
  const text = slash ? value.slice(1) : value;
  if (!slash && text.trim() === '') return { list: [], token: '' };
  const lower = text.toLowerCase();

  // still naming the command: `ln l` and `ln ` (its verbs) as well as `l`
  const named = commandSuggestions(lower, tips, lead);
  if (named.length) return { list: named, token: lower };

  // a whole command, then what it takes: `use gis`, `product show sh` (the command is one word or two)
  const words = text.split(' ');
  const found = commandOf(words);
  if (found && words.length > found.n) {
    const flagged = flagSuggestions(found.cmd, words, found.n, lead);
    if (flagged) return flagged;
  }
  for (const n of [2, 1]) {
    if (words.length !== n + 1) continue;
    const cmd = getCommand(words.slice(0, n).join(' ').toLowerCase());
    if (!cmd || (!cmd.arg && !cmd.choices)) continue;
    const partial = words[n] ?? '';
    const canonical = cmd.name;
    const taken = argSuggestions(cmd, where);
    if (taken) return { list: namedSuggestions(canonical, partial, taken, lead), token: partial };
    if (cmd.arg === 'place') return { list: namedSuggestions(canonical, partial, placesNear(where.cwd, where.workdir), lead), token: partial };
    if (cmd.arg === 'spl') return { list: namedSuggestions(canonical, partial, /^(gitlab:|github:|https?:)/i.test(partial) ? placesToGet(partial) : splsToGet(where.cwd, where.workdir, where.remote), lead), token: partial };
    if (cmd.arg === 'product') return { list: namedSuggestions(canonical, partial, productsHere(where.cwd), lead), token: partial };
    return { list: fileSuggestions(canonical, partial, lead), token: partial };
  }
  return { list: [], token: '' };
}

export function Prompt(props: {
  onSubmit: (v: string) => void;
  history: string[];
  tips: Tip[];
  cwd: string;
  workdir: string;
  signedIn: boolean;
  /** the keys go elsewhere (a search in a panel) while this is false */
  focused?: boolean;
  /** put this in the line, as if it had been typed (a button that starts a command that needs a name); `id` tells a new one */
  prefill?: { text: string; id: number };
  /** changes each time a button asks to search what was typed before (the same as Ctrl+R) */
  historySearch?: number;
}) {
  const size = useTerminalDimensions();
  const [value, setValue] = createSignal('');
  const [sel, setSel] = createSignal(0);
  const [histIdx, setHistIdx] = createSignal(-1);
  let inputRef: InputRenderable | undefined;

  // the lines LINEA has are asked for in the background the first time `get ` is typed signed in, and offered when they arrive
  const [remoteTick, setRemoteTick] = createSignal(0);
  createEffect(() => {
    const v = value().replace(/^\//, '');
    if (props.signedIn && v.includes(' ') && commandOf(v.trim().split(/\s+/))?.cmd.arg === 'spl') {
      void refreshRemoteSplNames().then(() => setRemoteTick((t) => t + 1));
    }
  });
  // Ctrl+R: what you typed before, narrowed by what you type now; Esc closes the menu (and a second one clears the line)
  const [searchingHistory, setSearchingHistory] = createSignal(false);
  const [dismissed, setDismissed] = createSignal(false);
  const built = createMemo(() => {
    remoteTick();
    if (searchingHistory()) {
      const q = value().trim().toLowerCase();
      const seen = new Set<string>();
      const list: Suggestion[] = [...props.history]
        .reverse()
        .filter((h) => (q ? h.toLowerCase().includes(q) : true) && !seen.has(h) && (seen.add(h), true))
        .slice(0, 30)
        .map((h) => ({ label: h, insert: h, token: '\0', hint: '' }));
      return { list, token: '\0' };
    }
    return buildSuggestions(value(), props.tips, { cwd: props.cwd, workdir: props.workdir, remote: remoteSplNames() });
  });
  // walking back through earlier commands keeps the menu closed (a recalled command would open it, and take the arrows); typing opens it again
  const suggestions = () => (histIdx() >= 0 || dismissed() ? [] : built().list);
  const token = () => built().token;
  /** the line under the prompt once the command is typed: how it is used */
  const usage = createMemo(() => {
    if (suggestions().length > 0 || searchingHistory()) return undefined;
    const words = value().replace(/^\//, '').trimStart().split(' ');
    const found = commandOf(words);
    if (!found || words.length <= found.n) return undefined;
    return usageOf(found.cmd);
  });
  const clampSel = () => (suggestions().length ? Math.min(sel(), suggestions().length - 1) : 0);

  // what we put in the line ourselves (a recalled command, an accepted suggestion): the input reports it as typed, and it is not
  let putThere: string | undefined;
  const setInput = (v: string) => {
    putThere = v;
    if (inputRef) inputRef.value = v;
    setValue(v);
  };

  let searched = 0;
  createEffect(() => {
    const n = props.historySearch ?? 0;
    if (n !== searched) {
      searched = n;
      setSearchingHistory(true);
      setDismissed(false);
      setSel(0);
      setInput('');
    }
  });

  let prefilled = 0;
  createEffect(() => {
    const p = props.prefill;
    if (p && p.id !== prefilled) {
      prefilled = p.id;
      setInput(p.text);
      setSel(0);
      setHistIdx(-1);
    }
  });

  const accept = (s: Suggestion) => {
    setSearchingHistory(false);
    setInput(s.insert);
    setSel(0);
    setHistIdx(-1);
  };

  const recall = (dir: 1 | -1) => {
    const n = props.history.length;
    if (!n) return;
    const idx = Math.max(-1, Math.min(n - 1, histIdx() + dir));
    setHistIdx(idx);
    setInput(idx === -1 ? '' : props.history[n - 1 - idx]!);
  };

  useKeyboard((e: KeyEvent) => {
    if (props.focused === false) return;
    if (e.name === 'tab' && e.shift) return;
    if (e.ctrl && e.name === 'r') {
      setSearchingHistory((on) => !on);
      setDismissed(false);
      setSel(0);
      return setInput('');
    }
    if (searchingHistory() && e.name === 'escape') {
      setSearchingHistory(false);
      return setInput('');
    }
    if (suggestions().length > 0) {
      if (e.name === 'up') return setSel((s) => (s - 1 + suggestions().length) % suggestions().length);
      if (e.name === 'down') return setSel((s) => (s + 1) % suggestions().length);
      if (e.name === 'tab') return accept(suggestions()[clampSel()]!);
      // the first Esc closes the menu, the second clears the line
      if (e.name === 'escape') return setDismissed(true);
    } else {
      if (e.name === 'up') return recall(1);
      if (e.name === 'down') return recall(-1);
      if (e.name === 'escape') return setInput('');
    }
  });

  const handleSubmit = (v: string) => {
    if (searchingHistory()) {
      // a command found in the history is taken into the line, to be run (or changed) from there
      const found = suggestions()[clampSel()];
      setSearchingHistory(false);
      return found ? accept(found) : setInput('');
    }
    if (suggestions().length > 0) {
      const chosen = suggestions()[clampSel()]!;
      if (chosen.token.toLowerCase() !== token().toLowerCase()) return accept(chosen);
    }
    setInput('');
    setSel(0);
    setHistIdx(-1);
    props.onSubmit(v);
  };

  const ROWS = 8;
  const start = () => Math.max(0, Math.min(clampSel() - Math.floor(ROWS / 2), suggestions().length - ROWS));
  const visible = () => suggestions().slice(start(), start() + ROWS);
  const labelWidth = () => Math.min(26, Math.max(...visible().map((x) => x.label.length), 8));
  const placeholder = () => {
    const first = props.tips[0]?.command;
    return first ? `Try "${first}"  ·  type / for commands` : 'type / for commands';
  };

  return (
    <box flexDirection="column" flexShrink={0}>
      <box flexDirection="row" border borderStyle="rounded" borderColor={value().startsWith('/') ? theme.brand : theme.border} paddingLeft={1} paddingRight={1}>
        <text fg={theme.brand}>{searchingHistory() ? '⌕ ' : '❯ '}</text>
        <input
          ref={(el) => (inputRef = el)}
          focused={props.focused !== false}
          flexGrow={1}
          placeholder={searchingHistory() ? 'search what you typed before…' : placeholder()}
          onInput={(v) => {
            setValue(v);
            // the echo of our own change must not end the walk through history (or the choice of a suggestion)
            if (v === putThere) return;
            putThere = undefined;
            setDismissed(false);
            setSel(0);
            setHistIdx(-1);
          }}
          onSubmit={() => handleSubmit(value())}
        />
      </box>
      <Show when={suggestions().length > 0}>
        <box flexDirection="column" paddingLeft={2} paddingTop={0}>
          <For each={visible()}>
            {(s, i) => {
              const selected = () => start() + i() === clampSel();
              return (
                <box flexDirection="row">
                  <text fg={selected() ? theme.brand : theme.faint}>{selected() ? '› ' : '  '}</text>
                  <text fg={selected() ? theme.brand : s.suggested ? theme.fg : theme.muted}>{s.label.padEnd(labelWidth() + 2)}</text>
                  <text fg={selected() ? theme.fg : theme.faint}>{clip(s.hint ?? '', Math.max(10, size().width - labelWidth() - 10))}</text>
                </box>
              );
            }}
          </For>
          <text fg={theme.faint}>
            {`  ${suggestions().length > ROWS ? `${clampSel() + 1}/${suggestions().length} · ` : ''}↑↓ select · Tab ${suggestions()[clampSel()]?.group ? 'open the group' : 'complete'} · Enter ${searchingHistory() ? 'take it' : suggestions()[clampSel()]?.group ? 'open it' : 'run'} · ${value().replace(/^\//, '') === '' && !searchingHistory() ? 'type to narrow' : 'Esc close'}`}
          </text>
        </box>
      </Show>
      <Show when={usage()}>
        <text fg={theme.faint}>{`  ${clip(usage()!, Math.max(20, size().width - 6))}`}</text>
      </Show>
    </box>
  );
}
