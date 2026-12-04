import { splalm } from '../client.js';
import { readOrigin } from '../gitops.js';
import type { SplalmLine, SplalmLineSummary } from '../types.js';

/**
 * What the LINEA server says of a line or a product: its issues, merge requests, pipelines, syncs and versions. Thin calls over the
 * REST routes the web interface uses; `:id` is the Mongo id the server gives the line or product (`origin.lineId` / `productId`).
 */

export interface Scope {
  kind: 'line' | 'product';
  id: string;
  /** `/api/lines/:id` or `/api/products/:id` */
  base: string;
}

const scopeOf = (kind: 'line' | 'product', id: string): Scope => ({ kind, id, base: `/api/${kind === 'line' ? 'lines' : 'products'}/${id}` });

/** The line on LINEA: the id its folder was cloned or pushed with, or else the one of that name in your list. */
export async function lineScope(dir: string, name: string): Promise<Scope | undefined> {
  const origin = readOrigin(dir);
  if (origin?.lineId) return scopeOf('line', origin.lineId);
  const found = ((await splalm.get('/api/lines/enrolled')) as SplalmLineSummary[]).find((l) => l.name === name);
  return found ? scopeOf('line', found._id) : undefined;
}

/** The product on LINEA, by the id of its folder or by name among the products of its line. */
export async function productScope(dir: string, name: string, lineDir: string, lineName: string): Promise<Scope | undefined> {
  const origin = readOrigin(dir);
  if (origin?.productId) return scopeOf('product', origin.productId);
  const line = await lineScope(lineDir, lineName);
  if (!line) return undefined;
  const found = ((await splalm.get(line.base)) as SplalmLine).products.find((p) => p.name === name);
  return found ? scopeOf('product', found._id) : undefined;
}

export interface Page<T> {
  items: T[];
  page: number;
  perPage: number;
  hasMore: boolean;
}
export interface Issue {
  number: number;
  title: string;
  description: string;
  state: 'opened' | 'closed';
  author?: string;
  assignees: string[];
  labels: string[];
  createdAt: string;
  updatedAt: string;
  webUrl: string;
  commentCount: number;
}
export interface Comment {
  id: number | string;
  author?: string;
  body: string;
  createdAt: string;
}
export interface MergeRequest {
  number: number;
  title: string;
  description: string;
  state: 'opened' | 'merged' | 'closed';
  author?: string;
  sourceBranch: string;
  targetBranch: string;
  labels: string[];
  reviewers: string[];
  createdAt: string;
  mergedAt: string | null;
  webUrl: string;
  hasConflicts: boolean;
  commentCount: number;
  approvals?: { required: number | null; given: string[] };
  origin?: 'manual' | 'sync' | 'generation';
  pipeline?: Pipeline | null;
  jobs?: PipelineJob[];
}
export interface FileDiff {
  oldPath: string;
  newPath: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
}
export interface Thread {
  id: string | number;
  resolvable: boolean;
  resolved: boolean;
  position?: { path: string; line: number; side: string };
  comments: Comment[];
}
export interface Pipeline {
  id?: number | string;
  sha?: string;
  status: string;
  ref: string;
  createdAt: string;
  webUrl: string;
}
export interface PipelineJob {
  id: number | string;
  name: string;
  stage: string;
  status: string;
  duration: number | null;
  webUrl: string;
}
export interface PipelineAnswer {
  pipeline: Pipeline | null;
  jobs: PipelineJob[];
  failed: { id: number | string; name: string; trace: string } | null;
}
export interface SyncRun {
  _id: string;
  product?: string;
  trigger: string;
  behavior: string;
  status: string;
  version?: string;
  files: number;
  featuresAdded?: string[];
  featuresRemoved?: string[];
  mr?: { number: number; url: string };
  reason?: string;
  startedAt: string;
}
export interface VersionsAnswer {
  current: string | null;
  versions: { version: string; savedAt?: string | null; deployedAt?: string | null; current: boolean; modules?: number | null }[];
}

const q = (params: Record<string, string | number | undefined>): string => {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};

export const issues = {
  list: (s: Scope, state: 'opened' | 'closed' | 'all' = 'all') => splalm.get(`${s.base}/issues${q({ state, perPage: 50 })}`) as Promise<Page<Issue>>,
  get: (s: Scope, n: number) => splalm.get(`${s.base}/issues/${n}`) as Promise<Issue>,
  comments: (s: Scope, n: number) => splalm.get(`${s.base}/issues/${n}/comments`) as Promise<Comment[]>,
  comment: (s: Scope, n: number, body: string) => splalm.post(`${s.base}/issues/${n}/comments`, { body }) as Promise<Comment>,
  setState: (s: Scope, n: number, state: 'opened' | 'closed') => splalm.patch(`${s.base}/issues/${n}`, { state }) as Promise<Issue>,
  create: (s: Scope, title: string, description?: string) => splalm.post(`${s.base}/issues`, { title, ...(description ? { description } : {}) }) as Promise<Issue>,
};

export const mrs = {
  list: (s: Scope, state: 'opened' | 'merged' | 'closed' | 'all' = 'all') => splalm.get(`${s.base}/mrs${q({ state, perPage: 50 })}`) as Promise<Page<MergeRequest>>,
  get: (s: Scope, n: number) => splalm.get(`${s.base}/mrs/${n}`) as Promise<MergeRequest>,
  diff: (s: Scope, n: number) => splalm.get(`${s.base}/mrs/${n}/diff`) as Promise<FileDiff[]>,
  threads: (s: Scope, n: number) => splalm.get(`${s.base}/mrs/${n}/threads`) as Promise<Thread[]>,
  comment: (s: Scope, n: number, body: string) => splalm.post(`${s.base}/mrs/${n}/threads`, { body }) as Promise<Thread>,
  approve: (s: Scope, n: number) => splalm.post(`${s.base}/mrs/${n}/approve`) as Promise<{ approved: boolean }>,
  merge: (s: Scope, n: number) => splalm.post(`${s.base}/mrs/${n}/merge`, {}) as Promise<{ merged: boolean; conflicts?: boolean }>,
};

export const ci = {
  pipeline: (s: Scope) => splalm.get(`${s.base}/pipeline`) as Promise<PipelineAnswer>,
  pipelineById: (s: Scope, id: number | string) => splalm.get(`${s.base}/pipelines/${id}`) as Promise<PipelineAnswer>,
  trace: (s: Scope, job: number | string) => splalm.get(`${s.base}/jobs/${job}/trace?lines=300`) as Promise<{ trace: string }>,
  retry: (s: Scope) => splalm.post(`${s.base}/pipeline/retry`) as Promise<PipelineAnswer>,
  cancel: (s: Scope, id: number | string) => splalm.post(`${s.base}/pipelines/${id}/cancel`) as Promise<{ canceled: boolean }>,
};

export const syncs = {
  list: (s: Scope) => splalm.get(`${s.base}/syncs${q({ limit: 50 })}`) as Promise<SyncRun[]>,
  now: (s: Scope) => splalm.post(`${s.base}/sync`, {}) as Promise<SyncRun>,
};

export const versions = {
  list: (s: Scope) => splalm.get(`${s.base}/versions`) as Promise<VersionsAnswer>,
};
