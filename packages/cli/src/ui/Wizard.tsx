import { createMemo, createSignal, For, Show } from 'solid-js';
import { useKeyboard, useTerminalDimensions } from '@opentui/solid';
import { TextAttributes, type KeyEvent } from '@opentui/core';
import type { DialogSpan } from '../commands/types.js';
import { drawGraph, LEGEND, type DepGraph } from '../core/depgraph.js';
import { clip } from './style.js';
import { theme } from './theme.js';
import { toneColor } from './Dialog.js';

/**
 * The guided way to make a line, a module or a metamodel (`line new` with no name): the kind (as in the web interface), the name, what
 * it is made of or needs (with the dependency graph drawn as you choose), and a review that ends in the command it runs, so that
 * the next one can be typed. Esc goes back a step (and out of the first).
 */

export type WizardMode = 'spl' | 'module' | 'metamodel' | 'product';

export interface WizardCandidate {
  /** what goes in the command: a name of your workspace, or a `gitlab:…` location */
  value: string;
  name: string;
  hint: string;
  kind: 'module' | 'metamodel';
}

export const SPL_KINDS: { kind: 'modular' | 'project' | 'plain'; title: string; hint: string; sketch: string }[] = [
  { kind: 'modular', title: 'Modular', hint: 'made of modules: each brings its features, its code and the metamodels it needs', sketch: '[module] [module] [module] ─▶ ■ line ─▶ products' },
  { kind: 'project', title: 'Project', hint: 'a feature model plus the metamodels you choose (a data model, sensors…)', sketch: '[metamodel] [metamodel] ─▶ ■ line ─▶ products' },
  { kind: 'plain', title: 'Plain', hint: 'a feature model and nothing else; add to it later', sketch: '■ line (feature model) ─▶ products' },
];

const NAME = /^[A-Za-z0-9_.-]+$/;
type Step = 'kind' | 'name' | 'contents' | 'review';

