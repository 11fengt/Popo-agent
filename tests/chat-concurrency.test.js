import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createPinia } from 'pinia';
import { createServer } from 'vite';

let vite, useChatStore;
before(async () => {
  vite = await createServer({
    configFile: false,
    resolve: { alias: { '@': path.resolve('src') } },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }
  });
  ({ useChatStore } = await vite.ssrLoadModule('/src/stores/chat.ts'));
});
after(() => vite.close());

const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal, body }) => {
    assert.equal(url, '/api/chat/stream');
    const request = JSON.parse(body);
    const response = new ReadableStream({
      start(controller) {
        const emit = (type, data) => controller.enqueue(
          new TextEncoder().encode('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n')
        );
        requests.push({
          request, signal, emit,
          text: token => emit('token', { token }),
          close: () => controller.close(),
          done() { emit('done', {}); controller.close(); }
        });
      }
    });
    return new Response(response);
  });
  const store = useChatStore(createPinia());
  t.after(() => store.$dispose());
  function send(name) {
    if (store.messageCount > 1) store.createNewSession();
    store.sendMessage(name);
    return store.activeConversationId;
  }
  const item = id => store.sessionList.find(s => s.id === id);
  return { store, send, requests, item };
}

test('interleaved tokens, citations, context, summary, drafts and unread state belong to the origin session', async t => {
  const { store, send, requests, item } = setup(t);
  const a = send('A');
  store.input = 'draft A';
  const b = send('B');
  assert.equal(store.input, '');
  store.input = 'draft B';
  requests[0].text('a1');
  requests[1].text('b1');
  requests[0].emit('citations', { citations: [{ id: 'only-a' }] });
  requests[0].emit('summary', { summary: { text: 'summary A' } });
  requests[0].emit('context', { context: { used: 42 } });
  requests[0].text('a2');
  requests[0].done();
  await tick();
  assert.equal(store.messages.at(-1).content, 'b1');
  assert.equal(store.context, undefined);
  assert.equal(store.summary, undefined);
  assert.equal(item(a).unread, 'done');
  assert.equal(store.hasAttention, true);
  store.switchSession(a);
  assert.equal(store.input, 'draft A');
  assert.equal(store.messages.at(-1).content, 'a1a2');
  assert.equal(store.messages.at(-1).citations[0].id, 'only-a');
  assert.equal(store.context.used, 42);
  assert.equal(store.summary.text, 'summary A');
  assert.equal(store.hasAttention, false);
  store.switchSession(b);
  assert.equal(store.input, 'draft B');
  requests[1].done();
  await tick();
  assert.equal(store.runningCount, 0);
});

test('one stream per conversation, three slots, FIFO, cancel before dispatch, protect active sessions', async t => {
  const { store, send, requests, item } = setup(t);
  const [a, b, c, d, e, f] = ['A','B','C','D','E','F'].map(send);
  store.sendMessage('duplicate');
  assert.equal(requests.length, 3);
  assert.equal(store.runningCount, 3);
  assert.equal(item(f).queuePosition, 3);
  store.deleteSession(d);
  assert.ok(item(d));
  store.stopStreaming(e);
  assert.equal(item(f).queuePosition, 2);
  store.stopStreaming(b);
  assert.equal(requests[1].signal.aborted, true);
  assert.equal(requests[0].signal.aborted, false);
  assert.equal(requests[3].request.messages.at(-1).content, 'D');
  assert.equal(store.isQueued, true);
  requests[0].done();
  await tick();
  assert.equal(requests[4].request.messages.at(-1).content, 'F');
  assert.equal(store.queuedCount, 0);
  assert.equal(store.runningCount, 3);
  assert.equal(item(a).unread, 'done');
  assert.equal(item(c).phase, 'connecting');
  assert.equal(requests.length, 5);
});

test('stop then resend ignores previous completion and releases only its own slot', async t => {
  const { store, send, requests } = setup(t);
  send('A');
  store.stopStreaming();
  store.sendMessage('replacement');
  requests[0].text('late');
  requests[0].done();
  requests[1].text('new');
  await tick();
  assert.equal(store.runningCount, 1);
  assert.equal(store.messages.at(-1).content, 'new');
  assert.equal(store.messages.at(-3).status, 'interrupted');
  assert.deepEqual(requests[1].request.messages, [{ role: 'user', content: 'replacement' }]);
});

test('approval deadlines and tool results remain scoped even with duplicate model tool IDs', async t => {
  const { store, send, requests, item } = setup(t);
  const a = send('A');
  const b = send('B');
  for (const [i, stream] of requests.entries()) {
    stream.emit('approval', { id: 'id' + i, callId: 'shared', timeoutMs: 120000 });
  }
  await tick();
  assert.equal(store.approval.id, 'id1');
  const deadline = store.approval.deadline;
  store.switchSession(a);
  assert.equal(store.approval.id, 'id0');
  requests[0].emit('tool', { id: 'shared', name: 'clear_knowledge_documents', status: 'rejected' });
  await tick();
  assert.equal(store.approval, undefined);
  assert.equal(item(b).phase, 'waiting_approval');
  store.switchSession(b);
  assert.equal(store.approval.deadline, deadline);
  store.stopStreaming();
  assert.equal(store.approval, undefined);
  assert.equal(requests[0].signal.aborted, false);
});

test('background failures and interrupted responses release slots without leaking banners or reconnecting', async t => {
  const { store, send, requests, item } = setup(t);
  const a = send('A');
  const b = send('B');
  send('C');
  send('D');
  requests[0].emit('error', { message: 'A failed' });
  requests[0].close();
  requests[1].text('partial');
  requests[1].close();
  await tick();
  assert.equal(store.errorMessage, '');
  assert.equal(item(a).unread, 'error');
  assert.equal(item(b).unread, 'interrupted');
  assert.equal(requests.length, 4);
  assert.equal(store.runningCount, 2);
  store.switchSession(b);
  assert.equal(store.messages.at(-1).content, 'partial');
});
