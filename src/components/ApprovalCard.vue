<template>
  <section class="approval" aria-labelledby="approval-title">
    <div class="intro">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 2 3 6v6c0 5 6 9 9 10 3-1 9-5 9-10V6zM12 7v6m0 2v2"/>
      </svg>
      <h2 id="approval-title">确认{{ label }}？</h2>
      <span class="time">{{ remaining }} 秒后自动拒绝</span>
    </div>
    <p>{{ request.documents.length }} 份文档 · {{ importing ? '将写入知识库并生成向量，请先核对内容。' : '将同时移除关联的 ' + chunks + ' 个切片，操作无法撤销。' }}</p>
    <ul>
      <li v-for="(doc, index) in request.documents" :key="doc.id || index">
        <div class="file"><bdi>{{ doc.name }}</bdi><small v-if="doc.id" :title="doc.id">{{ doc.id.slice(-8) }}</small></div>
        <details v-if="importing">
          <summary>查看待导入内容</summary>
          <pre>{{ doc.content }}</pre>
        </details>
      </li>
    </ul>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="actions">
      <button type="button" :disabled="busy || !remaining" @click="submit('reject')">拒绝</button>
      <button type="button" class="confirm" :class="{ danger: !importing }" :disabled="busy || !remaining" @click="submit('approve')">
        {{ busy ? '正在提交…' : '确认' + label }}
      </button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import type { ApprovalRequest } from '@/types/chat';
import { submitApproval } from '@/services/qwen';

const props = defineProps<{ request: ApprovalRequest & { deadline: number } }>();
const label = { import: '导入文档', delete: '删除文档', clear: '清空知识库' }[props.request.action];
const importing = props.request.action === 'import';
const chunks = props.request.documents.reduce((sum, doc) => sum + (doc.chunkCount ?? 0), 0);
const now = ref(Date.now());
const remaining = computed(() => Math.max(0, Math.ceil((props.request.deadline - now.value) / 1000)));
const timer = setInterval(() => { now.value = Date.now(); }, 1000);
onUnmounted(() => clearInterval(timer));
const busy = ref(false);
const error = ref('');

async function submit(decision: 'approve' | 'reject') {
  if (busy.value || !remaining.value) return;
  busy.value = true;
  error.value = '';
  try {
    await submitApproval(props.request.id, decision);
    // The stream owns the final status, including expiration and tool execution failures.
  } catch (cause) {
    busy.value = false;
    error.value = cause instanceof Error ? cause.message : '提交失败，请重试。';
  }
}
</script>

<style scoped>
.approval {
  padding: 18px 20px; background: var(--panel-raised); border: 1px solid #635138;
  border-radius: 20px; max-height: 53dvh; overflow: auto; min-width: 0; font-size: 14px;
}
.intro,.actions,.file { display: flex; gap: 10px; align-items: center; }
.intro { color: #f3c37b; flex-wrap: wrap; }
h2 { font-size: 17px; color: var(--heading); margin: 0; }
.time { margin-left: auto; font-size: 13px; font-variant-numeric: tabular-nums; }
p { line-height: 1.6; color: #b9bec7; margin: 9px 0 12px; }
ul { list-style: none; margin: 0; padding: 0 14px; background: var(--sidebar); border-radius: 12px; max-height: 20dvh; overflow: auto; }
li { padding: 10px 0; overflow-wrap: anywhere; }
li + li { border-top: 1px solid var(--panel-line); }
small { margin-left: auto; color: var(--muted); font-family: monospace; }
summary { cursor: pointer; color: #86ddbf; margin-top: 6px; }
pre { white-space: pre-wrap; font: inherit; line-height: 1.7; }
.actions { justify-content: flex-end; margin-top: 14px; }
button { padding: 9px 18px; border: 1px solid var(--panel-line-strong); background: var(--panel-muted); border-radius: 22px; }
button:hover:enabled { filter: brightness(1.2); }
.confirm { color: var(--bg); font-weight: 600; background: #86ddbf; }
.danger { background: #f4a59b; }
[role="alert"] { color: var(--danger); }
@media (max-width: 520px) {
  .approval { padding: 14px; }
  .intro { gap: 6px; }
  .time { font-size: 12px; }
  h2 { font-size: 15px; }
}
</style>
