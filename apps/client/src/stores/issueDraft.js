let draft = null

export const setIssueDraft = (value) => { draft = value }

export const takeIssueDraft = () => {
  const taken = draft
  draft = null
  return taken
}
