<template>
  <DynamicScroller
    ref="scrollerRef"
    class="conversation-scroller"
    :items="messages"
    :min-item-size="120"
    key-field="id"
  >
    <template #default="{ item, index, active }">
      <DynamicScrollerItem
        :item="item"
        :active="active"
        :size-dependencies="[item.content, JSON.stringify(item.tools || []), JSON.stringify(item.citations || [])]"
        :data-index="index"
        emit-resize
        @resize="restoreScrollPosition"
      >
        <MessageCard :message="item" @toggle-detail="rememberScrollPosition(item.id)" />
      </DynamicScrollerItem>
    </template>
  </DynamicScroller>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import { DynamicScroller, DynamicScrollerItem } from 'vue-virtual-scroller';
import 'vue-virtual-scroller/dist/vue-virtual-scroller.css';
import type { ChatMessage } from '@/types/chat';
import MessageCard from './MessageCard.vue';

const props = defineProps<{
  messages: ChatMessage[];
}>();

const scrollerRef = ref<any>(null);

// 虚拟列表会按整条消息的高度差补偿滚动，展开长引用时保持当前阅读位置。
let detailAnchor: { id: string; top: number } | undefined;

function rememberScrollPosition(id: string) {
  detailAnchor = { id, top: scrollerRef.value.$el.scrollTop };
}

async function restoreScrollPosition(id: string | number) {
  if (detailAnchor?.id !== id) return;
  const { top } = detailAnchor;
  detailAnchor = undefined;
  await nextTick();
  if (scrollerRef.value) scrollerRef.value.$el.scrollTop = top;
}

async function scrollToBottom() {
  await nextTick();
  const lastIndex = props.messages.length - 1;
  if (lastIndex >= 0) {
    scrollerRef.value?.scrollToItem(lastIndex);
  }
}

watch(
  () => props.messages.map((message) => `${message.id}:${message.content.length}:${message.status}`).join('|'),
  () => {
    scrollToBottom();
  },
  { immediate: true }
);
</script>
