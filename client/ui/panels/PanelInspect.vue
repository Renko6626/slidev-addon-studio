<script setup lang="ts">
import { useNav } from '@slidev/client'
import { useDynamicSlideInfo } from '@slidev/client/composables/useSlideInfo.ts'
import { capabilityLabel, isStringField } from '../../selection-capability'
import { selectionSource } from '../../source-context'
import { readComponentString, writeComponentString } from '../../md/component-fields'
import { componentFieldElement } from '../../component-fields'
import { useImageInsertion } from '../../composables/useImageInsertion'
import { action, t, targetLabel } from '../../i18n'
import { catalogDescription } from '../../i18n/catalog'
import { computed, ref, watch } from 'vue'
import { configs } from '@slidev/client/env.ts'
import { useCatalog } from '../../composables/useCatalog'
import { useStudio } from '../../context'
import { readProp, writeProp } from '../../md/props'
import { readDrag, writeDrag } from '../../md/drag'
import { sourceEditLabel } from '../../source-label'
import { readElement, resizeElement } from '../../md/elements'
import { getBlock } from '../../md/lines'
import { canStyle, readClasses, writeClasses } from '../../md/classes'
import { canDuplicate, editSource, importDisplayMath, importMarkdownTable, deleteBlock, duplicateBlock, freePosition } from '../../actions'
import { busy, editing, editComponentField, selectedComponentField, activePanel, missed, reportError, selection, selectedTargets } from '../../state'
import PropField from '../parts/PropField.vue'
import StudioField from '../parts/StudioField.vue'
import StudioIcon from '../parts/StudioIcon.vue'
import ShapeFields from '../parts/ShapeFields.vue'
import ImageElementFields from '../parts/ImageElementFields.vue'
import TextBoxFields from '../parts/TextBoxFields.vue'
import ArrangeSelection from '../parts/ArrangeSelection.vue'
import InteractionFields from '../parts/InteractionFields.vue'
import MediaFields from '../parts/MediaFields.vue'
import FormulaFields from '../parts/FormulaFields.vue'
import TableFields from '../parts/TableFields.vue'
import { usesAutoHeight } from '../../selection-target'
import { conversionSource } from '../../md/formula'
import { readInteraction } from '../../md/interactions'

/**
 * The properties panel: where the selected block lives, how it is styled, and
 * the raw Markdown behind it. Every control writes the smallest possible edit
 * back to the slide.
 */
const studio = useStudio()
const { components } = useCatalog()
const images = useImageInsertion()
const { info } = useDynamicSlideInfo(useNav().currentSlideNo)
const access = computed(studio.capability)
const location = computed(() => selectionSource(info.value, access.value === 'stale' ? null : selection.value?.range ?? null))
const fieldName = computed(() => selectedComponentField.value?.name)


const element = computed(() => selection.value?.range ? readElement(studio.content(), selection.value.range) : null)
const range = computed(() => selection.value?.range ?? null)
const canConvertFormula = computed(() => selection.value?.kind === 'math' && range.value && !!conversionSource(studio.content(), range.value))
const interaction = computed(() => !!range.value && !!readInteraction(studio.content(), range.value))

/** Whether this block can carry a class at all, in Markdown or as an attribute. */
const styleable = computed(() => !!range.value && canStyle(studio.content(), range.value, !!configs.mdc))

/**
 * The catalog entry behind the selected tag, if it is a component. That is
 * where the prop list, its labels and its options come from, so a component
 * gets a real form rather than a text box full of markup.
 */
const component = computed(() => {
  const tag = selection.value?.tag
  return tag ? components.find(c => c.name === tag) ?? null : null
})

const editableProps = computed(() => component.value?.props.filter(p => !p.hidden && (!fieldName.value || p.name === fieldName.value)) ?? [])

function stringField(prop: (typeof editableProps.value)[number]) {
  return isStringField(component.value, prop)
}
function fieldValue(prop: (typeof editableProps.value)[number]) {
  return stringField(prop) && range.value ? readComponentString(studio.content(), range.value, prop) : undefined
}
function openField(prop: (typeof editableProps.value)[number]) {
  const owner = selection.value
  if (!owner?.range || busy.value || editing.value) return
  editComponentField.value = { owner, prop, element: componentFieldElement(owner, prop.name) }
  editing.value = true
}
function fieldImage(prop: (typeof editableProps.value)[number], file: boolean) {
  if (selection.value) images.forField(selection.value, prop, file)
}

function valueOf(prop: (typeof editableProps.value)[number]) {
  const field = fieldValue(prop)
  if (field) return field.editable ? field.value : null
  return range.value ? readProp(studio.content(), range.value, prop) : null
}

/**
 * Bumped when a prop write leaves the source untouched, to rebuild the fields.
 *
 * A refused write, such as clearing a prop the component requires, leaves the
 * Markdown as it was, so Vue sees the same bound value and the field goes on
 * showing what was typed: the panel then claims a value the deck does not have.
 * Only that case rebuilds. Doing it after every write threw focus out of the
 * form on each keystroke's worth of change, which stopped Tab walking it.
 */
