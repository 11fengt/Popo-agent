<template>
  <button type="button" class="topbar-chip ctx-trigger" aria-haspopup="dialog" title="查看会话上下文" @click="panel?.showModal()">
    <span class="ring" aria-hidden="true" :style="{ '--fill': percent + '%' }"></span>
    {{ store.isSummarizing ? '整理摘要中' : '上下文' }}
    <span class="usage-percent" v-if="usage && !store.isSummarizing">{{ percent }}%</span>
  </button>
  <dialog ref="panel" aria-label="当前会话上下文" @click.self="panel?.close()">
    <section>
      <header class="panel-head">
        <h2>会话上下文</h2>
        <span class="turn" v-if="usage">第 {{ turn }} 轮</span>
        <button type="button" class="close-panel" aria-label="关闭上下文" @click="panel?.close()">
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l10 10M14 4L4 14" /></svg>
        </button>
      </header>
      <p v-if="store.isSummarizing" role="status">正在整理早期问答，原始记录会完整保留。</p>
      <template v-if="usage">
        <div class="line caption">
          <span>输入用量 · 估算 Token</span>
          <span v-if="usage.round > 1">本轮第 {{ usage.round }} 次回答请求</span>
        </div>
        <div class="line total">
          <span><b>{{ format(usage.used) }}</b> / {{ format(usage.inputLimit) }}</span>
          <strong>{{ percent }}%</strong>
        </div>
        <div class="meter" aria-hidden="true">
          <span v-for="item in items" :key="item.key"
            :style="{ background: item.color, width: item.value / usage.inputLimit * 100 + '%' }"></span>
        </div>
        <div v-for="item in items" :key="item.key" class="line entry">
          <i :style="{ background: item.color }"></i>
          {{ item.label }} <span>{{ format(item.value) }}</span>
        </div>
        <div class="line heading">
          <h3>近期对话</h3>
          <span>保留 {{ usage.recentTurns }} 轮</span>
        </div>
        <p>近期问答占用 {{ format(usage.breakdown.recent) }} / {{ format(usage.recentLimit) }} Token</p>
        <div class="meter recent-meter" aria-hidden="true">
          <span :style="{width: Math.min(100, usage.breakdown.recent / usage.recentLimit * 100) + '%'}"></span>
        </div>
        <details v-if="usage.recentAnswerIds?.length" @toggle="toggleHistory">
          <summary>查看本次带入的问答</summary>
          <div v-for="turn in history" :key="turn.id" class="note">
            <strong>你</strong>{{ turn.question }}
            <strong>Popo</strong>{{ turn.answer }}
          </div>
        </details>
        <p v-if="usage.warning || usage.omittedTurns" class="warning">{{ usage.warning }}
          <template v-if="usage.omittedTurns">本次未带入 {{ usage.omittedTurns }} 轮未摘要的问答。</template>
        </p>
      </template>
      <p v-else>发送第一条问题后，这里会展示模型输入的构成和预算占用。</p>
      <div class="line heading">
        <h3>历史摘要</h3>
        <span v-if="store.summary">已整理 {{ store.summary.turns }} 轮</span>
      </div>
      <div v-if="store.summary" class="note">{{ store.summary.text }}</div>
      <p v-else>近期问答超出预算时会自动生成摘要。后续只合并新增的早期问答。</p>
      <footer>用量仅统计本轮最近一次模型输入，不含生成的回答。摘要只在当前会话生效。</footer>
    </section>
  </dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useChatStore } from '@/stores/chat';

