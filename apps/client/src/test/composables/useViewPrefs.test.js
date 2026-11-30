import { describe, it, expect } from 'vitest'
import { mergeConfig, arrangeViews, studioChoice } from 'src/composables/useViewPrefs'

const views = [
  { id: 'viz:feature-diagram', text: 'Feature diagram' },
  { id: 'viz:uvl', text: 'UVL' },
  { id: 'viz:xml', text: 'XML' },
  { id: 'text', text: 'Text' },
  { id: 'form', text: 'Form' },
]

describe('mergeConfig', () => {
  it('follows the metamodel when the person chose nothing', () => {
    const manifest = { order: ['viz:uvl'], hidden: ['text'], default: 'viz:uvl', labels: { 'viz:uvl': 'UVL text' } }
    expect(mergeConfig(manifest, {})).toEqual(manifest)
    expect(mergeConfig(undefined, undefined)).toEqual({ order: [], hidden: [], default: undefined, labels: {} })
  })

  it('lets the person win field by field, and joins the names', () => {
    const merged = mergeConfig(
      { order: ['viz:uvl'], hidden: ['text'], default: 'viz:uvl', labels: { 'viz:uvl': 'UVL text', form: 'Editor' } },
      { hidden: [], labels: { form: 'Fields' } },
    )
    expect(merged).toEqual({ order: ['viz:uvl'], hidden: [], default: 'viz:uvl', labels: { 'viz:uvl': 'UVL text', form: 'Fields' } })
  })
})

describe('arrangeViews', () => {
  it('puts the named ones first, in that order, and the rest after them in their own order', () => {
    const { shown } = arrangeViews(views, { order: ['form', 'viz:uvl'] })
    expect(shown.map((v) => v.id)).toEqual(['form', 'viz:uvl', 'viz:feature-diagram', 'viz:xml', 'text'])
  })

  it('ignores ids that are not views, and drops the hidden ones from `shown` but not from `all`', () => {
    const { all, shown } = arrangeViews(views, { order: ['nope', 'viz:xml'], hidden: ['text', 'viz:feature-diagram'] })
    expect(shown.map((v) => v.id)).toEqual(['viz:xml', 'viz:uvl', 'form'])
    expect(all.filter((v) => v.hidden).map((v) => v.id)).toEqual(['viz:feature-diagram', 'text'])
  })

  it('renames, remembering the original name', () => {
    const { shown } = arrangeViews(views, { labels: { 'viz:uvl': 'UVL text', form: '  ' } })
    expect(shown.find((v) => v.id === 'viz:uvl')).toMatchObject({ text: 'UVL text', original: 'UVL' })
    expect(shown.find((v) => v.id === 'form').text).toBe('Form')
  })

  it('opens on the default if it is shown, else on the first one shown', () => {
    expect(arrangeViews(views, { default: 'viz:uvl' }).defaultId).toBe('viz:uvl')
    expect(arrangeViews(views, { default: 'viz:uvl', hidden: ['viz:uvl'] }).defaultId).toBe('viz:feature-diagram')
    expect(arrangeViews(views, { default: 'gone' }).defaultId).toBe('viz:feature-diagram')
  })

  it('never hides everything', () => {
    const { shown } = arrangeViews(views, { hidden: views.map((v) => v.id) })
    expect(shown).toHaveLength(views.length)
  })
})

describe('studioChoice', () => {
  it('gives bango the names it asks for, and nothing for what was not chosen', () => {
    expect(studioChoice({})).toEqual({})
    expect(studioChoice({ tabs: ['grammar', 'tests'], labels: { tests: 'Cases' }, default: 'tests' })).toEqual({ tabs: ['grammar', 'tests'], tabLabels: { tests: 'Cases' }, defaultTab: 'tests' })
  })
})
