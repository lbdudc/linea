import type { DialogRow, DialogSpan, DialogTone } from '../../commands/types.js';
import { ci, issues, mrs, syncs, versions, type FileDiff, type Issue, type MergeRequest, type PipelineAnswer, type PipelineJob, type Scope, type SyncRun } from '../api/server.js';
import { pageView, type DetailAction, type DetailTab, type DetailView, type ListItem, type TabBody } from '../detail.js';
import { textLines } from './text.js';

/** The tabs that ask the LINEA server: merge requests, issues, pipelines, syncs and versions of a line or a product. */

export const ago = (iso: string | null | undefined, now = Date.now()): string => {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 90) return 'now';
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

const NOT_ON_LINEA = 'LINEA does not have this yet. Push it first (push), then this tab shows its issues, merge requests and pipelines.';
const clip = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

const stateTone = (state: string): DialogTone =>
  /^(opened|running|pending|manual)$/.test(state) ? 'ok' : /^(merged|success|deployed)$/.test(state) ? 'info' : /^(failed|bad|error)$/.test(state) ? 'err' : /^(closed|canceled|skipped)$/.test(state) ? 'dim' : 'plain';

const body = (rows: DialogRow[], text: string, extra: Partial<TabBody> = {}): TabBody => ({ rows, lines: textLines(text || '(no text)'), ...extra });

// ---------------------------------------------------------------- issues

function issueView(scope: Scope, issue: Issue): DetailView {
  const actionsFor = (state: string): DetailAction[] => [
    { key: 'c', label: 'comment', input: { prompt: `Comment on #${issue.number}` }, run: async (text) => (await issues.comment(scope, issue.number, text ?? ''), `Commented on #${issue.number}.`) },
    state === 'opened'
      ? { key: 'x', label: 'close', confirm: `Close #${issue.number}?`, run: async () => (await issues.setState(scope, issue.number, 'closed'), `Closed #${issue.number}.`) }
      : { key: 'x', label: 'reopen', confirm: `Reopen #${issue.number}?`, run: async () => (await issues.setState(scope, issue.number, 'opened'), `Reopened #${issue.number}.`) },
  ];
  return pageView({
    kind: 'item',
    title: `#${issue.number}`,
    command: `issue ${issue.number}`,
    webUrl: issue.webUrl,
    body: async () => {
      const fresh = await issues.get(scope, issue.number);
      const comments = await issues.comments(scope, issue.number);
      const lines: DialogSpan[][] = [...textLines(fresh.description || '(no description)')];
      for (const c of comments) lines.push([], [{ text: `── ${c.author ?? '?'} · ${ago(c.createdAt)}`, tone: 'brand' }], ...textLines(c.body));
      return {
        rows: [
          { label: fresh.title, heading: true },
          { label: 'state', value: fresh.state, tone: stateTone(fresh.state) },
          { label: 'author', value: fresh.author ?? '—' },
          ...(fresh.labels.length ? [{ label: 'labels', items: fresh.labels }] : []),
          ...(fresh.assignees.length ? [{ label: 'assigned', value: fresh.assignees.join(', ') }] : []),
        ],
        lines,
        actions: actionsFor(fresh.state),
      };
    },
  });
}

const issuesTab = (resolve: () => Promise<Scope | undefined>): DetailTab => ({
  id: 'issues',
  label: 'Issues',
  needsServer: true,
  load: async () => {
    const scope = await resolve();
    if (!scope) return { empty: NOT_ON_LINEA };
    const page = await issues.list(scope);
    const list: ListItem[] = page.items.map((i) => ({
      id: String(i.number),
      webUrl: i.webUrl,
      spans: [
        { text: `#${i.number}`.padEnd(6), tone: 'info' },
        { text: i.state === 'opened' ? '● ' : '✓ ', tone: stateTone(i.state) },
        { text: clip(i.title, 56) },
        { text: i.labels.length ? `  ${i.labels.join(' ')}` : '', tone: 'dim' },
        { text: `  ${ago(i.updatedAt)}`, tone: 'dim' },
      ],
      open: async () => ({ kind: 'view', view: issueView(scope, i) }),
    }));
    return {
      list,
      empty: 'No issues. Press n to open one.',
      actions: [
        {
          key: 'n',
          label: 'new issue',
          input: { prompt: 'Title of the new issue' },
          run: async (title) => `Opened #${(await issues.create(scope, title ?? '')).number}.`,
        },
      ],
    };
  },
});

