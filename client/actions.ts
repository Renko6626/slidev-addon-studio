import { selectionIsCurrent } from './selection-target'
import { action, t, targetLabel, targetName } from './i18n'
import type { StudioContext } from './context'
import type { SourceRange, StudioTarget } from './types'
import { positionedUnit, readDrag, removeDrag, writeDrag } from './md/drag'
import { duplicateListItem, getBlock, listItemUnit, moveBlock, moveListItem, removeBlock, replaceBlock, toLines } from './md/lines'
import { captureBlock, insertCopiedBlock } from './md/clipboard'
import { parseMarkdownTable } from './md/table-import'
import { tableFromMarkdownTable, tableSnippet } from './md/table'
import { activePanel, busy, editing, editSourceRequested, reportError, selection, selectedTargets } from './state'
import { captureBlocks, insertCopiedBlocks, movePositions, removePositions, writePositions } from './md/batch'
import { alignDeltas, distributeDeltas } from './selection-geometry'
import type { Align } from './selection-geometry'
import { readInteraction } from './md/interactions'

/**
 * What can be done to the selected block, in one place.
 *
 * The Element panel and the right-click menu offer the same handful of actions,
 * and an action that behaves differently depending on where it was invoked from
 * is a bug waiting to happen, so both call these.
 */

/**
 * The lines an arrange action owns.
 *
 * A block given a free position lives inside a `<v-drag>` wrapper, and the
 * wrapper is part of the thing on screen: reordering only the block moved it
 * out and left an empty wrapper behind, holding a position and nothing to
 * position. Moving, duplicating or deleting takes the whole wrapper.
 */
export { positionedUnit } from './md/drag'

/** Whether the block already carries a position of its own. */
export function isPositioned(content: string, range: SourceRange): boolean {
  return !!readDrag(content, range)?.pos
}

export function editText() {
  if (selection.value?.el.hasAttribute('data-studio-question-control')) return
  if (selectedTargets.value.length === 1 && (selection.value?.range || selection.value?.prop) && selection.value.element !== 'image' && selection.value.element !== 'shape')
    editing.value = true
}

export function editSource() {
  if (busy.value || editing.value || selectedTargets.value.length !== 1 || !selection.value?.range) return
  editSourceRequested.value = true
  editing.value = true
}

/** Markdown tables are source-only; this replaces one with an editable object. */
export async function importMarkdownTable(studio: StudioContext, target: StudioTarget) {
  if (busy.value || editing.value || target.kind !== 'table' || !target.range) return
  const content = studio.content()
  const block = getBlock(content, target.range)
  const parsed = parseMarkdownTable(block)
  if (!parsed) {
    reportError(new Error(t('tableImportFailed')))
    return
  }
  const no = studio.no()
  const table = tableFromMarkdownTable(parsed.columns, parsed.rows)
  const indent = block.match(/^[ \t]*/)?.[0] ?? ''
  const snippet = tableSnippet(table).replace(/^/gm, indent)
  // A component block can absorb a following Markdown block without a blank line.
  const lines = toLines(content)
  const before = lines[target.range[0] - 1]?.trim() ? '\n' : ''
  const after = lines[target.range[1]]?.trim() ? '\n' : ''
  const start = target.range[0] + Number(Boolean(before))
  const range: SourceRange = [start, start + toLines(snippet).length]
  await studio.commit(replaceBlock(content, target.range, before + snippet + after), action('actionTableImport'))
  if (studio.no() === no)
    await studio.selectInserted('StudioTable', range)
}

/** Removing a control intentionally leaves independently authored display objects. */
export function confirmQuestionRemoval(content: string, ranges: SourceRange[]): boolean {
  const removesControl = ranges.some(range => {
    const source = readInteraction(content, range)
    return source?.kind === 'question'
  })
  return !removesControl || window.confirm(t('quizDeleteControl'))
}

/** Menu actions may outlive the element they were opened for. */
function hasCurrentTarget(studio: StudioContext, target: StudioTarget) {
  if (target === selection.value && selectionIsCurrent(target, studio.no(), studio.content())) return true
  reportError(t('selectionChanged'))
  return false
}

/**
 * Lifts the block out of the document flow, where it is standing.
 *
 * Measured from what is on screen rather than from a guess, so the block does
 * not jump the moment it becomes free.
 */
export async function freePosition(studio: StudioContext, target: StudioTarget) {
  if (!hasCurrentTarget(studio, target)) return
  if (!target.range)
    return

  /*
   * A block that shares its Markdown block with siblings cannot be lifted out
   * of it.
   *
   * The position is written by wrapping the block's lines in `<v-drag>`, and
   * for one item of a list those lines sit in the middle of the list. Wrapping
   * them splices an HTML block into it, which ends the list above and starts a
   * new one below: the item is orphaned and its neighbours quietly change which
   * list, and which level, they belong to. Refusing is the only honest answer
   * until the item can be promoted out of its list first.
   */
  if (target.nested) {
    reportError(new Error(
      t('errorListPosition', { name: targetLabel(target) }),
    ))
    return
  }
  const box = studio.canvas.boxOf(target.el)
  // Written in the coordinates Slidev will read it in, which are the block's
  // own containing block rather than the slide when a layout positions its
  // panes. Without this the block jumps by the pane's offset the moment it is
  // given a position.
  const origin = studio.canvas.originOf(target.el)
  await studio.commit(
    writeDrag(studio.content(), target.range, { x: box.x - origin.x, y: box.y - origin.y, w: box.w, h: null, rotate: 0 }),
    action('actionFreePosition'),
  )
}

export async function returnToFlow(studio: StudioContext, target: StudioTarget) {
  if (!target.range)
    return
  await studio.commit(removeDrag(studio.content(), target.range), action('actionReturnFlow'))
}

