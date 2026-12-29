<script setup>
import { computed, nextTick } from 'vue'
import { Check, ChevronDown } from '@lucide/vue'

const props = defineProps({
  modelValue: String,
  options: { type: Array, required: true },
  placeholder: String,
})
const emit = defineEmits(['update:modelValue'])
const current = computed(() => props.options.find(item => item.value === props.modelValue))

async function choose(event) {
  const field = event.currentTarget
  emit('update:modelValue', field.value)
  // Permission changes can be cancelled while the parent waits for confirmation.
  await nextTick()
  if (field.isConnected && field.value !== props.modelValue) field.value = props.modelValue ?? ''
}
</script>

<template>
  <select class="mica-select" :value="modelValue" :title="current?.title || current?.label"
    @change="choose" @keydown.esc="$event.currentTarget.matches(':open') && $event.stopPropagation()">
    <!-- Vue's HTML nesting check predates the inert button in a customizable select. -->
    <component :is="'button'" type="button">
      <span :class="{ placeholder: !current }">{{ current?.label ?? placeholder }}</span>
      <ChevronDown :size="14" aria-hidden="true" />
    </component>
    <option v-if="placeholder" value="" disabled hidden>{{ placeholder }}</option>
    <option v-for="item in options" :key="item.value" :value="item.value" :title="item.title">
      <Check v-if="item.value === modelValue" :size="14" aria-hidden="true" />
      <span>{{ item.label }}</span>
      <small v-if="item.detail">{{ item.detail }}</small>
    </option>
  </select>
</template>

<style scoped>
.mica-select, .mica-select::picker(select) {
  appearance: base-select;
  box-sizing: border-box;
  color: var(--text);
  font: inherit;
}
.mica-select {
  display: flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  min-height: 30px;
  padding: 5px 10px;
  border: 1px solid var(--input);
  border-radius: 7px;
  background: var(--canvas);
  cursor: pointer;
}
.mica-select::picker-icon, option::checkmark { display: none; }
.mica-select:disabled { cursor: default; opacity: .55; }
.mica-select:enabled:hover { border-color: color-mix(in srgb, var(--muted) 45%, var(--input)); }
.mica-select:is(:open, :focus-visible) {
  border-color: var(--primary);
  outline: none;
  box-shadow: 0 0 0 3px var(--focus);
}
.mica-select > button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  text-align: start;
  color: inherit;
  background: transparent;
}
button > span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button > svg { flex: none; }
button > svg, .placeholder, small { color: var(--muted); }
.mica-select:open button > svg { transform: rotate(180deg); color: var(--accent-text); }
.mica-select::picker(select) {
  position-try-order: normal;
  width: anchor-size(width);
  min-width: min(158px, 100vw - 24px);
  max-width: calc(100vw - 24px);
  max-height: min(300px, 44vh);
  margin-block: 5px;
  padding: 5px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--line) transparent;
  overscroll-behavior: contain;
  border: 1px solid var(--popup-border);
  border-radius: 11px;
  background: var(--popup-bg);
  box-shadow: var(--popup-shadow);
}
option:not([hidden]) {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 8px;
  min-height: 32px;
  padding: 6px 10px 6px 8px;
  border-radius: 6px;
  font: inherit;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
}
option:not([hidden]) + option { margin-top: 2px; }
option > span { grid-column: 2; }
option > svg { color: var(--primary); stroke-width: 2; }
small { font: 11px/1.5 var(--editor-font); }
option:checked { background: var(--selected); color: var(--accent-text); }
option:enabled:is(:hover, :focus-visible) { background-color: var(--hover); color: var(--title); }
option:focus-visible { outline: 1px solid var(--primary); outline-offset: -1px; }
@media (forced-colors: active) {
  option:checked { outline: 1px solid Highlight; outline-offset: -1px; }
}
</style>
