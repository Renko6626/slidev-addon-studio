import type { ResolvedSlidevOptions, SlideInfo, SlidevMarkdown } from '@slidev/types'
import type { WriteBaseline } from '../shared/write-baseline'
import { randomUUID } from 'node:crypto'
import { accessSync, chmodSync, constants, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { StudioError } from '../shared/errors'
import { splitDeck } from './slide-source'

// A successful in-place edit may precede Slidev's asynchronous file watcher.
// Keep the exact bytes we wrote, without mutating the data HMR compares.
interface PendingWrite { latest: string, known: Set<string> }
const pending = new WeakMap<ResolvedSlidevOptions, Map<string, PendingWrite>>()

interface CheckedFile { markdown: SlidevMarkdown, raw: string, pending?: PendingWrite }

export function sourceConflict(): never {
  throw new StudioError('sourceConflict', 'Slide source changed. Refresh the source and retry the edit.')
}

export function locate(options: ResolvedSlidevOptions, no: number): SlideInfo {
  const slide = Number.isInteger(no) && options.data.slides[no - 1]
  if (!slide)
    throw new StudioError('slideNotFound', `Slide ${no} does not exist (deck has ${options.data.slides.length})`, { number: no, total: options.data.slides.length })
  return slide
}

/** Check loaded file snapshots too: changes in other files can shift page numbers. */
export function checkedFiles(options: ResolvedSlidevOptions) {
  let writes = pending.get(options)
  if (!writes) pending.set(options, writes = new Map())
  const files = new Map<string, CheckedFile>()
  for (const markdown of Object.values(options.data.markdownFiles)) {
    const raw = readFileSync(markdown.filepath, 'utf8')
    const previous = writes.get(markdown.filepath)
    if (raw === markdown.raw)
      writes.delete(markdown.filepath)
    else if (!previous || previous.latest !== raw || !previous.known.has(markdown.raw))
      sourceConflict()
    files.set(markdown.filepath, { markdown, raw, pending: writes.get(markdown.filepath) })
  }
  return files
}

export function checkBaseline(slide: SlideInfo, base: WriteBaseline, files: ReturnType<typeof checkedFiles>) {
  const { filepath, index } = slide.source
  if (!base || base.filepath !== filepath || base.index !== index || typeof base.raw !== 'string')
    sourceConflict()
  const file = files.get(filepath)
  if (!file) sourceConflict()
  const deck = splitDeck(file.raw)
  const current = deck.slides[index]
  if (!current || current.raw !== base.raw)
    sourceConflict()
  if (file.raw === file.markdown.raw && slide.source.raw !== base.raw)
    sourceConflict()
  return { ...file, deck, current }
}

export function writeChecked(options: ResolvedSlidevOptions, filepath: string, raw: string, output: string, files: ReturnType<typeof checkedFiles>, sameMapping: boolean) {
  if (raw === output) return
  // Stage beside the actual target: a failed write must not truncate the
  // author's file, and replacing a symlink would detach it from its target.
  const target = realpathSync(filepath)
  accessSync(target, constants.W_OK)
  const temporary = join(dirname(target), `.studio-${randomUUID()}.tmp`)
  try {
    const mode = statSync(target).mode & 0o777
    writeFileSync(temporary, output, { flag: 'wx', mode })
    chmodSync(temporary, mode) // Preserve shared-project modes regardless of umask.
    for (const [path, file] of files) {
      if (readFileSync(path, 'utf8') !== file.raw) sourceConflict()
    }
    renameSync(temporary, target)
  }
  finally { rmSync(temporary, { force: true }) }
  const file = files.get(filepath)!
  const writes = pending.get(options)!
  if (sameMapping) {
    const known = file.pending?.known ?? new Set([file.markdown.raw])
    known.add(output)
    writes.set(filepath, { latest: output, known })
  }
  else {
    writes.delete(filepath)
  }
}
