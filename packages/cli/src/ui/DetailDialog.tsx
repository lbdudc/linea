import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack, type Accessor } from 'solid-js';
import { useKeyboard, useRenderer, useTerminalDimensions } from '@opentui/solid';
import { TextAttributes, type BoxRenderable, type KeyEvent, type ScrollBoxRenderable } from '@opentui/core';
import type { DialogRow, DialogTone } from '../commands/types.js';
import { drawGraph, hitAt, neighbour, SPL_ID, type Direction } from '../core/depgraph.js';
import { NEEDS_SERVER, startTab, type DetailAction, type DetailView, type Opened, type TabBody } from '../core/detail.js';
import { LABEL_WIDTH, Row, SPINNER, Spans, toneColor, wrapNames } from './Dialog.js';
import { theme } from './theme.js';

type Loaded = { status: 'loading' } | { status: 'ready'; body: TabBody } | { status: 'error'; message: string };

/** One page of the dialog: a thing with tabs, and where you are in it. The dialog keeps a stack of them (an issue opened from a list). */
interface Frame {
  view: DetailView;
  tab: Accessor<number>;
  setTab: (n: number) => void;
  bodies: Accessor<Record<string, Loaded>>;
  setBodies: (fn: (prev: Record<string, Loaded>) => Record<string, Loaded>) => void;
  /** the line of a list, or the node of a graph, you are on */
  cursor: Accessor<number>;
  setCursor: (n: number) => void;
  node: Accessor<string | undefined>;
  setNode: (id: string) => void;
  /** the first line shown of a list or a graph that is taller than the panel */
  top: Accessor<number>;
  setTop: (n: number) => void;
  /** what is said of each node of a graph, once asked */
  info: Accessor<Record<string, DialogRow[] | 'loading' | 'error'>>;
  setInfo: (fn: (prev: Record<string, DialogRow[] | 'loading' | 'error'>) => Record<string, DialogRow[] | 'loading' | 'error'>) => void;
}

function makeFrame(view: DetailView): Frame {
  const [tab, setTab] = createSignal(startTab(view));
  const [bodies, setBodies] = createSignal<Record<string, Loaded>>({});
  const [cursor, setCursor] = createSignal(0);
  const [node, setNode] = createSignal<string | undefined>();
  const [top, setTop] = createSignal(0);
  const [info, setInfo] = createSignal<Record<string, DialogRow[] | 'loading' | 'error'>>({});
  return { view, tab, setTab, bodies, setBodies, cursor, setCursor, node, setNode, top, setTop, info, setInfo };
}

const defaultNode = (body: TabBody): string | undefined => {
  const nodes = body.graph?.graph.nodes ?? [];
  return (nodes.find((n) => n.type !== 'spl') ?? nodes[0])?.id;
};

/**
 * A thing with tabs over the conversation, like its page in the web interface: Tab (or ← →, or the number of the tab, or a click)
 * moves between the tabs, ↑ ↓ pick a line of a list or a node of a graph, Enter opens it (and Esc comes back), `o` opens its page
 * in a browser, `r` asks again. A tab is loaded the first time it is looked at.
 */
