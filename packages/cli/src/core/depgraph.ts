import type { DialogSpan, DialogTone } from '../commands/types.js';

/**
 * What a line's modules resolve to, as a graph: the line, the modules (chosen, or brought in by others), the metamodels, and who
 * requires what. The same model as the web interface's composition graph (`compositionGraph.js` of the client), drawn with
 * box-drawing characters in layers from left to right, or as a tree when it does not fit the width.
 */

export const SPL_ID = '__spl__';

export type NodeStatus = 'spl' | 'chosen' | 'missing' | 'resolved' | 'unresolved' | 'cycle';

export interface GraphNode {
  id: string;
  type: 'spl' | 'module' | 'metamodel';
  label: string;
  version: string | null;
  status: NodeStatus;
  /** the range the line (or the person) chose for it */
  range: string | null;
}

export interface GraphEdge {
  source: string;
  target: string;
  cycle: boolean;
  /** another path already says it (the line chose A and B, and B needs A): not drawn */
  redundant: boolean;
}

export interface DepGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cycle: boolean;
}

export interface GraphInput {
  splName: string;
  packages?: readonly { kind: 'module' | 'metamodel'; name: string; version?: string | null; location: string; requiredBy?: readonly string[] }[];
  /** what the line (or the form) chose directly: location -> range */
  chosen?: Record<string, string>;
  /** the messages of a check that failed: one may name a circular requirement */
  messages?: readonly string[];
  /** leave the metamodels out (a big composition is unreadable with them) */
  metamodels?: boolean;
  nameOf?: (location: string) => string;
}

const CYCLE_PATTERN = /Circular requirement:\s*(.+)$/;
// `gitlab:group/pkg@1.2.0` -> `gitlab:group/pkg`
const locationOf = (reference: string): string => reference.replace(/@[^@/]*$/, '');
const shortName = (location: string): string => location.replace(/^file:(modules|metamodels)\//, '').split('/').pop() ?? location;

const cycleOf = (messages: readonly string[] = []): string[] => {
  for (const message of messages) {
    const found = CYCLE_PATTERN.exec(String(message ?? ''));
    if (found) return found[1]!.split('->').map((part) => locationOf(part.trim())).filter(Boolean);
  }
  return [];
};

export function buildDepGraph(input: GraphInput): DepGraph {
  const { splName, packages = [], chosen = {}, messages = [], metamodels = true } = input;
  const nameOf = input.nameOf ?? shortName;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const addEdge = (source: string, target: string, cycle = false): void => {
    if (source === target) return;
    const id = `${source}->${target}`;
    const existing = edges.get(id);
    if (existing) existing.cycle ||= cycle;
    else edges.set(id, { source, target, cycle, redundant: false });
  };

  const cycle = cycleOf(messages);
  if (!packages.length && !Object.keys(chosen).length && !cycle.length) return { nodes: [], edges: [], cycle: false };
  nodes.set(SPL_ID, { id: SPL_ID, type: 'spl', label: splName, version: null, status: 'spl', range: null });

  for (const p of packages) {
    const isModule = p.kind === 'module';
    nodes.set(p.location, {
      id: p.location,
      type: p.kind,
      label: p.name ?? nameOf(p.location),
      version: p.version ?? null,
      // a module nobody chose is there because another one needs it
      status: isModule ? (p.location in chosen ? 'chosen' : 'missing') : 'resolved',
      range: chosen[p.location] ?? null,
    });
  }
  // chosen, but the check did not resolve it: it hangs from the line as it is
  for (const [location, range] of Object.entries(chosen)) {
    if (nodes.has(location)) continue;
    nodes.set(location, { id: location, type: 'module', label: nameOf(location), version: null, status: 'unresolved', range });
    addEdge(SPL_ID, location);
  }
  for (const p of packages) {
    for (const by of p.requiredBy ?? []) {
      const source = by === 'spl' ? SPL_ID : locationOf(by);
      if (nodes.has(source)) addEdge(source, p.location);
    }
  }
  cycle.forEach((location, i) => {
    if (!nodes.has(location)) nodes.set(location, { id: location, type: 'module', label: nameOf(location), version: null, status: 'cycle', range: chosen[location] ?? null });
    else nodes.get(location)!.status = 'cycle';
    if (i > 0) addEdge(cycle[i - 1]!, location, true);
  });
  for (const location of cycle) if (location in chosen) addEdge(SPL_ID, location);

  // an arrow another path already says is not drawn: it only adds crossings
  const out = new Map<string, GraphEdge[]>();
  for (const e of edges.values()) if (!e.cycle) out.set(e.source, [...(out.get(e.source) ?? []), e]);
  const reachesAnother = (edge: GraphEdge): boolean => {
    const seen = new Set([edge.source]);
    const stack = (out.get(edge.source) ?? []).filter((o) => o !== edge).map((o) => o.target);
    while (stack.length) {
      const id = stack.pop()!;
      if (id === edge.target) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const o of out.get(id) ?? []) stack.push(o.target);
    }
    return false;
  };
  if (!cycle.length) for (const e of edges.values()) e.redundant = reachesAnother(e);

  if (!metamodels) {
    for (const [id, node] of [...nodes]) if (node.type === 'metamodel') nodes.delete(id);
    for (const [id, edge] of [...edges]) if (!nodes.has(edge.source) || !nodes.has(edge.target)) edges.delete(id);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], cycle: cycle.length > 0 };
}

