<script setup lang="ts">
import { action, t } from '../../i18n'
import type { StudioAsset } from '../../types'
import { computed, onMounted, ref } from 'vue'
import { assetApi, readAsBase64 } from '../../composables/useDeckApi'
import { useStudio } from '../../context'
import { assetSnippet, positioned } from '../../md/insert'
import { appendElement } from '../../md/elements'
import { busy, editing, reportError, activePanel, inspectorVisible, library } from '../../state'
import { assetAccept, type AssetInventoryEntry, type MissingAsset, type ProjectAssetReference } from '../../../shared/assets'
import { imageLibraryRequest, imagePending, useImageInsertion } from '../../composables/useImageInsertion'

/**
 * The asset drawer, backed by the deck's own `public/` directory. A dropped
 * image becomes a file in the repository and a plain `/name.png` reference in
 * the slide. Nothing here depends on Studio being installed later.
 */
const studio = useStudio()
const images = useImageInsertion()
const importBase = (url: string) => import.meta.env.BASE_URL.replace(/\/$/, '') + url

const assets = ref<AssetInventoryEntry[]>([])
const missing = ref<MissingAsset[]>([])
const projectAssets = ref<ProjectAssetReference[]>([])
const visibleAssets = computed(() => imageLibraryRequest.value ? assets.value.filter(asset => asset.kind === 'image') : assets.value)
const root = ref('')
const over = ref(false)
const uploading = ref(false)

async function refresh() {
  const result = await assetApi.list()
  if (!result) return
  assets.value = result.assets
  missing.value = result.missing
  projectAssets.value = result.projectAssets
  root.value = result.root
}

onMounted(refresh)

async function upload(files: FileList | null) {
  if (!files?.length || uploading.value || busy.value || editing.value)
    return
  uploading.value = true
  try {
    for (const file of files) {
      try { await assetApi.upload(file.name, await readAsBase64(file)) }
      catch (error) { reportError(error); break }
    }
    await refresh()
  }
  finally {
    uploading.value = false
  }
}

async function replace(asset: AssetInventoryEntry, files: FileList | null) {
  const file = files?.[0]
  if (!file || busy.value || editing.value || uploading.value) return
  if (file.name.slice(file.name.lastIndexOf('.')).toLowerCase() !== asset.name.slice(asset.name.lastIndexOf('.')).toLowerCase()) {
    reportError(t('errorAssetTypeMismatch', { type: asset.name.slice(asset.name.lastIndexOf('.')) }))
    return
  }
  if (!window.confirm(t('assetReplaceConfirm', { name: asset.name }))) return
  uploading.value = true
  try {
    if (await assetApi.replace(asset, file.name, await readAsBase64(file)))
      await refresh()
  }
  catch (error) { reportError(error) }
  finally { uploading.value = false }
}

function jump(page: number) {
  library.value = null
  studio.go(page)
}

async function insert(asset: StudioAsset) {
  if (asset.kind === 'image') {
    await images.chooseAsset(asset)
    return
  }
  const page = studio.no()
  const snippet = positioned(assetSnippet(asset), { x: 80, y: 80, w: 480, h: asset.kind === 'audio' ? 100 : 270, rotate: 0 })
  const inserted = appendElement(studio.content(), snippet)
  await studio.commit(inserted.content, action('actionInsert', { name: asset.name }))
  if (studio.no() === page && await studio.selectInserted('StudioMedia', inserted.range)) {
    activePanel.value = 'inspect'
    inspectorVisible.value = true
    library.value = null
  }
}
</script>

