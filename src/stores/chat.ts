import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowReactive } from 'vue';
import {
  clearKnowledgeDocuments,
  deleteKnowledgeDocument,
  fetchKnowledgeDocuments,
  streamAgentChat,
  uploadKnowledgeDocuments
} from '@/services/qwen';
import type { ApprovalRequest, ChatMessage, ChatSession, KnowledgeDocument, QwenMessage, SessionListItem, TaskPhase, ToolInvocation } from '@/types/chat';

const MAX_STREAMS = 3;
interface StreamTask {
  session: ChatSession;
  question: ChatMessage;
  answer: ChatMessage;
  controller: AbortController;
  ragEnabled: boolean;
  phase: TaskPhase;
  approval?: ApprovalRequest & { deadline: number };
}

const SESSION_STORAGE_KEY = 'yuan-agent-chat-sessions-v2';
const ACTIVE_SESSION_KEY = 'yuan-agent-active-session-id-v2';

// 流式响应期间，最多每200ms持久化一次
const PERSIST_INTERVAL_MS = 200;

function uid(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function createMessage(role: ChatMessage['role'], content: string): ChatMessage {
  return {
    id: uid(role),
    role,
    content,
    createdAt: Date.now(),
    status: 'idle'
  };
}

function createInitialAssistantMessage(content: string) {
  const message = createMessage('assistant', content);
  message.status = 'done';
  return message;
}

function createSession(title = '新对话'): ChatSession {
  const now = Date.now();
  return {
    id: uid('session'),
    title,
    createdAt: now,
    updatedAt: now,
    messages: [createInitialAssistantMessage('你好，我是你的 Popo 私人小助手。你可以直接提问，也可以先上传资料，让我通过后端向量检索结合工具调用来回答。')]
  };
}

function toConversationMessages(session: ChatSession, question: ChatMessage): QwenMessage[] {
  const { messages, summary } = session;
  const cursor = summary ? messages.findIndex(m => m.id === summary.endId) : -1;
  if (cursor < 0) session.summary = undefined;
  const history: QwenMessage[] = [];
  // Skip the greeting, failed turns and the current draft. Never send tool cards or citations.
  for (let i = cursor + 1; i < messages.length - 2; i++) {
    const user = messages[i];
    const answer = messages[i + 1];
    if (user.role !== 'user' || answer.role !== 'assistant' || answer.status !== 'done') continue;
    history.push(
      { role: 'user', content: user.content },
      { role: 'assistant', content: answer.content, id: answer.id }
    );
  }
  return [...history, { role: 'user', content: question.content }];
}

function mergeTool(tools: ToolInvocation[], nextTool: ToolInvocation) {
  const current = tools.find((item) => item.id === nextTool.id);
  if (current) {
    Object.assign(current, nextTool);
    return;
  }

  tools.push(nextTool);
}

function buildSessionTitle(messages: ChatMessage[]) {
  const userMessage = messages.find((message) => message.role === 'user' && message.content.trim());
  if (!userMessage) {
    return '新对话';
  }

  return userMessage.content.trim().slice(0, 24) || '新对话';
}

function serializeSessions(sessions: ChatSession[]) {
  if (typeof window === 'undefined') {
    return;
  }

  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(sessions));
}

function markInterrupted(message: ChatMessage) {
  if (message.status === 'streaming' || message.status === 'queued') message.status = 'interrupted';
  for (const tool of message.tools ?? []) {
    if (tool.status === 'running' || tool.status === 'pending') tool.status = 'interrupted';
  }
  if (!message.content.trim()) message.content = '本次输出已中断。';
}

function deserializeSessions() {
  if (typeof window === 'undefined') {
    return { sessions: [createSession()], activeSessionId: '' };
  }

  const raw = localStorage.getItem(SESSION_STORAGE_KEY);
  const activeSessionId = localStorage.getItem(ACTIVE_SESSION_KEY) || '';

  if (!raw) {
    const session = createSession();
    return { sessions: [session], activeSessionId: session.id };
  }

  try {
    const parsed = JSON.parse(raw) as ChatSession[];
    if (!Array.isArray(parsed) || !parsed.length) {
      const session = createSession();
      return { sessions: [session], activeSessionId: session.id };
    }

    const normalized = parsed.map((session) => {
      const title = typeof session.title === 'string' && session.title.trim() ? session.title : '新对话';
      const messages = Array.isArray(session.messages) && session.messages.length
        ? session.messages
        : [createInitialAssistantMessage('你好，我是你的 Popo 私人小助手。')];

      for (const message of messages) {
        if (message.status === 'streaming' || message.status === 'queued') markInterrupted(message);
      }
      return {
        ...session,
        title,
        messages,
        updatedAt: typeof session.updatedAt === 'number' ? session.updatedAt : Date.now(),
        createdAt: typeof session.createdAt === 'number' ? session.createdAt : Date.now()
      };
    });

    return {
      sessions: normalized,
      activeSessionId: normalized.some((session) => session.id === activeSessionId) ? activeSessionId : normalized[0].id
    };
  } catch {
    const session = createSession();
    return { sessions: [session], activeSessionId: session.id };
  }
}