/** The same graph without the metamodels (a big composition is unreadable with them). */
export function withoutMetamodels(graph: DepGraph): DepGraph {
  const keep = new Set(graph.nodes.filter((n) => n.type !== 'metamodel').map((n) => n.id));
  return { ...graph, nodes: graph.nodes.filter((n) => keep.has(n.id)), edges: graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target)) };
}

// ---------------------------------------------------------------- drawing

const TONE: Record<NodeStatus, DialogTone> = { spl: 'brand', chosen: 'ok', missing: 'info', resolved: 'plain', unresolved: 'warn', cycle: 'err' };

const labelOf = (n: GraphNode): string => `${n.label}${n.version ? ` v${n.version}` : ''}${n.range && n.range !== '*' && n.type !== 'spl' ? ` ${n.range}` : ''}`;

export const LEGEND: DialogSpan[] = [
  { text: '■ line', tone: 'brand' },
  { text: '  ● chosen module', tone: 'ok' },
  { text: '  ◆ brought in', tone: 'info' },
  { text: '  ○ metamodel', tone: 'plain' },
  { text: '  ✗ cycle / unresolved', tone: 'err' },
];

const MARK: Record<NodeStatus, string> = { spl: '■', chosen: '●', missing: '◆', resolved: '○', unresolved: '!', cycle: '✗' };

/** The layer of each node: the longest path from the line, so an arrow only ever joins neighbouring layers. */
function layersOf(graph: DepGraph): Map<string, number> {
  const rank = new Map<string, number>([[SPL_ID, 0]]);
  const out = new Map<string, string[]>();
  for (const e of graph.edges) if (!e.cycle && !e.redundant) out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
  // a few passes are enough for the sizes there are; a cycle has no non-cycle arrows to loop on
  for (let pass = 0; pass < graph.nodes.length + 1; pass++) {
    let changed = false;
    for (const [from, tos] of out) {
      const r = rank.get(from);
      if (r === undefined) continue;
      for (const to of tos) if ((rank.get(to) ?? -1) < r + 1) (rank.set(to, r + 1), (changed = true));
    }
    if (!changed) break;
  }
  // what only a circular requirement reaches comes after the one that needs it (the arrow that closes the circle goes back)
  for (let pass = 0; pass < graph.nodes.length; pass++) {
    let changed = false;
    for (const e of graph.edges) if (e.cycle && rank.has(e.source) && !rank.has(e.target)) (rank.set(e.target, rank.get(e.source)! + 1), (changed = true));
    if (!changed) break;
  }
  for (const n of graph.nodes) if (!rank.has(n.id)) rank.set(n.id, 1);
  return rank;
}

