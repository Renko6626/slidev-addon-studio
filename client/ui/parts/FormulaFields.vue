<script setup lang="ts">
import { computed } from 'vue'
import type { Formula } from '../../../shared/formula'
import { renderFormula } from '../../../shared/formula'
import { useStudio } from '../../context'
import { action, t } from '../../i18n'
import { patchFormula, readFormula } from '../../md/formula'
import { busy, editing, reportError, selection } from '../../state'
import { editSource, editText } from '../../actions'
import ColorSwatch from './ColorSwatch.vue'
import StudioField from './StudioField.vue'

const studio = useStudio()
const formula = computed(() => selection.value?.range ? readFormula(studio.content(), selection.value.range) : null)
const alternateModeError = computed(() => {
  const current = formula.value
  return current ? renderFormula(current.latex, !current.displayMode).error : ''
})
async function patch(value: Partial<Formula>) {
  const range = selection.value?.range
  if (!range || busy.value || editing.value) return
  const content = studio.content()
  const next = patchFormula(content, range, value)
  if (next !== content)
    await studio.commit(next, action('actionElementFormat')).catch(reportError)
}
function changeNumber(event: Event, key: 'fontSize' | 'opacity') {
  const input = event.target as HTMLInputElement
  const scale = key === 'opacity' ? 100 : 1
  if (!input.value || !input.validity.valid) {
    input.value = String(formula.value![key] * scale)
    return
  }
  void patch({ [key]: input.valueAsNumber / scale })
}
</script>

<template>
  <fieldset v-if="formula" class="studio-element-fields" :disabled="busy || editing">
    <button class="studio-button" @click="editText">{{ t('editFormula') }}</button>
    <StudioField :label="t('fontSizePx')"><input type="number" min="1" step="any" :value="formula.fontSize" @change="changeNumber($event, 'fontSize')"></StudioField>
    <StudioField :label="t('textColor')"><ColorSwatch :value="formula.color" :placeholder="t('followTheme')" native-only @change="patch({ color: $event })" /></StudioField>
    <StudioField :label="t('formulaOpacity')"><input type="number" min="0" max="100" step="any" :value="Math.round(formula.opacity * 100)" @change="changeNumber($event, 'opacity')"></StudioField>
    <StudioField :label="t('textAlignment')">
      <select :value="formula.align" @change="patch({ align: ($event.target as HTMLSelectElement).value as Formula['align'] })">
        <option value="left">{{ t('alignLeft') }}</option><option value="center">{{ t('alignCenter') }}</option><option value="right">{{ t('alignRight') }}</option>
      </select>
    </StudioField>
    <StudioField :label="t('formulaStyle')">
      <select :disabled="!!alternateModeError" :value="formula.displayMode ? 'display' : 'inline'" @change="patch({ displayMode: ($event.target as HTMLSelectElement).value === 'display' })">
        <option value="display">{{ t('formulaDisplay') }}</option><option value="inline">{{ t('formulaInline') }}</option>
      </select>
    </StudioField>
    <p v-if="alternateModeError" class="studio-hint" :title="alternateModeError">{{ t('formulaModeUnavailable', { mode: t(formula.displayMode ? 'formulaInline' : 'formulaDisplay') }) }}</p>
    <p class="studio-hint">{{ t('formulaResize') }}</p>
  </fieldset>
  <template v-else>
    <p class="studio-hint">{{ t('formulaDynamic') }}</p>
    <button class="studio-button" @click="editSource">{{ t('editComponentTag') }}</button>
  </template>
</template>