const store = useChatStore();
const panel = ref<HTMLDialogElement>();
const usage = computed(() => store.context);
// Snapshots saved before turn numbers were introduced only kept the last input.
const turn = computed(() => usage.value?.turn ?? store.messages.filter(m => m.role === 'user').length);
const expanded = ref(false);
function toggleHistory(event: Event) {
  expanded.value = (event.target as HTMLDetailsElement).open;
}
const history = computed(() => {
  if (!expanded.value) return [];
  const ids = new Set(usage.value?.recentAnswerIds);
  const messages = store.messages;
  return messages.flatMap((m, index) => ids.has(m.id) && index > 0
    ? [{ id: m.id, question: messages[index - 1].content, answer: m.content }] : []);
});
const format = (n: number) => n.toLocaleString('zh-CN');
const percent = computed(() => usage.value ? Math.round(usage.value.used * 100 / usage.value.inputLimit) : 0);
const segments = [
  ['base', '系统提示与工具定义', '#94abca'],
  ['recent', '近期对话', '#77d4b4'],
  ['summary', '历史摘要', '#ba9bf4'],
  ['question', '当前问题', '#eec173'],
  ['tools', '本轮工具调用与结果', '#ed937d']
] as const;
const items = computed(() => segments.map(([key, label, color]) => ({
  key, label, color, value: usage.value?.breakdown[key] ?? 0
})));
</script>

<style scoped>
.line, .panel-head { display: flex; align-items: center; gap: 9px; }
.ctx-trigger { width: max-content; font-variant-numeric: tabular-nums; }
.usage-percent { color: #86ddbf; font-weight: 500; }
.ring {
  flex: none; width: 16px; height: 16px; border-radius: 50%;
  background: conic-gradient(#77d4b4 var(--fill), #525b66 0);
  mask: radial-gradient(circle, transparent 44%, black 48%);
}
dialog {
  width: min(422px, 100%); max-width: 100%; height: 100dvh; max-height: 100dvh;
  margin: 0 0 0 auto; padding: 0; border: none; border-left: 1px solid var(--panel-line);
  color: var(--text); background: var(--panel); font-size: 14px; text-align: left;
}
dialog::backdrop { background: var(--overlay); }
section { padding: 0 clamp(16px, 5vw, 24px) 24px; min-height: 100%; }
.line { justify-content: space-between; }
.panel-head { position: sticky; top: 0; padding: 18px 0; background: var(--panel); margin-bottom: 20px; border-bottom: 1px solid var(--panel-line); }
.turn { font-size: 13px; padding: 3px 10px; border-radius: 99px; color: #86ddbf; background: #20342f; }
.close-panel { display: grid; place-items: center; margin-left: auto; background: transparent; border: 0; color: var(--text); border-radius: 50%; width: 32px; height: 32px; }
.close-panel:hover { background: var(--active); }
h2, h3 { margin: 0; font-size: 19px; color: var(--heading); }
h3 { font-size: 16px; }
.caption, p, footer, .heading span { color: #a7afb8; font-size: 13px; line-height: 1.75; }
.line { font-variant-numeric: tabular-nums; }
.total { margin: 8px 0 14px; color: #a7afb8; }
.total b { font-size: 30px; color: var(--heading); }
.total strong { color: #77d4b4; font-size: 18px; }
.meter { display: flex; height: 10px; background: var(--active); border-radius: 8px; overflow: hidden; margin-bottom: 22px; }
.recent-meter { height: 5px; margin: -4px 0 14px; }
.recent-meter span { background: #77d4b4; }
.entry { margin: 14px 0; }
.entry span { margin-left: auto; }
i { width: 9px; height: 9px; border-radius: 3px; }
.heading, footer { margin: 23px 0 12px; padding-top: 20px; border-top: 1px solid var(--panel-line-strong); }
.note { background: var(--panel-muted); padding: 14px; border-radius: 12px; line-height: 1.85; white-space: pre-wrap; overflow-wrap: anywhere; }
.warning { color: var(--warning); }
summary { cursor: pointer; color: #77d4b4; }
details .note { margin-top: 10px; }
.note strong { display: block; color: #a7afb8; font-size: 12px; }
.note strong + strong { margin-top: 10px; }
@media (max-width: 350px) {
  .ring { display: none; }
  .caption { flex-wrap: wrap; gap: 2px; }
}
</style>