interface Cell {
  ch: string;
  tone: DialogTone;
  sel?: boolean;
}

/** Where a node is in the drawing: the line, the column and the size, in characters. */
export interface NodeHit {
  id: string;
  line: number;
  col: number;
  width: number;
  height: number;
}

export interface Laid {
  lines: DialogSpan[][];
  hits: NodeHit[];
}

// which sides of a cell a line leaves by: up 1, down 2, left 4, right 8
const GLYPH: Record<number, string> = { 1: '│', 2: '│', 3: '│', 4: '─', 8: '─', 12: '─', 5: '┘', 9: '└', 6: '┐', 10: '┌', 7: '┤', 11: '├', 13: '┴', 14: '┬', 15: '┼' };

/** The graph as lines of coloured spans: layers of boxes joined by lines. Undefined when it is wider than `width`. */
function drawLayers(graph: DepGraph, width: number, selected?: string): Laid | undefined {
  const rank = layersOf(graph);
  const layers: GraphNode[][] = [];
  for (const n of graph.nodes) {
    const r = rank.get(n.id) ?? 0;
    (layers[r] ??= []).push(n);
  }
  // the arrows between neighbouring layers; the one that closes a circle goes back, and is said under the drawing
  const drawn = graph.edges.filter((e) => !e.redundant && rank.get(e.target) === (rank.get(e.source) ?? 0) + 1);
  const colW = layers.map((l) => Math.max(...(l ?? []).map((n) => labelOf(n).length + 6), 6));
  const gaps = layers.map((_, i) => (i === layers.length - 1 ? 0 : drawn.filter((e) => rank.get(e.source) === i && rank.get(e.target) === i + 1).length + 3));
  const total = colW.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
  if (total > width) return undefined;

  // each node is a box of 3 lines; the boxes of a layer are stacked with a blank line between
  const top = new Map<string, number>();
  const left = new Map<string, number>();
  let x = 0;
  let height = 0;
  layers.forEach((layer, i) => {
    let y = 0;
    for (const n of layer ?? []) {
      top.set(n.id, y);
      left.set(n.id, x);
      y += 4;
    }
    height = Math.max(height, y - 1);
    x += colW[i]! + gaps[i]!;
  });
  // the line sits level with the middle of what it feeds, when that is possible
  const grid: Cell[][] = Array.from({ length: height }, () => Array.from({ length: total }, () => ({ ch: ' ', tone: 'plain' as DialogTone })));
  const put = (r: number, c: number, ch: string, tone: DialogTone, sel = false): void => {
    if (grid[r]?.[c]) grid[r]![c] = { ch, tone, ...(sel ? { sel } : {}) };
  };
  const hits: NodeHit[] = [];

  for (const n of graph.nodes) {
    const i = rank.get(n.id) ?? 0;
    const w = colW[i]!;
    const y = top.get(n.id)!;
    const x0 = left.get(n.id)!;
    const tone = TONE[n.status];
    const text = ` ${MARK[n.status]} ${labelOf(n)}`.padEnd(w - 2);
    put(y, x0, '┌', tone);
    put(y + 2, x0, '└', tone);
    put(y, x0 + w - 1, '┐', tone);
    put(y + 2, x0 + w - 1, '┘', tone);
    for (let c = 1; c < w - 1; c++) (put(y, x0 + c, '─', tone), put(y + 2, x0 + c, '─', tone));
    put(y + 1, x0, '│', tone);
    put(y + 1, x0 + w - 1, '│', tone);
    // what is selected is drawn on the colour of its tone (the text, not the frame)
    [...text].forEach((ch, c) => put(y + 1, x0 + 1 + c, ch, tone, n.id === selected));
    hits.push({ id: n.id, line: y, col: x0, width: w, height: 3 });
  }

  // the lines: out of the right side of the source, along a channel of the gap of its own, into the left side of the target
  const bits = new Map<string, number>();
  const tones = new Map<string, DialogTone>();
  const mark = (r: number, c: number, side: number, tone: DialogTone): void => {
    const k = `${r},${c}`;
    bits.set(k, (bits.get(k) ?? 0) | side);
    if (!tones.has(k) || tone === 'err') tones.set(k, tone);
  };
  layers.forEach((_, i) => {
    const here = drawn.filter((e) => rank.get(e.source) === i && rank.get(e.target) === i + 1);
    const gapStart = left.get(layers[i]![0]!.id)! + colW[i]!;
    here.forEach((e, k) => {
      const ry = top.get(e.source)! + 1;
      const ty = top.get(e.target)! + 1;
      const channel = gapStart + 1 + k;
      const tone = TONE[graph.nodes.find((n) => n.id === e.target)!.status] === 'err' ? 'err' : 'dim';
      for (let c = gapStart; c < channel; c++) {
        mark(ry, c, 8, tone);
        mark(ry, c + 1, 4, tone);
      }
      for (let r = Math.min(ry, ty); r < Math.max(ry, ty); r++) {
        mark(r, channel, 2, tone);
        mark(r + 1, channel, 1, tone);
      }
      const endX = left.get(e.target)!;
      for (let c = channel; c < endX - 1; c++) {
        mark(ty, c, 8, tone);
        mark(ty, c + 1, 4, tone);
      }
    });
    // the arrow head on the last column before each target
    for (const e of here) put(top.get(e.target)! + 1, left.get(e.target)! - 1, '▸', 'dim');
  });
  for (const [k, b] of bits) {
    const [r, c] = k.split(',').map(Number) as [number, number];
    // never over a box
    if (grid[r]![c]!.ch !== ' ') continue;
    put(r, c, GLYPH[b] ?? '┼', tones.get(k) ?? 'dim');
  }

  const back = graph.edges.filter((e) => e.cycle && !drawn.includes(e)).map((e) => ({ text: `${graph.nodes.find((n) => n.id === e.source)!.label} → ${graph.nodes.find((n) => n.id === e.target)!.label} closes the circle`, tone: 'err' as DialogTone }));
  const rows = grid.map((row) => {
    const spans: DialogSpan[] = [];
    for (const cell of row) {
      const last = spans[spans.length - 1];
      if (last && last.tone === cell.tone && !!last.inverse === !!cell.sel) last.text += cell.ch;
      else spans.push({ text: cell.ch, tone: cell.tone, ...(cell.sel ? { inverse: true } : {}) });
    }
    const end = spans[spans.length - 1];
    if (end && end.tone === 'plain') end.text = end.text.trimEnd();
    return spans.filter((s) => s.text !== '');
  });
  return { lines: [...rows, ...(back.length ? [[], ...back.map((b) => [{ text: `  ✗ ${b.text}`, tone: b.tone }])] : [])], hits };
}