// ---------------------------------------------------------------- merge requests

const diffLines = (files: FileDiff[]): DialogSpan[][] => {
  const out: DialogSpan[][] = [];
  for (const f of files) {
    out.push([], [{ text: `── ${f.newPath || f.oldPath}  ${f.status}  +${f.additions} −${f.deletions}`, tone: 'brand' }]);
    for (const line of f.patch.split('\n')) out.push([{ text: line, tone: line.startsWith('+') ? 'ok' : line.startsWith('-') ? 'err' : line.startsWith('@@') ? 'info' : 'plain' }]);
    if (out.length > 1500) break;
  }
  return out.slice(0, 1500);
};

function mrView(scope: Scope, mr: MergeRequest): DetailView {
  const actions: DetailAction[] = [
    { key: 'a', label: 'approve', run: async () => ((await mrs.approve(scope, mr.number)).approved ? `Approved !${mr.number}.` : 'Not approved.') },
    {
      key: 'm',
      label: 'merge',
      confirm: `Merge !${mr.number} into ${mr.targetBranch}?`,
      run: async () => {
        const out = await mrs.merge(scope, mr.number);
        if (!out.merged) throw new Error(out.conflicts ? `!${mr.number} has conflicts: solve them on the host first.` : `!${mr.number} was not merged.`);
        return `Merged !${mr.number}.`;
      },
    },
    { key: 'c', label: 'comment', input: { prompt: `Comment on !${mr.number}` }, run: async (text) => (await mrs.comment(scope, mr.number, text ?? ''), `Commented on !${mr.number}.`) },
  ];
  const open = mr.state === 'opened';
  return {
    kind: 'item',
    title: `!${mr.number}`,
    command: `mr ${mr.number}`,
    webUrl: mr.webUrl,
    tabs: [
      {
        id: 'overview',
        label: 'Overview',
        load: async () => {
          const fresh = await mrs.get(scope, mr.number);
          const jobs = fresh.jobs ?? [];
          return body(
            [
              { label: fresh.title, heading: true },
              { label: 'state', value: fresh.state, tone: stateTone(fresh.state) },
              { label: 'branches', value: `${fresh.sourceBranch} → ${fresh.targetBranch}` },
              { label: 'author', value: fresh.author ?? '—' },
              ...(fresh.hasConflicts ? [{ label: 'conflicts', value: 'yes: solve them on the host', tone: 'err' as const }] : []),
              ...(fresh.approvals ? [{ label: 'approvals', value: `${fresh.approvals.given.length}${fresh.approvals.required ? ` of ${fresh.approvals.required}` : ''}`, tone: 'info' as const }] : []),
              ...(fresh.pipeline ? [{ label: 'pipeline', value: `${fresh.pipeline.status}${jobs.length ? ` · ${jobs.map((j) => `${j.name} ${j.status}`).join(', ')}` : ''}`, tone: stateTone(fresh.pipeline.status) }] : []),
              ...(fresh.origin && fresh.origin !== 'manual' ? [{ label: 'made by', value: `LINEA (${fresh.origin})`, tone: 'dim' as const }] : []),
            ],
            fresh.description,
            { actions: open ? actions : [] },
          );
        },
      },
      { id: 'diff', label: 'Changes', load: async () => ({ lines: diffLines(await mrs.diff(scope, mr.number)), empty: 'No changes.', actions: open ? actions : [] }) },
      {
        id: 'threads',
        label: 'Discussion',
        load: async () => {
          const threads = await mrs.threads(scope, mr.number);
          const lines: DialogSpan[][] = [];
          for (const t of threads) {
            lines.push([], [{ text: `── ${t.position ? `${t.position.path}:${t.position.line}` : 'general'}${t.resolved ? '  ✓ resolved' : ''}`, tone: t.resolved ? 'dim' : 'brand' }]);
            for (const c of t.comments) lines.push([{ text: `${c.author ?? '?'} · ${ago(c.createdAt)}`, tone: 'info' }], ...textLines(c.body));
          }
          return { lines, empty: 'No discussion yet. Press c to comment.', actions: open ? actions : [] };
        },
      },
    ],
  };
}

