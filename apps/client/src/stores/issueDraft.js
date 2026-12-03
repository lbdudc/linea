import { shallowRef } from 'vue'

export const issueDraft = shallowRef(null)

export const setIssueDraft = (value) => { issueDraft.value = value }

export const takeIssueDraft = (id) => {
  const taken = issueDraft.value
  if (!taken || String(taken.id) !== String(id)) return null
  issueDraft.value = null
  return taken
}
