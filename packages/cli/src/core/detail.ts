import type { DialogRow, DialogSpan } from '../commands/types.js';
import type { DepGraph, GraphNode } from './depgraph.js';

/**
 * What a detail dialog shows, as data: a thing (an SPL, a product, a module, a metamodel, or an item of one: a merge request, an
 * issue, a pipeline) with tabs, each tab loaded the first time it is looked at. The dialog (`ui/DetailDialog.tsx`) only draws
 * and moves through it; everything it shows is made here and in `core/details/*`, where it can be tested without a window.
 */

export type DetailKind = 'spl' | 'product' | 'module' | 'metamodel' | 'graph' | 'item';

/** Something the person can do from a tab (a key): after `confirm` is answered with y, and with the text typed when it has `input`. */
export interface DetailAction {
  key: string;
  label: string;
  /** a question to answer y/N before it runs */
  confirm?: string;
  /** a line of text to type first (a comment) */
  input?: { prompt: string };
  /** does it; what it returns is said in the footer */
  run: (text?: string) => Promise<string>;
}

/** Where Enter on a line of a list (or on a node of a graph) goes. */
export type Opened =
  | { kind: 'view'; view: DetailView }
  | { kind: 'file'; dir: string; rel: string }
  | { kind: 'message'; text: string; tone?: 'ok' | 'warn' | 'err' | 'dim' };

export interface ListItem {
  id: string;
  spans: DialogSpan[];
  /** Enter */
  open?: () => Promise<Opened>;
  /** `o`: its page in a browser */
  webUrl?: string;
  /** keys that apply to this line (approve a merge request) */
  actions?: DetailAction[];
}

export interface GraphBody {
  graph: DepGraph;
  /** drawn as a tree, not boxes */
  tree?: boolean;
  /** Enter on a node: its full page */
  open?: (node: GraphNode) => Promise<Opened>;
  /** what to say of a node under the drawing, as rows (asked when it is selected) */
  describe?: (node: GraphNode) => Promise<DialogRow[]>;
  /** lines said under the drawing */
  extra?: string[];
}

export interface TabBody {
  rows?: DialogRow[];
  /** text to read and scroll */
  lines?: DialogSpan[][];
  list?: ListItem[];
  graph?: GraphBody;
  /** keys that apply to the tab as a whole (a new issue) */
  actions?: DetailAction[];
  /** what to say when there is nothing */
  empty?: string;
}

export interface DetailTab {
  id: string;
  label: string;
  /** shown next to the label (how many merge requests) once the tab is loaded */
  count?: number;
  /** it asks the LINEA server: with none (offline) the tab is dimmed and says so */
  needsServer?: boolean;
  load: () => Promise<TabBody>;
}

export interface DetailView {
  kind: DetailKind;
  /** the name in the title bar */
  title: string;
  /** the command that gives the same, shown after the prompt */
  command: string;
  /** its page in a browser */
  webUrl?: string;
  tabs: DetailTab[];
  /** the tab to start on */
  tab?: string;
}

/** The view of one thing that has nothing to choose from: a single page (an issue, a job's log). */
export const pageView = (view: Omit<DetailView, 'tabs'> & { body: () => Promise<TabBody> }): DetailView => {
  const { body, ...rest } = view;
  return { ...rest, tabs: [{ id: 'page', label: view.title, load: body }] };
};

/** A tab that shows what is known without asking anything. */
export const staticTab = (id: string, label: string, body: TabBody, count?: number): DetailTab => ({ id, label, ...(count !== undefined ? { count } : {}), load: async () => body });

/** The tab to start on: the one asked for, or the first. */
export const startTab = (view: DetailView): number => Math.max(0, view.tabs.findIndex((t) => t.id === view.tab));

export const NEEDS_SERVER = 'This tab asks the LINEA server. Sign in and switch with: mode server';
