<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useStudio } from '../context'
import { t } from '../i18n'
import { notesVisible, reportError } from '../state'
import StudioIcon from './parts/StudioIcon.vue'

const studio = useStudio()
const draft = shallowRef<{ base: ReturnType<typeof studio.baseline>, text: string } | null>(null)
const dirty = computed(() => draft.value !== null)
const note = computed({
  get: () => draft.value?.text ?? studio.note(),
  set(text: string) {
    const base = draft.value?.base ?? studio.baseline()
    draft.value = { base, text }
  },
})
const saving = ref(false)
let pending: Promise<void> | null = null
function apply() {
  if (pending) return pending
  const current = draft.value
  if (!current) return Promise.resolve()
  saving.value = true
  pending = studio.setNote(current.text, current.base).then(() => {
    if (draft.value === current) draft.value = null
  }).finally(() => { saving.value = false; pending = null })
  return pending
}
defineExpose({ apply, dirty })
</script>

<template>
  <section class="studio-notes">
    <header><label for="studio-note">{{ t('presenterNotes') }}</label><button v-if="dirty" :disabled="saving" @mousedown.prevent @click="draft = null">{{ t('cancelEdit') }}</button><button class="studio-icon-button" :title="t('hideNotes')" @click="notesVisible = false"><StudioIcon name="close" :size="14" /></button></header>
    <textarea id="studio-note" v-model="note" :readonly="saving" :disabled="!studio.sourceReady()" :placeholder="t('notesPlaceholder')" spellcheck="false" @change="apply().catch(reportError)" />
  </section>
</template>
