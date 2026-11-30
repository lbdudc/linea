<script setup>
import { ref, computed, nextTick, watch, onMounted, onBeforeUnmount } from 'vue'
import packageService from 'src/services/packageService'
import { useTheme } from 'src/composables/useTheme'
import { describeError } from './describeError'
import { loadBangoLibraries, startEngine } from './bangoLibraries'
import Button from 'primevue/button'
import Message from 'primevue/message'
import Skeleton from 'primevue/skeleton'
import { useT } from 'src/composables/useT'
import ViewsCustomizer from './ViewsCustomizer.vue'
import { studioChoice, useViewPrefs } from 'src/composables/useViewPrefs'

/**
 * The workbench of a metamodel package: bango's metamodel studio (editors for the grammar and its scripts, tests, the composed grammar,
 * the AST and a live preview), fed with the files of the package as they are on `main`. The studio keeps nothing: this component
 * reads the files from the server, and saves what changed in one commit.
 *
 * It owns an engine of its own (a worker): composing a metamodel here must not disturb the models of a product edited elsewhere.
 */
const props = defineProps({
  kind: { type: String, default: 'metamodel' },
  id: { type: String, required: true },
})
const emit = defineEmits(['saved', 'dirty', 'failed'])

const t = useT()

const host = ref(null)
const status = ref('loading')
const failure = ref(null)
const saveError = ref(null)
const diagnostics = ref([])
const dirty = ref(false)
const saving = ref(false)

const { isDark } = useTheme()

// the studio fills the window, over the page
const expanded = ref(false)
const toggleExpanded = () => {
  expanded.value = !expanded.value
  // the editors measure their box when they are made: they are asked to measure it again in the new one
  nextTick(() => window.dispatchEvent(new Event('resize')))
}
const onKeydown = (event) => { if (event.key === 'Escape' && expanded.value) toggleExpanded() }

// how this person likes the tabs of the studio offered: which, in what order, under what name, which opens first
const { prefs, load: loadPrefs, setStudio } = useViewPrefs()
const tabCandidates = ref([])
const tabConfig = computed(() => {
  const mine = prefs.value.studio ?? {}
  return { order: mine.tabs ?? [], hidden: mine.tabs?.length ? tabCandidates.value.filter((c) => !mine.tabs.includes(c.id)).map((c) => c.id) : [], default: mine.default, labels: mine.labels ?? {} }
})
/** What the studio is told: the tabs that are shown (in order), their names and the one that opens first. */
const choice = () => studioChoice(prefs.value.studio)
const applyTabs = () => studio?.configure(choice())
const keepTabs = async (next) => {
  // what the person sees is kept as the tabs to show (the hidden ones are the ones left out)
  const shown = next.order.filter((id) => !next.hidden.includes(id))
  try {
    await setStudio({ tabs: shown, default: next.default, labels: next.labels })
    applyTabs()
  } catch (error) {
    saveError.value = describeError(error, t).message
  }
}
const resetTabs = async () => {
  try {
    await setStudio({})
    applyTabs()
  } catch (error) {
    saveError.value = describeError(error, t).message
  }
}

let studio = null
let bango = null
let monaco = null
let paths = {}
let saved = null
let disposed = false

const theme = () => (isDark.value ? 'vs-dark' : 'vs')

const start = async () => {
  status.value = 'loading'
  try {
    const [payload, libraries] = await Promise.all([
      packageService.getStudio({ kind: props.kind, id: props.id }),
      loadBangoLibraries(),
    ])
    if (disposed) return
    await loadPrefs()
    if (disposed) return
    const { connectBango, rendererLibrary, studioLibrary } = libraries
    monaco = libraries.monaco
    paths = payload.paths
    saved = { ...payload.files }
    diagnostics.value = payload.diagnostics ?? []
    rendererLibrary.registerTextRenderer(monaco, { theme: theme(), fontSize: 13 })

    bango = startEngine(connectBango)
    studio = new studioLibrary.MetamodelStudio({
      bango,
      monaco,
      renderer: rendererLibrary,
      // Monaco's own TypeScript service gives the script editors completion on the AST types of the grammar
      typescript: async () => monaco.languages.typescript,
      metamodel: payload.metamodel,
      files: payload.files,
      dependencies: payload.dependencies,
      theme: theme(),
      fontSize: 13,
      ...choice(),
    })
    studio.on('change', () => {
      dirty.value = studio.dirty().length > 0
      emit('dirty', dirty.value)
    })
    await studio.mount(host.value)
    tabCandidates.value = (studio.availableTabs?.() ?? []).map((tab) => ({ id: tab.id, label: tab.label, text: tab.label, title: tab.title }))
    status.value = 'ready'
  } catch (error) {
    failure.value = describeError(error, t).message
    status.value = 'failed'
    emit('failed', failure.value)
  }
}

