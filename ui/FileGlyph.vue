<script setup>
import { computed, inject } from 'vue'
import { FileText, Folder, FolderOpen } from '@lucide/vue'
import { fileBadge, fileGlyphAppearance } from './fileIcons.js'

const props = defineProps({
  name: { type: String, default: '' },
  size: { type: Number, default: 15 },
  folder: Boolean,
  open: Boolean,
  project: Boolean,
  fallback: [Object, Function],
})
const palette = inject(fileGlyphAppearance, null)
const useBadge = computed(() => (palette?.value ?? 'color') === 'color')
const fallbackIcon = computed(() => {
  if (!props.folder) return FileText
  return props.fallback ?? (props.open ? FolderOpen : Folder)
})
const badge = computed(() => fileBadge(props.name))
const marks = {
  lines: 'M6 8.7h6m-6 2.4h6m-6 2.4h3.7',
  markup: 'm7.2 9-2 2.1 2 2.1m3.6-4.2 2 2.1-2 2.1',
  braces:
    'M7.8 8.2c-1.4 0-1.5.7-1.5 2.1 0 .6-.4.8-.9.8.5 0 .9.3.9.9 0 1.3.1 2 1.5 2m2.4-5.8c1.4 0 1.5.7 1.5 2.1 0 .6.4.8.9.8-.5 0-.9.3-.9.9 0 1.3-.1 2-1.5 2',
  hash: 'm8 8.3-1 5.7m4-5.7-1 5.7M5.8 10.2h6.8m-7.3 2.1h6.8',
  prompt: 'm5.5 8.9 2.6 2.2-2.6 2.2m4.4.1h3',
  sliders: 'M5.2 9.4h7.6m-7.6 3.2h7.6M7.4 8.1v2.6m3.2.6v2.6',
  grid: 'M5.7 8.3h6.6v5.8H5.7zm0 2.2h6.6m-3.1 0v3.6',
  database:
    'M5.9 9c0-.8 1.4-1.4 3.1-1.4s3.1.6 3.1 1.4v4.2c0 .8-1.4 1.4-3.1 1.4s-3.1-.6-3.1-1.4zm0 0c0 .8 1.4 1.4 3.1 1.4s3.1-.6 3.1-1.4m-6.2 2.1c0 .8 1.4 1.4 3.1 1.4s3.1-.6 3.1-1.4',
  jsx: 'M9 7.7l3.2 3.5L9 14.7l-3.2-3.5zm0 2.1v2.8m-1.4-1.4h2.8',
  image: 'M5.4 8.1h7.2v6H5.4zm.4 4.9 2.3-2.3 3.5 3.3m-1.2-4.2h.1',
  archive: 'M9 8.1v3.6m-1.2-3.2H9m0 1.3h1.2M8 11.8h2v2.5H8z',
  lock: 'M7.1 10.8V9.5a1.9 1.9 0 1 1 3.8 0v1.3m-4.8 0h5.8v3.5H6.1zm2.9 1.4v.7',
  branch:
    'M7.1 9.5v3m0 .1a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm0-4.7a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm4 1a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm0 1.6c-.1 1.7-2.6 2-4 1.8',
  box: 'M9 7.9l3.5 2v3.9L9 15.7l-3.5-1.9V9.9zm-3.5 2L9 12l3.5-2.1M9 12v3.7',
}
</script>

