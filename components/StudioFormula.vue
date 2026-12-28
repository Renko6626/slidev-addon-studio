<script setup lang="ts">
import { computed } from 'vue'
import '../styles/formula.css'
import { FORMULA_DEFAULTS, renderFormula } from '../shared/formula'
import type { Formula } from '../shared/formula'

const props = withDefaults(defineProps<Partial<Formula>>(), FORMULA_DEFAULTS)
const result = computed(() => renderFormula(props.latex, props.displayMode))
</script>

<template>
  <div class="studio-formula" data-studio-component="StudioFormula"
    :style="{ fontSize: fontSize + 'px', textAlign: align, color: color || undefined, opacity }">
    <span v-if="result.error" :title="result.error" class="studio-formula-error">{{ latex }}</span>
    <span v-else v-html="result.html" />
  </div>
</template>

<studio lang="yaml">
hidden: true
</studio>
