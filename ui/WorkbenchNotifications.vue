<script setup>
import { Trash2, X } from '@lucide/vue'
import NoticeMessage from './NoticeMessage.vue'

defineProps({
  items: { type: Array, required: true },
  preview: Object,
  open: Boolean,
  statusBar: Boolean,
})
const emit = defineEmits(['close', 'hide-preview', 'remove', 'clear'])
</script>

<template>
  <section v-if="open" id="workbench-notifications" tabindex="-1" class="notifications notifications-list"
    :class="{ 'above-status': statusBar }" aria-label="工作台通知" @keydown.esc.stop="emit('close')">
    <header>
      <strong>通知</strong>
      <div class="notification-actions">
        <button v-if="items.length" type="button" title="清除全部通知" aria-label="清除全部通知"
          @click="emit('clear'); $el.focus()"><Trash2 :size="15" /></button>
        <button type="button" title="关闭通知面板" aria-label="关闭通知面板" @click="emit('close')">
          <X :size="16" />
        </button>
      </div>
    </header>
    <div class="notifications-scroll">
      <p v-if="!items.length" class="notifications-empty">暂无通知</p>
      <article v-for="item in items" :key="item.id">
        <NoticeMessage :notice="item" />
        <button type="button" class="notification-remove" :title="'清除通知：' + item.title"
          :aria-label="'清除通知：' + item.title" @click="emit('remove', item.id); $el.focus()"><X :size="15" /></button>
      </article>
    </div>
  </section>
  <section v-else-if="preview" :key="preview.id" class="notifications notification-preview"
    :class="{ 'above-status': statusBar }" aria-label="工作台通知提示"
    @keydown.esc.stop="emit('hide-preview')">
    <NoticeMessage :notice="preview" />
    <button type="button" title="收起通知提示" aria-label="收起通知提示" @click="emit('hide-preview')">
      <X :size="16" />
    </button>
  </section>
</template>

<style scoped>
.notifications {
  position: fixed;
  right: 16px;
  bottom: 14px;
  z-index: 20;
  width: min(360px, calc(100% - 32px));
  max-height: min(430px, 65vh);
  border: 1px solid var(--popup-border);
  border-radius: 12px;
  background: var(--popup-bg);
  box-shadow: var(--popup-shadow);
}
.above-status { bottom: 36px; }
.notifications header {
  display: flex; align-items: center; justify-content: space-between;
  border-bottom: 1px solid var(--fine); color: var(--title);
  padding: 8px 10px 8px 12px;
}
.notification-actions { display: flex; gap: 4px; }
.notifications button { border-radius: 5px; }
.notifications button:hover { background: var(--hover); color: var(--accent-text); }
.notifications header button, .notification-preview > button, .notification-remove {
  display: grid; place-items: center; color: var(--muted); width: 23px; height: 23px;
}
.notifications-list { display: flex; flex-direction: column; }
.notifications-scroll { min-height: 0; overflow: auto; overscroll-behavior: contain; }
.notifications-scroll article, .notifications-empty { margin: 0; padding: 11px 12px; }
.notifications-scroll article { display: grid; grid-template-columns: minmax(0, 1fr) 23px; align-items: start; gap: 6px; }
.notifications-scroll article + article { border-top: 1px solid var(--fine); }
.notifications-empty { color: var(--muted); font-size: 12px; }
.notification-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 23px;
  align-items: start;
  gap: 6px;
  padding: 10px 9px 11px 12px;
  overflow: auto;
  overscroll-behavior: contain;
}
</style>
