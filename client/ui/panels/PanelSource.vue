<script setup lang="ts">
import { useNav } from '@slidev/client'
import { useDynamicSlideInfo } from '@slidev/client/composables/useSlideInfo.ts'
import { computed, onMounted, ref } from 'vue'
import { useCatalog } from '../../composables/useCatalog'
import { useProject } from '../../composables/useProject'
import { useStudio } from '../../context'
import { t } from '../../i18n'
import { projectHost } from '../../project-host'
import { projectSaving, projectWriteError } from '../../project-save'
import { pageSourceInfo, pageSource, projectScripts, selectionSource } from '../../source-context'
import { busy, lastCompileError, lastError, missed, selectedComponentField, selectedTargets, selection, staleSelection } from '../../state'
import VueSource from '../parts/VueSource.vue'

const studio = useStudio()
const host = projectHost()
const folderError = ref('')
async function openFolder() {
  folderError.value = ''
  try {
    const result = await host?.perform('openFolder')
    if (result?.error) folderError.value = result.error
    else if (!result?.ok) folderError.value = t('sourceOpenFolderFailed')
  }
  catch (cause) { folderError.value = cause instanceof Error ? cause.message : String(cause) }
}
const nav = useNav()
const { info } = useDynamicSlideInfo(nav.currentSlideNo)
const { components } = useCatalog()
const { project, loading, syncingGuides, error: projectError, refresh, syncGuides } = useProject(studio.save)
onMounted(refresh)
const guidesMessage = ref('')
const canGenerateGuides = computed(() => {
  const status = project.value?.guidesStatus
  return !!status && (status.agents === 'missing' || status.claude === 'missing')
})
const canUpdateGuides = computed(() => {
  const status = project.value?.guidesStatus
  return !!status && (status.agents === 'outdated' || status.claude === 'outdated')
})
async function handleSyncGuides() {
  guidesMessage.value = ''
  const result = await syncGuides()
  if (!result) return
  if (result.written.length && result.skipped.length)
    guidesMessage.value = t('sourceGuidesWrittenAndSkipped', { written: result.written.join(', '), skipped: result.skipped.join(', ') })
  else if (result.written.length)
    guidesMessage.value = t('sourceGuidesWritten', { files: result.written.join(', ') })
  else if (result.skipped.length)
    guidesMessage.value = t('sourceGuidesCustomOnly', { skipped: result.skipped.join(', ') })
  else
    guidesMessage.value = t('sourceGuidesUpToDate')
}
const page = computed(() => pageSource(info.value))
const selectedLocation = computed(() => selectionSource(info.value, studio.capability() === 'stale' ? null : selection.value?.range ?? null))
const location = computed(() => {
  const { file, line } = selectedLocation.value
  return line === null ? file : file + ':' + line
})
const component = computed(() => components.find(item => item.name === selection.value?.tag) ?? null)
const scripts = computed(() => projectScripts(project.value?.files ?? []))
const diagnostic = computed(() => [lastCompileError.value, projectWriteError.value, lastError.value].filter(Boolean).join('\n\n'))
const pageInfo = computed(() => pageSourceInfo({
  no: studio.no(), slide: info.value, project: project.value,
  previewUrl: new URL(`${import.meta.env.BASE_URL}${studio.no()}?studio=0`, window.location.origin).href,
  selections: selectedTargets.value.map(target => ({
    target,
    component: components.find(item => item.name === target.tag) ?? null,
    field: selectedComponentField.value?.owner === target.el ? selectedComponentField.value.name : null,
  })),
  staleSelection: staleSelection.value,
  missedSelection: missed.value,
  error: diagnostic.value,
}))
const copied = ref(false)
const copyError = ref(false)
const referenceError = ref('')
const copyingReference = ref(false)
async function copy(text: string) {
  copied.value = false
  copyError.value = false
  referenceError.value = ''
  try { await navigator.clipboard.writeText(text); copied.value = true }
  catch { copyError.value = true }
}

async function copyReference() {
  copied.value = false
  copyError.value = false
  referenceError.value = ''
  copyingReference.value = true
  const no = studio.no(), source = info.value?.source
  try {
    if (!await studio.save()) {
      referenceError.value = projectWriteError.value || t('sourceReferenceSaveFailed')
      return
    }
    const current = info.value?.source
    if (!source || !current || studio.no() !== no || current.filepath !== source.filepath || current.index !== source.index) {
      referenceError.value = t('sourceReferencePageChanged')
      return
    }
    if (staleSelection.value) {
      referenceError.value = t('sourceReferenceSelectionStale')
      return
    }
    await copy(pageInfo.value)
  }
  finally { copyingReference.value = false }
}
</script>

