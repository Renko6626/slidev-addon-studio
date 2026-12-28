<script setup lang="ts">
/**
 * Icons are inlined rather than pulled from an icon set: Studio renders inside
 * someone else's build, and a missing icon collection is a confusing failure
 * for something this peripheral.
 */
const props = withDefaults(defineProps<{ name: string, size?: number }>(), { size: 16 })

const paths: Record<string, string> = {
  formula: 'M19 7V4H5l8 8-8 8h14v-3',
  search: 'M17 10a7 7 0 11-14 0 7 7 0 0114 0zM15 15l6 6',
  'chevron-down': 'M6 9l6 6 6-6',
  save: 'M4 3h13l4 4v14H3V3zM7 3v6h10V3M7 21v-8h10v8',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6',
  folder: 'M3 6h7l2 2h9v12H3z',
  download: 'M12 3v12M7 10l5 5 5-5M4 16v5h16v-5',
  'transition-fade': 'M3 5h13v14H3zM8 8h13v11H8zM11 11h7M11 14h4',
  'transition-fade-out': 'M3 5h18v14H3zM6 9h8M6 12h5M6 15h2M17 9v6',
  forward: 'M5 12h14M13 6l6 6-6 6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  refresh: 'M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0112-1l2 3M4 15l2 3a7 7 0 0012-1',
  'clear-format': 'M5 5h12M11 5l-3 14M15 13l6 6M21 13l-6 6',
  'align-left': 'M4 5h16M4 10h10M4 15h16M4 20h10',
  'align-center': 'M4 5h16M7 10h10M4 15h16M7 20h10',
  'align-right': 'M4 5h16M10 10h10M4 15h16M10 20h10',
  'align-justify': 'M4 5h16M4 10h16M4 15h16M4 20h16',
  'ordered-list': 'M10 5h10M10 12h10M10 19h10M4 4l1-1v5M3 13c0-3 4-3 4 0l-4 3h4',
  indent: 'M10 5h10M10 10h10M10 15h10M10 20h10M3 9l4 3-4 3',
  outdent: 'M10 5h10M10 10h10M10 15h10M10 20h10M7 9l-4 3 4 3',
  notes: 'M4 3h16v18H4zM8 7h8M8 11h8M8 15h5',
  fit: 'M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5M7 7h10v10H7z',
  cursor: 'M5 3l14 8-6 1.5L10 19z',
  components: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  animate: 'M12 3v4M12 17v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M3 12h4M17 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8',
  layout: 'M3 4h18v16H3zM3 9h18M9 9v11',
  slides: 'M3 5h13v10H3zM7 19h13V9',
  assets: 'M3 5h18v14H3zM3 15l5-5 4 4 3-3 6 6',
  undo: 'M4 9h10a5 5 0 010 10H9M4 9l4-4M4 9l4 4',
  redo: 'M20 9H10a5 5 0 000 10h5M20 9l-4-4M20 9l-4 4',
  close: 'M6 6l12 12M18 6L6 18',
  magnet: 'M6 4v7a6 6 0 0012 0V4M6 9h5M13 9h5',
  grid: 'M3 9h18M3 15h18M9 3v18M15 3v18',
  minus: 'M5 12h14',
  plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h11v11H9zM4 15V4h11',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  up: 'M12 19V5M5 12l7-7 7 7',
  down: 'M12 5v14M5 12l7 7 7-7',
  'layer-front': 'M4 4h16M12 20V8M7 13l5-5 5 5',
  'layer-back': 'M4 20h16M12 4v12M7 11l5 5 5-5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zM12 15a3 3 0 100-6 3 3 0 000 6z',
  free: 'M4 4h6v6H4zM14 14h6v6h-6zM10 10l4 4',
  flow: 'M4 6h16M4 12h10M4 18h16',
  edit: 'M4 20h4L19 9l-4-4L4 16z',
  play: 'M7 4l12 8-12 8z',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM4 12h2M18 12h2M12 4v2M12 18v2',
  bold: 'M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z',
  italic: 'M10 5h8M6 19h8M14 5l-4 14',
  code: 'M9 8l-5 4 5 4M15 8l5 4-5 4',
  strike: 'M5 12h14M8 8a3 3 0 013-3h2a3 3 0 013 3M8 16a3 3 0 003 3h2a3 3 0 003-3',
  underline: 'M7 5v6a5 5 0 0010 0V5M5 19h14',
  link: 'M10 13a4 4 0 006 .5l2-2a4 4 0 00-6-6l-1 1M14 11a4 4 0 00-6-.5l-2 2a4 4 0 006 6l1-1',
  h1: 'M4 6v12M12 6v12M4 12h8M17 18v-8l-2 1.5',
  h2: 'M4 6v12M11 6v12M4 12h7M15 10a2 2 0 114 0c0 2-4 3-4 6h4',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  quote: 'M7 7h4v6H7zM13 7h4v6h-4zM7 13c0 2 1 3 3 4M13 13c0 2 1 3 3 4',
  check: 'M5 13l4 4L19 7',
}
</script>

<template>
  <svg
    :width="props.size"
    :height="props.size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[props.name] ?? paths.cursor" />
  </svg>
</template>
