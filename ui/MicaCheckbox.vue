<script setup>
import { Check } from '@lucide/vue'

defineOptions({ inheritAttrs: false })
defineProps({ checked: Boolean, indeterminate: Boolean, disabled: Boolean })
const emit = defineEmits(['change'])
</script>

<template>
  <span class="gui-check">
    <input
      v-bind="$attrs"
      type="checkbox"
      :checked="checked"
      :indeterminate="indeterminate"
      :disabled="disabled"
      @change="emit('change', $event.target.checked)"
    />
    <span class="gui-check__box" aria-hidden="true"><Check :size="14" /></span>
  </span>
</template>

<style scoped>
.gui-check {
  --check-accent: var(--primary);
  --check-ink: #fff;
  --check-edge: #c2c6d1;
  --check-glint: rgb(255 255 255 / 90%);
  position: relative;
  display: inline-grid;
  flex: none;
  width: 24px;
  height: 24px;
  place-items: center;
  vertical-align: middle;
}
[data-theme='dark'] .gui-check {
  --check-accent: var(--accent-text);
  --check-ink: #082f49;
  --check-edge: #42474e;
  --check-glint: rgb(255 255 255 / 6%);
}
.gui-check input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  appearance: none;
  opacity: 0;
  cursor: pointer;
}
.gui-check__box {
  position: relative;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  pointer-events: none;
  border-radius: 5px;
  border: 1.5px solid color-mix(in srgb, var(--check-accent) 12%, var(--check-edge));
  background-color: var(--canvas);
  color: var(--check-ink);
  box-shadow: inset 0 1px var(--check-glint);
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    box-shadow 160ms ease;
}
.gui-check__box svg {
  opacity: 0;
  stroke-width: 3;
}
.gui-check input:not(:disabled):hover + .gui-check__box {
  border-color: color-mix(in srgb, var(--check-accent) 45%, var(--check-edge));
}
.gui-check input:is(:checked, :indeterminate) + .gui-check__box {
  background-color: var(--check-accent);
  border-color: var(--check-accent);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--check-accent) 28%, transparent);
}
.gui-check input:checked:not(:indeterminate) + .gui-check__box svg {
  opacity: 1;
}
.gui-check input:indeterminate + .gui-check__box::after {
  content: '';
  position: absolute;
  inset: 0;
  margin: auto;
  width: 8px;
  height: 2px;
  border-radius: 1px;
  background-color: currentColor;
}
.gui-check input:focus-visible + .gui-check__box {
  border-color: var(--check-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--check-accent) 18%, transparent);
}
.gui-check input:disabled {
  cursor: not-allowed;
}
.gui-check input:disabled + .gui-check__box {
  opacity: 0.55;
  box-shadow: none;
}
.gui-check input:disabled:is(:checked, :indeterminate) + .gui-check__box {
  background-color: color-mix(in srgb, var(--check-accent) 72%, #94a3b8);
  border-color: transparent;
}
@media (prefers-reduced-motion: reduce) {
  .gui-check__box {
    transition: none;
  }
}
@media (forced-colors: active) {
  .gui-check__box {
    forced-color-adjust: none;
    background-color: Canvas;
    border-color: ButtonText;
    box-shadow: none;
  }
  .gui-check input:is(:checked, :indeterminate) + .gui-check__box {
    color: HighlightText;
    background-color: Highlight;
    border-color: Highlight;
  }
  .gui-check input:focus-visible + .gui-check__box {
    outline: 2px solid Highlight;
    outline-offset: 1px;
  }
  .gui-check input:disabled + .gui-check__box {
    color: Canvas;
    border-color: GrayText;
    opacity: 1;
  }
  .gui-check input:disabled:is(:checked, :indeterminate) + .gui-check__box {
    background-color: GrayText;
  }
}
</style>