/** The graph as an indented tree: what the line needs, and what that needs; a package seen before is only named again. */
function drawTree(graph: DepGraph, selected?: string): Laid {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, string[]>();
  for (const e of graph.edges) if (!e.redundant || e.source === SPL_ID) out.set(e.source, [...(out.get(e.source) ?? []), e.target]);
  const seen = new Set<string>();
  const lines: DialogSpan[][] = [];
  const hits: NodeHit[] = [];
  const walk = (id: string, prefix: string, last: boolean, root: boolean): void => {
    const n = byId.get(id)!;
    const again = seen.has(id);
    seen.add(id);
    const edge = graph.edges.find((e) => e.target === id && e.cycle);
    const branch = root ? '' : `${prefix}${last ? '└─ ' : '├─ '}`;
    // a package named again is not a second place to stand on
    if (!again) hits.push({ id, line: lines.length, col: branch.length, width: labelOf(n).length + 2, height: 1 });
    lines.push([
      { text: branch, tone: 'dim' },
      { text: `${MARK[n.status]} ${labelOf(n)}`, tone: TONE[n.status], ...(!again && id === selected ? { inverse: true } : {}) },
      ...(again ? [{ text: '  ↩ above', tone: 'dim' as DialogTone }] : []),
      ...(edge ? [{ text: '  ✗ circular', tone: 'err' as DialogTone }] : []),
    ]);
    if (again) return;
    const kids = [...new Set(out.get(id) ?? [])];
    kids.forEach((k, i) => walk(k, root ? '' : `${prefix}${last ? '   ' : '│  '}`, i === kids.length - 1, false));
  };
  walk(SPL_ID, '', true, true);
  return { lines, hits };
}

