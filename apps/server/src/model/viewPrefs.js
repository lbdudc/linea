// What a person chooses about how the views of the models are offered to them: which tabs, in what order, under what name, which one opens first.
// It is kept as the person sent it, once cleaned: nothing else gets in (the shape is small and fixed), and it is capped.
//
//   { views:  { <grammar>: { order?: [viewId], hidden?: [viewId], default?: viewId, labels?: { <viewId>: name } } },
//     studio: { tabs?: [tab], default?: tab, labels?: { <tab>: name } } }

const GRAMMAR = /^[A-Za-z][\w-]{0,63}$/;
const VIEW_ID = /^[A-Za-z][\w:.-]{0,63}$/;
const STUDIO_TABS = ['grammar', 'constraints', 'scope', 'spec', 'import', 'visualizations', 'tests', 'composed', 'ast', 'preview', 'dependencies'];
const MAX_GRAMMARS = 50;
const MAX_IDS = 40;
const MAX_LABEL = 60;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const ids = (value, ok) => {
  if (value === undefined) return { value: undefined };
  if (!Array.isArray(value) || value.length > MAX_IDS || value.some((id) => typeof id !== 'string' || !ok(id))) return { error: true };
  return { value: [...new Set(value)] };
};

const labels = (value, ok) => {
  if (value === undefined) return { value: undefined };
  if (!isObject(value) || Object.keys(value).length > MAX_IDS) return { error: true };
  const out = {};
  for (const [id, label] of Object.entries(value)) {
    if (!ok(id) || typeof label !== 'string' || label.trim() === '' || label.length > MAX_LABEL) return { error: true };
    out[id] = label.trim();
  }
  return { value: out };
};

const choice = (value, ok) => {
  if (value === undefined) return { value: undefined };
  return typeof value === 'string' && ok(value) ? { value } : { error: true };
};

/** `{ ok: true, value }` with the preferences cleaned, or `{ ok: false, error }` saying which part is wrong. */
export const sanitizeViewPrefs = (input) => {
  if (!isObject(input)) return { ok: false, error: 'the preferences must be an object' };
  const out = {};

  if (input.views !== undefined) {
    if (!isObject(input.views) || Object.keys(input.views).length > MAX_GRAMMARS) return { ok: false, error: '"views" must be an object of grammar -> choices' };
    out.views = {};
    for (const [grammar, raw] of Object.entries(input.views)) {
      if (!GRAMMAR.test(grammar) || !isObject(raw)) return { ok: false, error: `"views.${grammar}" is not a grammar with choices` };
      const order = ids(raw.order, (id) => VIEW_ID.test(id));
      const hidden = ids(raw.hidden, (id) => VIEW_ID.test(id));
      const def = choice(raw.default, (id) => VIEW_ID.test(id));
      const names = labels(raw.labels, (id) => VIEW_ID.test(id));
      for (const [what, result] of [['order', order], ['hidden', hidden], ['default', def], ['labels', names]]) {
        if (result.error) return { ok: false, error: `"views.${grammar}.${what}" is not valid` };
      }
      const choices = { order: order.value, hidden: hidden.value, default: def.value, labels: names.value };
      out.views[grammar] = Object.fromEntries(Object.entries(choices).filter(([, v]) => v !== undefined));
    }
  }

  if (input.studio !== undefined) {
    if (!isObject(input.studio)) return { ok: false, error: '"studio" must be an object' };
    const tabs = ids(input.studio.tabs, (id) => STUDIO_TABS.includes(id));
    const def = choice(input.studio.default, (id) => STUDIO_TABS.includes(id));
    const names = labels(input.studio.labels, (id) => STUDIO_TABS.includes(id));
    for (const [what, result] of [['tabs', tabs], ['default', def], ['labels', names]]) {
      if (result.error) return { ok: false, error: `"studio.${what}" is not valid` };
    }
    out.studio = Object.fromEntries(Object.entries({ tabs: tabs.value, default: def.value, labels: names.value }).filter(([, v]) => v !== undefined));
  }
  return { ok: true, value: out };
};