<template>
  <label
    v-if="!imageLibraryRequest"
    class="studio-dropzone"
    :class="{ 'studio-dropzone--over': over }"
    @dragover.prevent="over = true"
    @dragleave="over = false"
    @drop.prevent="over = false; upload(($event.dataTransfer as DataTransfer).files)"
  >
    <input type="file" multiple :accept="assetAccept()" :disabled="uploading || busy || editing" hidden @change="upload(($event.target as HTMLInputElement).files); ($event.target as HTMLInputElement).value = ''">
    {{ uploading ? t('uploading') : t('dropAssets') }}
  </label>
  <p v-if="!imageLibraryRequest" class="studio-hint">{{ t('mediaCompatibility') }}</p>
  <p v-if="!imageLibraryRequest" class="studio-hint">{{ t('assetSizeHint') }}</p>
  <button v-if="!imageLibraryRequest" class="studio-asset-refresh" :disabled="busy || uploading" @click="refresh">{{ t('assetRefresh') }}</button>

  <section v-if="!imageLibraryRequest && missing.length" class="studio-missing-assets">
    <h3>{{ t('assetMissing', { count: missing.length }) }}</h3>
    <div v-for="asset in missing" :key="asset.url" class="studio-asset-locations">
      <strong>{{ asset.url }}</strong>
      <div v-for="location in asset.references" :key="location.file + ':' + location.line">
        <span>{{ location.file }}:{{ location.line }}</span>
        <button v-for="page in location.pages" :key="page" :disabled="busy || editing" @click="jump(page)">{{ t('assetReferencePage', { page }) }}</button>
      </div>
    </div>
  </section>

  <section v-if="!imageLibraryRequest && projectAssets.length" class="studio-missing-assets">
    <h3>{{ t('assetProjectReadOnly', { count: projectAssets.length }) }}</h3>
    <p class="studio-hint">{{ t('assetProjectReadOnlyHint') }}</p>
    <div v-for="asset in projectAssets" :key="asset.path" class="studio-asset-locations">
      <strong>{{ asset.path }}</strong>
      <div v-for="location in asset.references" :key="location.file + ':' + location.line">
        <span>{{ location.file }}:{{ location.line }}</span>
        <button v-for="page in location.pages" :key="page" :disabled="busy || editing" @click="jump(page)">{{ t('assetReferencePage', { page }) }}</button>
      </div>
    </div>
  </section>

  <h3 v-if="!imageLibraryRequest" class="studio-public-assets-title">{{ t('assetPublicLibrary') }}</h3>
  <div v-if="!visibleAssets.length" class="studio-empty">
    <p>{{ t('noAssets') }}</p>
    <p class="studio-hint">
      {{ t('assetsHint', { root: root || 'public/' }) }}
    </p>
  </div>

  <div v-else class="studio-grid">
    <div v-for="asset in visibleAssets" :key="asset.url" class="studio-asset-item">
      <button
        class="studio-asset"
        :title="imageLibraryRequest?.replace ? t('replaceImage') : asset.url"
        :disabled="busy || editing || imagePending || uploading"
        @click="insert(asset)"
      >
        <img v-if="asset.kind === 'image'" :src="importBase(asset.url) + '?v=' + encodeURIComponent(asset.revision)" :alt="asset.name" loading="lazy" @error="($event.target as HTMLImageElement).alt = t('imageLoadFailed')">
        <span v-else>{{ t(asset.kind === 'audio' ? 'mediaAudio' : 'mediaVideo') }}</span>
        <span class="studio-asset__name">{{ asset.name }}</span>
      </button>
      <details v-if="!imageLibraryRequest" class="studio-asset-details">
        <summary>{{ t('assetReferences', { count: asset.references.length }) }}</summary>
        <div class="studio-asset-locations">
          <span :title="asset.url">{{ decodeURI(asset.url) }}</span>
          <div v-for="location in asset.references" :key="location.file + ':' + location.line">
            <span>{{ location.file }}:{{ location.line }}</span>
            <button v-for="page in location.pages" :key="page" :disabled="busy || editing" @click="jump(page)">{{ t('assetReferencePage', { page }) }}</button>
          </div>
          <label class="studio-asset-replace" :class="{ 'studio-asset-replace--disabled': busy || editing || uploading }">
            <input type="file" :accept="asset.name.slice(asset.name.lastIndexOf('.'))" :disabled="busy || editing || uploading" hidden @change="replace(asset, ($event.target as HTMLInputElement).files); ($event.target as HTMLInputElement).value = ''">
            {{ t('assetReplaceFile') }}
          </label>
        </div>
      </details>
    </div>
  </div>
</template>

<style scoped>
.studio-asset-item { min-width: 0; }
.studio-asset-item > .studio-asset { width: 100%; }
.studio-asset-details, .studio-asset-locations { font-size: 11px; }
.studio-asset-details { padding-top: 4px; }
.studio-asset-details summary { cursor: pointer; }
.studio-asset-locations { display: flex; flex-direction: column; gap: 4px; overflow-wrap: anywhere; }
.studio-asset-locations button, .studio-asset-refresh, .studio-asset-replace { cursor: pointer; }
.studio-asset-locations button { margin: 2px; }
.studio-asset-replace { text-decoration: underline; color: var(--studio-accent); }
.studio-asset-replace--disabled { opacity: .5; cursor: default; }
.studio-missing-assets { margin: 10px 0; }
.studio-missing-assets h3, .studio-public-assets-title { font-size: 12px; color: var(--studio-accent); }
</style>
