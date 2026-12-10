<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { FileCode2 } from '@lucide/vue'
import IarTargetList from './IarTargetList.vue'

const props = defineProps({
  project: { type: Object, required: true },
  direct: Boolean,
})
const emit = defineEmits(['choose', 'dismiss'])
const dialog = ref(null)
const heading = ref(null)
const choosing = ref(props.direct)
const projectLabel = computed(() => props.project.root.split(/[\\/]/).slice(-2).join(' / '))

async function showChoices() {
  choosing.value = true
  await nextTick()
  dialog.value?.querySelector('.iar-target-list button')?.focus()
}

onMounted(() => {
  dialog.value.showModal()
  if (choosing.value) showChoices()
  else heading.value.focus()
})
onBeforeUnmount(() => {
  if (dialog.value?.open) dialog.value.close()
})
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="iar-target-prompt"
      aria-labelledby="iar-prompt-title"
      aria-describedby="iar-prompt-detail"
      @cancel.prevent="emit('dismiss')"
    >
      <div class="iar-prompt-content">
        <header class="iar-prompt-heading">
          <span class="iar-prompt-icon"><FileCode2 :size="21" aria-hidden="true" /></span>
          <div>
            <h2 id="iar-prompt-title" ref="heading" tabindex="-1">{{ choosing ? '选择构建配置' : '检测到 IAR 工程' }}</h2>
            <p id="iar-prompt-detail">{{ choosing
              ? 'Chert 会记住所选配置，并在后台建立 C/C++ 索引。'
              : '要选择用于 C/C++ 分析的构建配置吗？' }}</p>
          </div>
        </header>
        <p class="iar-prompt-project" :title="project.root">{{ projectLabel }}</p>
        <IarTargetList v-if="choosing" :targets="project.iar.targets" @choose="emit('choose', $event)" />
      </div>
      <div class="iar-prompt-actions">
        <button type="button" class="outline" @click="emit('dismiss')">稍后</button>
        <button v-if="!choosing" type="button" class="primary" @click="showChoices">选择配置</button>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.iar-target-prompt {
  width: min(452px, calc(100vw - 40px));
  max-height: calc(100vh - 40px);
  margin: auto;
  padding: 0;
  overflow: auto;
  color: var(--text);
  background: var(--popup-bg);
  border: 1px solid var(--popup-border);
  border-radius: 14px;
  box-shadow: var(--popup-shadow);
}
.iar-target-prompt::backdrop {
  background: rgb(6 18 31 / 27%);
}
.iar-prompt-content {
  display: grid;
  gap: 14px;
  padding: 22px 22px 18px;
}
.iar-prompt-heading {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr);
  align-items: start;
  gap: 12px;
}
.iar-prompt-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  color: var(--accent-text);
  background: var(--selected);
  border-radius: 9px;
}
.iar-prompt-heading h2 {
  margin: 0;
  color: var(--title);
  font-size: 17px;
  font-weight: 650;
  line-height: 1.4;
  outline: 0;
}
.iar-prompt-heading p {
  margin: 3px 0 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
}
.iar-prompt-project {
  margin: 0;
  padding: 9px 11px;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--fine);
  border-radius: 7px;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.iar-prompt-content .iar-target-list {
  max-height: min(220px, 32vh);
  overflow: auto;
  padding: 3px;
  margin: -3px;
}
.iar-prompt-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 22px;
  border-top: 1px solid var(--fine);
}
.iar-prompt-actions button {
  min-width: 72px;
  min-height: 36px;
  padding-inline: 14px;
  border-radius: 8px;
}
</style>