const revision = ref(0)

async function setProp(prop: (typeof editableProps.value)[number], value: string | boolean | null) {
  if (!range.value || busy.value || editing.value)
    return

  const before = studio.content()
  const next = stringField(prop) ? typeof value === 'string' ? writeComponentString(before, range.value, prop, value) : before : writeProp(before, range.value, prop, value)
  await studio.commit(next, action('actionSet', { name: prop.name }))
  if (next === before)
    revision.value += 1
}
const block = computed(() => (range.value ? getBlock(studio.content(), range.value) : ''))
const drag = computed(() => (range.value ? readDrag(studio.content(), range.value) : null))
const pos = computed(() => drag.value?.pos ?? null)

const classes = ref('')
watch([block, range], () => {
  classes.value = range.value ? readClasses(studio.content(), range.value) : ''
}, { immediate: true })

/** An emptied height means "size to content", which is `null`, not zero. */
async function setPos(field: 'x' | 'y' | 'w' | 'h' | 'rotate', value: number | null) {
  if (!range.value || !pos.value || busy.value || editing.value)
    return
  if (element.value) {
    await studio.commit(resizeElement(studio.content(), range.value, field, value), action('actionSetPosition'))
    return
  }
  await studio.commit(
    writeDrag(studio.content(), range.value, { ...pos.value, [field]: value }),
    action('actionSetPosition'), { keepSelection: true },
  )
}

async function toFreePosition() {
  if (selection.value)
    await freePosition(studio, selection.value)
}

async function convertTable() {
  if (selection.value)
    await importMarkdownTable(studio, selection.value)
}

async function applyClasses() {
  if (!range.value)
    return
  await studio.commit(writeClasses(studio.content(), range.value, classes.value), action('actionSetClasses'))
}

async function duplicate() {
  if (selection.value)
    await duplicateBlock(studio, selection.value)
}

async function remove() {
  if (selection.value)
    await deleteBlock(studio, selection.value)
}
</script>

