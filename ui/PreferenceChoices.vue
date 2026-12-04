<script setup>
defineProps({ rows: { type: Array, required: true } })
</script>

<template>
  <div class="prefs-group">
    <div
      v-for="{ label, options, model } in rows"
      :key="label"
      class="setting-row preference-choice"
    >
      <span>{{ label }}</span>
      <div class="preference-options" role="group" :aria-label="label">
        <button
          v-for="(option, value) in options"
          :key="value"
          type="button"
          :aria-pressed="value === model.value"
          @click="model.value = value"
        >
          {{ option.label }}
        </button>
      </div>
    </div>
  </div>
</template>