export interface Drawn {
  lines: DialogSpan[][];
  legend: DialogSpan[];
  /** how it was drawn */
  style: 'layers' | 'tree';
  /** where each node is, to select one */
  hits: NodeHit[];
}

/** The graph, drawn to fit `width` columns (layers when they fit, the tree when not). `tree` forces the tree. */
export function drawGraph(graph: DepGraph, width = 100, opts: { tree?: boolean; selected?: string } = {}): Drawn {
  if (!graph.nodes.length) return { lines: [[{ text: 'Nothing to draw yet: no modules chosen.', tone: 'dim' }]], legend: LEGEND, style: 'tree', hits: [] };
  const layered = opts.tree ? undefined : drawLayers(graph, width, opts.selected);
  if (layered) return { ...layered, legend: LEGEND, style: 'layers' };
  return { ...drawTree(graph, opts.selected), legend: LEGEND, style: 'tree' };
}

export type Direction = 'up' | 'down' | 'left' | 'right';

/**
 * The node an arrow key goes to from `from`. In boxes: right and left are the next and the previous layer (the nearest in height),
 * up and down the neighbours in the same layer. In the tree: up and down are the lines, left the parent (the nearest line above that
 * is less indented), right the first child (the next line, when it is more indented).
 */
export function neighbour(hits: readonly NodeHit[], from: string, dir: Direction, style: 'layers' | 'tree'): string {
  const here = hits.find((h) => h.id === from);
  if (!here) return hits[0]?.id ?? from;
  if (style === 'tree') {
    const i = hits.indexOf(here);
    if (dir === 'up') return hits[Math.max(0, i - 1)]!.id;
    if (dir === 'down') return hits[Math.min(hits.length - 1, i + 1)]!.id;
    if (dir === 'left') {
      for (let k = i - 1; k >= 0; k--) if (hits[k]!.col < here.col) return hits[k]!.id;
      return from;
    }
    const next = hits[i + 1];
    return next && next.col > here.col ? next.id : from;
  }
  const pick = (candidates: NodeHit[], by: (h: NodeHit) => number): string => (candidates.length ? candidates.reduce((a, b) => (by(b) < by(a) ? b : a)).id : from);
  if (dir === 'right') {
    const next = hits.filter((h) => h.col > here.col);
    const col = Math.min(...next.map((h) => h.col));
    return pick(next.filter((h) => h.col === col), (h) => Math.abs(h.line - here.line));
  }
  if (dir === 'left') {
    const before = hits.filter((h) => h.col < here.col);
    const col = Math.max(...before.map((h) => h.col));
    return pick(before.filter((h) => h.col === col), (h) => Math.abs(h.line - here.line));
  }
  const same = hits.filter((h) => h.col === here.col);
  return dir === 'down' ? pick(same.filter((h) => h.line > here.line), (h) => h.line) : pick(same.filter((h) => h.line < here.line), (h) => -h.line);
}

/** The node under a character of the drawing (a click), if any. */
export const hitAt = (hits: readonly NodeHit[], line: number, col: number): string | undefined =>
  hits.find((h) => line >= h.line && line < h.line + h.height && col >= h.col && col < h.col + h.width)?.id;

export const plainText = (lines: readonly DialogSpan[][]): string => lines.map((l) => l.map((s) => s.text).join('')).join('\n');

/** `{ nodes, edges, cycle }` for `--json`. */
export const graphData = (graph: DepGraph) => ({
  nodes: graph.nodes.map(({ id, type, label, version, status, range }) => ({ id, type, label, version, status, range })),
  edges: graph.edges.filter((e) => !e.redundant).map(({ source, target, cycle }) => ({ source, target, cycle })),
  cycle: graph.cycle,
});