const mrsTab = (resolve: () => Promise<Scope | undefined>): DetailTab => ({
  id: 'mrs',
  label: 'Merge requests',
  needsServer: true,
  load: async () => {
    const scope = await resolve();
    if (!scope) return { empty: NOT_ON_LINEA };
    const page = await mrs.list(scope);
    const list: ListItem[] = page.items.map((m) => ({
      id: String(m.number),
      webUrl: m.webUrl,
      spans: [
        { text: `!${m.number}`.padEnd(6), tone: 'info' },
        { text: `${m.state}`.padEnd(8), tone: stateTone(m.state) },
        { text: clip(m.title, 44) },
        { text: `  ${m.sourceBranch}→${m.targetBranch}`, tone: 'dim' },
        ...(m.hasConflicts ? [{ text: '  conflicts', tone: 'err' as const }] : []),
        { text: `  ${ago(m.createdAt)}`, tone: 'dim' },
      ],
      open: async () => ({ kind: 'view', view: mrView(scope, m) }),
    }));
    return { list, empty: 'No merge requests.' };
  },
});

// ---------------------------------------------------------------- pipelines, syncs, versions

function tracePage(scope: Scope, job: PipelineJob): DetailView {
  return pageView({
    kind: 'item',
    title: job.name,
    command: `job ${job.id}`,
    webUrl: job.webUrl,
    body: async () => ({
      rows: [
        { label: 'job', value: job.name },
        { label: 'status', value: job.status, tone: stateTone(job.status) },
      ],
      lines: textLines((await ci.trace(scope, job.id)).trace.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').split('\n').slice(-300).join('\n')),
      empty: 'No output.',
    }),
  });
}

const pipelineTab = (resolve: () => Promise<Scope | undefined>): DetailTab => ({
  id: 'ci',
  label: 'CI/CD',
  needsServer: true,
  load: async () => {
    const scope = await resolve();
    if (!scope) return { empty: NOT_ON_LINEA };
    const answer: PipelineAnswer = await ci.pipeline(scope);
    if (!answer.pipeline) return { empty: 'No pipeline yet (the git host has none for this, or it has not run).' };
    const p = answer.pipeline;
    const list: ListItem[] = answer.jobs.map((j) => ({
      id: String(j.id),
      webUrl: j.webUrl,
      spans: [{ text: `${j.stage}`.padEnd(12), tone: 'dim' }, { text: `${j.status}`.padEnd(10), tone: stateTone(j.status) }, { text: j.name }, { text: j.duration ? `  ${Math.round(j.duration)}s` : '', tone: 'dim' }],
      open: async () => ({ kind: 'view', view: tracePage(scope, j) }),
    }));
    return {
      rows: [
        { label: 'pipeline', value: p.status, tone: stateTone(p.status) },
        { label: 'ref', value: p.ref },
        { label: 'started', value: ago(p.createdAt) },
      ],
      list,
      empty: 'No jobs.',
      actions: [
        { key: 'p', label: 'retry', confirm: 'Retry the pipeline?', run: async () => (await ci.retry(scope), 'Pipeline restarted.') },
        ...(p.id !== undefined && /running|pending/.test(p.status) ? [{ key: 'x', label: 'cancel', confirm: 'Cancel the pipeline?', run: async () => (await ci.cancel(scope, p.id!), 'Pipeline canceled.') }] : []),
      ],
    };
  },
});

const syncSpans = (r: SyncRun, withProduct: boolean): DialogSpan[] => [
  { text: ago(r.startedAt).padEnd(9), tone: 'dim' },
  { text: r.status.padEnd(10), tone: stateTone(r.status === 'merged' || r.status === 'unchanged' ? 'success' : r.status) },
  ...(withProduct ? [{ text: (r.product ?? '').padEnd(18) }] : []),
  { text: `${r.trigger}/${r.behavior}`.padEnd(14), tone: 'dim' },
  { text: r.version ? `v${r.version}  ` : '' },
  { text: `${r.files} file(s)`, tone: 'dim' },
  ...(r.mr ? [{ text: `  !${r.mr.number}`, tone: 'info' as const }] : []),
  ...(r.reason ? [{ text: `  ${clip(r.reason, 40)}`, tone: 'warn' as const }] : []),
];

const syncsTab = (resolve: () => Promise<Scope | undefined>, kind: 'line' | 'product'): DetailTab => ({
  id: 'syncs',
  label: 'Syncs',
  needsServer: true,
  load: async () => {
    const scope = await resolve();
    if (!scope) return { empty: NOT_ON_LINEA };
    const runs = await syncs.list(scope);
    return {
      list: runs.map((r) => ({
        id: r._id,
        spans: syncSpans(r, kind === 'line'),
        open: async () => ({
          kind: 'view',
          view: pageView({
            kind: 'item',
            title: `sync ${ago(r.startedAt)}`,
            command: `sync ${r._id}`,
            body: async () => ({
              rows: [
                { label: 'status', value: r.status, tone: stateTone(r.status) },
                { label: 'how', value: `${r.trigger} · ${r.behavior}` },
                ...(r.version ? [{ label: 'version', value: `v${r.version}` }] : []),
                { label: 'files', value: String(r.files) },
                ...(r.featuresAdded?.length ? [{ label: 'features added', items: r.featuresAdded }] : []),
                ...(r.featuresRemoved?.length ? [{ label: 'features removed', items: r.featuresRemoved }] : []),
                ...(r.mr ? [{ label: 'merge request', value: `!${r.mr.number} ${r.mr.url}` }] : []),
                ...(r.reason ? [{ label: 'reason', value: r.reason, tone: 'warn' as const }] : []),
              ],
            }),
          }),
        }),
      })),
      empty: 'No syncs yet.',
      ...(kind === 'product'
        ? { actions: [{ key: 's', label: 'sync now', confirm: 'Sync the product with its line now?', run: async () => `Sync ${(await syncs.now(scope)).status}.` }] }
        : {}),
    };
  },
});

const versionsTab = (resolve: () => Promise<Scope | undefined>): DetailTab => ({
  id: 'versions',
  label: 'History',
  needsServer: true,
  load: async () => {
    const scope = await resolve();
    if (!scope) return { empty: NOT_ON_LINEA };
    const v = await versions.list(scope);
    return {
      list: v.versions.map((x) => ({
        id: x.version,
        spans: [{ text: `v${x.version}`.padEnd(10), tone: x.current ? 'ok' : 'plain' }, { text: x.current ? 'current  ' : '         ', tone: 'ok' }, { text: ago(x.savedAt ?? x.deployedAt), tone: 'dim' }, { text: x.modules ? `  ${x.modules} modules` : '', tone: 'dim' }],
      })),
      empty: 'No versions yet.',
    };
  },
});

/** The server's tabs of a line, in the order of the web interface. `resolve` finds its id on LINEA (once). */
export function lineServerTabs(resolve: () => Promise<Scope | undefined>): DetailTab[] {
  return [mrsTab(resolve), issuesTab(resolve), versionsTab(resolve), syncsTab(resolve, 'line')];
}

/** The server's tabs of a product. */
export function productServerTabs(resolve: () => Promise<Scope | undefined>): DetailTab[] {
  return [mrsTab(resolve), issuesTab(resolve), versionsTab(resolve), pipelineTab(resolve), syncsTab(resolve, 'product')];
}

/** Asks once: a tab that is looked at later does not ask again. */
export const once = <T>(fn: () => Promise<T>): (() => Promise<T>) => {
  let pending: Promise<T> | undefined;
  return () => (pending ??= fn().catch((e) => {
    pending = undefined;
    throw e;
  }));
};
