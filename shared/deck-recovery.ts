import type { WriteBaseline } from './write-baseline'

export interface RecoverablePage extends WriteBaseline {
  title?: string
  line: number
}

export interface HiddenPage extends RecoverablePage {
  flags: ('hide' | 'disabled')[]
}

export interface DeckRecoveryState {
  deleted: RecoverablePage | null
  hidden: HiddenPage[]
}

export type DeckRecoveryAction =
  | { action: 'restore', base: WriteBaseline }
  | { action: 'unhide', base: WriteBaseline }

export interface DeckRecoveryResult {
  ok: true
  /** Not every recovered source is rendered (e.g. outside a src range). */
  source: (WriteBaseline & { revision: string }) | null
  state: DeckRecoveryState
}
