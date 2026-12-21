<template>
  <article class="message-row" :class="[`message-${message.role}`]">
    <div class="avatar-dot">
      <img class="message-avatar-image" :src="avatarSrc" :alt="avatarAlt" />
    </div>
    <div class="message-main">
      <div class="message-meta">
        <strong>{{ roleLabel }}</strong>
        <span>{{ timeLabel }}</span>
        <span v-if="message.status === 'streaming'" class="streaming-indicator">{{ waiting ? '等待确认' : '流式输出中' }}</span>
        <span v-else-if="message.status === 'queued'" class="streaming-indicator">排队中</span>
        <span v-else-if="message.status === 'interrupted'">已中断</span>
      </div>

      <div class="message-content" v-html="html"></div>

      <section v-if="tools.length" class="tool-panel">
        <div class="source-header">
          <strong>工具调用</strong>
          <span>{{ tools.length }} 次</span>
        </div>
        <article v-for="tool in tools" :key="tool.id" class="tool-card">
          <div class="tool-topline">
            <strong>{{ toolNames[tool.name] ?? tool.name }}</strong>
            <span :class="['tool-status', `tool-${tool.status}`]">{{ statusLabels[tool.status] }}</span>
          </div>
          <dl v-if="tool.name === 'retrieve_knowledge'" class="retrieval-summary">
            <template v-if="tool.args.query">
              <dt>检索内容</dt>
              <dd>{{ tool.args.query }}</dd>
            </template>
            <template v-if="tool.hits">
              <dt>检索结果</dt>
              <dd>命中 {{ tool.hits.count }} 条片段</dd>
              <template v-if="tool.hits.titles.length">
                <dt>命中文档</dt>
                <dd>{{ tool.hits.titles.join('、') }}</dd>
              </template>
            </template>
          </dl>
          <p v-if="tool.summary" class="tool-summary">{{ tool.summary }}</p>
          <details :open="expanded.has(tool.key)">
            <summary @click.prevent="toggleDetail(tool.key)">原始调用数据</summary>
            <pre v-if="expanded.has(tool.key)">{{ JSON.stringify(tool.raw, null, 2) }}</pre>
          </details>
        </article>
      </section>

      <section v-if="citations.length" class="source-panel">
        <div class="source-header">
          <strong>参考来源</strong>
          <span>{{ citations.length }} 条命中</span>
        </div>
        <article v-for="citation in citations" :key="citation.id" class="source-card">
          <div class="source-title-line">
            <strong>{{ citation.title }}</strong>
            <span v-if="citation.score != null">相关度 {{ citation.score }}</span>
          </div>
          <small>{{ citation.source }}</small>
          <details v-if="citation.preview" class="citation-details" :open="expanded.has(citation.key)">
            <summary @click.prevent="toggleDetail(citation.key)">
              <span class="citation-preview">{{ citation.preview }}…</span>
              <span class="expand-label">展开完整引用</span>
              <span class="collapse-label">收起引用</span>
            </summary>
            <p>{{ citation.snippet }}</p>
          </details>
          <p v-else>{{ citation.snippet }}</p>
        </article>
      </section>
    </div>
  </article>
</template>

<script lang="ts">
import type { ChatMessage, ToolInvocation, ToolStatus } from '@/types/chat';

// 虚拟列表会回收卡片，按消息保存展开状态，消息释放后自动清理。
const expandedByMessage = new WeakMap<ChatMessage, Set<string>>();
</script>

<script setup lang="ts">
import { computed, reactive } from 'vue';
import { renderMarkdown } from '@/services/markdown';

const props = defineProps<{
  message: ChatMessage;
  waiting?: boolean;
}>();
const emit = defineEmits<{ 'toggle-detail': [] }>();

const expanded = computed(() => {
  let keys = expandedByMessage.get(props.message);
  if (!keys) {
    keys = reactive(new Set<string>());
    expandedByMessage.set(props.message, keys);
  }
  return keys;
});

function toggleDetail(key: string) {
  emit('toggle-detail');
  const keys = expanded.value;
  if (keys.has(key)) keys.delete(key);
  else keys.add(key);
}

const toolNames: Record<string, string> = {
  retrieve_knowledge: '知识库检索', list_knowledge_documents: '查看文档列表',
  delete_knowledge_document: '删除文档', clear_knowledge_documents: '清空知识库',
  ingest_knowledge_documents: '导入文档', get_current_time: '获取当前时间'
};
const statusLabels: Record<ToolStatus, string> = {
  rejected: '已拒绝',
  expired: '确认超时',
  interrupted: '已中断',
  pending: '等待中',
  running: '执行中',
  success: '执行成功',
  error: '执行失败'
};

function describeTool(tool: ToolInvocation) {
  let result: unknown = tool.result;
  if (typeof result === 'string' && result) {
    try {
      result = JSON.parse(result);
    } catch {
      // 工具失败时可能直接返回错误文本。
    }
  }
  const payload = result && typeof result === 'object' ? result as Record<string, unknown> : null;
  const matches = tool.name === 'retrieve_knowledge' && Array.isArray(payload?.citations)
    ? payload.citations
    : null;
  const hits = matches && {
    count: matches.length,
    titles: [...new Set(matches.map(item => item?.title).filter(Boolean))]
  };
  const summary = typeof result === 'string' ? result
    : typeof payload?.message === 'string' ? payload.message
    : Array.isArray(payload?.documents) ? '共 ' + payload.documents.length + ' 份文档'
    : '';
  return {
    ...tool,
    key: 'tool:' + tool.id,
    hits,
    summary,
    raw: { name: tool.name, args: tool.args, result }
  };
}

const tools = computed(() => props.message.tools?.map(describeTool) ?? []);
const citations = computed(() => (props.message.citations ?? []).map(citation => {
  const snippet = citation.snippet.replace(/\r\n?/g, '\n').replace(/\t+/g, '　').trim();
  const preview = snippet.length > 120 ? snippet.slice(0, 120).replace(/\s+/g, ' ').trim() : '';
  return { ...citation, key: 'citation:' + citation.id, snippet, preview };
}));

const html = computed(() => {
  if (props.message.status === 'queued') return '正在等待空闲名额，轮到本会话后会自动开始。';
  if (props.waiting && !props.message.content) return '请在下方核对文档并确认操作。';
  return renderMarkdown(props.message.content || (props.message.status === 'streaming' ? '正在思考中…' : ''));
});
const roleLabel = computed(() => (props.message.role === 'assistant' ? 'Popo-agent知识库工作台' : '你'));
const avatarSrc = computed(() => (props.message.role === 'assistant' ? '/aipicture.png' : '/logo.png'));
const avatarAlt = computed(() => (props.message.role === 'assistant' ? 'AI 头像' : '用户头像'));
const timeLabel = computed(() =>
  new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  }).format(props.message.createdAt)
);
</script>

<style scoped>
.tool-rejected, .tool-expired, .tool-interrupted { color: var(--warning); }
</style>
