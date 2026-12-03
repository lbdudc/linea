import express from 'express';
import { requireAdmin } from '../common/auth.js';
import { asyncHandler } from '../common/asyncHandler.js';
import { pluginHost } from '../../plugins/index.js';
import { exportGitHosts } from '../../model/git/index.js';
import { exportInstance } from '../../config/instanceSettings.js';
import { exportAdmins } from '../../config/adminConfig.js';
import { audited } from '../../model/audit.js';

const pluginRouter = express.Router();

// the catalog with settings schemas and health is the admin's view; everyone else gets `/enabled`
pluginRouter.get('/', requireAdmin, asyncHandler(async (req, res) => res.json(await pluginHost.list())));
// public: the interface needs it before anyone has signed in (the words of the login page can be a plugin's)
pluginRouter.get('/enabled', (req, res) => res.json(pluginHost.enabled()));

const change = (name, action) => [requireAdmin, audited(`plugin.${name}`, { target: (req) => req.params.id }), asyncHandler(async (req, res) => {
  await action(req.params.id);
  // the pages that are open show the plugin's menus and routes: they have to know it changed
  req.app.get('io')?.emit('plugins:changed', { id: req.params.id });
  res.json((await pluginHost.list()).find((plugin) => plugin.id === req.params.id));
})];
pluginRouter.post('/:id/install', ...change('install', (id) => pluginHost.install(id)));
pluginRouter.post('/:id/enable', ...change('enable', (id) => pluginHost.setEnabled(id, true)));
pluginRouter.post('/:id/disable', ...change('disable', (id) => pluginHost.setEnabled(id, false)));
pluginRouter.get('/:id/service/logs', requireAdmin, asyncHandler(async (req, res) => res.json(await pluginHost.serviceLogs(req.params.id, { tail: req.query.tail, service: req.query.service, logs: req.query.logs !== '0' }))));
// a build takes minutes: these answer at once, and `serviceState.operation` of the plugin says how it goes
for (const kind of ['start', 'stop', 'restart', 'rebuild', 'down']) {
  pluginRouter.post(`/:id/service/${kind}`, ...change(`service.${kind}`, (id) => pluginHost.serviceAction(id, kind)));
}
for (const kind of ['start', 'stop', 'restart']) {
  pluginRouter.post(`/:id/service/containers/:service/${kind}`, requireAdmin, audited(`plugin.service.${kind}`, { target: (req) => `${req.params.id}/${req.params.service}` }), asyncHandler(async (req, res) => {
    await pluginHost.serviceAction(req.params.id, kind, req.params.service);
    res.json((await pluginHost.list()).find((plugin) => plugin.id === req.params.id));
  }));
}
// the logs as they come (server-sent events: `data: <JSON text>`)
pluginRouter.get('/:id/service/logs/stream', requireAdmin, asyncHandler(async (req, res) => {
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  res.flushHeaders();
  let stop = () => {};
  let closed = false;
  req.on('close', () => { closed = true; stop(); });
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000); // the proxy keeps a quiet connection open
  try {
    stop = await pluginHost.followServiceLogs(req.params.id, {
      tail: req.query.tail,
      service: req.query.service || null,
      onData: (text) => res.write(`data: ${JSON.stringify(text)}\n\n`),
      onEnd: (error) => { clearInterval(heartbeat); if (error) res.write(`event: failure\ndata: ${JSON.stringify(error.message)}\n\n`); res.end(); },
    });
    if (closed) stop();
  } catch (error) {
    clearInterval(heartbeat);
    res.write(`event: failure\ndata: ${JSON.stringify(error.message)}\n\n`);
    res.end();
  }
}));
pluginRouter.delete('/:id', ...change('uninstall', (id) => pluginHost.uninstall(id)));

// what an admin chose, as a linea.config.yml to keep (so the deployment survives a wiped database)
pluginRouter.get('/config.yml', requireAdmin, asyncHandler(async (req, res) => {
  res.type('text/yaml').send(await pluginHost.exportConfig({ gitHosts: exportGitHosts(), instance: exportInstance(), admins: await exportAdmins() }));
}));

// the settings of a plugin (admin only; `settings` is a reserved path, so a plugin cannot serve its own)
pluginRouter.get('/:id/settings', requireAdmin, asyncHandler(async (req, res) => res.json(await pluginHost.getSettings(req.params.id))));
pluginRouter.put('/:id/settings', requireAdmin, audited('plugin.settings', { target: (req) => req.params.id, detail: (req) => ({ keys: Object.keys(req.body ?? {}) }) }), asyncHandler(async (req, res) => res.json(await pluginHost.saveSettings(req.params.id, req.body))));

// is the service of a plugin reachable? (`health` is a reserved path, like `settings`)
pluginRouter.get('/:id/health', requireAdmin, asyncHandler(async (req, res) => res.json(await pluginHost.health(req.params.id))));

// what a plugin serves itself: /api/plugins/<id>/...
pluginRouter.use('/:id', pluginHost.dispatch);

export default pluginRouter;
