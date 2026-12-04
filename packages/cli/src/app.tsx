import { modeOf, online } from './core/mode.js';
import fs from 'node:fs';
import path from 'node:path';
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import { useKeyboard, useRenderer, useTerminalDimensions } from '@opentui/solid';
import { TextRenderable } from '@opentui/core';
import type { KeyEvent } from '@opentui/core';
import { onTokenRefreshed, startAutoRefresh } from './core/client.js';
import { loadState, saveState, type StoredLayout } from './core/credentials.js';
import { findContext } from './core/context.js';
import { buildSession, storedChanges } from './core/session.js';
import { appendHistory, loadHistory } from './core/history.js';
import { tokenize } from './core/args.js';
import { execute, render } from './commands/dispatch.js';
import { resolveCommand } from './commands/registry.js';
import { persistSession } from './shell.js';
import type { CommandContext, DialogView, Session } from './commands/types.js';
import { guideState, guideStateAsync, tipsFor } from './core/guide.js';
import { sidebarOf, type SidebarEntry } from './core/sidebar.js';
import { repoPathOf, type CodeTarget } from './core/codeview.js';
import { forgetRemoteSplNames, refreshRemoteCatalog, remoteCatalog, remoteSplNames, remoteSplSummaries } from './core/remote.js';
import { keysDialog } from './ui/keys.js';
import { HistoryView, type HistoryItem } from './ui/Output.js';
import { Prompt } from './ui/Prompt.js';
import { Dialog } from './ui/Dialog.js';
import { Divider, Sidebar, type SidebarAction, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_COLUMNS, SIDEBAR_MIN_WIDTH } from './ui/Sidebar.js';
import { CodePanel, CODE_DEFAULT_WIDTH, CODE_MAX_WIDTH, CODE_MIN_WIDTH } from './ui/CodePanel.js';
import { StatusBar } from './ui/StatusBar.js';
import { Wizard, type WizardCandidate, type WizardMode } from './ui/Wizard.js';
import { ButtonBar, type Btn } from './ui/ButtonBar.js';
import { compositionGraph } from './commands/graph.js';
import type { DetailView } from './core/detail.js';
import { DetailDialog } from './ui/DetailDialog.js';
import { localPackageDetail } from './core/details/package.js';
import { productDetail } from './core/details/product.js';
import { splDetail } from './core/details/spl.js';
import { listLocalLines, listLocalPackages, listLocalProducts, readLocalModelAsUvl } from './core/workspace.js';
import { featureNamesOf } from './core/selection.js';
import { defaultDataDir } from './core/workdir.js';
import { theme } from './ui/theme.js';
import { Welcome } from './ui/Welcome.js';

let nextId = 1;

/**
 * Text is only selected (click and drag, to copy) in the conversation, the way a terminal does it: everywhere else a drag is for
 * resizing or for nothing, and must not paint the panels. The conversation's box is the one with the id `chat`.
 */
const startsSelection = TextRenderable.prototype.shouldStartSelection;
TextRenderable.prototype.shouldStartSelection = function (this: TextRenderable, x: number, y: number): boolean {
  type Node = { id?: string; parent?: Node | null };
  for (let node: Node | null = this as unknown as Node; node; node = node.parent ?? null) if (node.id === 'chat') return startsSelection.call(this, x, y);
  return false;
};

const SPINNER = ['✻', '✽', '✶', '✳', '✢', '·', '✢', '✳', '✶', '✽'];

/** What is happening, with how long it has been: `✻ deriving product… 12s`. */
function Busy(props: { status: string | null; doing: string; cancellable?: boolean }) {
  const [frame, setFrame] = createSignal(0);
  const [seconds, setSeconds] = createSignal(0);
  const started = Date.now();
  const t = setInterval(() => {
    setFrame((n) => (n + 1) % SPINNER.length);
    setSeconds(Math.floor((Date.now() - started) / 1000));
  }, 120);
  onCleanup(() => clearInterval(t));
  return (
    <box flexDirection="row" flexShrink={0} paddingLeft={1}>
      <text fg={theme.brand}>{SPINNER[frame()]}</text>
      <text fg={theme.brandBright}>{` ${(props.status ?? props.doing).replace(/(…|\.\.\.)+$/, '')}…`}</text>
      <text fg={theme.faint}>{seconds() >= 2 ? ` ${seconds()}s` : ''}</text>
      <Show when={props.cancellable}>
        <text fg={theme.faint}>{'  · esc to give up'}</text>
      </Show>
    </box>
  );
}

