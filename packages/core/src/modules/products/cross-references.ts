import type { Diagnostic } from '../types.js'

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : [])
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/**
 * What the models of a product say of each other that no single model can check: a menu item opens a screen by the name of a static
 * page, a list or a map, and that name has to be one of the product. Only the models the product has are asked (a product with no
 * statics model has pages of the platform's own), and they are warnings: the platform may bring screens of its own.
 */
export const crossReferenceDiagnostics = ({ spec }: { spec: unknown }): Diagnostic[] => {
  const data = isObject(spec) && isObject(spec.data) ? spec.data : undefined
  if (data === undefined || !Array.isArray(data.menus)) return []
  const names = (items: unknown, key: string): Set<string> | undefined =>
    Array.isArray(items) ? new Set(listOf(items).map((item) => text(item[key])).filter((name): name is string => name !== undefined)) : undefined
  const known: Record<string, Set<string> | undefined> = {
    STATIC: names(data.statics, 'id'),
    LIST: names(data.lists, 'id'),
    MAP: isObject(data.mapViewer) ? names(data.mapViewer.maps, 'name') : undefined
  }
  const what: Record<string, string> = { STATIC: 'static page', LIST: 'list', MAP: 'map' }
  const diagnostics: Diagnostic[] = []
  const walk = (items: unknown): void => {
    for (const item of listOf(items)) {
      if (Array.isArray(item.elements)) walk(item.elements)
      const view = isObject(item.view) ? item.view : undefined
      const component = text(view?.component)
      const target = text(view?.view)
      if (component === undefined || target === undefined) continue
      const available = known[component]
      if (available !== undefined && !available.has(target)) {
        diagnostics.push({
          severity: 'warning',
          package: 'product',
          file: '.linea/models/menus.menus',
          message: `item '${text(item.id) ?? '?'}' opens the ${what[component] ?? 'screen'} "${target}", which the product does not have`
        })
      }
    }
  }
  for (const menu of listOf(data.menus)) walk(menu.elements)
  return diagnostics
}
