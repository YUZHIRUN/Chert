<script setup>
import { computed } from 'vue'
import { Check, FileCode2 } from '@lucide/vue'

const props = defineProps({
  targets: { type: Array, required: true },
  selected: String,
})
defineEmits(['choose'])
const showProjects = computed(() => new Set(props.targets.map(target => target.project)).size > 1)
</script>

<template>
  <ul class="compile-targets iar-target-list" aria-label="IAR 构建配置">
    <li v-for="target in targets" :key="target.id">
      <button
        type="button"
        :title="target.name + ' · ' + target.project"
        :aria-pressed="selected === undefined ? undefined : selected === target.id"
        @click="$emit('choose', target.id)"
      >
        <FileCode2 :size="16" aria-hidden="true" />
        <span class="compile-target-caption">
          <strong>{{ target.name }}</strong>
          <small v-if="showProjects">{{ target.project }}</small>
        </span>
        <Check v-if="selected === target.id" :size="16" aria-hidden="true" />
      </button>
    </li>
  </ul>
</template>
