import { resizeShapeBox } from '../../shared/shapes'
import { action, t } from '../i18n'
import type { StudioContext } from '../context'
import type { DragPos, StudioTarget } from '../types'
import type { Box, Guide } from './useSnapping'
import type { useSlideCanvas } from './useSlideCanvas'
import { ref, shallowRef } from 'vue'
import { describeTarget, selectionIsCurrent } from '../selection-target'
import { mappedElements } from '../dom'
import { onDomEvent } from './useDomEvent'
import { readDrag, writeDrag } from '../md/drag'
import { readElement } from '../md/elements'
import { patchFormula, readFormula } from '../md/formula'
import { movePositions } from '../md/batch'
import { geometryElement, positioningBox, promotionInsets, type PositionInsets } from '../geometry'
import { boundsOf } from '../selection-geometry'
import { reportError, busy, editing, gridEnabled, gridSize, snapEnabled, tableEditing } from '../state'
import { snapBox } from './useSnapping'

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

/**
 * How far the pointer must travel, in screen pixels, before a press counts as a
 * gesture. Below this nothing is painted and nothing is written: a click is a
 * click, and giving a block a fixed position is a decision, not a twitch.
 */
const DRAG_THRESHOLD = 4

/**
 * How far the pointer must travel before a block that is still in the document
 * flow is given a free position.
 *
 * Higher than the ordinary threshold because this one rewrites the Markdown's
 * shape rather than four numbers in it: a couple of pixels of hand drift
 * between the two clicks of a double click was enough to leave a `<v-drag>`
 * behind, on a gesture that meant "let me edit this text".
 */
const PROMOTE_THRESHOLD = 12

/** How much of an element must stay on the canvas, in canvas units. */
const MIN_ON_CANVAS = 24

type Gesture =
  | { type: 'move' }
  | { type: 'resize', handle: ResizeHandle }
  | { type: 'rotate' }

/**
 * Move, resize and rotate on the canvas.
 *
 * The gesture paints straight onto the element's inline style so it tracks the
 * pointer at screen refresh rate, and only writes Markdown once, on release.
 * Dragging a block that has no position yet gives it one, which is what turns
 * a document into a canvas, and the inspector can always send it back into
 * the flow.
 */