export const useChatStore = defineStore('chat', () => {
  const initialState = deserializeSessions();
  const sessions = ref<ChatSession[]>(initialState.sessions);
  const activeConversationId = ref(initialState.activeSessionId || initialState.sessions[0].id);
  // Live requests, approval handles and drafts stay out of persisted session history.
  const drafts = shallowReactive(new Map<string, string>());
  const input = computed({
    get: () => drafts.get(activeConversationId.value) ?? '',
    set: (text: string) => {
      if (text) drafts.set(activeConversationId.value, text);
      else drafts.delete(activeConversationId.value);
    }
  });
  const tasks = shallowReactive(new Map<string, StreamTask>());
  const activeTask = computed(() => tasks.get(activeConversationId.value));
  const isResponding = computed(() => !!activeTask.value);
  const isSummarizing = computed(() => activeTask.value?.phase === 'summarizing');
  const approval = computed(() => activeTask.value?.approval);
  const runningCount = computed(() => [...tasks.values()].filter(t => t.phase !== 'queued').length);
  const queue = computed(() => [...tasks.values()].filter(t => t.phase === 'queued'));
  const documents = ref<KnowledgeDocument[]>([]);
  const ragEnabled = ref(true);
  const errorMessage = ref('');
  const noticeMessage = ref('');
  const sidebarOpen = ref(typeof window !== 'undefined' && window.innerWidth > 1080);

  let persistenceTimer: ReturnType<typeof setTimeout> | null = null;

  const activeSession = computed(() => {
    return sessions.value.find((session) => session.id === activeConversationId.value) || sessions.value[0];
  });
  const messages = computed(() => activeSession.value.messages);
  const messageCount = computed(() => activeSession.value.messages.length);
  const documentCount = computed(() => documents.value.length);
  const sessionList = computed<SessionListItem[]>(() => {
    const positions = new Map(queue.value.map((task, i) => [task.session.id, i + 1]));
    return sessions.value.map<SessionListItem>(session => {
      const last = session.messages[session.messages.length - 1];
      return {
        id: session.id, title: session.title, updatedAt: session.updatedAt,
        messageCount: session.messages.length, phase: tasks.get(session.id)?.phase,
        queuePosition: positions.get(session.id),
        unread: session.hasUnread ? (last.status === 'error' || last.status === 'interrupted' ? last.status : 'done') : undefined
      };
    }).sort((a, b) => b.updatedAt - a.updatedAt);
  });
  const hasAttention = computed(() => sessionList.value.some(
    item => item.id !== activeConversationId.value && (item.unread || item.phase === 'waiting_approval')
  ));

  // All sessions share a single write timer, even when multiple streams emit tokens.
  function clearPersistenceTimer() {
    if (persistenceTimer !== null) clearTimeout(persistenceTimer);
    persistenceTimer = null;
  }

  function persistSessions() {
    clearPersistenceTimer();
    if (typeof window === 'undefined') return;
    try {
      serializeSessions(sessions.value);
      localStorage.setItem(ACTIVE_SESSION_KEY, activeConversationId.value);
    } catch {
      noticeMessage.value = '本地存储不可用，请在关闭页面前保存重要内容。';
    }
  }

  function schedulePersistSessions() {
    if (persistenceTimer === null) persistenceTimer = setTimeout(persistSessions, PERSIST_INTERVAL_MS);
  }

  // Save received text on navigation. Live streams are never resumed from storage.
  function saveOnPageHide() {
    if (persistenceTimer !== null) persistSessions();
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', saveOnPageHide);

  let documentRevision = 0;
  async function refreshDocuments(origin = activeConversationId.value) {
    const revision = ++documentRevision;
    try {
      const result = await fetchKnowledgeDocuments();
      if (revision === documentRevision) documents.value = result;
    } catch (error) {
      if (revision === documentRevision && origin === activeConversationId.value) {
        errorMessage.value = error instanceof Error ? error.message : '加载知识库失败';
      }
    }
  }

  async function uploadKnowledge(files: FileList | File[]) {
    noticeMessage.value = '';
    try {
      const uploaded = await uploadKnowledgeDocuments(files);
      documents.value = [...documents.value, ...uploaded];
      errorMessage.value = '';
      noticeMessage.value = uploaded.length ? `已成功导入 ${uploaded.length} 份知识文件。` : '';
      sidebarOpen.value = true;
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '上传知识库失败';
    }
  }

  async function removeDocument(id: string) {
    noticeMessage.value = '';
    try {
      await deleteKnowledgeDocument(id);
      documents.value = documents.value.filter((item) => item.id !== id);
      errorMessage.value = '';
      noticeMessage.value = '知识文件已移除。';
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '删除知识库失败';
    }
  }

  async function clearKnowledge() {
    noticeMessage.value = '';
    try {
      await clearKnowledgeDocuments();
      documents.value = [];
      errorMessage.value = '';
      noticeMessage.value = '知识库已清空。';
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : '清空知识库失败';
    }
  }

  function appendInput(text: string) {
    input.value = text;
  }

  function switchSession(sessionId: string) {
    const target = sessions.value.find(session => session.id === sessionId);
    if (!target) return;
    activeConversationId.value = sessionId;
    target.hasUnread = false;
    errorMessage.value = '';
    noticeMessage.value = '';
    persistSessions();
    closeSidebar();
  }

  function createNewSession() {
    const session = createSession();
    sessions.value.unshift(session);
    switchSession(session.id);
  }

  function deleteSession(sessionId: string) {
    if (tasks.has(sessionId) || sessions.value.length === 1) return;
    drafts.delete(sessionId);
    sessions.value = sessions.value.filter(session => session.id !== sessionId);
    if (activeConversationId.value === sessionId) {
      activeConversationId.value = sessions.value[0].id;
      activeSession.value.hasUnread = false;
    }
    noticeMessage.value = '会话已删除。';
    errorMessage.value = '';
    persistSessions();
  }

  function clearMessages() {
    if (isResponding.value) {
      return;
    }

    activeSession.value.messages = [createInitialAssistantMessage('新的会话已开始。你可以继续提问，或者上传文件后让我使用向量知识库来辅助回答。')];
    activeSession.value.updatedAt = Date.now();
    activeSession.value.title = '新对话';
    activeSession.value.summary = undefined;
    activeSession.value.context = undefined;
    input.value = '';
    errorMessage.value = '';
    noticeMessage.value = '当前会话已清空。';
    persistSessions();
  }

  function startFreshConversation() {
    createNewSession();
  }

  function toggleRag() {
    ragEnabled.value = !ragEnabled.value;
    noticeMessage.value = ragEnabled.value ? '已启用 RAG 检索。' : '已关闭 RAG 检索。';
  }

  function toggleSidebar() {
    sidebarOpen.value = !sidebarOpen.value;
  }

  function closeSidebar() {
    if (typeof window === 'undefined' || window.innerWidth <= 1080) {
      sidebarOpen.value = false;
    }
  }

  // Map iteration preserves submission order even when the sidebar is sorted differently.
  function drainQueue() {
    while (runningCount.value < MAX_STREAMS && queue.value.length) {
      const task = queue.value[0];
      task.phase = 'connecting';
      task.answer.status = 'streaming';
      void runTask(task);
    }
  }

  function stopStreaming(sessionId = activeConversationId.value) {
    const task = tasks.get(sessionId);
    if (!task) return;
    const queued = task.phase === 'queued';
    tasks.delete(sessionId);
    task.controller.abort();
    markInterrupted(task.answer);
    if (queued) task.answer.content = '已取消排队，未发送请求。';
    if (activeConversationId.value === sessionId) {
      noticeMessage.value = queued ? '已取消排队。' : '已停止生成。';
    }
    drainQueue();
    persistSessions();
  }

  function sendMessage(raw?: string) {
    const content = (raw ?? input.value).trim();
    const session = activeSession.value;
    if (!content || tasks.has(session.id)) return;

    errorMessage.value = '';
    noticeMessage.value = '';
    input.value = '';
    const question = createMessage('user', content);
    session.messages.push(question, {
      ...createMessage('assistant', ''), status: 'queued', citations: [], tools: []
    });
    session.hasUnread = false;
    session.title = buildSessionTitle(session.messages);
    // Keep the sidebar stable while several streams emit tokens concurrently.
    session.updatedAt = Date.now();
    tasks.set(session.id, shallowReactive<StreamTask>({
      session, question, answer: session.messages[session.messages.length - 1],
      controller: new AbortController(), ragEnabled: ragEnabled.value, phase: 'queued'
    }));
    drainQueue();
    persistSessions();
  }

  async function runTask(task: StreamTask) {
    const { session, question, answer, controller } = task;
    const turn = session.messages.filter(message => message.role === 'user').length;
    // The task object identifies this request, including stop-and-resend in one session.
    const isCurrent = () => tasks.get(session.id) === task && !controller.signal.aborted;
    const visible = () => activeConversationId.value === session.id;
    function fail(message: string) {
      markInterrupted(answer);
      answer.status = 'error';
      answer.content = message;
      if (visible()) errorMessage.value = message;
    }

    try {
      await streamAgentChat(
        toConversationMessages(session, question), session.summary, task.ragEnabled,
        event => {
          if (!isCurrent() || answer.status !== 'streaming') return;
          if (event.type === 'approval' && event.approval) {
            task.approval = { ...event.approval, deadline: Date.now() + event.approval.timeoutMs };
            task.phase = 'waiting_approval';
            if (visible()) closeSidebar();
            return;
          }
          if (event.type === 'summarizing') {
            task.phase = 'summarizing';
            return;
          }
          if (event.type === 'summary' && event.summary) session.summary = event.summary;
          if (event.type === 'context' && event.context) {
            task.phase = 'connecting';
            session.context = { ...event.context, turn };
          }
          if (event.type === 'token' && event.token) {
            task.phase = 'streaming';
            answer.content += event.token;
          }
          if (event.type === 'tool' && event.tool) {
            if (task.approval?.callId === event.tool.id) task.approval = undefined;
            task.phase = event.tool.status === 'running' ? 'tool_running' : 'connecting';
            if (event.tool.status === 'success' && ['delete_knowledge_document', 'clear_knowledge_documents', 'ingest_knowledge_documents'].includes(event.tool.name)) {
              void refreshDocuments(session.id);
            }
            mergeTool(answer.tools ?? (answer.tools = []), event.tool);
          }
          if (event.type === 'citations' && event.citations) answer.citations = event.citations;
          if (event.type === 'error') {
            const message = event.message || '请求失败';
            fail(event.details ? message + '\n' + event.details : message);
          }
          if (event.type === 'done') {
            if (event.citations?.length) answer.citations = event.citations;
            if (event.tools?.length) answer.tools = event.tools;
            answer.status = 'done';
          }
          schedulePersistSessions();
        },
        controller.signal
      );
      if (isCurrent() && answer.status === 'streaming') {
        markInterrupted(answer);
        if (visible()) errorMessage.value = '连接提前结束，未将本轮加入后续上下文。';
      }
    } catch (error) {
      if (isCurrent()) fail(error instanceof Error ? error.message : '请求失败，请稍后重试。');
    } finally {
      if (isCurrent()) {
        tasks.delete(session.id);
        session.hasUnread = !visible();
        drainQueue();
        persistSessions();
      }
    }
  }

  onScopeDispose(() => {
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', saveOnPageHide);
    clearPersistenceTimer();
    for (const task of tasks.values()) task.controller.abort();
    tasks.clear();
  });

  return {
    runningCount,
    maxStreams: MAX_STREAMS,
    hasAttention,
    queuedCount: computed(() => queue.value.length),
    isQueued: computed(() => activeTask.value?.phase === 'queued'),
    approval,
    context: computed(() => activeSession.value.context),
    summary: computed(() => activeSession.value.summary),
    isSummarizing,
    activeConversationId,
    activeSession,
    appendInput,
    clearKnowledge,
    clearMessages,
    closeSidebar,
    createNewSession,
    deleteSession,
    documentCount,
    documents,
    errorMessage,
    input,
    isResponding,
    messageCount,
    messages,
    noticeMessage,
    ragEnabled,
    refreshDocuments,
    removeDocument,
    sendMessage,
    sessionList,
    sidebarOpen,
    startFreshConversation,
    stopStreaming,
    switchSession,
    toggleRag,
    toggleSidebar,
    uploadKnowledge
  };
});
