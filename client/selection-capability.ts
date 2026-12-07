import type { CatalogComponent, PropMeta, StudioTarget } from './types'
import { readComponentString } from './md/component-fields'
import { hasSharedDragWrapper, readDrag } from './md/drag'

export const capabilityLabel = { canvas: 'capCanvas', fields: 'capFields', layoutField: 'capLayout', source: 'capSource', stale: 'selectionChanged' } as const

export function isStringField(component: CatalogComponent | null, prop: PropMeta) {
  return prop.control === 'richtext' || prop.control === 'image'
    || component?.propsMode === 'declared' && (prop.type === 'string' || prop.control === 'text')
}

/** Describe the clicked field separately from its containing canvas object. */
export function selectionCapability(target: StudioTarget | null, content: string, component: CatalogComponent | null, field: string | null, stale: boolean) {
  if (stale || target?.staleSource) return 'stale'
  if (!target) return 'source'
  if (target.sourceSnapshot !== content) return 'stale'
  if (target.prop) return 'layoutField'
  if (!target.range || target.nested || hasSharedDragWrapper(content, target.range)) return 'source'

  const props = component?.props.filter(p => !p.hidden) ?? []
  const writable = (p: PropMeta) => !isStringField(component, p) || readComponentString(content, target.range!, p).editable
  if (field) return props.some(p => p.name === field && writable(p)) ? 'fields' : 'source'
  // A dynamic v-drag expression belongs to the author. Its current DOM box
  // is not permission to replace that expression with four literal numbers.
  const drag = readDrag(content, target.range)
  if (drag && !drag.pos) return props.some(writable) ? 'fields' : 'source'
  return 'canvas'
}
