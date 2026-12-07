<script setup lang="ts">
import { t } from '../../i18n'
import { useNav } from '@slidev/client'
import { useLocalStorage } from '@vueuse/core'
import { computed, nextTick, ref, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import { useDeckRecovery } from '../../composables/useDeckRecovery'
import { useDeckActions } from '../../composables/useDeckActions'
import { onDomEvent } from '../../composables/useDomEvent'
import { busy, editing, library } from '../../state'
import { useStudio } from '../../context'
import SlideThumbnail from '../parts/SlideThumbnail.vue'
import StudioIcon from '../parts/StudioIcon.vue'

const studio = useStudio()
const nav = useNav()
const { duplicate, remove, move, baseline } = useDeckActions()
const recovery = useDeckRecovery()
const recoveryOpen = ref(false)

function toggleRecovery() {
  recoveryOpen.value = !recoveryOpen.value
  if (recoveryOpen.value) void recovery.refresh()
}

watch(() => nav.slides.value, () => {
  if (recoveryOpen.value) void recovery.refresh()
})
const slides = computed(() => nav.slides.value)
const showThumbnails = useLocalStorage('slidev-studio:slide-thumbnails', true)
const list = ref<HTMLElement | null>(null)
const { width } = useElementSize(list)
const thumbnailWidth = computed(() => Math.max(80, width.value - 48))

function titleOf(slide: (typeof nav.slides.value)[number]) {
  const plain = slide.meta.slide.title?.replace(/<[^>]*>/g, '').trim()
  return plain || slide.meta.slide.frontmatter.layout || t('untitled')
}

watch(() => studio.no(), async () => {
  await nextTick()
  list.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
}, { immediate: true })

function go(no: number) {
  if (!editing.value && !busy.value)
    nav.go(no)
}

/*
 * Dragging a slide is the natural way to reorder one, and clicking an arrow
 * eleven times is not. The drop target is tracked per row so the list shows
 * where the slide will land.
 */
const dragging = ref<{ no: number, base: ReturnType<typeof baseline> } | null>(null)
const over = ref<number | null>(null)

function onDragStart(no: number) {
  dragging.value = { no, base: baseline(no) }
}

function onDragOver(no: number) {
  if (dragging.value !== null && dragging.value.no !== no)
    over.value = no
}

async function onDrop(no: number) {
  const from = dragging.value
  dragging.value = null
  over.value = null
  if (from === null || from.no === no)
    return
  await move(from.no, no, from.base)
}

onDomEvent(window, 'dragend', () => {
  dragging.value = null
  over.value = null
})
</script>

<template>
  <div class="studio-filmstrip">
    <div class="studio-filmstrip__heading">
      <strong>{{ t('slides') }}</strong>
      <button class="studio-icon-button" :aria-pressed="showThumbnails" :title="t('showThumbnails')" @click="showThumbnails = !showThumbnails">
        <StudioIcon :name="showThumbnails ? 'slides' : 'flow'" />
      </button>
    </div>
    <div ref="list" class="studio-filmstrip__list" :aria-label="t('slides')">
      <div
        v-for="slide in slides" :key="slide.no" class="studio-slide-item"
        :class="{ 'is-current': slide.no === studio.no(), 'is-over': over === slide.no, 'is-dragging': dragging?.no === slide.no }"
        @dragover.prevent="onDragOver(slide.no)" @drop.prevent="onDrop(slide.no)"
      >
        <span class="studio-slide-item__no">{{ slide.no }}</span>
        <button
          class="studio-slide-item__preview" :aria-current="slide.no === studio.no()"
          :aria-label="`${slide.no}: ${titleOf(slide)}`" :disabled="editing || busy"
          :draggable="!editing && !busy && slide.no !== 1" @click="go(slide.no)" @dragstart="onDragStart(slide.no)"
          @keydown.down.prevent="go(Math.min(slide.no + 1, slides.length))"
          @keydown.up.prevent="go(Math.max(1, slide.no - 1))"
        >
          <SlideThumbnail v-if="showThumbnails" :route="slide" :width="thumbnailWidth" />
          <span class="studio-slide-item__title">{{ titleOf(slide) }}</span>
        </button>
        <span class="studio-slide-item__actions">
          <button class="studio-icon-button" :title="t('duplicateSlide')" :disabled="busy || editing" @click="duplicate(slide.no)"><StudioIcon name="copy" :size="14" /></button>
          <button class="studio-icon-button" :title="slide.no === 1 ? t('firstSlideProtected') : t('deleteSlide')" :disabled="busy || editing || slide.no === 1" @click="remove(slide.no)"><StudioIcon name="trash" :size="14" /></button>
        </span>
      </div>
    </div>
    <div class="studio-page-recovery">
      <button class="studio-button" :aria-expanded="recoveryOpen" @click="toggleRecovery">
        {{ t('showPageRecovery') }} {{ recoveryOpen ? '▴' : '▾' }}
      </button>
      <div v-if="recoveryOpen" class="studio-page-recovery__contents">
        <button class="studio-button" :disabled="recovery.loading.value || busy || editing" @click="recovery.refresh">
          {{ t('refreshPageRecovery') }}
        </button>
        <template v-if="recovery.state.value.deleted">
          <span class="studio-page-recovery__title" :title="recovery.state.value.deleted.filepath">{{ recovery.state.value.deleted.title || t('untitled') }}</span>
          <button class="studio-button" :disabled="busy || editing" @click="recovery.restore(recovery.state.value.deleted)">
            {{ t('restoreDeletedSlide') }}
          </button>
          <details class="studio-deleted-source">
            <summary>{{ t('deletedSlideSource') }}</summary>
            <code>{{ recovery.state.value.deleted.filepath }}:{{ recovery.state.value.deleted.line }}</code>
            <p class="studio-hint">{{ t('deletedSlideSourceHint') }}</p>
            <textarea readonly spellcheck="false" :aria-label="t('deletedSlideSource')" :value="recovery.state.value.deleted.raw" />
          </details>
        </template>
        <strong v-if="recovery.state.value.hidden.length">{{ t('hiddenSlides') }}</strong>
        <div v-for="page in recovery.state.value.hidden" :key="page.filepath + ':' + page.index" class="studio-page-recovery__row">
          <span class="studio-page-recovery__title">
            {{ page.title || t('untitled') }}
            <code :title="page.filepath + ':' + page.line">{{ page.filepath.split(/[\\/]/).pop() }}:{{ page.line }}</code>
          </span>
          <button class="studio-button" :disabled="busy || editing" @click="recovery.unhide(page)">{{ t('unhideSlide') }}</button>
        </div>
        <span v-if="!recovery.loading.value && !recovery.state.value.deleted && !recovery.state.value.hidden.length">{{ t('noRecoverableSlides') }}</span>
      </div>
    </div>
    <div class="studio-filmstrip__footer">
      <button class="studio-button" :title="t('pagePresetsHint')" :disabled="busy || editing" @click="library = library === 'pagePresets' ? null : 'pagePresets'"><StudioIcon name="plus" />{{ t('newSlide') }} ▾</button>
    </div>
  </div>
</template>

<style scoped>
.studio-page-recovery { padding: 8px 12px; border-top: 1px solid var(--studio-border); }
.studio-page-recovery > button { width: 100%; justify-content: center; }
.studio-page-recovery__contents { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; max-height: 180px; overflow: auto; }
.studio-page-recovery__row { display: flex; align-items: center; gap: 6px; }
.studio-page-recovery__title { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.studio-page-recovery__title code { display: block; overflow: hidden; text-overflow: ellipsis; font-size: 11px; }
.studio-deleted-source { overflow-wrap: anywhere; }
.studio-deleted-source textarea { width: 100%; min-height: 6em; }
</style>
