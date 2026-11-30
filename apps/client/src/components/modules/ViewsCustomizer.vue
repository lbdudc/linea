<script setup>
import { computed, ref } from 'vue'
import Popover from 'primevue/popover'
import Button from 'primevue/button'
import Tooltip from 'primevue/tooltip'
import { arrangeViews } from 'src/composables/useViewPrefs'
import { useT } from 'src/composables/useT'

/**
 * A person's own say on the tabs of an editor: which ones, in what order, under what name and which one opens first. It shows the
 * candidates (every tab the editor could offer) with the choice as it stands, and says what changed as a whole choice
 * (`{ order, hidden, default, labels }`) for the page to keep; *Reset* gives the metamodel's own choice back.
 */
const props = defineProps({
  // every tab that could be offered: [{ id, text }] with the name the editor gives it
  candidates: { type: Array, required: true },
  // the choice as it stands (the metamodel's, with the person's over it): { order, hidden, default, labels }
  config: { type: Object, required: true },
  // the person has a choice of their own for this
  modified: { type: Boolean, default: false },
  // what the button says it customizes
  title: { type: String, default: '' },
  name: { type: String, default: 'customize-views' },
})
const emit = defineEmits(['change', 'reset'])
const t = useT()
const vTooltip = Tooltip

const popover = ref(null)
const open = ref(false)
const arranged = computed(() => arrangeViews(props.candidates, props.config))
const rows = computed(() => arranged.value.all)
const defaultId = computed(() => arranged.value.defaultId)
const shownCount = computed(() => arranged.value.shown.length)

const toggle = (event) => popover.value?.toggle(event)

/** The whole choice with one thing changed: what the page keeps. */
const commit = (change) => {
  const ids = rows.value.map((r) => r.id)
  const labels = Object.fromEntries(rows.value.filter((r) => r.text !== r.original).map((r) => [r.id, r.text]))
  emit('change', {
    order: ids,
    hidden: rows.value.filter((r) => r.hidden).map((r) => r.id),
    default: defaultId.value,
    labels,
    ...change,
  })
}

const move = (index, by) => {
  const ids = rows.value.map((r) => r.id)
  const to = index + by
  if (to < 0 || to >= ids.length) return
  ;[ids[index], ids[to]] = [ids[to], ids[index]]
  commit({ order: ids })
}
const setHidden = (row, hidden) => {
  // the last tab shown stays: a tab bar with none is no help
  if (hidden && shownCount.value <= 1) return
  const list = new Set(rows.value.filter((r) => r.hidden).map((r) => r.id))
  if (hidden) list.add(row.id); else list.delete(row.id)
  commit({ hidden: [...list] })
}
const rename = (row, value) => {
  const text = value.trim()
  const labels = Object.fromEntries(rows.value.filter((r) => r.id !== row.id && r.text !== r.original).map((r) => [r.id, r.text]))
  if (text && text !== row.original) labels[row.id] = text
  commit({ labels })
}
const setDefault = (row) => {
  if (row.hidden) return
  commit({ default: row.id })
}
const reset = () => { emit('reset'); popover.value?.hide() }
</script>

<template>
  <span class="vc">
    <Button
      text
      rounded
      size="small"
      icon="pi pi-sliders-h"
      :class="{ 'vc__on': modified }"
      :aria-label="title || t('modules.views_customize')"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :name="name"
      v-tooltip.top="title || t('modules.views_customize')"
      @click="toggle"
    />
    <Popover ref="popover" @show="open = true" @hide="open = false">
      <div class="vc__panel" role="dialog" :aria-label="title || t('modules.views_customize')">
        <p class="vc__hint">{{ t('modules.views_customize_hint') }}</p>
        <ul class="vc__list">
          <li v-for="(row, i) in rows" :key="row.id" class="vc__row" :class="{ 'vc__row--off': row.hidden }" :data-view="row.id">
            <span class="vc__move">
              <button type="button" class="vc__icon" :disabled="i === 0" :aria-label="t('modules.views_up', { name: row.text })" :title="t('modules.views_up', { name: row.text })" @click="move(i, -1)"><i class="pi pi-chevron-up" aria-hidden="true" /></button>
              <button type="button" class="vc__icon" :disabled="i === rows.length - 1" :aria-label="t('modules.views_down', { name: row.text })" :title="t('modules.views_down', { name: row.text })" @click="move(i, 1)"><i class="pi pi-chevron-down" aria-hidden="true" /></button>
            </span>
            <button
              type="button"
              class="vc__icon vc__eye"
              :aria-pressed="!row.hidden"
              :aria-label="row.hidden ? t('modules.views_show', { name: row.text }) : t('modules.views_hide', { name: row.text })"
              :title="row.hidden ? t('modules.views_show', { name: row.text }) : t('modules.views_hide', { name: row.text })"
              @click="setHidden(row, !row.hidden)"
            ><i class="pi" :class="row.hidden ? 'pi-eye-slash' : 'pi-eye'" aria-hidden="true" /></button>
            <input
              class="vc__name"
              type="text"
              maxlength="60"
              :value="row.text"
              :placeholder="row.original"
              :aria-label="t('modules.views_name', { name: row.original })"
              @change="rename(row, $event.target.value)"
              @keydown.enter.prevent="$event.target.blur()"
            />
            <button
              type="button"
              class="vc__icon vc__star"
              :class="{ 'vc__star--on': row.id === defaultId }"
              :disabled="row.hidden"
              :aria-pressed="row.id === defaultId"
              :aria-label="t('modules.views_open_on', { name: row.text })"
              :title="t('modules.views_open_on', { name: row.text })"
              @click="setDefault(row)"
            ><i class="pi" :class="row.id === defaultId ? 'pi-star-fill' : 'pi-star'" aria-hidden="true" /></button>
          </li>
        </ul>
        <div class="vc__foot">
          <Button text size="small" icon="pi pi-undo" :label="t('modules.views_reset')" :disabled="!modified" name="reset-views" @click="reset" />
        </div>
      </div>
    </Popover>
  </span>
</template>

<style scoped>
.vc { display: inline-flex; }
.vc__on { color: var(--p-primary-color); }
.vc__panel { display: flex; flex-direction: column; gap: 8px; }
.vc__hint { margin: 0; font-size: smaller; color: var(--p-text-muted-color); }
.vc__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.vc__row { display: grid; grid-template-columns: auto auto 1fr auto; align-items: center; gap: 6px; }
.vc__row--off .vc__name { opacity: .55; text-decoration: line-through; }
.vc__move { display: inline-flex; flex-direction: column; }
.vc__icon { display: inline-flex; align-items: center; justify-content: center; padding: 2px 6px; border: 0; border-radius: 4px; background: none; color: var(--p-text-muted-color); cursor: pointer; font-size: smaller; }
.vc__icon:hover:not(:disabled) { background: var(--p-content-hover-background); color: var(--p-text-color); }
.vc__icon:disabled { opacity: .3; cursor: default; }
.vc__star--on { color: var(--p-primary-color); }
.vc__name { min-width: 0; border: 1px solid var(--p-content-border-color); border-radius: 6px; background: var(--p-content-background); color: var(--p-text-color); padding: 4px 8px; font: inherit; }
.vc__name:focus-visible, .vc__icon:focus-visible { outline: 2px solid var(--p-primary-color); outline-offset: 1px; }
.vc__foot { display: flex; justify-content: flex-end; }
</style>