export function Wizard(props: {
  mode: WizardMode;
  /** names already taken (a line, or a package of that kind) */
  taken: readonly string[];
  /** the server is wanted and signed in: it is made on LINEA, from what the git host has */
  online: boolean;
  candidates: readonly WizardCandidate[];
  graph: (name: string, chosen: readonly string[]) => DepGraph;
  onDone: (command: string) => void;
  onCancel: () => void;
}) {
  const size = useTerminalDimensions();
  const width = () => Math.max(50, Math.min(100, size().width - 6));
  const left = () => Math.max(1, Math.floor((size().width - width()) / 2));

  const [step, setStep] = createSignal<Step>(props.mode === 'spl' ? 'kind' : 'name');
  const [kindAt, setKindAt] = createSignal(0);
  const [name, setName] = createSignal('');
  const [error, setError] = createSignal('');
  const [filter, setFilter] = createSignal('');
  const [at, setAt] = createSignal(0);
  const [chosen, setChosen] = createSignal<readonly string[]>([]);

  const kind = () => SPL_KINDS[kindAt()]!.kind;
  const needsContents = () => (props.mode === 'spl' ? kind() !== 'plain' : true);
  /** what can be chosen: modules for a modular line, metamodels for a project; for a package, what it can require */
  const pool = createMemo(() => {
    if (props.mode === 'product') return props.candidates;
    const wanted = props.mode === 'spl' ? (kind() === 'modular' ? 'module' : 'metamodel') : props.mode === 'metamodel' ? 'metamodel' : undefined;
    return props.candidates.filter((c) => (wanted ? c.kind === wanted : true));
  });
  const shown = createMemo(() => {
    const f = filter().trim().toLowerCase();
    return f ? pool().filter((c) => c.name.toLowerCase().includes(f) || c.value.toLowerCase().includes(f)) : pool();
  });
  const cursor = () => Math.min(at(), Math.max(0, shown().length - 1));

  const toggle = (value: string) => setChosen((c) => (c.includes(value) ? c.filter((v) => v !== value) : [...c, value]));
  const command = (): string => {
    const list = chosen().join(',');
    if (props.mode === 'spl') return `line new ${name()} --kind ${kind()}${chosen().length ? ` --${kind() === 'modular' ? 'modules' : 'metamodels'} ${list}` : ''}`;
    if (props.mode === 'product') return `product new ${name()}${chosen().length ? ` --features ${list}` : ''}`;
    return `${props.mode} new ${name()}${chosen().length ? ` --requires ${list}` : ''}`;
  };

  const next = () => {
    setError('');
    const s = step();
    if (s === 'kind') return setStep('name');
    if (s === 'name') {
      const n = name().trim();
      if (!NAME.test(n)) return setError('Use letters, digits, "_", "-" and "." only.');
      if (props.taken.includes(n)) return setError(`There is a ${props.mode === 'spl' ? 'line' : props.mode} called ${n} already.`);
      setName(n);
      return setStep(needsContents() ? 'contents' : 'review');
    }
    if (s === 'contents') return setStep('review');
    props.onDone(command());
  };
  const back = () => {
    setError('');
    const s = step();
    if (s === 'review') return setStep(needsContents() ? 'contents' : 'name');
    if (s === 'contents') return setStep('name');
    if (s === 'name' && props.mode === 'spl') return setStep('kind');
    props.onCancel();
  };

  useKeyboard((e: KeyEvent) => {
    if (e.name === 'escape') return back();
    const s = step();
    if (s === 'kind') {
      if (e.name === 'up') setKindAt((k) => (k + SPL_KINDS.length - 1) % SPL_KINDS.length);
      else if (e.name === 'down') setKindAt((k) => (k + 1) % SPL_KINDS.length);
      else if (e.name === 'return') next();
    } else if (s === 'contents') {
      if (e.name === 'up') setAt(Math.max(0, cursor() - 1));
      else if (e.name === 'down') setAt(Math.min(shown().length - 1, cursor() + 1));
      else if (e.name === 'tab') {
        const c = shown()[cursor()];
        if (c) toggle(c.value);
      } else if (e.name === 'return') next();
    } else if (s === 'review' && e.name === 'return') next();
  });

  const graph = createMemo(() => (step() === 'contents' || step() === 'review' ? props.graph(name() || '…', chosen()) : undefined));
  const drawn = createMemo(() => {
    const g = graph();
    return g ? drawGraph(g, width() - 6).lines : [];
  });
  const rowsMax = () => Math.max(3, Math.min(8, size().height - 26));
  const windowStart = () => Math.max(0, Math.min(cursor() - Math.floor(rowsMax() / 2), shown().length - rowsMax()));

  const title = () =>
    props.mode === 'spl' ? 'New line' : props.mode === 'module' ? 'New module' : props.mode === 'product' ? 'New product' : 'New metamodel';
  const steps = (): Step[] => (props.mode === 'spl' ? ['kind', 'name', ...(needsContents() ? (['contents'] as Step[]) : []), 'review'] : ['name', 'contents', 'review']);
  const subject = () => (props.mode === 'product' ? 'features it selects' : props.mode === 'spl' ? (kind() === 'modular' ? 'modules' : 'metamodels') : props.mode === 'metamodel' ? 'metamodels it requires' : 'modules and metamodels it requires');

  const Spans = (p: { spans: DialogSpan[] }) => (
    <box flexDirection="row" flexShrink={0}>
      <For each={p.spans}>{(s) => <text fg={toneColor(s.tone)}>{s.text}</text>}</For>
      <Show when={p.spans.length === 0}>
        <text>{' '}</text>
      </Show>
    </box>
  );

  return (
    <box
      position="absolute"
      left={left()}
      top={1}
      width={width()}
      zIndex={30}
      flexDirection="column"
      backgroundColor={theme.quoteBg}
      border
      borderStyle="rounded"
      borderColor={theme.brand}
      paddingLeft={1}
      paddingRight={1}
    >
      <box flexDirection="row" justifyContent="space-between">
        <text fg={theme.brand} attributes={TextAttributes.BOLD}>{`✻ ${title()}`}</text>
        <text fg={theme.faint}>{steps().map((x) => (x === step() ? `[${x}]` : x)).join(' › ')}</text>
      </box>

      <Show when={step() === 'kind'}>
        <box flexDirection="column" marginTop={1}>
          <text fg={theme.muted}>What is it made of?</text>
          <For each={SPL_KINDS}>
            {(k, i) => (
              <box flexDirection="column" marginTop={1}>
                <box flexDirection="row">
                  <text fg={i() === kindAt() ? theme.brand : theme.faint}>{i() === kindAt() ? '› ' : '  '}</text>
                  <text fg={i() === kindAt() ? theme.brand : theme.fg} attributes={TextAttributes.BOLD}>{k.title}</text>
                  <text fg={theme.faint}>{`   ${clip(k.hint, width() - 18)}`}</text>
                </box>
                <text fg={i() === kindAt() ? theme.info : theme.faint}>{`      ${k.sketch}`}</text>
              </box>
            )}
          </For>
        </box>
      </Show>

      <Show when={step() === 'name'}>
        <box flexDirection="column" marginTop={1}>
          <text fg={theme.muted}>{`Name of the ${props.mode === 'spl' ? `${kind()} line` : props.mode}:`}</text>
          <box flexDirection="row" border borderStyle="rounded" borderColor={error() ? theme.error : theme.border} paddingLeft={1}>
            <text fg={theme.brand}>{'❯ '}</text>
            <input
              focused
              flexGrow={1}
              placeholder={props.mode === 'spl' ? 'gis-apps' : props.mode === 'module' ? 'auth' : props.mode === 'product' ? 'shop' : 'sensors'}
              value={name()}
              onInput={(v: string) => {
                setName(v);
                setError('');
              }}
              onSubmit={() => next()}
            />
          </box>
          <Show when={error()}>
            <text fg={theme.error}>{`✗ ${error()}`}</text>
          </Show>
        </box>
      </Show>

      <Show when={step() === 'contents'}>
        <box flexDirection="column" marginTop={1}>
          <box flexDirection="row">
            <text fg={theme.muted}>{`Choose the ${subject()} `}</text>
            <text fg={theme.faint}>{`(${chosen().length} chosen) · filter: `}</text>
            <input focused flexGrow={1} placeholder="type to filter" value={filter()} onInput={(v: string) => (setFilter(v), setAt(0))} />
          </box>
          <Show
            when={shown().length > 0}
            fallback={
              <text fg={theme.faint}>
                {pool().length === 0
                  ? props.mode === 'product'
                    ? 'This line has no features besides its root yet. Enter to go on without.'
                    : props.online
                    ? 'The git host has none yet. Publish one first (module publish <name> --to <group>), or Enter to go on without.'
                    : 'None in your workspace yet (module new <name>). Enter to go on without.'
                  : 'Nothing matches.'}
              </text>
            }
          >
            <For each={shown().slice(windowStart(), windowStart() + rowsMax())}>
              {(c, i) => {
                const index = () => windowStart() + i();
                const on = () => chosen().includes(c.value);
                return (
                  <box flexDirection="row" onMouseDown={() => (setAt(index()), toggle(c.value))}>
                    <text fg={index() === cursor() ? theme.brand : theme.faint}>{index() === cursor() ? '› ' : '  '}</text>
                    <text fg={on() ? theme.success : theme.faint}>{on() ? '[x] ' : '[ ] '}</text>
                    <text fg={index() === cursor() ? theme.brand : theme.fg}>{clip(c.name, 26).padEnd(28)}</text>
                    <text fg={theme.faint}>{clip(c.hint, width() - 44)}</text>
                  </box>
                );
              }}
            </For>
            <Show when={shown().length > rowsMax()}>
              <text fg={theme.faint}>{`  ${cursor() + 1}/${shown().length}`}</text>
            </Show>
          </Show>
        </box>
      </Show>

      <Show when={(step() === 'contents' || step() === 'review') && graph() && graph()!.nodes.length > 1}>
        <box flexDirection="column" marginTop={1} border={['top']} borderStyle="single" borderColor={theme.border}>
          <Spans spans={LEGEND} />
          <For each={drawn()}>{(line) => <Spans spans={line} />}</For>
        </box>
      </Show>

      <Show when={step() === 'review'}>
        <box flexDirection="column" marginTop={1}>
          <text fg={theme.muted}>It will run:</text>
          <box flexDirection="row">
            <text fg={theme.brand}>{'❯ '}</text>
            <text fg={theme.fg}>{command()}</text>
          </box>
          <text fg={theme.faint}>
            {props.mode === 'spl' || props.mode === 'product' ? (props.online ? 'On LINEA, and it comes to your folder.' : 'On this machine only; push uploads it later.') : 'In your workspace.'}
          </text>
        </box>
      </Show>

      <box marginTop={1}>
        <text fg={theme.faint}>
          {step() === 'kind'
            ? '↑↓ choose · Enter next · Esc cancel'
            : step() === 'name'
              ? 'Enter next · Esc back'
              : step() === 'contents'
                ? '↑↓ move · Tab (or a click) choose · type to filter · Enter next · Esc back'
                : 'Enter makes it · Esc back'}
        </text>
      </box>
    </box>
  );
}