/** The files that changed, by their path in the package; a file that was emptied is deleted. */
const changes = () =>
  Object.fromEntries(studio.dirty().map((key) => [paths[key], (studio.files[key] ?? '') === '' ? null : studio.files[key]]))

const save = async () => {
  if (!studio || !dirty.value || saving.value) return
  saving.value = true
  saveError.value = null
  try {
    const result = await packageService.saveFiles({ kind: props.kind, id: props.id, files: changes(), message: t('modules.studio_commit') })
    saved = { ...studio.files }
    studio.markSaved()
    dirty.value = false
    emit('dirty', false)
    emit('saved', result)
  } catch (error) {
    saveError.value = describeError(error, t).message
  } finally {
    saving.value = false
  }
}

/** Back to what is on `main`. */
const discard = async () => {
  if (!studio || !dirty.value) return
  await studio.reset(saved)
  dirty.value = false
  emit('dirty', false)
}

watch(isDark, () => monaco?.editor.setTheme(theme()))

onMounted(() => {
  start()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  disposed = true
  studio?.dispose()
})

// the buttons live in the page's tab bar, so the editor starts at the same level as the other tabs
// (the page puts the full-screen and tab buttons in its own tab bar, next to Save)
const customized = computed(() => Boolean(prefs.value.studio && Object.keys(prefs.value.studio).length))
defineExpose({ save, discard, dirty, saving, status, expanded, toggleExpanded, tabCandidates, tabConfig, customized, keepTabs, resetTabs })
</script>

<template>
  <div class="studio" :class="{ 'studio--expanded': expanded }">
    <Message v-for="(d, i) in diagnostics" :key="i" severity="warn" :closable="false">{{ d.message }}</Message>
    <Message v-if="saveError" severity="error" :closable="false">{{ saveError }}</Message>
    <Message v-if="status === 'failed'" severity="error" :closable="false">{{ failure }}</Message>
    <Skeleton v-if="status === 'loading'" height="480px" />
    <!-- the page's tab bar is under the full-screen studio: what is needed to get out of it, and the tabs, are here then -->
    <div v-if="status === 'ready' && expanded" class="studio__tools">
      <Button
        outlined
        size="small"
        name="studio-expand"
        :icon="expanded ? 'pi pi-window-minimize' : 'pi pi-window-maximize'"
        :label="expanded ? $t('labels.models_collapse') : $t('labels.models_expand')"
        :aria-pressed="expanded"
        @click="toggleExpanded"
      />
      <ViewsCustomizer
        v-if="tabCandidates.length"
        name="customize-studio-tabs"
        :candidates="tabCandidates"
        :config="tabConfig"
        :modified="customized"
        :title="$t('modules.studio_customize')"
        @change="keepTabs"
        @reset="resetTabs"
      />
    </div>
    <div v-show="status !== 'failed'" ref="host" class="studio__host" />
  </div>
</template>

<style scoped>
.studio { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.studio__tools { display: flex; align-items: center; justify-content: flex-end; gap: 0.5rem; }
.studio--expanded { position: fixed; inset: 0; z-index: 1100; padding: 0.75rem 1.25rem; background: var(--p-content-background); }
.studio--expanded .studio__host { flex: 1; height: auto; min-height: 0; }
.studio__host { height: 70vh; min-height: 480px; border: 1px solid var(--p-content-border-color); border-radius: 8px; overflow: hidden; }
</style>
