<template>
  <main class="yuan-agent-page">
    <div v-if="store.sidebarOpen" class="mobile-mask" @click="store.closeSidebar"></div>

    <section
      class="app-layout"
      :class="{ 'sidebar-open': store.sidebarOpen }"
    >
      <aside class="sidebar-shell" :class="{ 'sidebar-open': store.sidebarOpen }">
        <div class="sidebar-topbar mobile-only">
          <button class="nav-icon-button" @click="store.closeSidebar">✕</button>
          <span>菜单</span>
        </div>

        <div class="sidebar-branding">
          <div class="logo-glyph" aria-hidden="true">
            <img class="logo-image" src="/logo.png" alt="Logo" />
          </div>
          <div class="brand-copy">
            <!-- <p class="sidebar-overline">wang-agent workspace</p> -->
            <h2>wang-tf</h2>
            <span class="brand-subline">个人文档问答的agent工作台</span>
          </div>
        </div>

        <nav class="sidebar-nav">
          <button class="nav-entry nav-entry-primary" @click="store.startFreshConversation">
            发起新对话
          </button>
        </nav>

        <SessionPanel
          :active-session-id="store.activeConversationId"
          :running-count="store.runningCount"
          :max-streams="store.maxStreams"
          :queued-count="store.queuedCount"
          :sessions="store.sessionList"
          @stop-session="store.stopStreaming"
          @delete-session="store.deleteSession"
          @new-session="store.startFreshConversation"
          @switch-session="store.switchSession"
        />

        <KnowledgePanel
          :documents="store.documents"
          @clear="store.clearKnowledge"
          @remove="store.removeDocument"
          @upload="store.uploadKnowledge"
        />

        <div class="sidebar-footer">
          <button class="nav-entry">设置和帮助</button>
        </div>
      </aside>

      <section class="main-shell">
        <TopBar
          :conversation-id="store.activeConversationId"
          :has-attention="store.hasAttention"
          :queued="store.isQueued"
          :document-count="store.documentCount"
          :is-responding="store.isResponding"
          :message-count="store.messageCount"
          :rag-enabled="store.ragEnabled"
          @menu="store.toggleSidebar"
          @new-session="store.startFreshConversation"
          @stop="store.stopStreaming()"
          @toggle-rag="store.toggleRag"
        />

        <section class="conversation-shell">
          <WelcomePanel v-if="store.messageCount <= 1" />
          <AsyncChatPanel v-else :key="store.activeConversationId" :messages="store.messages" :awaiting-approval="!!store.approval" />
        </section>

        <div v-if="store.noticeMessage" class="notice-banner">{{ store.noticeMessage }}</div>
        <div v-if="store.errorMessage" class="error-banner">{{ store.errorMessage }}</div>

        <ApprovalCard v-if="store.approval" :key="store.approval.id" :request="store.approval" />
        <ComposerPanel
          v-else
          v-model="store.input"
          :queued="store.isQueued"
          :disabled="store.isResponding"
          :document-count="store.documentCount"
          :rag-enabled="store.ragEnabled"
          :voice-error="speech.error.value"
          :voice-status="speech.status.value"
          :voice-supported="speech.supported.value"
          @submit="store.sendMessage()"
          @voice="handleVoice"
        />
      </section>
    </section>
  </main>
</template>

<script setup lang="ts">
import { defineAsyncComponent, h, onMounted } from 'vue';
import ComposerPanel from '@/components/ComposerPanel.vue';
import ApprovalCard from '@/components/ApprovalCard.vue';
import KnowledgePanel from '@/components/KnowledgePanel.vue';
import SessionPanel from '@/components/SessionPanel.vue';
import TopBar from '@/components/TopBar.vue';
import WelcomePanel from '@/components/WelcomePanel.vue';
import { useSpeechRecognition } from '@/composables/useSpeechRecognition';
import { useChatStore } from '@/stores/chat';

const AsyncChatPanel = defineAsyncComponent({
  loader: () => import('@/components/ChatPanel.vue'),
  loadingComponent: () => h('div', { class: 'conversation-empty', role: 'status' }, '正在加载对话…'),
  errorComponent: () => h('div', { class: 'conversation-empty', role: 'alert' }, '对话加载失败，请刷新页面重试。')
});

const store = useChatStore();
const speech = useSpeechRecognition((text) => {
  store.appendInput(text);
});

onMounted(() => {
  store.refreshDocuments();
});

function handleVoice() {
  if (speech.status.value === 'recording') {
    speech.stop();
    return;
  }

  if (speech.status.value === 'idle') {
    speech.start();
  }
}
</script>