export function useTransformGizmo(context: {
  canvas: ReturnType<typeof useSlideCanvas>
  getTarget: () => StudioTarget | null
  getTargets?: () => StudioTarget[]
  getContent: () => string
  /** The slide being edited, so a gesture cannot land on a different one. */
  getNo: () => number
  baseline: StudioContext['baseline']
  commit: StudioContext['commit']
  /** Selects what lies under a point, for a press on the overlay that was a click. */
  selectThrough: (x: number, y: number) => void
  onDoubleClick?: (event: PointerEvent) => void
}) {
  const { canvas } = context

  /** A gesture is armed on pointerdown but only becomes active once it moves. */
  const armed = ref(false)
  const active = ref(false)
  const guides = shallowRef<Guide[]>([])
  const preview = shallowRef<Box | null>(null)

  let gesture: Gesture | null = null
  let target: StudioTarget | null = null
  let startBox: Box = { x: 0, y: 0, w: 0, h: 0 }
  let hadPosition = false
  let startRotate = 0
  let autoHeight = true
  let imageRatio = false
  let formulaFont: number | undefined
  let insets: PositionInsets = { left: 0, top: 0, right: 0, bottom: 0 }
  let pointerStart = { x: 0, y: 0 }
  let others: Box[] = []
  let painted: HTMLElement | null = null
  let restore = ''
  let startBase: ReturnType<StudioContext['baseline']>
  let startNo = 0
  let press = { x: 0, y: 0 }
  let lastClick: { at: number, x: number, y: number, el: HTMLElement } | null = null

  let group: { target: StudioTarget, el: HTMLElement, style: string, pos: DragPos }[] = []
  let groupDelta = { x: 0, y: 0 }
  function clearGroup(restoreStyles = false) {
    if (restoreStyles) for (const item of group) item.el.setAttribute('style', item.style)
    group = []
    armed.value = false
    active.value = false
    guides.value = []
    preview.value = null
  }

  function start(event: PointerEvent, next: Gesture) {
    // Only the primary button drags. A right-click on the selection overlay
    // otherwise armed a gesture and swallowed the event that opens the context
    // menu, so the menu never appeared over the very thing it is about.
    if (event.button !== 0 || busy.value || editing.value || tableEditing.value)
      return

    const current = context.getTarget()
    if (!current || !current.range)
      return
    if (current.element === 'text' && readDrag(context.getContent(), current.range)?.pos?.h == null && next.type === 'resize' && !['e', 'w'].includes(next.handle))
      return
    formulaFont = undefined
    if (current.tag === 'StudioFormula' && next.type === 'resize' && next.handle.length === 2) {
      formulaFont = readFormula(context.getContent(), current.range)?.fontSize
      if (!formulaFont) return
    }

    startBase = context.baseline()
    const targets = context.getTargets?.() ?? [current]
    if (targets.some(item => !selectionIsCurrent(item, context.getNo(), context.getContent()))) {
      reportError(t('selectionChanged'))
      return
    }
    if (targets.length > 1) {
      lastClick = null
      if (next.type !== 'move' || event.shiftKey) return
      const content = context.getContent()
      group = targets.flatMap(target => {
        const drag = target.range && readDrag(content, target.range)
        if (!drag?.pos) return []
        const el = geometryElement(target, content)
        return [{ target, el, style: el.getAttribute('style') ?? '', pos: drag.pos }]
      })
      if (group.length !== targets.length) { group = []; return }
      event.preventDefault(); event.stopPropagation()
      armed.value = true
      active.value = false
      pointerStart = { x: event.clientX, y: event.clientY }
      startNo = current.no
      startBox = boundsOf(group.map(item => canvas.boxOf(item.el)))
      groupDelta = { x: 0, y: 0 }
      others = collectOthers(group.map(item => item.el), current.no)
      return
    }

    // Only a completed click on this same object can start a double click.
    // A previous drag or a press on another handle must not swallow this one.
    const now = Date.now()
    const doubleClick = next.type === 'move' && current.element !== 'image' && current.element !== 'shape'
      && lastClick?.el === current.el && now - lastClick.at < 350
      && Math.hypot(event.clientX - lastClick.x, event.clientY - lastClick.y) < 6
    lastClick = null
    press = { x: event.clientX, y: event.clientY }
    if (doubleClick) {
      // The first press hit the object, the second can hit its new overlay.
      // Browsers need not emit dblclick across those two different elements.
      context.onDoubleClick?.(event)
      return
    }

    event.preventDefault()
    event.stopPropagation()

    target = current
    gesture = next
    armed.value = true

    const existing = readDrag(context.getContent(), current.range)
    hadPosition = !!existing
    painted = geometryElement(current, context.getContent())
    insets = promotionInsets(current, context.getContent())

    startBox = canvas.boxOf(painted)
    startRotate = existing?.pos?.rotate ?? 0
    autoHeight = existing?.pos ? existing.pos.h === null : true
    imageRatio = readElement(context.getContent(), current.range)?.lockRatio ?? false
    pointerStart = { x: event.clientX, y: event.clientY }
    preview.value = { ...startBox }

    startNo = current.no
    others = collectOthers([painted], current.no)
    restore = painted.getAttribute('style') ?? ''
  }

  /**
   * Detaching the element from the flow is deferred until the gesture is real.
   * Doing it on pointerdown made a plain click visibly shift the slide, because
   * the element left its parent's centring before anyone had asked for it.
   */
  function begin() {
    active.value = true
    if (painted && !hadPosition) {
      painted.style.position = 'absolute'
      painted.style.margin = '0'
    }
  }

  onDomEvent<PointerEvent>(window, 'pointermove', (event) => {
    if (group.length) {
      if (context.getNo() !== startNo) { clearGroup(true); return }
      const dx = (event.clientX - pointerStart.x) / canvas.scale.value
      const dy = (event.clientY - pointerStart.y) / canvas.scale.value
      if (!active.value && Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) < DRAG_THRESHOLD) return
      active.value = true
      let box = { ...startBox, x: startBox.x + dx, y: startBox.y + dy }
      if (snapEnabled.value && !event.altKey) {
        const result = snapBox(box, { canvas: { w: canvas.slideWidth.value, h: canvas.slideHeight.value }, others, threshold: 6 / canvas.scale.value, grid: gridEnabled.value ? gridSize.value : undefined, edges: { left: true, right: true, top: true, bottom: true } })
        box = result.box; guides.value = result.guides
      }
      else guides.value = []
      box = clampToCanvas(box)
      groupDelta = { x: box.x - startBox.x, y: box.y - startBox.y }
      for (const item of group) {
        item.el.style.left = `${item.pos.x + groupDelta.x}px`
        item.el.style.top = `${item.pos.y + groupDelta.y}px`
      }
      return
    }
    if (!armed.value || !gesture || !target)
      return

    if (!active.value) {
      const travelled = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y)
      if (travelled < (hadPosition ? DRAG_THRESHOLD : PROMOTE_THRESHOLD))
        return
      begin()
    }

    const dx = (event.clientX - pointerStart.x) / canvas.scale.value
    const dy = (event.clientY - pointerStart.y) / canvas.scale.value

    if (gesture.type === 'rotate') {
      const centreX = canvas.rect.value.left + (startBox.x + startBox.w / 2) * canvas.scale.value
      const centreY = canvas.rect.value.top + (startBox.y + startBox.h / 2) * canvas.scale.value
      const angle = Math.atan2(event.clientY - centreY, event.clientX - centreX) * 180 / Math.PI + 90
      startRotate = event.shiftKey ? Math.round(angle / 15) * 15 : Math.round(angle)
      paint(preview.value ?? startBox, startRotate)
      return
    }

    let box: Box
    let edges: { left?: boolean, right?: boolean, top?: boolean, bottom?: boolean }

    if (gesture.type === 'move') {
      box = { ...startBox, x: startBox.x + dx, y: startBox.y + dy }
      edges = { left: true, right: true, top: true, bottom: true }
    }
    else {
      // The pointer moves on screen, the box lives in the element's own frame.
      // On a rotated element those are different directions, so dragging the
      // east handle of a tilted block stretched it sideways on screen rather
      // than along its own edge.
      const angle = (-startRotate * Math.PI) / 180
      const localX = dx * Math.cos(angle) - dy * Math.sin(angle)
      const localY = dx * Math.sin(angle) + dy * Math.cos(angle)
      if (formulaFont) {
        // Project the pointer onto the diagonal so both axes scale the glyphs.
        const sx = gesture.handle.includes('w') ? -1 : 1
        const sy = gesture.handle.includes('n') ? -1 : 1
        const { w, h } = startBox
        const ratio = Math.max(1 / formulaFont, 1 + (sx * localX * w + sy * localY * h) / (w * w + h * h))
        box = resize(startBox, gesture.handle, sx * w * (ratio - 1), 0, true, startRotate)
      }
      else if (target.element === 'shape') {
        box = resizeShapeBox(startBox, gesture.handle, localX, localY, startRotate, event.shiftKey)
      }
      else {
        const keepRatio = target.element === 'text' || target.tag === 'StudioFormula' ? false : target.element === 'image' ? imageRatio : event.shiftKey
        box = resize(startBox, gesture.handle, localX, localY, keepRatio, startRotate)
      }
      edges = {
        left: gesture.handle.includes('w'),
        right: gesture.handle.includes('e'),
        top: gesture.handle.includes('n'),
        bottom: gesture.handle.includes('s'),
      }
    }

    if (snapEnabled.value && !event.altKey && !formulaFont && !(imageRatio && gesture.type === 'resize') && !(gesture.type === 'resize' && (startRotate !== 0 || target.element === 'shape' && event.shiftKey))) {
      const result = snapBox(box, {
        canvas: { w: canvas.slideWidth.value, h: canvas.slideHeight.value },
        others,
        threshold: 6 / canvas.scale.value,
        grid: gridEnabled.value ? gridSize.value : undefined,
        edges,
      })
      box = result.box
      guides.value = result.guides
    }
    else {
      guides.value = []
    }

    preview.value = clampToCanvas(box)
    paint(preview.value, startRotate)
  })

  onDomEvent(window, 'pointerup', async () => {
    if (group.length) {
      const next = active.value && context.getNo() === startNo
        ? movePositions(context.getContent(), group.map(item => item.target.range!), groupDelta.x, groupDelta.y) : null
      const paintedGroup = group
      clearGroup(next === null)
      if (next !== null) {
        try { await context.commit(next, action('actionMove'), { keepSelection: true, baseline: startBase }) }
        catch (error) {
          for (const item of paintedGroup) item.el.setAttribute('style', item.style)
          reportError(error)
        }
      }
      return
    }
    if (!armed.value)
      return

    // A press that never moved is a click. Nothing was painted and nothing is
    // written, so selecting an element cannot silently reposition it. It is
    // also the only way to reach anything under the overlay, which covers the
    // whole selection: clicking again selects what is beneath the pointer.
    if (!active.value) {
      if (gesture?.type === 'move' && target) {
        context.selectThrough(press.x, press.y)
        lastClick = { at: Date.now(), ...press, el: target.el }
      }
      armed.value = false
      gesture = null
      preview.value = null
      target = null
      painted = null
      return
    }

    // The deck can move under a gesture: a remote, an autoplay, a stray arrow
    // key. Writing then means writing this slide's line range into whatever
    // slide is now current, so the gesture is abandoned instead.
    if (!target?.range || !selectionIsCurrent(target, context.getNo(), context.getContent())) {
      if (painted) painted.setAttribute('style', restore)
      armed.value = false
      active.value = false
      guides.value = []
      gesture = null
      preview.value = null
      target = null
      painted = null
      return
    }

    const box = preview.value ?? startBox
    const wasResize = gesture?.type === 'resize'
    // Only an edge that moved vertically fixes the height. A purely horizontal
    // resize used to freeze it too, writing a number the element was never
    // painted at.
    const changedHeight = gesture?.type === 'resize' && !formulaFont && /[ns]/.test(gesture.handle)
    armed.value = false
    active.value = false
    guides.value = []
    gesture = null

    // A pre-existing wrapper is already measured in its own border box.
    const origin = context.canvas.originOf(painted ?? target.el)
    const local = positioningBox(box, origin, insets)
    const pos: DragPos = { ...local, h: autoHeight && !changedHeight ? null : local.h, rotate: startRotate }

    const content = context.getContent()
    let next = writeDrag(content, target.range, pos)
    if (formulaFont)
      next = patchFormula(next, target.range, { fontSize: scaledFont(formulaFont, box.w) })
    const label = wasResize ? action('actionResize') : action('actionMove')

    // Keep an already-positioned object's painted preview until HMR lands.
    const inPlace = hadPosition
    if (!inPlace && painted)
      painted.setAttribute('style', restore)
    if (!inPlace)
      painted = null

    const element = painted
    const style = restore
    try { await context.commit(next, label, { keepSelection: inPlace, baseline: startBase }) }
    catch (error) {
      if (element) element.setAttribute('style', style)
      reportError(error)
    }
    preview.value = null
    target = null
  })

  /**
   * Escape backs out of a gesture: the element returns to where it was and
   * nothing is written. Every editor offers this, and without it a drag that
   * has gone wrong can only be finished and then undone.
   */
  onDomEvent<KeyboardEvent>(window, 'keydown', (event) => {
    if (event.key !== 'Escape' || !armed.value)
      return

    event.preventDefault()
    event.stopImmediatePropagation()
    if (group.length) { clearGroup(true); return }
    if (painted) painted.setAttribute('style', restore)

    armed.value = false
    active.value = false
    guides.value = []
    gesture = null
    preview.value = null
    target = null
    painted = null
  }, { capture: true })

  onDomEvent(window, 'pointercancel', () => {
    if (group.length) { clearGroup(true); return }
    if (!armed.value) return
    if (painted) painted.setAttribute('style', restore)
    armed.value = false
    active.value = false
    guides.value = []
    preview.value = null
    gesture = null
    target = null
    painted = null
  })

  /**
   * Keeps a sliver of the element on the canvas. An element dropped entirely
   * outside is invisible and, because the slide clips its overflow, impossible
   * to click and drag back: only undo or hand-editing would recover it.
   */
  function clampToCanvas(box: Box): Box {
    const width = canvas.slideWidth.value
    const height = canvas.slideHeight.value
    return {
      ...box,
      x: Math.min(Math.max(box.x, MIN_ON_CANVAS - box.w), width - MIN_ON_CANVAS),
      y: Math.min(Math.max(box.y, MIN_ON_CANVAS - box.h), height - MIN_ON_CANVAS),
    }
  }

  function scaledFont(font: number, width: number) {
    return Math.round(font * width / startBox.w * 100) / 100
  }

  function paint(box: Box, rotate: number) {
    if (!painted || !document.contains(painted)) return

    // The box is in slide coordinates, which is what the gesture, the guides
    // and the snapping all work in. What is painted has to be in the
    // coordinates the element is actually positioned against. Inside a layout
    // that positions its own panes those differ, and painting the slide figure
    // put the block a pane's width to the left of the pointer, where it stayed
    // until a reload rendered it from the Markdown at the place it really was.
    const origin = canvas.originOf(painted)
    painted.style.left = `${box.x - origin.x}px`
    painted.style.top = `${box.y - origin.y}px`
    painted.style.width = `${box.w}px`
    if (formulaFont) painted.style.fontSize = scaledFont(formulaFont, box.w) + 'px'
    if (!autoHeight || gesture?.type === 'resize' && !formulaFont && /[ns]/.test(gesture.handle))
      painted.style.height = `${box.h}px`
    painted.style.transform = rotate ? `rotate(${rotate}deg)` : ''
    painted.style.transformOrigin = 'center center'
  }

  function collectOthers(selected: HTMLElement[], no: number): Box[] {
    const content = context.getContent()
    const elements = new Set(mappedElements(no).map(el => geometryElement(describeTarget(el, no, content), content)))
    return [...elements].filter(el => !selected.some(self => el === self || el.contains(self) || self.contains(el)))
      .map(el => canvas.boxOf(el))
  }

  return {
    active,
    armed,
    guides,
    preview,
    startMove: (event: PointerEvent) => start(event, { type: 'move' }),
    startResize: (event: PointerEvent, handle: ResizeHandle) => start(event, { type: 'resize', handle }),
    startRotate: (event: PointerEvent) => start(event, { type: 'rotate' }),
  }
}