export function App(props: { version: string }) {
  const renderer = useRenderer();
  const [history, setHistory] = createSignal<HistoryItem[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [status, setStatus] = createSignal<string | null>(null);
  // what you typed before, kept between runs
  const [cmdHistory, setCmdHistory] = createSignal<string[]>(loadHistory());

  const [session, setSession] = createSignal<Session>(
    (() => {
      const { session: initial } = buildSession();
      return { ...initial, interactive: true };
    })(),
  );

  // where you are and what is worth doing there: refreshed after each command, since a command changes it
  const [guide, setGuide] = createSignal(guideState(session()));
  const tips = createMemo(() => tipsFor(guide()));
  // the folder walk is quick and shows at once; git's status comes when git answers, so a command's end never waits for it
  let guideRun = 0;
  const refreshGuide = () => {
    const run = ++guideRun;
    const now = session();
    const previous = guide();
    setGuide(guideState(now, undefined, { ...(previous.line ? { line: previous.line } : {}), ...(previous.product ? { product: previous.product } : {}) }));
    void guideStateAsync(now).then((state) => {
      if (run === guideRun) setGuide(state);
    });
  };
  const [doing, setDoing] = createSignal('working');

  // the left panel: shown when the window is wide enough; it follows the folder, and what a command did to it
  const size = useTerminalDimensions();
  // what LINEA and the git host have, once signed in: asked for in the background (a login makes it ask again), shown as `↓`
  const [remoteTick, setRemoteTick] = createSignal(0);
  const loadRemote = (force = false) => {
    if (!online(session())) {
      forgetRemoteSplNames();
      return setRemoteTick((t) => t + 1);
    }
    void refreshRemoteCatalog({ force }).then(() => setRemoteTick((t) => t + 1));
  };
  const sidebar = createMemo(() => {
    guide();
    remoteTick();
    const found = remoteCatalog();
    return sidebarOf(session(), findContext(session().cwd ?? process.cwd()), {
      lines: remoteSplSummaries().map((l) => ({ name: l.name, ...(l.webUrl ? { ref: l.webUrl } : {}) })),
      modules: found.modules.map((m) => ({ name: m.name, ref: m.location })),
      metamodels: found.metamodels.map((m) => ({ name: m.name, ref: m.location })),
    });
  });

  // the panels at the sides: the list at the left, the code of what you picked at the right; both can be hidden and resized
  // as they were left the last time (`~/.linea/credentials.json` keeps them with the other settings of the window)
  const saved = loadState().layout ?? {};
  const [sidebarOpen, setSidebarOpen] = createSignal(saved.sidebar ?? true);
  const [sidebarWidth, setSidebarWidth] = createSignal(saved.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH);
  const [codeOpen, setCodeOpen] = createSignal(saved.code ?? false);
  const [codeWidth, setCodeWidth] = createSignal(saved.codeWidth ?? CODE_DEFAULT_WIDTH);
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set(saved.folded ?? []));
  const toggleFold = (group: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  // the keys are for the list (Ctrl+E), not for the prompt
  const [listFocus, setListFocus] = createSignal(false);
  // the keys are for the code panel (Ctrl+T)
  const [codeFocus, setCodeFocus] = createSignal(false);
  const remember = (layout: StoredLayout) => {
    try {
      saveState({ layout: { ...loadState().layout, ...layout } });
    } catch {
      /* a settings file that cannot be written must not bother the window */
    }
  };
  // what is shown or hidden is saved as it changes (not at the start: nothing changed yet)...
  createEffect(on([sidebarOpen, codeOpen, folded], () => remember({ sidebar: sidebarOpen(), code: codeOpen(), folded: [...folded()] }), { defer: true }));
  // ...and how wide a moment after the last step of a drag
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      [sidebarWidth, codeWidth],
      () => {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => remember({ sidebarWidth: sidebarWidth(), codeWidth: codeWidth() }), 400);
      },
      { defer: true },
    ),
  );
  onCleanup(() => saveTimer && clearTimeout(saveTimer));
  // a panel being resized: where the pointer was pressed and how wide the panel was. The drag is followed from the window's own box
  // (events bubble up to it), so it goes on when the pointer leaves the line, as it does when it moves fast
  const [resizing, setResizing] = createSignal<{ side: 'left' | 'right'; startX: number; startWidth: number } | undefined>();
  const resizeTo = (x: number) => {
    const r = resizing();
    if (!r) return;
    const delta = x - r.startX;
    if (r.side === 'left') setSidebarWidth(clamp(r.startWidth + delta, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH));
    else setCodeWidth(clamp(r.startWidth - delta, CODE_MIN_WIDTH, CODE_MAX_WIDTH));
  };
  const [picked, setPicked] = createSignal<SidebarEntry | undefined>();
  // a file shown by `view`: the panel opens on it, in the folder of the thing it belongs to
  const [viewing, setViewing] = createSignal<{ target: CodeTarget; rel: string; line?: number; id: number } | undefined>();
  let viewId = 0;
  // the search of the code panel has the keys while it is on; a button can leave a start of a command in the prompt
  const [searching, setSearching] = createSignal(false);
  const [prefill, setPrefill] = createSignal<{ text: string; id: number } | undefined>();
  let prefillId = 0;
  const fill = (text: string) => setPrefill({ text, id: ++prefillId });
  // the guided creation of a line, a module or a metamodel (`line new` with no name)
  const [wizard, setWizard] = createSignal<WizardMode | undefined>();
  const workdirNow = () => session().workdir ?? defaultDataDir();
  const wizardCandidates = (mode: WizardMode): WizardCandidate[] => {
    remoteTick();
    if (mode === 'product') {
      const line = findContext(session().cwd ?? process.cwd()).line;
      if (!line) return [];
      try {
        // the features of the line's feature model, root left out (every product has it)
        return featureNamesOf(readLocalModelAsUvl(line.dir)).slice(1).map((f) => ({ value: f, name: f, kind: 'module' as const, hint: 'feature' }));
      } catch {
        return [];
      }
    }
    const found = remoteCatalog();
    // signed in, a line is made on LINEA, from what the git host has; on this machine, from your workspace (and the host's, when it answers)
    const here: WizardCandidate[] = online(session())
      ? []
      : listLocalPackages(workdirNow())
          .filter((p) => p.name !== 'featuremodel')
          .map((p) => ({ value: p.name, name: p.name, kind: p.kind, hint: `${p.kind} v${p.version} · your workspace${p.description ? ` · ${p.description}` : ''}` }));
    const host: WizardCandidate[] = [
      ...found.modules.map((m) => ({ value: m.location, name: m.name, kind: 'module' as const, hint: `module · ${m.location}` })),
      ...found.metamodels.map((m) => ({ value: m.location, name: m.name, kind: 'metamodel' as const, hint: `metamodel · ${m.location}` })),
    ];
    return [...here, ...host];
  };
  const wizardTaken = (mode: WizardMode): string[] =>
    mode === 'product' ? listLocalProducts(findContext(session().cwd ?? process.cwd()).line?.dir ?? '').map((p) => p.name) : mode === 'spl' ? [...listLocalLines(workdirNow()).map((l) => l.name), ...remoteSplNames()] : listLocalPackages(workdirNow()).filter((p) => p.kind === mode).map((p) => p.name);
  // a result shown over the conversation, as a terminal window (`fm analyze`)
  const [dialog, setDialog] = createSignal<DialogView | null>(null);
  // a thing with tabs over the conversation (a graph to pick a node from, a module, a line)
  const [detail, setDetail] = createSignal<DetailView | null>(null);
  const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
  // the conversation keeps at least this much of the window
  const MAIN_MIN = 44;
  const showSidebar = () => sidebarOpen() && size().width >= SIDEBAR_MIN_COLUMNS;
  const showCode = () => codeOpen() && size().width >= 90;
  const leftWidth = () => clamp(sidebarWidth(), SIDEBAR_MIN_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, size().width - MAIN_MIN - 8 - (showCode() ? CODE_MIN_WIDTH : 0))));
  const rightWidth = () => clamp(codeWidth(), CODE_MIN_WIDTH, Math.max(CODE_MIN_WIDTH, Math.min(CODE_MAX_WIDTH, size().width - MAIN_MIN - 8 - (showSidebar() ? leftWidth() : 0))));

  /** What the right panel shows: what was picked, or else where you are. */
  const codeTarget = createMemo((): CodeTarget | undefined => {
    const shown = viewing();
    if (shown) return shown.target;
    const entry = picked();
    if (entry) {
      if (entry.dir && entry.where !== 'remote') return { kind: 'local', title: entry.name, dir: entry.dir };
      if (entry.remote) return { kind: 'remote', title: entry.name, repo: repoPathOf(entry.remote), ref: 'main' };
      return undefined;
    }
    const g = guide();
    const here = g.product ?? g.line ?? g.pkg;
    return here ? { kind: 'local', title: here.name, dir: g.folder } : undefined;
  });
  /** the buttons of the code panel next to the thing shown: its page, and its folder when it is here */
  const codeTools = createMemo((): { label: string; command: string }[] => {
    const entry = picked();
    const tools: { label: string; command: string }[] = [];
    if (entry?.where === 'remote') {
      if (entry.remote) tools.push({ label: 'browser', command: `open ${entry.remote} --web` });
    } else {
      tools.push({ label: 'browser', command: entry ? `open ${entry.name} --web` : 'open --web' });
      tools.push({ label: 'folder', command: entry ? `open ${entry.name} --folder` : 'open --folder' });
    }
    return tools;
  });
  const codeAction = createMemo(() => {
    const entry = picked();
    if (!entry || entry.where !== 'remote') return undefined;
    if (entry.kind === 'SPL') return { label: 'get', command: `get ${entry.name}` };
    if (entry.remote && (entry.kind === 'module' || entry.kind === 'metamodel')) return { label: 'get', command: `get ${entry.remote}` };
    return undefined;
  });
  const changes = createMemo(() => {
    const g = guide();
    return {
      ...(g.line && g.line.changes ? { [g.line.name]: g.line.changes } : {}),
      ...(g.line && g.product && g.product.changes ? { [`${g.line.name}/${g.product.name}`]: g.product.changes } : {}),
    } as Record<string, number>;
  });

  const push = (item: Omit<HistoryItem, 'id'>) =>
    setHistory((h) => [...h, { id: nextId++, ...item }]);

  onMount(() => {
    onTokenRefreshed((token) => saveState({ token }));
    startAutoRefresh();
  });

  // the list follows the folders: a line, module or product that appears (or goes) from outside shows up without a command
  createEffect(() => {
    const now = session();
    const folder = findContext(now.cwd ?? process.cwd());
    const root = folder.workspace ?? now.workdir;
    if (!root) return;
    const dirs = [root, path.join(root, 'modules'), path.join(root, 'metamodels'), ...(folder.line?.dir ? [folder.line.dir] : [])];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = (name: string | null) => {
      // what git and the editors write inside their own folders is not a change of the list
      if (name && /^(\.git|\.linea|node_modules)(\\|\/|$)/.test(name)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => refreshGuide(), 500);
    };
    const watchers = dirs.flatMap((d) => {
      try {
        if (!fs.existsSync(d)) return [];
        const w = fs.watch(d, { persistent: false }, (_event, name) => changed(name ? String(name) : null));
        w.on('error', () => w.close());
        return [w];
      } catch {
        return [];
      }
    });
    const stop = (): void => {
      if (timer) clearTimeout(timer);
      for (const w of watchers) w.close();
    };
    // the window going away ends them too (a watched folder cannot be removed on Windows while it is watched)
    renderer.once('destroy', stop);
    onCleanup(() => {
      renderer.off('destroy', stop);
      stop();
    });
  });

  const ctx = (): Omit<CommandContext, 'args' | 'rest'> => ({
    session: session(),
    updateSession: (patch) => {
      setSession((prev) => ({ ...prev, ...patch }));
      persistSession(patch);
    },
    setStatus,
    print: (text, kind = 'output') => push({ kind, text }),
    dialog: (view) => setDialog(view),
    detail: (view) => setDetail(view),
    wizard: (mode) => setWizard(mode),
    showFile: (file, line) => {
      const folder = findContext(path.dirname(file));
      const root = folder.product?.dir ?? folder.line?.dir ?? folder.package?.dir ?? path.dirname(file);
      const title = folder.product?.name ?? folder.line?.name ?? folder.package?.name ?? path.basename(root);
      setPicked(undefined);
      setViewing({ target: { kind: 'local', title, dir: root }, rel: path.relative(root, file).split(path.sep).join('/'), ...(line ? { line } : {}), id: ++viewId });
      setCodeOpen(true);
    },
    clear: () => setHistory([]),
    exit: () => {
      renderer.destroy();
      process.exit(0);
    },
  });

  /** `i` on the list: the page of what is under the cursor, with its tabs (what is not here asks the command that knows) */
  const openDetail = (entry: SidebarEntry): void => {
    const now = session();
    try {
      if (entry.dir && entry.where !== 'remote') {
        if (entry.kind === 'SPL') {
          setDetail(splDetail(now, entry.dir));
          return;
        }
        if (entry.kind === 'product') {
          const line = findContext(entry.dir).line;
          if (line) {
            setDetail(productDetail(now, line.dir, entry.name));
            return;
          }
        } else {
          const pkg = listLocalPackages(workdirNow()).find((p) => p.dir === entry.dir);
          if (pkg) {
            setDetail(localPackageDetail(workdirNow(), pkg));
            return;
          }
        }
      }
    } catch (e) {
      push({ kind: 'error', text: (e as Error).message.split('\n')[0] ?? 'failed' });
      return;
    }
    const command = entry.kind === 'SPL' ? `line show ${entry.name}` : entry.kind === 'product' ? `product show ${entry.name}` : `${entry.kind} show ${entry.remote ?? entry.name}`;
    if (!busy()) void runInput(command);
  };

  useKeyboard((e: KeyEvent) => {
    if (e.ctrl && e.name === 'l') return setHistory([]);
    if (e.ctrl && e.name === 'b') return setSidebarOpen((v) => !v);
    if (e.ctrl && e.name === 'e') {
      setSidebarOpen(true);
      return setListFocus((v) => !v);
    }
    // Esc while a command that can be given up is running
    if (e.name === 'escape' && busy() && cancelling) return cancelling();
    if (e.ctrl && e.name === 'o') return (setCodeFocus(false), setCodeOpen((v) => !v));
    if (e.ctrl && e.name === 't') {
      if (!showCode()) return;
      setListFocus(false);
      return setCodeFocus((v) => !v);
    }
    if (e.ctrl && e.name === 'f') {
      setCodeOpen(true);
      return setSearching(true);
    }
    if (dialog() && (e.name === 'escape' || e.name === 'return')) return setDialog(null);
    if (e.ctrl && e.name === 'k') return setDialog(keysDialog());
    if (e.ctrl && e.name === 'c') {
      renderer.destroy();
      process.exit(0);
    }
  });

  // gives up the command that is running, when it can be
  let cancelling: (() => void) | undefined;
  const [cancellable, setCancellable] = createSignal(false);

  const run = (command: string) => {
    if (!busy()) void runInput(command);
  };
  /** The buttons under the conversation: what is worth one click from where you are (the same commands as typing them). */
  const [historyTick, setHistoryTick] = createSignal(0);
  const [hoverBtn, setHoverBtn] = createSignal<Btn | undefined>();
  const buttons = createMemo((): Btn[] => {
    const g = guide();
    const list: Btn[] = [];
    if (g.product) {
      list.push({ label: '✓ check', command: 'check', hint: 'check that its features and models fit the line' });
      list.push({ label: '⚙ generate', command: 'generate', hint: 'derive the product here' });
      list.push({ label: '≡ show', command: 'product show', hint: 'its features, models and merge requests' });
      list.push({ label: '✎ open', command: 'open', hint: 'open it in your editor' });
      list.push({ label: '↑ push', command: 'push', hint: 'check and send your changes as a merge request' });
      list.push({ label: '⟳ status', command: 'status', hint: 'where it stands against LINEA' });
    } else if (g.line) {
      list.push({ label: '≡ show', command: 'line show', hint: 'its page: products, modules, merge requests, issues, CI/CD' });
      list.push({ label: '◈ graph', command: 'line graph', hint: 'what the line uses, drawn' });
      list.push({ label: '✓ check', command: 'check', hint: 'do the modules fit together?' });
      list.push({ label: '+ product', command: 'product new', hint: 'add a product (guided)' });
      list.push({ label: '+ module', command: 'line add ', fill: true, hint: 'use another module in this line' });
      list.push({ label: '✎ open', command: 'open', hint: 'open it in your editor, with its modules' });
      list.push({ label: '↑ push', command: 'push', hint: 'check and send your changes as a merge request' });
      list.push({ label: '⟳ status', command: 'status', hint: 'where it stands against LINEA' });
    } else if (g.pkg) {
      list.push({ label: '≡ show', command: `${g.pkg.kind} show ${g.pkg.name}`, hint: 'its page: summary, requirements, files, who uses it' });
      list.push({ label: '◈ graph', command: `${g.pkg.kind} graph ${g.pkg.name}`, hint: 'what it requires, drawn' });
      list.push({ label: '✓ check', command: 'check', hint: 'does it fit what it needs?' });
      list.push({ label: '✎ open', command: 'open', hint: 'open it in your editor' });
      list.push({ label: '⇧ publish', command: `${g.pkg.kind} publish --bump patch --to `, fill: true, hint: 'release a new version' });
    } else {
      list.push({ label: '+ line', command: 'line new', hint: 'make a line (guided: modular, project or plain)' });
      list.push({ label: '+ module', command: 'module new', hint: 'make a module (guided)' });
      list.push({ label: '+ metamodel', command: 'metamodel new', hint: 'make a metamodel (guided)' });
      list.push({ label: '≡ lines', command: 'line list', hint: 'your lines, here and on LINEA' });
      list.push({ label: online(session()) ? '⟳ status' : modeOf(session()) === 'offline' ? '⇄ connect' : '→ sign in', command: online(session()) ? 'status' : modeOf(session()) === 'offline' ? 'mode server' : 'login', hint: 'where you stand with LINEA' });
    }
    list.push({ label: '⌕ history ^R', command: '', run: () => setHistoryTick((n) => n + 1), hint: 'search the commands you typed before (↑ walks back through them, Tab completes)' });
    list.push({ label: '/ commands', command: '/', fill: true, hint: 'every command, by group' });
    list.push({ label: '? keys', command: 'keys', hint: 'the keyboard shortcuts' });
    return list;
  });
  /** The buttons at the bottom of the list: what is worth one click from where you are. */
  const actions = createMemo((): SidebarAction[] => {
    const list: SidebarAction[] = [];
    list.push(online(session()) ? { label: 'refresh from LINEA', onClick: () => loadRemote(true) } : { label: modeOf(session()) === 'offline' ? 'connect to LINEA' : 'sign in', onClick: () => run(modeOf(session()) === 'offline' ? 'mode server' : 'login') });
    list.push({ label: 'new line…', onClick: () => fill('line new ') });
    list.push({ label: 'open in browser', onClick: () => run(`open${picked() ? ` ${picked()!.remote ?? picked()!.name}` : ''} --web`) });
    list.push({ label: 'show in folder', onClick: () => run(`open${picked()?.dir ? ` ${picked()!.name}` : ''} --folder`) });
    list.push({ label: 'search files', keys: '^F', onClick: () => (setCodeOpen(true), setSearching(true)) });
    list.push({ label: 'code panel', keys: '^O', onClick: () => setCodeOpen((v) => !v) });
    list.push({ label: 'use the keys here', keys: '^E', onClick: () => setListFocus(true) });
    list.push({ label: 'hide this list', keys: '^B', onClick: () => setSidebarOpen(false) });
    list.push({ label: 'help', onClick: () => run('help') });
    return list;
  });
  const pickButton = (b: Btn) => {
    if (b.run) return b.run();
    if (busy()) return;
    if (b.fill) fill(b.command);
    else void runInput(b.command);
  };

  /** A click on the list: what is here, you go to; what is only on LINEA, its code is shown (and `get` is one click away). */
  function select(entry: SidebarEntry) {
    setViewing(undefined);
    setPicked(entry);
    if (entry.where === 'remote') setCodeOpen(true);
    else if (!busy()) void runInput(`cd ${entry.name}`);
  }

  async function runInput(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) return;

    // a line put in the prompt by a button is used up: the prompt is made again after every command, and would put it back
    setPrefill(undefined);
    push({ kind: 'input', text: trimmed });
    setCmdHistory((h) => (h[h.length - 1] === trimmed ? h : [...h, trimmed]));
    appendHistory(trimmed);

    const tokens = trimmed === '?' ? ['keys'] : tokenize(trimmed.startsWith('/') ? trimmed.slice(1) : trimmed);

    setDoing(tokens.slice(0, 2).join(' ') || 'working');
    const wasOnline = online(session());
    const elsewhere = storedChanges(session());
    if (elsewhere) setSession((prev) => ({ ...prev, ...elsewhere }));
    const cwdBefore = session().cwd;
    setBusy(true);
    const controller = new AbortController();
    const resolved = resolveCommand(tokens.filter((t) => t !== '--json' && t !== '--local' && t !== '--offline'));
    const canGiveUp = 'cmd' in resolved && Boolean(resolved.cmd.cancellable);
    cancelling = canGiveUp ? () => controller.abort() : undefined;
    setCancellable(canGiveUp);
    try {
      const folder = findContext(session().cwd ?? process.cwd());
      const outcome = await execute({ tokens, session: session(), folder, hooks: ctx(), signal: controller.signal });
      const text = render(outcome);
      if (text) push({ kind: outcome.error || outcome.code !== 0 ? 'error' : 'output', text });
    } finally {
      // moving to another folder leaves the file `view` showed
      if (session().cwd !== cwdBefore) setViewing(undefined);
      cancelling = undefined;
      setCancellable(false);
      setBusy(false);
      setStatus(null);
      refreshGuide();
      // a login (or logout) changes who is asking; otherwise this only renews what is older than a few seconds
      loadRemote(online(session()) !== wasOnline || ['login', 'logout', 'mode', 'remote'].includes(tokens[0] ?? '') || (tokens[0] === 'config' && tokens[1] === 'server'));
    }
  }

  return (
    <box flexDirection="row" flexGrow={1} padding={1} onMouseDrag={(e) => resizeTo(e.x)} onMouseUp={() => setResizing(undefined)} onMouseDragEnd={() => setResizing(undefined)}>
      <Show when={!sidebarOpen() && size().width >= SIDEBAR_MIN_COLUMNS}>
        <box flexShrink={0} width={2} onMouseDown={() => setSidebarOpen(true)}>
          <text fg={theme.faint}>{'»'}</text>
        </box>
      </Show>
      <Show when={showSidebar()}>
        <Sidebar
          model={sidebar()}
          changes={changes()}
          width={leftWidth()}
          onSelect={select}
          actions={actions()}
          folded={folded()}
          onToggleFold={toggleFold}
          focused={listFocus() && !dialog() && !detail() && !searching() && !codeFocus()}
          onBlur={() => setListFocus(false)}
          onDetail={openDetail}
        />
        <Divider dragging={resizing()?.side === 'left'} onGrab={(x) => setResizing({ side: 'left', startX: x, startWidth: leftWidth() })} />
      </Show>
      <box flexDirection="column" flexGrow={1} flexShrink={1}>
        <HistoryView
          items={history()}
          header={<Welcome version={props.version} session={session()} state={guide()} tips={tips()} />}
        />
        <Show
          when={busy()}
          fallback={
            <Prompt
              onSubmit={runInput}
              history={cmdHistory()}
              tips={tips()}
              cwd={session().cwd ?? process.cwd()}
              workdir={session().workdir ?? ''}
              signedIn={session().authed}
              historySearch={historyTick()}
              focused={!searching() && !dialog() && !detail() && !listFocus() && !wizard() && !codeFocus()}
              {...(prefill() ? { prefill: prefill()! } : {})}
            />
          }
        >
          <Busy status={status()} doing={doing()} cancellable={cancellable()} />
        </Show>
        <Show when={size().height >= 24 && !wizard()}>
          <ButtonBar width={size().width - 4 - (showSidebar() ? leftWidth() + 3 : 0) - (showCode() ? rightWidth() + 3 : 0)} buttons={buttons()} onPick={pickButton} onHover={setHoverBtn} hint={hoverBtn()?.hint ?? ' '} />
        </Show>
        <StatusBar session={session()} state={guide()} />
      </box>
      <Show when={dialog()}>
        <Dialog view={dialog()!} onClose={() => setDialog(null)} />
      </Show>
      <Show when={detail()} keyed>
        {(view: DetailView) => (
          <DetailDialog
            view={view}
            online={online(session())}
            onClose={() => setDetail(null)}
            onFile={(dir, rel) => {
              setDetail(null);
              ctx().showFile?.(path.join(dir, rel));
              setListFocus(false);
              setCodeFocus(true);
            }}
            onWeb={(url) => run(`browse ${url}`)}
          />
        )}
      </Show>
      <Show when={wizard()}>
        <Wizard
          mode={wizard()!}
          taken={wizardTaken(wizard()!)}
          online={online(session())}
          candidates={wizardCandidates(wizard()!)}
          graph={(name, chosen) => compositionGraph(workdirNow(), name, chosen)}
          onCancel={() => setWizard(undefined)}
          onDone={(command) => {
            setWizard(undefined);
            run(command);
          }}
        />
      </Show>
      <Show when={showCode()}>
        <Divider dragging={resizing()?.side === 'right'} onGrab={(x) => setResizing({ side: 'right', startX: x, startWidth: rightWidth() })} />
        <CodePanel
          target={codeTarget()}
          {...(viewing() ? { focus: { rel: viewing()!.rel, ...(viewing()!.line ? { line: viewing()!.line! } : {}), id: viewing()!.id } } : {})}
          width={rightWidth()}
          {...(codeAction() ? { action: codeAction()! } : {})}
          onAction={(command) => {
            if (!busy()) void runInput(command);
          }}
          tools={codeTools()}
          onClose={() => {
            setCodeOpen(false);
            setSearching(false);
          }}
          focused={codeFocus() && !dialog() && !detail() && !wizard()}
          onBlur={() => setCodeFocus(false)}
          searching={searching()}
          onSearching={setSearching}
          onEdit={(file) => {
            if (!busy()) void runInput(`open "${file}"`);
          }}
        />
      </Show>
    </box>
  );
}
