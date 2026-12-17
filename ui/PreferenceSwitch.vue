<script setup>
defineProps({ id: String, label: String, hint: String })
const checked = defineModel({ type: Boolean, required: true })
</script>

<template>
  <div class="setting-row">
    <div>
      <label :for="'switch-' + id">{{ label }}</label>
      <small v-if="hint" :id="'hint-' + id">{{ hint }}</small>
    </div>
    <button
      :id="'switch-' + id"
      class="switch"
      role="switch"
      :aria-label="label"
      :aria-checked="checked"
      :aria-describedby="hint ? 'hint-' + id : undefined"
      @click="checked = !checked"
    >
      <i />
    </button>
  </div>
</template>
