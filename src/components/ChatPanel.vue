<template>
  <DynamicScroller
    ref="scrollerRef"
    class="conversation-scroller"
    :items="history"
    :min-item-size="120"
    key-field="id"
    tabindex="0"
    aria-label="聊天记录"
    @scroll.passive="onScroll"
  >
    <template #default="{ item, index, active }">
      <DynamicScrollerItem
        :item="item"
        :active="active"
        :size-dependencies="[item.content, JSON.stringify(item.tools || []), JSON.stringify(item.citations || [])]"
        :data-index="index"
        emit-resize
        @resize="onHistoryResize"
      >
        <MessageCard :message="item" @toggle-detail="rememberScrollPosition(item.id)" />
      </DynamicScrollerItem>
    </template>
    <!-- Keep the growing answer out of the virtual list's height compensation. -->
    <template #after>
      <div ref="tail">
        <MessageCard
          v-if="latest"
          :key="latest.id"
          :message="latest"
          :waiting="awaitingApproval && latest.status === 'streaming'"
          @toggle-detail="pauseForDetails"
        />
      </div>
    </template>
  </DynamicScroller>
  <button v-if="!following" type="button" class="jump-to-latest" @click="jumpToLatest">
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M8 2v11m-5-5 5 5 5-5"/>
    </svg>
    回到最新
  </button>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { DynamicScroller, DynamicScrollerItem } from 'vue-virtual-scroller';
import 'vue-virtual-scroller/dist/vue-virtual-scroller.css';
import type { ChatMessage } from '@/types/chat';
import MessageCard from './MessageCard.vue';

const props = defineProps<{
  messages: ChatMessage[];
  awaitingApproval?: boolean;
}>();

const history = computed(() => props.messages.slice(0, -1));
const latest = computed(() => props.messages[props.messages.length - 1]);
const scrollerRef = ref<{ $el: HTMLElement } | null>(null);
const tail = ref<HTMLElement | null>(null);
const following = ref(true);
let observer: ResizeObserver | undefined;
let pinnedTop = 0;

function onScroll() {
  const el = scrollerRef.value?.$el;
  if (!el) return;
  // A scroll event from our last write can arrive after another chunk grew the tail.
  // Only a changed scroll position can mean the reader moved away.
  if (following.value && el.scrollTop === pinnedTop) return;
  following.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 12;
  if (following.value) pinnedTop = el.scrollTop;
}

function syncBottom() {
  const el = scrollerRef.value?.$el;
  if (!el) return;
  if (!following.value) return onScroll();
  el.scrollTop = el.scrollHeight;
  pinnedTop = el.scrollTop;
}

function jumpToLatest() {
  following.value = true;
  syncBottom();
}

onMounted(() => {
  const el = scrollerRef.value?.$el;
  if (!el || !tail.value) return;
  observer = new ResizeObserver(syncBottom);
  observer.observe(el);
  observer.observe(tail.value);
  jumpToLatest();
});

onBeforeUnmount(() => observer?.disconnect());
watch(() => latest.value?.id, jumpToLatest, { flush: 'post' });

function pauseForDetails() {
  following.value = false;
  nextTick(onScroll);
}

// 虚拟列表会按整条消息的高度差补偿滚动，展开长引用时保持当前阅读位置。
let detailAnchor: { id: string; top: number } | undefined;

function rememberScrollPosition(id: string) {
  const el = scrollerRef.value?.$el;
  if (el) detailAnchor = { id, top: el.scrollTop };
}

async function onHistoryResize(id: string | number) {
  if (detailAnchor?.id !== id) {
    await nextTick();
    if (following.value) syncBottom();
    return;
  }
  const { top } = detailAnchor;
  detailAnchor = undefined;
  following.value = false;
  await nextTick();
  if (scrollerRef.value) scrollerRef.value.$el.scrollTop = top;
  onScroll();
}
</script>

<style scoped>
.conversation-scroller { overflow-anchor: none; }
.jump-to-latest {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  position: absolute;
  bottom: 12px;
  left: 50%;
  transform: translateX(-50%);
  padding: 8px 14px;
  border-radius: 999px;
  border: 1px solid var(--panel-line-strong);
  background: var(--panel-raised);
  box-shadow: var(--shadow);
  color: var(--heading);
  font-size: 13px;
}
.jump-to-latest:hover { background: var(--active); }
</style>
