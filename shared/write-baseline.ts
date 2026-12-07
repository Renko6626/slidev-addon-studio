/** Exact source identity captured when an edit starts. */
export interface WriteBaseline {
  filepath: string
  index: number
  raw: string
}

/** Revision and source position from Slidev's lightweight page table. */
export interface DeckBaseline {
  filepath: string
  index: number
  revision: string
  start: number
}
