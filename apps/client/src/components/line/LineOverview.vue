<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import Button from 'primevue/button'
import packageService from 'src/services/packageService'
import mergeRequestService from 'src/services/mergeRequestService'
import issueService from 'src/services/issueService'
import { useLineProducts } from 'src/composables/usePortfolio'
import { formatDate } from 'src/services/utils'

const props = defineProps({
  id: { type: String, required: true },
  line: { type: Object, required: true },
})

const { failing } = useLineProducts(() => props.id)
const modules = ref([])
const openRequests = ref(null)
const openIssues = ref(null)

const load = async () => {
  const asked = props.id
  modules.value = []
  openRequests.value = null
  openIssues.value = null
  const [packages, requests, issues] = await Promise.allSettled([
    packageService.getLineModules({ id: asked }),
    mergeRequestService.list({ kind: 'line', id: asked, filter: { state: 'opened' } }),
    issueService.list({ kind: 'line', id: asked, filter: { state: 'opened' } }),
  ])
  if (asked !== props.id) return
  modules.value = packages.value?.packages?.filter((p) => p.kind === 'module') ?? []
  const items = (result) => (result.status === 'fulfilled' ? result.value?.items ?? result.value : null)
  const count = (result) => {
    const found = items(result)
    return found ? `${found.length}${result.value.hasMore ? '+' : ''}` : null
  }
  openRequests.value = count(requests)
  openIssues.value = count(issues)
}
onMounted(load)
watch(() => props.id, load)

const owners = computed(() => (props.line.members ?? []).filter((m) => /Owner|50/i.test(String(m.role))).map((m) => m.username ?? m.name))
const created = computed(() => (props.line.createdAt ? formatDate(props.line.createdAt) : null))
</script>

<template>
  <div class="overview" name="line-overview">
    <p class="overview__text">{{ line.description || $t('quick.no_description') }}</p>

    <dl class="overview__facts">
      <div><dt>{{ $t('labels.version') }}</dt><dd>{{ line.version ?? '—' }}</dd></div>
      <div v-if="created"><dt>{{ $t('labels.created') }}</dt><dd>{{ created }}</dd></div>
      <div v-if="owners.length"><dt>{{ $t('quick.owners') }}</dt><dd>{{ owners.join(', ') }}</dd></div>
      <div><dt>{{ $t('quick.merge_requests') }}</dt><dd name="overview-requests"><router-link :to="`/lines/${id}?tab=mrs`">{{ openRequests ?? '—' }}</router-link></dd></div>
      <div><dt>{{ $t('issues.tab') }}</dt><dd name="overview-issues"><router-link :to="`/lines/${id}?tab=issues`">{{ openIssues ?? '—' }}</router-link></dd></div>
      <div><dt>{{ $t('quick.failing') }}</dt><dd :class="{ 'overview__bad': failing > 0 }"><router-link :to="`/lines/${id}?tab=products`">{{ failing }}</router-link></dd></div>
    </dl>

    <section v-if="modules.length">
      <h2>{{ $t('modules.tab_modules') }}</h2>
      <ul name="overview-modules">
        <li v-for="module in modules" :key="module.location">{{ module.name }} <span>v{{ module.version }}</span></li>
      </ul>
    </section>

    <div class="overview__actions">
      <Button size="small" icon="pi pi-plus" :label="$t('labels.explorer_new_product')" @click="$router.push(`/lines/${id}/new-product`)" />
      <Button size="small" outlined icon="pi pi-history" :label="$t('labels.history_tab')" @click="$router.push(`/lines/${id}?tab=history`)" />
    </div>
  </div>
</template>

<style scoped>
.overview { display: flex; flex-direction: column; gap: 18px; padding: 16px 0; font-size: 13px; }
.overview__text { margin: 0; max-width: 78ch; }
.overview__facts { display: flex; flex-wrap: wrap; gap: 12px 32px; margin: 0; }
.overview dt, .overview h2 { margin: 0 0 4px; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--p-text-muted-color); }
.overview dd { margin: 0; font-size: 15px; }
.overview ul { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
.overview li span { color: var(--p-text-muted-color); font-family: var(--font-mono); }
.overview__bad a { color: var(--status-bad); }
.overview__actions { display: flex; gap: 8px; }
</style>
