<template>
  <header class="topbar-shell">
    <div class="topbar-left">
      <div class="topbar-title-group">
        <h1>工作台</h1>
        <p>{{ titleText }}</p>
      </div>
    </div>

    <div class="topbar-right">
      <button
        type="button"
        class="topbar-icon"
        aria-label="切换侧边菜单"
        :title="hasAttention ? '其他会话有待确认或未读消息' : '切换侧边菜单'"
        @click="$emit('menu')"
      >
        <span v-if="hasAttention" class="attention"></span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      <ContextPanel />
      <button class="topbar-chip" @click="$emit('new-session')">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 2v12M2 8h12" /></svg>
        新对话
      </button>
      <button class="topbar-chip stop-chip" :disabled="!isResponding" @click="$emit('stop')">
        <span aria-hidden="true" class="stop-icon"></span>{{ queued ? '取消排队' : '停止输出' }}
      </button>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ContextPanel from './ContextPanel.vue';

const props = defineProps<{
  ragEnabled: boolean;
  documentCount: number;
  conversationId: string;
  messageCount: number;
  isResponding: boolean;
  queued: boolean;
  hasAttention: boolean;
}>();

defineEmits<{
  menu: [];
  stop: [];
  'new-session': [];
  'toggle-rag': [];
}>();

const titleText = computed(
  () => `${props.messageCount} 条消息 · ${props.documentCount} 份知识文档`
);
</script>

<style scoped>
.topbar-title-group h1 { flex: none; white-space: nowrap; }
.topbar-icon { position: relative; }
.attention { position: absolute; top: 5px; right: 4px; width: 7px; height: 7px; background: #86ddbf; border-radius: 50%; }
.topbar-right { flex: none; gap: 8px; }
.topbar-right :deep(.topbar-chip) {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 38px;
  padding: 0 14px;
  font-size: 14px;
  white-space: nowrap;
}
.stop-icon { width: 9px; height: 9px; border-radius: 2px; background: currentColor; }
.stop-chip:disabled { color: var(--muted); background: transparent; opacity: 0.8; }
.stop-chip:enabled { border-color: rgba(238, 123, 119, 0.35); }
@media (max-width: 720px) {
  .topbar-right { flex-direction: row; align-items: center; gap: 4px; }
  .topbar-right :deep(.topbar-chip) { padding: 0 9px; height: 36px; gap: 5px; font-size: 13px; }
  .topbar-icon { width: 32px; height: 36px; }
}
@media (max-width: 400px) {
  .topbar-chip svg, .stop-icon { display: none; }
  .topbar-right :deep(.topbar-chip) { padding: 0 7px; }
}
</style>
