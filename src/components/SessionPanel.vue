<template>
  <aside class="session-panel">
    <div class="session-panel-header">
      <h2>最近对话</h2>
      <span v-if="runningCount" class="counter" aria-live="polite">
        运行 {{ runningCount }}/{{ maxStreams }}<template v-if="queuedCount"> · 排队 {{ queuedCount }}</template>
      </span>
      <button class="nav-icon-button" aria-label="发起新对话" @click="$emit('new-session')">＋</button>
    </div>

    <div ref="list" class="session-list">
      <article
        v-for="session in sessions"
        :key="session.id"
        class="session-card"
        :class="{ 'session-card-active': session.id === activeSessionId }"
      >
        <button class="session-card-body" :aria-current="session.id === activeSessionId" @click="$emit('switch-session', session.id)">
          <strong>{{ session.title }}</strong>
          <span v-if="session.phase" :class="['state', session.phase]">
            {{ labels[session.phase] }}<template v-if="session.queuePosition"> · 第 {{ session.queuePosition }} 位</template>
          </span>
          <span v-else-if="session.unread" :class="['state', session.unread]">{{ labels[session.unread] }} · 未读</span>
          <span v-else class="metadata">{{ formatTime(session.updatedAt) }} · {{ session.messageCount }} 条消息</span>
        </button>
        <button v-if="session.phase" class="session-delete stop-task"
          :aria-label="(session.phase === 'queued' ? '取消排队' : '停止') + ' ' + session.title"
          @click="$emit('stop-session', session.id)">
          {{ session.phase === 'queued' ? '取消' : '停止' }}
        </button>
        <button
          v-else
          class="session-delete"
          :disabled="sessions.length === 1"
          @click.stop="$emit('delete-session', session.id)"
        >
          删除
        </button>
      </article>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import type { SessionListItem, TaskPhase } from '@/types/chat';

const labels: Record<TaskPhase | NonNullable<SessionListItem['unread']>, string> = {
  queued: '排队中', connecting: '等待回复', streaming: '生成中',
  summarizing: '整理摘要', tool_running: '工具执行中', waiting_approval: '等待确认',
  done: '已完成', error: '请求失败', interrupted: '已中断'
};

const props = defineProps<{
  sessions: SessionListItem[];
  activeSessionId: string;
  runningCount: number;
  maxStreams: number;
  queuedCount: number;
}>();

const list = ref<HTMLElement>();
watch(() => props.activeSessionId, () => {
  list.value?.querySelector('.session-card-active')?.scrollIntoView({ block: 'nearest' });
}, { flush: 'post' });

defineEmits<{
  'new-session': [];
  'stop-session': [sessionId: string];
  'switch-session': [sessionId: string];
  'delete-session': [sessionId: string];
}>();

function formatTime(time: number) {
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(time);
}
</script>

<style scoped>
.session-panel { grid-template-rows: auto minmax(0, 1fr); }
.session-list { align-content: start; grid-auto-rows: max-content; gap: 5px; overscroll-behavior: auto; }
.session-card { padding: 0 8px 0 0; }
.session-card-body { text-align: left; background: none; border: 0; padding: 9px 0 9px 14px; }
.session-card-body:focus-visible { outline-offset: -3px; border-radius: 16px; }
.metadata, .state, .counter { font-size: 13px; color: #a1aab4; }
.counter { margin-left: auto; white-space: nowrap; font-variant-numeric: tabular-nums; }
.metadata, .state { display: block; margin-top: 5px; }
.state { color: #89c3ff; }
.state::before { content: ''; display: inline-block; width: 7px; height: 7px; margin: 0 7px 2px 0; border-radius: 50%; background: currentColor; }
.waiting_approval, .summarizing { color: #f2c27b; }
.queued, .interrupted { color: #b2b9c1; }
.done { color: #86ddbf; }
.error, .stop-task { color: #f49e9e; }
.session-delete { font-size: 13px; padding: 7px 10px; }
@media (max-width: 400px) {
  .session-panel-header { gap: 5px; }
  .session-panel-header h2 { font-size: 17px; }
  .counter { font-size: 12px; }
}
</style>
