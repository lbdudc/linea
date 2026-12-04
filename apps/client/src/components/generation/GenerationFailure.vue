<script setup>
import PrimeButton from 'primevue/button'

defineProps({
  message: { type: String, required: true },
  detail: { type: String, default: '' },
  where: { type: Object, default: null },
  located: { type: Boolean, default: false },
  name: { type: String, required: true },
})
defineEmits(['locate', 'copy', 'report'])
</script>

<template>
  <section class="gfail" :class="{ gr__located: located }" :name="name" role="alert">
    <p class="gfail__title"><i class="pi pi-times-circle" aria-hidden="true" /><span name="gr-failure-message">{{ message }}</span></p>
    <p v-if="where" class="gfail__where" name="gr-failure-where">
      <span>{{ $t(where.failed ? 'generation.gr_failed_at' : 'generation.gr_failed_after', { step: where.label }) }}</span>
      <button v-if="where.failed" type="button" class="gfail__link" name="gr-failure-locate" @click="$emit('locate')">{{ $t('generation.gr_failure_see_log') }}</button>
    </p>
    <pre v-if="detail" class="gfail__detail" name="gr-failure-detail">{{ detail }}</pre>
    <div class="gfail__actions">
      <PrimeButton v-if="detail" :label="$t('generation.gr_failure_copy')" icon="pi pi-copy" size="small" severity="secondary" text name="gr-failure-copy" @click="$emit('copy')" />
      <PrimeButton :label="$t('quick.report_problem')" icon="pi pi-exclamation-circle" size="small" severity="secondary" outlined name="gr-report" @click="$emit('report')" />
    </div>
  </section>
</template>

<style scoped lang="scss">
.gfail {
  padding: 10px 12px;
  border: 1px solid var(--status-bad-border);
  background: var(--status-bad-soft);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;

  &__title { margin: 0; display: flex; align-items: flex-start; gap: 8px; font-weight: 600; color: var(--status-bad); i { margin-top: 3px; } }
  &__where { margin: 0; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 0.8125rem; color: var(--text-muted); }
  &__link {
    padding: 0;
    font: inherit;
    color: var(--p-primary-color);
    background: none;
    border: 0;
    cursor: pointer;
    &:hover { text-decoration: underline; }
  }
  &__detail {
    margin: 0;
    max-height: 180px;
    overflow: auto;
    padding: 8px 10px;
    font-size: 0.75rem;
    line-height: 1.45;
    background: var(--p-content-background);
    border: 1px solid var(--p-content-border-color);
    border-radius: 6px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  &__actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
}
</style>
