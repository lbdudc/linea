/**
 * Renders the window in a handful of states and writes each frame as an HTML page (colours kept), to look at what the dialogs look
 * like: `LINEA_METAMODELS_DIR=… bun scripts/screenshots.tsx <outDir>`, then open the files in a browser.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testRender } from '@opentui/solid';
import { App } from '../src/app.js';

const out = path.resolve(process.argv[2] ?? 'shots');
fs.mkdirSync(out, { recursive: true });
const WIDTH = Number(process.env['SHOT_WIDTH'] ?? 150);
const HEIGHT = Number(process.env['SHOT_HEIGHT'] ?? 46);

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'linea-shot-home-'));
const workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linea-shot-work-')));
process.env['LINEA_HOME'] = home;
const metamodels = path.join(process.env['LINEA_METAMODELS_DIR'] ?? '', 'metamodels');
for (const name of ['common', 'featuremodel']) {
  if (!fs.existsSync(path.join(metamodels, name))) continue;
  fs.mkdirSync(path.join(workdir, 'metamodels'), { recursive: true });
  fs.cpSync(path.join(metamodels, name), path.join(workdir, 'metamodels', name), { recursive: true });
}
const manifest = (name: string, requires: string[], description: string) => {
  const dir = path.join(workdir, 'modules', name);
  fs.mkdirSync(path.join(dir, '.linea'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.linea', 'module.json'), JSON.stringify({ name, version: '1.2.0', description, requires: { modules: Object.fromEntries(requires.map((r) => [`file:modules/${r}`, '*'])), metamodels: {} }, offers: {} }, null, 2));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'export const name = "' + name + '";\n');
  fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n\n${description}\n`);
};
manifest('users', [], 'Accounts, roles and sign-in');
manifest('billing', ['users'], 'Invoices and payments');
manifest('reports', ['users', 'billing'], 'Monthly reports and exports');
const state = (extra: object) => fs.writeFileSync(path.join(home, '.linea', 'credentials.json'), JSON.stringify({ workdir, ...extra }));
fs.mkdirSync(path.join(home, '.linea'), { recursive: true });
state({ mode: 'offline' });

const hex = (c: { toInts(): [number, number, number, number] }) => {
  const [r, g, b] = c.toInts();
  return `rgb(${r},${g},${b})`;
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function save(name: string, t: Awaited<ReturnType<typeof testRender>>) {
  const frame = t.captureSpans();
  const rows = frame.lines.map((l) => '<div style="height:18px;line-height:18px;white-space:pre">' + l.spans.map((s) => `<span style="display:inline-block;height:18px;vertical-align:top;color:${hex(s.fg)};background:${hex(s.bg)};${s.attributes & 1 ? 'font-weight:700;' : ''}${s.attributes & 8 ? 'text-decoration:underline;' : ''}${s.attributes & 2 ? 'opacity:.6;' : ''}">${esc(s.text)}</span>`).join('') + '</div>').join('');
  const bg = frame.lines[frame.lines.length - 1]?.spans[0]?.bg;
  fs.writeFileSync(path.join(out, `${name}.html`), `<!doctype html><meta charset=utf-8><title>${name}</title><body style="margin:0;background:${bg ? hex(bg) : '#111'}"><pre style="margin:12px;font:14px/18px Menlo,'SF Mono',Consolas,monospace;letter-spacing:0">${rows}</pre>`);
  console.log('wrote', name);
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const mr = (number: number, title: string, state: string, src: string, mins: number, extra: object = {}) => ({ number, title, description: `${title}.\n\nBrought by the sync of the SPL: users 1.2.0 and billing 1.2.0.`, state, author: 'linea-bot', sourceBranch: src, targetBranch: 'main', labels: [], reviewers: [], createdAt: ago(mins), mergedAt: null, webUrl: `https://git.example/mr/${number}`, hasConflicts: false, commentCount: 2, approvals: { required: 1, given: [] }, origin: 'sync', ...extra });
const issue = (number: number, title: string, state: string, labels: string[], mins: number) => ({ number, title, description: `${title}.\n\nSteps:\n1. Open the page\n2. Press save\n3. Nothing happens`, state, author: 'ana', assignees: [], labels, createdAt: ago(mins + 500), updatedAt: ago(mins), webUrl: `https://git.example/i/${number}`, commentCount: 1 });
const MRS = [mr(12, 'Sync with gis 1.3.0', 'opened', 'linea/sync-1.3.0', 35), mr(11, 'Generate shop 0.4.0', 'merged', 'linea/gen-0.4.0', 2000), mr(9, 'Sync with gis 1.2.0', 'closed', 'linea/sync-1.2.0', 9000, { hasConflicts: true })];
const ISSUES = [issue(21, 'Login fails with a long email', 'opened', ['bug', 'users'], 90), issue(20, 'Export reports as CSV', 'opened', ['feature'], 1400), issue(17, 'Invoice total rounds wrong', 'closed', ['bug', 'billing'], 7000)];
const real = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input));
  const call = `${init?.method ?? 'GET'} ${url.pathname}`;
  if (call === 'GET /api/lines/enrolled') return json([{ _id: 'L1', name: 'gis', version: '1.0.0' }]);
  if (call === 'GET /api/lines/L1/mrs') return json({ items: MRS, page: 1, perPage: 50, hasMore: false });
  if (/GET \/api\/lines\/L1\/mrs\/\d+$/.test(call)) return json(MRS[0]);
  if (/\/mrs\/\d+\/diff$/.test(call)) return json([{ oldPath: 'spl.json', newPath: 'spl.json', status: 'modified', additions: 2, deletions: 1, patch: '@@ -3,3 +3,4 @@\n   "modules": {\n-    "users": "^1.1.0"\n+    "users": "^1.2.0",\n+    "billing": "^1.2.0"\n   }' }]);
  if (/\/mrs\/\d+\/threads$/.test(call)) return json([{ id: 1, resolvable: true, resolved: false, comments: [{ id: 1, author: 'ana', body: 'Looks right, merging after the check', createdAt: ago(20) }] }]);
  if (call === 'GET /api/lines/L1/issues') return json({ items: ISSUES, page: 1, perPage: 50, hasMore: false });
  if (/GET \/api\/lines\/L1\/issues\/\d+$/.test(call)) return json(ISSUES[0]);
  if (/issues\/\d+\/comments$/.test(call)) return json([{ id: 1, author: 'luis', body: 'Reproduced on Safari too.', createdAt: ago(60) }]);
  if (call === 'GET /api/lines/L1/versions') return json({ current: '1.3.0', versions: [{ version: '1.3.0', savedAt: ago(35), current: true, modules: 3 }, { version: '1.2.0', savedAt: ago(4000), current: false, modules: 2 }, { version: '1.1.0', savedAt: ago(20000), current: false, modules: 2 }] });
  if (call === 'GET /api/lines/L1/syncs') return json([{ _id: 's1', product: 'shop', trigger: 'cron', behavior: 'mr', status: 'mr', version: '0.4.1', files: 6, mr: { number: 12, url: 'x' }, startedAt: ago(35) }, { _id: 's2', product: 'blog', trigger: 'manual', behavior: 'check', status: 'unchanged', files: 0, startedAt: ago(300) }, { _id: 's3', product: 'shop', trigger: 'cron', behavior: 'mr', status: 'failed', files: 0, reason: 'conflict in src/main.js', startedAt: ago(1500) }]);
  return json({ error: 'error_messages.not_found' }, 404);
}) as typeof fetch;

const sleep = (ms: number) => Bun.sleep(ms);
process.on('unhandledRejection', (e) => {
  console.error(e);
  process.exit(1);
});
// the SPL and a product, offline
let t = await testRender(() => <App version="0.2.0" />, { width: WIDTH, height: HEIGHT });
await t.renderOnce();
await t.mockInput.typeText('spl new gis --modules users,billing,reports');
t.mockInput.pressEnter();
await t.waitForFrame((f) => f.includes('✓ check'));
await t.mockInput.typeText('product new shop');
t.mockInput.pressEnter();
await t.waitForFrame((f) => f.includes('Created shop'));
t.renderer.destroy();
const splDir = path.join(workdir, 'gis');
process.chdir(splDir);
state({ mode: 'server', token: 'jwt', user: { userId: '1', username: 'ana' } });

t = await testRender(() => <App version="0.2.0" />, { width: WIDTH, height: HEIGHT });
await t.renderOnce();
const run = async (cmd: string, until: (f: string) => boolean) => {
  await t.mockInput.typeText(cmd);
  t.mockInput.pressEnter();
  await t.waitForFrame(until);
};
const esc1 = async () => {
  t.mockInput.pressEscape();
  await sleep(200);
  await t.renderOnce();
};
await run('spl graph', (f) => f.includes('←↑↓→  move'));
save('01-graph', t);
t.mockInput.pressEnter();
await t.waitForFrame((f) => f.includes('module users'));
save('02-module-summary', t);
t.mockInput.pressTab();
await t.waitForFrame((f) => f.includes('Requires'));
t.mockInput.pressTab();
await t.waitForFrame((f) => f.includes('README.md'));
save('03-module-files', t);
await esc1();
await esc1();
await run('spl show', (f) => f.includes('linea spl show gis'));
save('04-spl-overview', t);
t.mockInput.pressKey('2');
await sleep(300);
await t.renderOnce();
save('05-spl-products', t);
t.mockInput.pressKey('5');
await t.waitForFrame((f) => f.includes('!12'));
save('06-spl-mrs', t);
t.mockInput.pressEnter();
await t.waitForFrame((f) => f.includes('brings') || f.includes('Brought'));
save('07-mr-overview', t);
t.mockInput.pressTab();
await t.waitForFrame((f) => f.includes('billing'));
save('08-mr-changes', t);
await esc1();
t.mockInput.pressKey('6');
await t.waitForFrame((f) => f.includes('#21'));
save('09-issues', t);
t.mockInput.pressEnter();
await t.waitForFrame((f) => f.includes('Steps'));
t.mockInput.pressKey('c');
await t.mockInput.typeText('Fixed in the next sync');
await t.renderOnce();
save('10-issue-comment', t);
t.renderer.destroy();
globalThis.fetch = real;
process.exit(0);