export function DetailDialog(props: {
  view: DetailView;
  /** signed in, in server mode: tabs that ask the server work */
  online: boolean;
  onClose: () => void;
  /** a file picked: it goes to the code panel */
  onFile: (dir: string, rel: string) => void;
  /** a page to see in a browser */
  onWeb: (url: string) => void;
}) {
  const size = useTerminalDimensions();
  // always big: the dialog takes the window (a little margin), however little it has to say
  const width = () => Math.max(50, Math.min(160, size().width - 4));
  const height = () => Math.max(14, size().height - 3);
  const left = () => Math.max(1, Math.floor((size().width - width()) / 2));
  const inner = () => width() - 8;

  const [stack, setStack] = createSignal<Frame[]>([makeFrame(props.view)]);
  const frame = (): Frame => stack()[stack().length - 1]!;
  const [notice, setNotice] = createSignal<{ text: string; tone: DialogTone } | undefined>();
  const [busy, setBusy] = createSignal<string | undefined>();
  // an action that needs a line of text (typing), or a yes (asking)
  const [typing, setTyping] = createSignal<{ action: DetailAction; text: string } | undefined>();
  const [asking, setAsking] = createSignal<DetailAction | undefined>();
  const [spin, setSpin] = createSignal(0);
  const timer = setInterval(() => setSpin((n) => (n + 1) % SPINNER.length), 100);
  let closed = false;
  onCleanup(() => {
    closed = true;
    clearInterval(timer);
  });

  // ---- loading: a tab asks for what it shows the first time it is on screen
  const tabNow = () => frame().view.tabs[frame().tab()];
  const current = (): Loaded | undefined => {
    const t = tabNow();
    return t ? frame().bodies()[t.id] : undefined;
  };
  const body = (): TabBody | undefined => {
    const c = current();
    return c?.status === 'ready' ? c.body : undefined;
  };
  const load = (f: Frame, index: number, force = false): void => {
    const t = f.view.tabs[index];
    if (!t) return;
    if (!force && f.bodies()[t.id]) return;
    const set = (value: Loaded) => f.setBodies((prev) => ({ ...prev, [t.id]: value }));
    if (t.needsServer && !props.online) return set({ status: 'ready', body: { empty: NEEDS_SERVER } });
    set({ status: 'loading' });
    t.load().then(
      (b) => {
        if (closed) return;
        set({ status: 'ready', body: b });
        if (b.graph && !f.node()) {
          const first = defaultNode(b);
          if (first) f.setNode(first);
        }
      },
      (e: unknown) => !closed && set({ status: 'error', message: (e as Error).message.split('\n')[0] ?? 'failed' }),
    );
  };
  createEffect(() => {
    const f = frame();
    const index = f.tab();
    untrack(() => load(f, index));
  });

  // ---- what is drawn
  const drawn = createMemo(() => {
    const g = body()?.graph;
    if (!g) return undefined;
    return drawGraph(g.graph, Math.max(40, inner() - 2), { ...(g.tree ? { tree: true } : {}), ...(frame().node() ? { selected: frame().node()! } : {}) });
  });
  const rowsHeight = (): number => {
    const rows = body()?.rows ?? [];
    return rows.reduce((n, r) => n + (r.heading ? 2 : r.items ? Math.max(1, Math.min(8, wrapNames(r.items, inner() - LABEL_WIDTH - 2).length)) : 1), 0);
  };
  const bodyHeight = () => Math.max(5, height() - 11 - rowsHeight());
  const items = () => body()?.list ?? [];

  // what the graph says of the node you are on: asked once per node
  createEffect(() => {
    const f = frame();
    const g = body()?.graph;
    const id = f.node();
    if (!g?.describe || !id) return;
    untrack(() => {
      if (f.info()[id]) return;
      const node = g.graph.nodes.find((n) => n.id === id);
      if (!node) return;
      f.setInfo((prev) => ({ ...prev, [id]: 'loading' }));
      g.describe!(node).then(
        (rows) => !closed && f.setInfo((prev) => ({ ...prev, [id]: rows })),
        () => !closed && f.setInfo((prev) => ({ ...prev, [id]: 'error' })),
      );
    });
  });
  // the drawing has the room the node's panel leaves
  const INFO_HEIGHT = 11;
  const graphH = (): number => Math.max(7, bodyHeight() - (body()?.graph?.describe ? INFO_HEIGHT : 2));

  // the line you are on stays in view
  createEffect(() => {
    const f = frame();
    const b = body();
    let line = 0;
    let span = 1;
    if (b?.graph) {
      const hit = drawn()?.hits.find((h) => h.id === f.node());
      line = hit?.line ?? 0;
      span = hit?.height ?? 1;
    } else if (b?.list) line = f.cursor();
    else return;
    const h = b?.graph ? graphH() : bodyHeight();
    untrack(() => {
      let t = f.top();
      if (line < t) t = line;
      else if (line + span > t + h) t = line + span - h;
      if (t !== f.top()) f.setTop(Math.max(0, t));
    });
  });

  // ---- moving
  const goTab = (n: number): void => {
    const f = frame();
    const count = f.view.tabs.length;
    if (!count) return;
    f.setTab(((n % count) + count) % count);
    f.setCursor(0);
    f.setTop(0);
    setNotice(undefined);
  };
  const back = (): void => {
    if (stack().length > 1) {
      setStack((s) => s.slice(0, -1));
      setNotice(undefined);
    } else props.onClose();
  };
  const follow = async (open: () => Promise<Opened>): Promise<void> => {
    setBusy('opening');
    try {
      const out = await open();
      if (closed) return;
      if (out.kind === 'view') {
        setStack((s) => [...s, makeFrame(out.view)]);
        setNotice(undefined);
      } else if (out.kind === 'file') props.onFile(out.dir, out.rel);
      else setNotice({ text: out.text, tone: out.tone ?? 'dim' });
    } catch (e) {
      if (!closed) setNotice({ text: (e as Error).message.split('\n')[0] ?? 'failed', tone: 'err' });
    } finally {
      if (!closed) setBusy(undefined);
    }
  };
  const openNode = (id: string | undefined): void => {
    const g = body()?.graph;
    const node = g?.graph.nodes.find((n) => n.id === id);
    if (!g || !node) return;
    if (!g.open) {
      setNotice({ text: `${node.label}: nothing more to show.`, tone: 'dim' });
      return;
    }
    void follow(() => g.open!(node));
  };
  const openItem = (index: number): void => {
    const item = items()[index];
    if (!item) return;
    frame().setCursor(index);
    if (!item.open) {
      setNotice({ text: 'Nothing more to show for this line.', tone: 'dim' });
      return;
    }
    void follow(item.open);
  };
  const actionsNow = (): DetailAction[] => [...(body()?.list ? (items()[frame().cursor()]?.actions ?? []) : []), ...(body()?.actions ?? [])];
  const perform = async (action: DetailAction, text?: string): Promise<void> => {
    const f = frame();
    const index = f.tab();
    setBusy(action.label);
    try {
      const said = await action.run(text);
      if (closed) return;
      setNotice({ text: said, tone: 'ok' });
      load(f, index, true);
    } catch (e) {
      if (!closed) setNotice({ text: (e as Error).message.split('\n')[0] ?? 'failed', tone: 'err' });
    } finally {
      if (!closed) setBusy(undefined);
    }
  };
  const selectedWeb = (): string | undefined => (body()?.list ? items()[frame().cursor()]?.webUrl : undefined) ?? frame().view.webUrl;

  let text: ScrollBoxRenderable | undefined;
  type Press = Pick<KeyEvent, 'name'> & Partial<Pick<KeyEvent, 'shift' | 'ctrl' | 'meta' | 'sequence'>>;
  const press = (e: Press): unknown => {
    if (closed || busy()) return;
    const f = frame();
    const line = typing();
    if (line) {
      if (e.name === 'escape') return setTyping(undefined);
      if (e.name === 'return') {
        const text = line.text.trim();
        if (!text) return;
        setTyping(undefined);
        return void perform(line.action, text);
      }
      if (e.name === 'backspace') return setTyping({ ...line, text: line.text.slice(0, -1) });
      if (e.name === 'space') return setTyping({ ...line, text: `${line.text} ` });
      if (!e.ctrl && !e.meta && e.sequence && e.sequence.length === 1 && e.sequence >= ' ') return setTyping({ ...line, text: line.text + e.sequence });
      return;
    }
    const question = asking();
    if (question) {
      setAsking(undefined);
      if (e.name === 'y') void perform(question);
      return;
    }
    if (e.name === 'escape' || e.name === 'backspace') return back();
    if (e.name === 'tab') return goTab(f.tab() + (e.shift ? -1 : 1));
    if (/^[1-9]$/.test(e.name) && Number(e.name) <= f.view.tabs.length) return goTab(Number(e.name) - 1);
    if (e.name === 'r') {
      setNotice(undefined);
      return load(f, f.tab(), true);
    }
    if (e.name === 'o') {
      const url = selectedWeb();
      return url ? props.onWeb(url) : setNotice({ text: 'No page in a browser for this.', tone: 'dim' });
    }
    const action = e.ctrl ? undefined : actionsNow().find((a) => a.key === e.name);
    if (action) {
      setNotice(undefined);
      if (action.input) return setTyping({ action, text: '' });
      if (action.confirm) return setAsking(action);
      return void perform(action);
    }
    const b = body();
    const key = e.name === 'j' ? 'down' : e.name === 'k' ? 'up' : e.name === 'h' ? 'left' : e.name === 'l' ? 'right' : e.name;
    if (b?.graph && drawn()) {
      if (key === 'return') return openNode(f.node());
      if (key === 'up' || key === 'down' || key === 'left' || key === 'right') {
        const d = drawn()!;
        f.setNode(neighbour(d.hits, f.node() ?? d.hits[0]?.id ?? SPL_ID, key as Direction, d.style));
        return setNotice(undefined);
      }
      return;
    }
    if (b?.list) {
      const last = items().length - 1;
      const page = Math.max(1, bodyHeight() - 1);
      if (key === 'return') return openItem(f.cursor());
      if (key === 'down') return f.setCursor(Math.min(last, f.cursor() + 1));
      if (key === 'up') return f.setCursor(Math.max(0, f.cursor() - 1));
      if (key === 'pagedown') return f.setCursor(Math.min(last, f.cursor() + page));
      if (key === 'pageup') return f.setCursor(Math.max(0, f.cursor() - page));
      if (key === 'home') return f.setCursor(0);
      if (key === 'end') return f.setCursor(Math.max(0, last));
    }
    if (b?.lines && text) {
      const page = Math.max(1, bodyHeight() - 1);
      if (key === 'up') return text.scrollBy(-1);
      if (key === 'down') return text.scrollBy(1);
      if (key === 'pageup') return text.scrollBy(-page);
      if (key === 'pagedown') return text.scrollBy(page);
      if (key === 'home') return text.scrollTo(0);
      if (key === 'end') return text.scrollTo(1_000_000);
    }
    if (key === 'left') return goTab(f.tab() - 1);
    if (key === 'right') return goTab(f.tab() + 1);
  };
  useKeyboard((e: KeyEvent) => press(e));

  // a click on a node of the graph picks it and opens it
  let graphBox: BoxRenderable | undefined;
  const clickGraph = (e: { x: number; y: number }): void => {
    const d = drawn();
    if (!d || !graphBox) return;
    const id = hitAt(d.hits, e.y - graphBox.y + frame().top(), e.x - graphBox.x);
    if (!id) return;
    // a click picks the node (its panel shows below); a click on the one picked opens its full page
    if (id === frame().node()) openNode(id);
    else frame().setNode(id);
  };

  // the wheel moves through a list or a graph the way ↑ ↓ do
  const wheel = (e: { scroll?: { direction: string } }): void => {
    const d = e.scroll?.direction;
    if (d === 'up' || d === 'down') press({ name: d });
  };

  const countOf = (index: number): string => {
    const f = frame();
    const t = f.view.tabs[index];
    const loaded = t ? f.bodies()[t.id] : undefined;
    const b = loaded?.status === 'ready' ? loaded.body : undefined;
    const n = b?.list ? b.list.length : b?.graph ? b.graph.graph.nodes.length - 1 : t?.count;
    return n !== undefined ? ` ${n}` : '';
  };
  const dimmed = (index: number): boolean => Boolean(frame().view.tabs[index]?.needsServer && !props.online);
  const crumbs = () => stack().map((f) => f.view.title).join(' › ');
  const selectedNode = () => body()?.graph?.graph.nodes.find((n) => n.id === frame().node());
  /** the keys that work here, as the footer shows them; the ones with `send` are also buttons */
  const hints = (): { key: string; label: string; send?: string }[] => {
    const many = frame().view.tabs.length > 1;
    const b = body();
    return [
      ...(b?.graph ? [{ key: '←↑↓→', label: 'move' }, { key: 'Enter', label: 'full view', send: 'return' }] : b?.list ? [{ key: '↑↓', label: 'pick' }, { key: 'Enter', label: 'open', send: 'return' }] : b?.lines ? [{ key: '↑↓', label: 'scroll' }] : []),
      ...(many ? [{ key: 'Tab', label: 'next tab', send: 'tab' }] : []),
      ...actionsNow().map((a) => ({ key: a.key, label: a.label, send: a.key })),
      ...(selectedWeb() ? [{ key: 'o', label: 'browser', send: 'o' }] : []),
      { key: 'r', label: 'reload', send: 'r' },
      { key: 'Esc', label: stack().length > 1 ? 'back' : 'close', send: 'escape' },
    ];
  };
  const [hoverTab, setHoverTab] = createSignal<number | undefined>();
  const [hoverRow, setHoverRow] = createSignal<number | undefined>();
  const [hoverKey, setHoverKey] = createSignal<string | undefined>();
  const renderer = useRenderer();
  const pointer = (on: boolean): void => renderer.setMousePointer(on ? 'pointer' : 'default');

  const tabText = (i: number): string => ` ${frame().view.tabs[i]!.label}${countOf(i)} `;
  const infoRows = (): DialogRow[] | 'loading' | 'error' | undefined => {
    const id = frame().node();
    return id ? frame().info()[id] : undefined;
  };

  return (
    <box
      position="absolute"
      left={left()}
      top={1}
      width={width()}
      height={height()}
      zIndex={20}
      flexDirection="column"
      backgroundColor={theme.quoteBg}
      border
      borderStyle="rounded"
      borderColor={theme.brand}
      title={` ${crumbs()} `}
      titleAlignment="left"
      titleColor={theme.fg}
      bottomTitle={` linea ${frame().view.command} `}
      bottomTitleAlignment="right"
    >
      <text position="absolute" right={1} top={-1} zIndex={25} fg={theme.faint} onMouseDown={() => props.onClose()}>
        {' ✕ '}
      </text>
      <box flexDirection="column" flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1}>
        <Show when={frame().view.tabs.length > 1}>
          <box flexDirection="row" flexShrink={0}>
            <For each={frame().view.tabs}>
              {(t, i) => (
                <text
                  fg={i() === frame().tab() ? theme.brand : dimmed(i()) ? theme.faint : hoverTab() === i() ? theme.fg : theme.muted}
                  attributes={i() === frame().tab() ? TextAttributes.BOLD : 0}
                  onMouseDown={() => goTab(i())}
                  onMouseOver={() => (setHoverTab(i()), pointer(true))}
                  onMouseOut={() => (setHoverTab(undefined), pointer(false))}
                >
                  {tabText(i())}
                </text>
              )}
            </For>
          </box>
          <box flexDirection="row" flexShrink={0}>
            <For each={frame().view.tabs}>{(_t, i) => <text fg={i() === frame().tab() ? theme.brand : theme.border}>{(i() === frame().tab() ? '━' : '─').repeat(tabText(i()).length)}</text>}</For>
            <text fg={theme.border}>{'─'.repeat(Math.max(0, inner() - frame().view.tabs.reduce((n, _t, i) => n + tabText(i).length, 0)))}</text>
          </box>
        </Show>

        <Show when={current()?.status === 'loading' || busy()}>
          <box flexDirection="row" marginTop={1} flexShrink={0}>
            <text fg={theme.brand}>{`  ${SPINNER[spin()]} `}</text>
            <text fg={theme.muted}>{busy() === 'opening' || !busy() ? (busy() ? 'opening…' : 'loading…') : `${busy()}…`}</text>
          </box>
        </Show>
        <Show when={current()?.status === 'error'}>
          <text fg={theme.error}>{`  ✗ ${(current() as { message: string } | undefined)?.message ?? ''}  (r to try again)`}</text>
        </Show>

        <Show when={body()}>
          <Show when={(body()?.rows?.length ?? 0) > 0}>
            <box flexDirection="column" flexShrink={0} marginTop={body()?.rows?.[0]?.heading ? 0 : 1}>
              <For each={body()!.rows}>{(row) => <Row row={row} bodyWidth={inner() - LABEL_WIDTH - 2} ruleWidth={inner()} />}</For>
            </box>
          </Show>

          <Show when={drawn()}>
            <box flexDirection="column" flexShrink={0} marginTop={1} alignItems="center" justifyContent="center" height={graphH() + 1}>
              <Spans spans={drawn()!.legend} />
              <box
                ref={(el: BoxRenderable) => (graphBox = el)}
                flexDirection="column"
                flexShrink={0}
                marginTop={1}
                height={Math.min(drawn()!.lines.length, graphH() - 2)}
                onMouseDown={clickGraph}
                onMouseScroll={wheel}
              >
                <For each={drawn()!.lines.slice(frame().top(), frame().top() + graphH() - 2)}>{(line) => <Spans spans={line} />}</For>
              </box>
            </box>
            <Show when={body()!.graph?.describe && selectedNode()}>
              <box flexDirection="column" flexShrink={0} marginTop={1} border borderStyle="rounded" borderColor={theme.border} title={` ${selectedNode()!.label} `} titleColor={theme.brand} paddingLeft={1} paddingRight={1}>
                <box flexDirection="row" flexShrink={0}>
                  <text fg={theme.muted}>
                    {`${selectedNode()!.type}${selectedNode()!.version ? ` v${selectedNode()!.version}` : ''}${selectedNode()!.range && selectedNode()!.range !== '*' ? ` · wants ${selectedNode()!.range}` : ''}${selectedNode()!.status === 'missing' ? ' · brought in by another' : selectedNode()!.status === 'unresolved' ? ' · not resolved' : selectedNode()!.status === 'cycle' ? ' · circular' : ''}`}
                  </text>
                </box>
                <Show when={infoRows() === 'loading'}>
                  <text fg={theme.faint}>{`${SPINNER[spin()]} asking…`}</text>
                </Show>
                <Show when={infoRows() === 'error'}>
                  <text fg={theme.error}>{'could not read it'}</text>
                </Show>
                <Show when={Array.isArray(infoRows())}>
                  <For each={(infoRows() as DialogRow[]).filter((r) => r.label !== 'folder' && r.label !== 'location').slice(0, 5)}>{(row) => <Row row={row} bodyWidth={inner() - LABEL_WIDTH - 6} ruleWidth={inner() - 4} />}</For>
                </Show>
                <box flexDirection="row" flexShrink={0} onMouseDown={() => openNode(frame().node())} onMouseOver={() => pointer(true)} onMouseOut={() => pointer(false)}>
                  <text fg={theme.brand} attributes={TextAttributes.BOLD}>{' Enter '}</text>
                  <text fg={theme.muted}>{` full view of ${selectedNode()!.label}: files, requirements, who uses it`}</text>
                </box>
              </box>
            </Show>
            <For each={body()!.graph?.extra ?? []}>{(line) => <text fg={theme.faint}>{line}</text>}</For>
          </Show>

          <Show when={body()?.list && items().length > 0}>
            <box flexDirection="column" flexShrink={0} marginTop={1} onMouseScroll={wheel}>
              <For each={items().slice(frame().top(), frame().top() + bodyHeight())}>
                {(item, i) => {
                  const index = () => frame().top() + i();
                  return (
                    <box flexDirection="row" flexShrink={0} backgroundColor={index() === frame().cursor() || hoverRow() === index() ? theme.border : theme.quoteBg} onMouseDown={() => openItem(index())} onMouseOver={() => (setHoverRow(index()), pointer(true))} onMouseOut={() => (setHoverRow(undefined), pointer(false))}>
                      <text fg={theme.brand}>{index() === frame().cursor() ? '▌ ' : '  '}</text>
                      <Spans spans={item.spans} />
                    </box>
                  );
                }}
              </For>
              <Show when={items().length > bodyHeight()}>
                <text fg={theme.faint}>{`  ${frame().top() + 1}–${Math.min(items().length, frame().top() + bodyHeight())} of ${items().length}`}</text>
              </Show>
            </box>
          </Show>

          <Show when={body()?.lines && body()!.lines!.length > 0}>
            <box flexDirection="column" flexShrink={0} marginTop={1}>
              <scrollbox ref={(el: ScrollBoxRenderable) => (text = el)} height={body()?.graph ? Math.max(3, Math.floor(bodyHeight() / 3)) : bodyHeight()} verticalScrollbarOptions={{ visible: false }}>
                <For each={body()!.lines}>{(line) => <Spans spans={line} />}</For>
              </scrollbox>
            </box>
          </Show>

          <Show when={!body()?.graph && !(body()?.list && items().length > 0) && !(body()?.lines && body()!.lines!.length > 0) && !(body()?.rows && body()!.rows!.length > 0)}>
            <text fg={theme.faint}>{`  ${body()?.empty ?? 'Nothing here.'}`}</text>
          </Show>
        </Show>

        <Show when={typing()}>
          <box flexDirection="row" flexShrink={0} marginTop={1}>
            <text fg={theme.brand}>{`${typing()!.action.input!.prompt}: `}</text>
            <text fg={theme.fg}>{`${typing()!.text}▏`}</text>
          </box>
          <text fg={theme.faint}>{'Enter sends · Esc cancels'}</text>
        </Show>
        <Show when={asking()}>
          <box flexDirection="row" flexShrink={0} marginTop={1}>
            <text fg={theme.warn}>{`${asking()!.confirm} (y/N)`}</text>
          </box>
        </Show>
        <Show when={notice()}>
          <box flexDirection="row" flexShrink={0} marginTop={1}>
            <text fg={toneColor(notice()!.tone)}>{`${notice()!.tone === 'err' ? '✗' : notice()!.tone === 'warn' ? '!' : notice()!.tone === 'ok' ? '✓' : '·'} ${notice()!.text}`}</text>
          </box>
        </Show>
        <box flexGrow={1} />
        <box flexDirection="row" flexShrink={0} flexWrap="wrap" marginTop={1} border={['top']} borderStyle="single" borderColor={theme.border}>
          <For each={hints()}>
            {(h) => (
              <box
                flexDirection="row"
                flexShrink={0}
                marginRight={2}
                {...(h.send ? { onMouseDown: () => press({ name: h.send! }), onMouseOver: () => (setHoverKey(h.key), pointer(true)), onMouseOut: () => (setHoverKey(undefined), pointer(false)) } : {})}
              >
                <text fg={hoverKey() === h.key ? theme.quoteBg : theme.brand} bg={hoverKey() === h.key ? theme.brand : theme.quoteBg} attributes={TextAttributes.BOLD}>{` ${h.key} `}</text>
                <text fg={h.send ? theme.muted : theme.faint}>{` ${h.label}`}</text>
              </box>
            )}
          </For>
        </box>
      </box>
    </box>
  );
}
