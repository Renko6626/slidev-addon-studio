import type { DeckRecoveryState } from '../../shared/deck-recovery'
import type { WriteBaseline } from '../../shared/write-baseline'
import { ref } from 'vue'
import { useDeckActions } from './useDeckActions'
import { deckApi } from './useDeckApi'

/** Read-only list comes from the current server; deletion recovery survives a reload. */
export function useDeckRecovery() {
  const state = ref<DeckRecoveryState>({ deleted: null, hidden: [] })
  const loading = ref(false)
  const actions = useDeckActions()
  let sequence = 0

  async function refresh() {
    const request = ++sequence
    loading.value = true
    const result = await deckApi.recovery()
    if (request !== sequence) return
    if (result) state.value = result
    loading.value = false
  }

  async function restore(base: WriteBaseline) {
    const result = await actions.restore(base)
    if (result) {
      ++sequence
      state.value = result.state
      loading.value = false
    }
    else await refresh()
  }

  async function unhide(base: WriteBaseline) {
    const result = await actions.unhide(base)
    if (result) {
      ++sequence
      state.value = result.state
      loading.value = false
    }
    else await refresh()
  }

  return { state, loading, refresh, restore, unhide }
}
