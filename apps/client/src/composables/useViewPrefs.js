import { ref } from 'vue'
import userService from 'src/services/userService'

/**
 * How the tabs of the model editors are offered. Two layers: the metamodel says how it wants its views (its manifest's `views`: order,
 * hidden, default, names), and the person may change that for themselves (kept on the server, theirs alone). The person's choice wins,
 * field by field; what they did not touch follows the metamodel.
 *
 * `mergeConfig` and `arrangeViews` are plain functions (no state) so they can be read and tested on their own.
 */

const prefs = ref({ views: {}, studio: {} })
let loading = null

const clean = (value) => ({ views: value?.views ?? {}, studio: value?.studio ?? {} })

/** What to use for a grammar's views: the person's choice over the metamodel's, field by field. */
export const mergeConfig = (manifest = {}, mine = {}) => ({
  order: mine.order ?? manifest.order ?? [],
  hidden: mine.hidden ?? manifest.hidden ?? [],
  default: mine.default ?? manifest.default,
  labels: { ...(manifest.labels ?? {}), ...(mine.labels ?? {}) },
})

/**
 * The candidates (`{ id, text, ... }`) as they are offered: the ones the config puts first in that order, the rest after them in their own
 * order; hidden ones are marked, and kept apart in `shown`. Everything hidden is never what comes out (a tab bar with no tabs is no help).
 */
export const arrangeViews = (candidates, config) => {
  const byId = new Map(candidates.map((c) => [c.id, c]))
  const wanted = (config.order ?? []).filter((id) => byId.has(id))
  const ordered = [...wanted, ...candidates.map((c) => c.id).filter((id) => !wanted.includes(id))]
  const all = ordered.map((id) => {
    const c = byId.get(id)
    return { ...c, original: c.text, text: config.labels?.[id]?.trim() || c.text, hidden: (config.hidden ?? []).includes(id) }
  })
  const visible = all.filter((v) => !v.hidden)
  const shown = visible.length ? visible : all
  const defaultId = shown.some((v) => v.id === config.default) ? config.default : shown[0]?.id
  return { all, shown, defaultId }
}

/** The same for a list of tabs of the studio: `{ tabs, labels, default }` for what bango's studio asks. */
export const studioChoice = (mine = {}) => ({
  ...(mine.tabs?.length ? { tabs: mine.tabs } : {}),
  ...(mine.labels && Object.keys(mine.labels).length ? { tabLabels: mine.labels } : {}),
  ...(mine.default ? { defaultTab: mine.default } : {}),
})

export function useViewPrefs() {
  /** Reads them from the server once (and again after `reload`). A person who is not signed in, or a server that fails, has none. */
  const load = async (reload = false) => {
    if (!loading || reload) {
      loading = userService.viewPrefs().then((value) => { prefs.value = clean(value) }).catch(() => { prefs.value = clean() })
    }
    await loading
    return prefs.value
  }

  const persist = async (next) => {
    const before = prefs.value
    prefs.value = clean(next)
    try {
      prefs.value = clean(await userService.setViewPrefs(next))
    } catch (error) {
      prefs.value = before
      throw error
    }
  }

  /** Keep the person's choice for a grammar's views (nothing at all clears it: the metamodel's defaults come back). */
  const setViews = async (grammar, choice) => {
    const views = { ...prefs.value.views }
    if (choice && Object.keys(choice).length) views[grammar] = choice
    else delete views[grammar]
    await persist({ views, studio: prefs.value.studio })
  }

  const setStudio = async (choice) => {
    await persist({ views: prefs.value.views, studio: choice && Object.keys(choice).length ? choice : {} })
  }

  return { prefs, load, setViews, setStudio }
}