<template>
  <div v-if="access === 'stale'" class="studio-empty" role="status">{{ t(busy && selection ? 'projectSaving' : 'selectionChanged') }}</div>
  <section v-else-if="selectedTargets.length > 1" class="studio-section"><ArrangeSelection actions /></section>
  <div v-else-if="!selection && !missed" class="studio-empty">{{ t('inspectClick') }}</div>

  <template v-else>
    <section class="studio-section">
      <h3 class="studio-section__title">{{ selection ? targetLabel(selection) + ' · ' : '' }}{{ t(capabilityLabel[access]) }}</h3>
      <template v-if="access === 'source'">
        <p class="studio-hint">{{ t(location.exact ? 'capObjectLocation' : 'capPageLocation') }}</p>
        <code v-if="location.file" class="studio-source-path">{{ location.file }}{{ location.line === null ? '' : ':' + location.line }}</code>
        <button class="studio-button" @click="activePanel = 'source'">{{ t('capOpenSource') }}</button>
      </template>
      <template v-if="component && selection?.tag !== 'StudioFormula' && access === 'canvas'">
        <p class="studio-hint">{{ t('capComponentBody') }}</p>
        <button class="studio-button" @click="activePanel = 'source'">{{ t('capOpenSource') }}</button>
      </template>
      <template v-if="access === 'layoutField'">
        <p>{{ selection?.prop }} · {{ t('capLayoutHint') }}</p>
        <button class="studio-button" @click="activePanel = 'layout'">{{ t('pageSettings') }}</button>
      </template>
      <p v-if="access === 'fields' && fieldName" class="studio-hint">{{ t('capFieldsHint') }}</p>
      <button v-if="fieldName" class="studio-button" @click="selectedComponentField = null">{{ t('capSelectOwner') }}</button>
      <p v-if="access === 'canvas' && element?.kind === 'text'" class="studio-hint">{{ studio.text.supported.value ? t('textFormatInHome') : t('textSourceFallback') }}</p>
    </section>

    <section v-if="selection && (access === 'fields' || access === 'canvas') && component && selection.tag !== 'StudioTable' && selection.tag !== 'StudioFormula' && (!interaction || component.propsMode === 'declared')" class="studio-section">
      <h3 class="studio-section__title">
        {{ t('componentProps', { name: component.name }) }}
      </h3>
      <p v-if="!editableProps.length" class="studio-hint">
        {{ t('noProps') }}
      </p>
      <PropField
        v-for="prop in editableProps"
        :key="`${prop.name}-${revision}`"
        :prop="prop"
        :component="component"
        :value="valueOf(prop)"
        :field-value="fieldValue(prop)"
        :class="{ 'studio-field--active': selectedComponentField?.owner === selection.el && selectedComponentField?.name === prop.name }"
        @edit="openField(prop)"
        @image-file="fieldImage(prop, true)"
        @image-library="fieldImage(prop, false)"
        @source="editSource"
        @change="setProp(prop, $event)"
      />
      <p v-if="component.description" class="studio-hint">
        {{ catalogDescription(component) }}
      </p>
    </section>

  </template>

  <template v-if="selectedTargets.length === 1 && selection && range && access === 'canvas'">
    <section v-if="selection.kind === 'math'" class="studio-section">
      <p class="studio-hint">{{ t(canConvertFormula ? 'formulaConvertHint' : 'formulaKeepSource') }}</p>
      <button v-if="canConvertFormula" class="studio-button" :disabled="busy || editing" @click="importDisplayMath(studio, selection).catch(reportError)">
        <StudioIcon name="formula" :size="14" /> {{ t('formulaConvert') }}
      </button>
    </section>

    <section v-if="selection.kind === 'table'" class="studio-section">
      <h3 class="studio-section__title">
        {{ t('table') }}
      </h3>
      <p class="studio-hint">
        {{ t('tableConvertHint') }}
      </p>
      <button class="studio-button" @click="convertTable">
        <StudioIcon name="grid" :size="14" /> {{ t('tableConvert') }}
      </button>
    </section>

    <section v-if="element?.kind === 'shape'" class="studio-section"><ShapeFields /></section>

    <section v-if="element?.kind === 'image'" class="studio-section"><ImageElementFields /></section>
    <section v-if="element?.kind === 'text'" class="studio-section"><TextBoxFields /></section>
    <section v-if="interaction" class="studio-section"><InteractionFields /></section>
    <section v-if="selection.tag === 'StudioMedia'" class="studio-section"><MediaFields /></section>
    <section v-if="selection.tag === 'StudioFormula'" class="studio-section"><FormulaFields /></section>
    <section v-if="selection.tag === 'StudioTable'" class="studio-section"><TableFields /></section>

    <section class="studio-section">
      <h3 class="studio-section__title">
        {{ t('position') }}
      </h3>
      <div v-if="!pos" class="studio-button-row">
        <button class="studio-button" :disabled="busy || editing" @click="toFreePosition">
          <StudioIcon name="free" :size="14" /> {{ t('freePosition') }}
        </button>
      </div>
      <template v-else>
        <StudioField label="X">
          <input type="number" :value="Math.round(pos.x)" @change="setPos('x', +($event.target as HTMLInputElement).value)">
        </StudioField>
        <StudioField label="Y">
          <input type="number" :value="Math.round(pos.y)" @change="setPos('y', +($event.target as HTMLInputElement).value)">
        </StudioField>
        <StudioField :label="t('width')">
          <input type="number" :value="Math.round(pos.w)" @change="setPos('w', +($event.target as HTMLInputElement).value)">
        </StudioField>
        <StudioField v-if="!usesAutoHeight(selection, studio.content()) && studio.shapes.parameters.value?.kind !== 'line'" :label="t('height')">
          <input
            type="number"
            :value="pos.h === null ? '' : Math.round(pos.h)"
            :placeholder="t('auto')"
            @change="setPos('h', ($event.target as HTMLInputElement).value.trim() === '' ? null : +($event.target as HTMLInputElement).value)"
          >
        </StudioField>
        <StudioField :label="t('rotation')">
          <input type="number" :value="Math.round(pos.rotate)" @change="setPos('rotate', +($event.target as HTMLInputElement).value)">
        </StudioField>
        <p class="studio-hint">
          {{ t('canvasUnits', { width: studio.canvas.slideWidth.value }) }}
        </p>
      </template>
    </section>

    <section class="studio-section">
      <h3 class="studio-section__title">
        {{ t('objectTab') }}
      </h3>
      <div class="studio-button-row">
        <button class="studio-button" :title="t('duplicate')" :disabled="!canDuplicate(selection)" @click="duplicate">
          <StudioIcon name="copy" :size="14" />
        </button>
        <button class="studio-button studio-button--danger" :title="t('delete')" @click="remove">
          <StudioIcon name="trash" :size="14" />
        </button>
      </div>
      <p v-if="!canDuplicate(selection)" class="studio-hint">
        {{ t('nestedArrange') }}
      </p>
    </section>

    <section class="studio-section">
      <button class="studio-button" :disabled="busy || editing" @click="editSource"><StudioIcon name="code" :size="14" />{{ t(sourceEditLabel(selection)) }}</button>
    </section>

    <details class="studio-advanced">
      <summary>{{ t('advanced') }}</summary>
      <p class="studio-hint studio-source-location">{{ t('inspectLines', { start: range[0] + 1, end: range[1] }) }}</p>
    <section class="studio-section">
      <h3 class="studio-section__title">
        {{ t('style') }}
      </h3>
      <StudioField v-if="styleable" :label="t('classes')">
        <input v-model="classes" type="text" placeholder="text-xl opacity-80" @change="applyClasses">
      </StudioField>
      <p v-if="!selection.tag && !configs.mdc" class="studio-hint">
        {{ t('classesMdc', { setting: 'mdc: true' }) }}
      </p>
      <p v-else-if="!styleable" class="studio-hint">
        {{ t('classesWrap', { syntax: '{.class}', tag: '<div>' }) }}
      </p>
    </section>


    </details>
  </template>
</template>

<style scoped>
.studio-field--active { outline: 1px solid var(--studio-accent); outline-offset: 4px; border-radius: 4px; }
</style>
