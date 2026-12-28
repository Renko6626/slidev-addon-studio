<script setup lang="ts">
import type { SourceRange, StudioTarget } from '../types'
import type { SlideSourceBaseline } from '../composables/useSlideSource'
import { computed, onMounted, ref, watch } from 'vue'
import { useElementBounding, useWindowSize } from '@vueuse/core'
import { FORMULA_DEFAULTS, renderFormula } from '../../shared/formula'
import { useStudio } from '../context'
import { slideElement } from '../dom'
import { action, t } from '../i18n'
import { appendElement } from '../md/elements'
import { formulaSnippet, pastedFormula, patchFormula, readFormula } from '../md/formula'
import { activePanel, inspectorVisible, reportError } from '../state'
import '../../styles/formula.css'

const props = defineProps<{ target: StudioTarget | null, baseline: SlideSourceBaseline, saving: boolean }>()
const emit = defineEmits<{ apply: [], cancel: [] }>()
const studio = useStudio()
const original = studio.content()
const target = props.target
const formula = target?.range ? readFormula(original, target.range) : FORMULA_DEFAULTS
const draft = ref(formula?.latex ?? '')
const error = ref('')
const preview = ref('')
const input = ref<HTMLTextAreaElement>()
const panel = ref<HTMLElement>()
const live = ref<HTMLElement>()
const page = slideElement(props.baseline.no)
const host = target?.el ?? page?.querySelector<HTMLElement>('.slidev-layout') ?? page
const width = Math.round(studio.canvas.slideWidth.value * 0.46)
const position = { x: Math.round((studio.canvas.slideWidth.value - width) / 2), y: Math.round(studio.canvas.slideHeight.value / 2 - 25), w: width, h: null, rotate: 0 }
const newStyle = {
  left: position.x + 'px', top: position.y + 'px', width: width + 'px',
  fontSize: FORMULA_DEFAULTS.fontSize + 'px', textAlign: FORMULA_DEFAULTS.align,
}

// Only the draft is teleported into the slide. Vue restores the original on
// cancellation, even if the selection or the entire page changed in the meantime.
watch(draft, value => {
  const result = renderFormula(value, formula?.displayMode ?? true)
  error.value = !value.trim() ? t('formulaEmpty') : result.error
  if (!error.value) preview.value = result.html
}, { immediate: true })
const bounds = useElementBounding(live)
const { height: panelHeight } = useElementBounding(panel)
const viewport = useWindowSize()
const panelStyle = computed(() => {
  const w = Math.min(486, viewport.width.value - 16)
  const h = panelHeight.value || 250
  const left = Math.min(viewport.width.value - w - 8, bounds.left.value + (bounds.width.value - w) / 2)
  const below = bounds.bottom.value + 14
  const above = bounds.top.value - h - 14
  const top = below + h <= viewport.height.value - 8 ? below : Math.max(8, above)
  return { left: Math.max(8, left) + 'px', top: Math.min(top, Math.max(8, viewport.height.value - h - 8)) + 'px', width: w + 'px' }
})

onMounted(() => {
  if (!formula || target && (target.sourceSnapshot !== original || target.no !== props.baseline.no)) {
    reportError(t(!formula ? 'formulaDynamic' : 'selectionChanged'))
    emit('cancel')
    return
  }
  input.value?.focus({ preventScroll: true })
  if (!target) input.value?.select()
})

const templates = computed(() => [
  ['a/b', '\\frac{a}{b}'], ['√x', '\\sqrt{x}'], ['xⁿ', 'x^{n}'], ['xₙ', 'x_{n}'],
  ['∑', '\\sum_{i=1}^{n} x_i'], ['∫', '\\int_{a}^{b} f(x)\\,dx'],
  ['lim', '\\lim_{x\\to 0}\\frac{\\sin x}{x}'],
  [t('formulaMatrix'), '\\begin{bmatrix}\na & b \\\\\nc & d\n\\end{bmatrix}'],
  [t('formulaCases'), '\\begin{cases}\nx & x\\ge 0 \\\\\n-x & x<0\n\\end{cases}'],
  [t('formulaAligned'), '\\begin{aligned}\ny &= (x+1)^2 \\\\\n  &= x^2+2x+1\n\\end{aligned}'],
])
const symbols = [
  ['α', 'alpha'], ['β', 'beta'], ['γ', 'gamma'], ['θ', 'theta'], ['λ', 'lambda'], ['μ', 'mu'],
  ['π', 'pi'], ['σ', 'sigma'], ['Δ', 'Delta'], ['∞', 'infty'], ['±', 'pm'], ['×', 'times'],
  ['·', 'cdot'], ['≤', 'le'], ['≥', 'ge'], ['≠', 'ne'], ['≈', 'approx'], ['→', 'to'],
  ['∂', 'partial'], ['∇', 'nabla'], ['∈', 'in'], ['ℝ', 'mathbb{R}'],
]
function insert(text: string) {
  const el = input.value
  if (!el || props.saving) return
  el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end')
  draft.value = el.value
  el.focus({ preventScroll: true })
}
function paste(event: ClipboardEvent) {
  const text = event.clipboardData?.getData('text/plain')
  if (!text) return
  const latex = pastedFormula(text)
  if (latex === text) return
  event.preventDefault()
  insert(latex)
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing || props.saving) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('cancel')
  }
  else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    if (!error.value) emit('apply')
  }
}

