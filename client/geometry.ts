import type { StudioTarget } from './types'
import type { Box } from './composables/useSnapping'
import { DRAG_WRAPPER_PADDING, readDrag } from './md/drag'
import { getBlock } from './md/lines'
import { opensWithTag } from './md/tags'

/** Source and editing belong to the selected block; geometry belongs to its v-drag container. */
export function geometryElement(target: StudioTarget, content: string): HTMLElement {
  if (!target.nested && target.range && readDrag(content, target.range)?.via === 'wrapper')
    return target.el.closest<HTMLElement>('[data-drag-id]') ?? target.el
  return target.el
}

export interface PositionInsets { left: number, top: number, right: number, bottom: number }

/** A new wrapper adds padding around the block's margin box, not its border box. */
export function promotionInsets(target: StudioTarget, content: string): PositionInsets {
  if (!target.range || readDrag(content, target.range) || opensWithTag(getBlock(content, target.range)))
    return { left: 0, top: 0, right: 0, bottom: 0 }
  // Measure in the destination context: a paragraph after a heading may
  // have a sibling-dependent margin that disappears when it is wrapped.
  const probe = document.createElement('div')
  probe.className = 'p-1'
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none'
  const child = target.el.cloneNode(false) as HTMLElement
  probe.append(child)
  target.el.parentElement?.insertBefore(probe, target.el)
  const style = getComputedStyle(probe.isConnected ? child : target.el)
  const inset = (margin: string) => DRAG_WRAPPER_PADDING + (Number.parseFloat(margin) || 0)
  const result = { left: inset(style.marginLeft), top: inset(style.marginTop), right: inset(style.marginRight), bottom: inset(style.marginBottom) }
  probe.remove()
  return result
}

export function positioningBox(box: Box, origin: { x: number, y: number }, insets: PositionInsets): Box {
  return {
    x: box.x - origin.x - insets.left,
    y: box.y - origin.y - insets.top,
    w: box.w + insets.left + insets.right,
    h: box.h + insets.top + insets.bottom,
  }
}