/**
 * Whether reordering and duplicating apply.
 *
 * A block that shares its Markdown with siblings usually cannot be moved on its
 * own. A list item is the exception: it has its own line, and its siblings are
 * the other lines of the same list, so the two operations mean something
 * precise there. They are written by the list aware functions rather than the
 * block ones, which is what stopped an item jumping over its siblings or
 * breaking the list in two around a copy.
 */
export function canReorder(target: StudioTarget): boolean {
  return !target.nested || target.kind === 'list-item'
}

export async function duplicateBlock(studio: StudioContext, target: StudioTarget) {
  if (!hasCurrentTarget(studio, target)) return
  if (selectedTargets.value.length > 1) {
    if (editing.value || busy.value) return
    const no = studio.no()
    const copied = captureBlocks(studio.content(), selectedTargets.value.map(item => ({ range: item.range!, tag: item.tag })), { deck: '', page: no })
    const result = insertCopiedBlocks(studio.content(), copied, 20)
    await studio.commit(result.content, action('actionDuplicateBlock'))
    if (studio.no() === no) await studio.selectInsertedMany?.(result.inserted)
    return
  }
  if (!target.range || !canReorder(target) || editing.value || busy.value)
    return

  if (target.kind === 'list-item') {
    const unit = listItemUnit(studio.content(), target.range[0])
    const next = duplicateListItem(studio.content(), target.range[0])
    if (next && unit) {
      const no = studio.no()
      await studio.commit(next, action('actionDuplicateItem'))
      if (studio.no() === no)
        await studio.selectInserted(target.tag, [unit[1], unit[1] + target.range[1] - target.range[0]])
    }
    return
  }
  const no = studio.no()
  const copied = captureBlock(studio.content(), target.range, { deck: '', page: no, tag: target.tag })
  const start = target.range[0] - copied.range[0]
  const unit: SourceRange = [start, start + copied.source.split('\n').length]
  const inserted = insertCopiedBlock(studio.content(), copied, 20, unit)
  await studio.commit(inserted.content, action('actionDuplicateBlock'))
  if (studio.no() === no && await studio.selectInserted(target.tag, inserted.range))
    activePanel.value = 'inspect'
}

export async function deleteBlock(studio: StudioContext, target: StudioTarget) {
  if (!hasCurrentTarget(studio, target)) return
  if (!target.range)
    return
  const targets = selectedTargets.value
  if (!confirmQuestionRemoval(studio.content(), targets.length > 1 ? targets.map(item => item.range!) : [target.range])) return
  const unit = positionedUnit(studio.content(), target.range)
  const next = targets.length > 1 ? removePositions(studio.content(), targets.map(item => item.range!)) : removeBlock(studio.content(), unit)
  await studio.commit(next, action('actionDelete', { name: targetName(target) }), {
    onSaved: () => { if (selection.value === target) selection.value = null },
  })
}

/**
 * Moves a positioned block by a few pixels, from the keyboard.
 *
 * A block still in the flow has no position to change: where it sits is decided
 * by the text around it, and an arrow key there means the deck's own navigation,
 * which is what it keeps doing. Only a block that has been given a position of
 * its own can be nudged, which is also the only one where a pixel means
 * anything.
 */
export async function nudgeBlock(
  studio: StudioContext,
  target: StudioTarget,
  dx: number,
  dy: number,
): Promise<boolean> {
  if (!target.range)
    return false

  const content = studio.content()
  if (selectedTargets.value.length > 1) {
    await studio.commit(movePositions(content, selectedTargets.value.map(item => item.range!), dx, dy), action('actionNudge'))
    return true
  }
  const unit = positionedUnit(content, target.range)
  const drag = readDrag(content, unit)
  if (!drag?.pos)
    return false

  const pos = drag.pos
  await studio.commit(
    writeDrag(content, unit, { ...pos, x: pos.x + dx, y: pos.y + dy }),
    action('actionNudge'),
    // The numbers change, nothing else does, and rebuilding the slide for an
    // arrow key would make holding one down unusable.
    { keepSelection: true },
  )
  return true
}

export async function moveBlockBy(studio: StudioContext, target: StudioTarget, direction: -1 | 1) {
  if (!target.range)
    return

  if (target.kind === 'list-item') {
    const next = moveListItem(studio.content(), target.range[0], direction)
    // Null means there is no sibling that way, so there is nothing to do.
    if (next)
      await studio.commit(next, action('actionReorderItem'))
    return
  }
  const unit = positionedUnit(studio.content(), target.range)
  await studio.commit(moveBlock(studio.content(), unit, direction), action('actionReorderBlock'))
}

/** Align in slide coordinates; write only position deltas in each object's own context. */
export async function arrangeSelection(studio: StudioContext, operation: Align | 'distributeX' | 'distributeY') {
  const targets = selectedTargets.value
  if (targets.length < (operation.startsWith('distribute') ? 3 : 2) || busy.value || editing.value) return
  const scale = studio.canvas.scale.value
  const boxes = targets.map(target => {
    const box = target.el.getBoundingClientRect()
    return { x: box.left / scale, y: box.top / scale, w: box.width / scale, h: box.height / scale }
  })
  const deltas = operation === 'distributeX' || operation === 'distributeY'
    ? distributeDeltas(boxes, operation === 'distributeX' ? 'x' : 'y') : alignDeltas(boxes, operation)
  const content = studio.content()
  const changes = targets.flatMap((target, index) => {
    const pos = target.range && readDrag(content, target.range)?.pos
    return pos && target.range ? [{ range: target.range, pos: { ...pos, x: pos.x + deltas[index].x, y: pos.y + deltas[index].y } }] : []
  })
  await studio.commit(writePositions(content, changes), action('actionArrangeObjects'))
}