async function apply() {
  if (error.value) throw new Error(error.value)
  if (!formula || studio.no() !== props.baseline.no || studio.content() !== original)
    throw new Error(t('sourceChanged'))
  if (target?.range) {
    const content = patchFormula(original, target.range, { latex: draft.value })
    if (content !== original)
      await studio.commit(content, action('editFormula'), { baseline: props.baseline })
  }
  else {
    const snippet = formulaSnippet(draft.value, position)
    const inserted = original.trim() ? appendElement(original, snippet) : { content: snippet, range: [0, 1] as SourceRange }
    await studio.commit(inserted.content, action('actionInsert', { name: { key: 'formula' } }), { baseline: props.baseline })
    if (studio.no() !== props.baseline.no) return
    await studio.selectInserted('StudioFormula', inserted.range)
  }
  activePanel.value = 'inspect'
  inspectorVisible.value = true
}
defineExpose({ apply })
</script>

<template>
  <Teleport v-if="host && formula" :to="host">
    <div ref="live" class="studio-formula-live" :class="{ 'studio-formula studio-formula-new': !target }"
      :style="target ? undefined : newStyle" v-html="preview" />
  </Teleport>
  <section ref="panel" class="studio-inline studio-formula-editor" role="dialog" :aria-label="t('editFormula')" :style="panelStyle" @keydown.stop="keydown">
    <div class="studio-formula-header">
      <strong>LaTeX</strong>
      <span>{{ t('formulaHint') }}</span>
      <button class="studio-button" :disabled="saving" @click="emit('cancel')">{{ t('cancelEdit') }}</button>
      <button class="studio-button studio-formula-apply" :disabled="saving || !!error" :title="t('applyShortcut')" @click="emit('apply')">{{ t('apply') }}</button>
    </div>
    <fieldset :disabled="saving" class="studio-formula-tools" :aria-label="t('formulaTemplates')">
      <button v-for="[label, tex] in templates" :key="label" :title="tex" :aria-label="tex" @mousedown.prevent @click="insert(tex)">{{ label }}</button>
    </fieldset>
    <fieldset :disabled="saving" class="studio-formula-tools studio-formula-symbols" :aria-label="t('formulaSymbols')">
      <button v-for="[label, command] in symbols" :key="command" :title="'\\' + command" @mousedown.prevent @click="insert('\\' + command + ' ')">{{ label }}</button>
    </fieldset>
    <textarea ref="input" v-model="draft" rows="4" spellcheck="false" :readonly="saving" :aria-invalid="!!error" :aria-label="t('editFormula')" @paste="paste" />
    <p v-if="error" class="studio-file-error" role="alert">{{ error }}</p>
  </section>
</template>

<style>
.studio-formula:has(> .studio-formula-live) > span { display: none; }
.studio-formula-live { outline: 1px dashed #4f8cff; outline-offset: 4px; pointer-events: none; }
.studio-formula-new { position: absolute; z-index: 101; }
.studio-formula-editor { padding: 10px; max-height: calc(100vh - 16px); overflow: auto; min-width: 0; }
.studio-formula-header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.studio-formula-header span { flex: 1; color: var(--studio-text-dim); font-size: 11px; }
.studio-formula-editor .studio-formula-apply { background: var(--studio-accent); color: white; }
.studio-formula-tools { display: flex; flex-wrap: wrap; gap: 3px; padding: 0; margin: 5px 0; border: none; min-width: 0; }
.studio-formula-tools button { flex: 1; min-width: 34px; border-radius: 4px; padding: 4px; background: var(--studio-bg-soft); font: 16px Georgia, serif; }
.studio-formula-tools:not(.studio-formula-symbols) button:nth-last-child(-n+3) { flex: 1.5; min-width: max-content; font: inherit; font-size: 12px; }
.studio-formula-symbols { display: grid; grid-template-columns: repeat(11, minmax(0, 1fr)); }
.studio-formula-symbols button { min-width: 0; background: transparent; }
.studio-formula-tools button:hover { background: var(--studio-accent-soft); color: var(--studio-accent); }
.slidev-studio .studio-formula-editor textarea { display: block; background: var(--studio-bg-soft); border-radius: 4px; font-size: 14px; }
.studio-formula-editor p { margin: 6px 0 0; overflow-wrap: anywhere; }
</style>