/** Smallest an element may be dragged to, in canvas units. */
const MIN_SIZE = 16

/**
 * Resizes a box by one of its handles.
 *
 * The edge opposite the handle is an anchor: it must not move, whatever happens
 * to the size. Setting the position from the raw pointer delta and clamping the
 * size afterwards broke that, so dragging a west or north handle past the
 * minimum, or holding Shift to keep the ratio, slid the element sideways
 * instead of resizing it in place.
 */
export function resize(box: Box, handle: ResizeHandle, dx: number, dy: number, keepRatio: boolean, rotate = 0): Box {
  const right = box.x + box.w
  const bottom = box.y + box.h

  let w = box.w
  let h = box.h
  if (handle.includes('e'))
    w = box.w + dx
  if (handle.includes('w'))
    w = box.w - dx
  if (handle.includes('s'))
    h = box.h + dy
  if (handle.includes('n'))
    h = box.h - dy

  if (keepRatio && box.w > 0 && box.h > 0) {
    const ratio = box.w / box.h
    if (handle === 'n' || handle === 's')
      w = h * ratio
    else
      h = w / ratio
  }

  if (keepRatio && box.w > 0 && box.h > 0) {
    const ratio = box.w / box.h
    w = Math.max(MIN_SIZE, MIN_SIZE * ratio, w)
    h = w / ratio
  }
  else {
    w = Math.max(MIN_SIZE, w)
    h = Math.max(MIN_SIZE, h)
  }

  const x = handle.includes('w') ? right - w : box.x
  const y = handle.includes('n') ? bottom - h : box.y
  if (!rotate) return { x, y, w, h }
  const dxCentre = x + w / 2 - box.x - box.w / 2
  const dyCentre = y + h / 2 - box.y - box.h / 2
  const a = rotate * Math.PI / 180
  return {
    x: box.x + box.w / 2 + dxCentre * Math.cos(a) - dyCentre * Math.sin(a) - w / 2,
    y: box.y + box.h / 2 + dxCentre * Math.sin(a) + dyCentre * Math.cos(a) - h / 2,
    w, h,
  }
}
