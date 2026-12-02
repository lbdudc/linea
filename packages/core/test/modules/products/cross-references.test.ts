import { describe, expect, it } from 'vitest'
import { crossReferenceDiagnostics } from '../../../src/modules/products/cross-references.js'

const spec = (menus: unknown[], extra: Record<string, unknown> = {}) => ({ data: { menus: [{ id: 'top', elements: menus }], ...extra } })
const view = (id: string, component: string, target: string) => ({ id, type: 'VIEW', view: { component, view: target } })

describe('crossReferenceDiagnostics: a menu item opens what the product has', () => {
  it('is quiet when every target exists, in groups too', () => {
    const found = crossReferenceDiagnostics({
      spec: spec([view('a', 'STATIC', 'welcome'), { id: 'g', type: 'MENU', elements: [view('m', 'MAP', 'M1')] }], { statics: [{ id: 'welcome' }], mapViewer: { maps: [{ name: 'M1' }] } })
    })
    expect(found).toEqual([])
  })

  it('warns for a static page, a map and a list the product does not have', () => {
    const found = crossReferenceDiagnostics({
      spec: spec([view('a', 'STATIC', 'gone'), { id: 'g', type: 'MENU', elements: [view('m', 'MAP', 'Zzz'), view('l', 'LIST', 'Nope')] }], { statics: [{ id: 'welcome' }], mapViewer: { maps: [{ name: 'M1' }] }, lists: [{ id: 'Road' }] })
    })
    expect(found.map((d) => d.message)).toEqual([
      'item \'a\' opens the static page "gone", which the product does not have',
      'item \'m\' opens the map "Zzz", which the product does not have',
      'item \'l\' opens the list "Nope", which the product does not have'
    ])
    expect(found.every((d) => d.severity === 'warning')).toBe(true)
  })

  it('does not ask of a model the product does not have (the platform brings screens of its own)', () => {
    expect(crossReferenceDiagnostics({ spec: spec([view('a', 'STATIC', 'welcome'), view('b', 'USER_MANAGEMENT', 'Sign in')]) })).toEqual([])
  })
})