<template>
  <section class="studio-section studio-source-panel">
    <h3 class="studio-section__title">{{ t('sourceCurrentPage') }}</h3>
    <p v-if="selectedLocation.exact" class="studio-hint">{{ t('capObjectLocation') }}</p>
    <p v-else-if="selection || staleSelection" class="studio-hint">{{ t('capPageLocation') }}</p>
    <code class="studio-source-path">{{ page.file ? location : t('sourceUnknownLocation') }}</code>
    <div class="studio-button-row">
      <button class="studio-button" :disabled="loading || busy || projectSaving || copyingReference || !page.file || !project" @mousedown.prevent @click="copyReference">{{ t('sourceCopyPageInfo') }}</button>
      <button class="studio-button" :disabled="!page.markdown" @click="copy(page.markdown)">{{ t('sourceCopyMarkdown') }}</button>
      <button class="studio-button" :disabled="!page.file" @click="copy(location)">{{ t('sourceCopyLocation') }}</button>
    </div>
    <p v-if="copied" class="studio-copy-feedback" role="status">{{ t('sourceCopied') }}</p>
    <p v-if="copyError" class="studio-copy-feedback" role="alert">{{ t('sourceCopyFailed') }}</p>
    <p v-if="referenceError" class="studio-copy-feedback" role="alert">{{ referenceError }}</p>
    <textarea class="studio-source-code studio-source-code--page" readonly spellcheck="false" wrap="off" :value="page.markdown" :aria-label="t('sourceCurrentPage')" />
  </section>
  <section v-if="component" class="studio-section studio-source-panel">
    <h3 class="studio-section__title">{{ t('sourceComponentDefinition', { name: component.name }) }}</h3>
    <VueSource v-if="component.loadSource" :key="component.file" :load="component.loadSource" @copy="copy" />
    <p class="studio-hint">{{ t(component.source === 'project' ? 'sourceProjectComponent' : 'sourceDependencyComponent') }}</p>
    <code class="studio-source-path">{{ component.file }}</code>
    <button class="studio-button" @click="copy(component.file)">{{ t('sourceCopyPath') }}</button>
  </section>
  <section class="studio-section studio-source-panel">
    <h3 class="studio-section__title">{{ t('projectInfo') }}</h3>
    <p v-if="loading" role="status">{{ t('projectLoading') }}</p>
    <p v-if="projectError" role="alert">{{ projectError }}</p>
    <template v-if="project">
      <p><strong>{{ t('projectLocation') }}</strong><code class="studio-source-path">{{ project.root }}</code></p>
      <div class="studio-button-row">
        <button v-if="host" class="studio-button" @click="openFolder">{{ t('projectOpenFolder') }}</button>
        <button v-else class="studio-button" @click="copy(project.root)">{{ t('sourceCopyProjectPath') }}</button>
        <button v-if="canGenerateGuides || canUpdateGuides" class="studio-button" :disabled="loading || syncingGuides" @click="handleSyncGuides">{{ t(canUpdateGuides ? 'sourceUpdateGuides' : 'sourceGenerateGuides') }}</button>
      </div>
      <p v-if="folderError" class="studio-copy-feedback" role="alert">{{ folderError }}</p>
      <p v-if="guidesMessage" class="studio-copy-feedback" role="status">{{ guidesMessage }}</p>
      <p v-if="project.agentsGuide"><strong>{{ t('sourceAgentsGuide') }}</strong><code class="studio-source-path">{{ project.agentsGuide }}</code></p>
      <p v-if="project.claudeGuide"><strong>{{ t('sourceClaudeGuide') }}</strong><code class="studio-source-path">{{ project.claudeGuide }}</code></p>
      <p v-if="project.studioSkill"><strong>{{ t('sourceStudioSkill') }}</strong><code class="studio-source-path">{{ project.studioSkill }}</code></p>
    </template>
  </section>
  <section v-if="diagnostic" class="studio-section studio-source-panel">
    <h3 class="studio-section__title">{{ t('sourceRecentError') }}</h3>
    <pre class="studio-source-diagnostic">{{ diagnostic }}</pre>
  </section>
  <section class="studio-section studio-source-panel">
    <details>
      <summary>{{ t('sourceProjectScripts', { count: scripts.length }) }}</summary>
      <p class="studio-hint">{{ t('sourceScriptsHint') }}</p>
      <ul class="studio-source-scripts"><li v-for="file in scripts" :key="file"><code>{{ file }}</code></li></ul>
    </details>
    <details>
      <summary>{{ t('sourcePageInfoPreview') }}</summary>
      <textarea class="studio-source-code" readonly spellcheck="false" wrap="off" :value="pageInfo" :aria-label="t('sourcePageInfoPreview')" />
    </details>
  </section>
</template>
