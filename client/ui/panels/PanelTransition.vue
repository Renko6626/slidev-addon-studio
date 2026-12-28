<script setup lang="ts">
import { useDynamicSlideInfo } from '@slidev/client/composables/useSlideInfo.ts'
import { computed } from 'vue'
import { action, t } from '../../i18n'
import type { MessageKey } from '../../i18n'
import { useStudio } from '../../context'
import StudioIcon from '../parts/StudioIcon.vue'

const props = defineProps<{ ribbon?: boolean, disabled?: boolean }>()
const studio = useStudio()
const { info } = useDynamicSlideInfo(computed(studio.no))
const isHeadmatter = computed(() => info.value?.source.index === 0 && !info.value.importChain?.length)
const hint = computed(() => t(isHeadmatter.value ? 'transitionDeckHint' : 'transitionLeavingHint'))
async function setTransition(value: string) {
  if (props.disabled || !info.value || value === current.value) return
  await studio.setFrontmatter({ transition: value || null }, action('actionSetTransition'))
}
const transitions = computed<{ value: string, label: MessageKey, icon: string }[]>(() => [
  { value: '', label: isHeadmatter.value ? 'default' : 'transitionInherit', icon: 'slides' },
  { value: 'none', label: 'transitionNone', icon: 'minus' },
  { value: 'fade', label: 'transitionFade', icon: 'transition-fade' },
  { value: 'fade-out', label: 'transitionFadeOut', icon: 'transition-fade-out' },
  { value: 'slide-left', label: 'transitionLeft', icon: 'back' },
  { value: 'slide-right', label: 'transitionRight', icon: 'forward' },
  { value: 'slide-up', label: 'transitionUp', icon: 'up' },
  { value: 'slide-down', label: 'transitionDown', icon: 'down' },
  { value: 'view-transition', label: 'transitionView', icon: 'fit' },
])
const current = computed(() => studio.frontmatter().transition ?? '')
const custom = computed(() => {
  if (transitions.value.some(preset => preset.value === current.value)) return ''
  return typeof current.value === 'string' ? current.value : JSON.stringify(current.value)
})
</script>

<template>
  <section :class="ribbon ? 'studio-command-group' : 'studio-section'">
    <h3 v-if="!ribbon" class="studio-section__title">{{ t('slideTransition') }}</h3>
    <fieldset class="studio-transition-gallery" :class="{ 'studio-transition-gallery--ribbon': ribbon }" :disabled="disabled || !info" :aria-label="t('slideTransition')">
      <button v-for="preset in transitions" :key="preset.value" class="studio-transition-preset"
        :aria-pressed="current === preset.value" :title="t(preset.label)" @click="setTransition(preset.value)">
        <span class="studio-transition-preset__icon"><StudioIcon :name="preset.icon" :size="20" /></span>
        <span>{{ t(preset.label) }}</span>
      </button>
      <span v-if="custom" class="studio-transition-custom" :title="t('transitionCustom', { value: custom })">{{ t('transitionCustom', { value: custom }) }}</span>
    </fieldset>
    <span v-if="ribbon" class="studio-command-group__label" :title="hint">{{ t(isHeadmatter ? 'transitionDeck' : 'transitionLeaving') }}</span>
    <p v-else class="studio-hint">{{ hint }}</p>
  </section>
</template>