<template>
  <svg
    v-if="useBadge && folder"
    class="chert-file-glyph"
    :data-type="project ? 'project' : open ? 'folder-open' : 'folder'"
    :data-tone="project ? 'aqua' : 'folder'"
    :width="size"
    :height="size"
    viewBox="0 0 18 18"
    aria-hidden="true"
    focusable="false"
  >
    <path
      d="M1.8 5.1A1.4 1.4 0 0 1 3.2 3.7H7l1.75 1.7h5.6a1.4 1.4 0 0 1 1.4 1.4v6.55a1.45 1.45 0 0 1-1.45 1.45H3.25A1.45 1.45 0 0 1 1.8 13.35z"
      :fill-opacity="project || open ? 0.26 : 0.1"
      class="badge-base"
    />
    <path v-if="open || project" d="M2.2 8.2h13.4" class="badge-mark" />
    <path v-if="project" d="M7.25 11.55h3.5" class="badge-mark" />
  </svg>
  <svg
    v-else-if="useBadge"
    class="chert-file-glyph"
    :data-type="badge.kind"
    :data-tone="badge.tone"
    :width="size"
    :height="size"
    viewBox="0 0 18 18"
    aria-hidden="true"
    focusable="false"
  >
    <path
      d="M3.1 3A1.15 1.15 0 0 1 4.25 1.85h6.6l4.05 4.05V15A1.15 1.15 0 0 1 13.75 16.15h-9.5A1.15 1.15 0 0 1 3.1 15z"
      class="badge-base"
      fill-opacity=".09"
    />
    <path d="M10.85 2.1v2.85a.95.95 0 0 0 .95.95h2.85" class="badge-mark" />
    <path v-if="marks[badge.mark]" :d="marks[badge.mark]" class="badge-mark" />
    <text
      v-else
      x="9"
      y="13.4"
      text-anchor="middle"
      :textLength="badge.mark.length > 2 ? 10.2 : undefined"
      lengthAdjust="spacingAndGlyphs"
      class="badge-label"
    >
      {{ badge.mark }}
    </text>
  </svg>
  <component
    v-else
    :is="fallbackIcon"
    :class="{ 'file-kind-icon': !folder }"
    :size="size"
    aria-hidden="true"
  />
</template>

<style scoped>
.chert-file-glyph {
  --file-icon-neutral: #50647a;
  --file-icon-folder: #486782;
  --file-icon-aqua: #007187;
  --file-icon-blue: #195daf;
  --file-icon-mint: #207445;
  --file-icon-amber: #855810;
  --file-icon-copper: #9d461b;
  --file-icon-rose: #a92361;
  --file-icon-lilac: #6944a7;
  --file-tone: var(--file-icon-neutral);
  display: block;
  flex: none;
  fill: none;
  overflow: visible;
}
:global(html[data-theme='dark'] .chert-file-glyph) {
  --file-icon-neutral: #c1cedf;
  --file-icon-folder: #b6c9e2;
  --file-icon-aqua: #5ce6fa;
  --file-icon-blue: #7db5ff;
  --file-icon-mint: #77e6a4;
  --file-icon-amber: #ffd763;
  --file-icon-copper: #ffa176;
  --file-icon-rose: #ff89b5;
  --file-icon-lilac: #cba5ff;
}
.chert-file-glyph[data-tone='folder'] {
  --file-tone: var(--file-icon-folder);
}
.chert-file-glyph[data-tone='aqua'] {
  --file-tone: var(--file-icon-aqua);
}
.chert-file-glyph[data-tone='blue'] {
  --file-tone: var(--file-icon-blue);
}
.chert-file-glyph[data-tone='mint'] {
  --file-tone: var(--file-icon-mint);
}
.chert-file-glyph[data-tone='amber'] {
  --file-tone: var(--file-icon-amber);
}
.chert-file-glyph[data-tone='copper'] {
  --file-tone: var(--file-icon-copper);
}
.chert-file-glyph[data-tone='rose'] {
  --file-tone: var(--file-icon-rose);
}
.chert-file-glyph[data-tone='lilac'] {
  --file-tone: var(--file-icon-lilac);
}
.badge-base {
  fill: var(--file-tone);
  stroke: var(--file-tone);
  stroke-width: 1.28;
  stroke-linejoin: round;
}
.badge-mark {
  stroke: var(--file-tone);
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.badge-label {
  fill: var(--file-tone);
  font:
    800 8px/1 system-ui,
    sans-serif;
  letter-spacing: -0.35px;
}
</style>
