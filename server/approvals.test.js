import test from 'node:test';
import assert from 'node:assert/strict';
import { createApprovalQueue, createToolReviewer } from './approvals.js';
import { runStreamingChat } from './chat-stream.js';

const clear = 'clear_knowledge_documents';
const remove = 'delete_knowledge_document';
const insert = 'ingest_knowledge_documents';
const docs = [{ id: 'doc-1', name: '文档.txt', chunkCount: 3 }];
const call = (name, args = {}) => ({
  index: 0, id: 'same-model-id', type: 'function',
  function: { name, arguments: JSON.stringify(args) }
});

function reviewFixture(timeout, queue = createApprovalQueue(timeout)) {
  const controller = new AbortController();
  const events = [];
  const emit = (event, data) => events.push({ event, data });
  const review = createToolReviewer({
    queue, signal: controller.signal, emit, listDocuments: async () => docs
  });
  return { controller, queue, review, events, emit };
}

test('read tools run directly, unknown tools and missing documents fail closed', async () => {
  const { review, events } = reviewFixture();
  for (const name of ['get_current_time', 'retrieve_knowledge', 'list_knowledge_documents']) {
    assert.deepEqual(await review(call(name), {}), {});
  }
  assert.equal((await review(call('new_tool'), {})).status, 'error');
  assert.equal((await review(call(remove), { id: 'missing' })).status, 'error');
  assert.equal(events.length, 0);
});

test('approval is single-use and restricts clear to server-listed IDs', async () => {
  const { review, queue, events } = reviewFixture();
  const promise = review(call(clear), { approvedIds: ['unrelated'] });
  await Promise.resolve();
  const { id, documents } = events[0].data;
  assert.deepEqual(documents, docs);
  assert.equal(queue.decide(id, 'invalid'), false);
  assert.equal(queue.decide('other', 'approve'), false);
  assert.equal(queue.decide(id, 'approve'), true);
  assert.equal(queue.decide(id, 'approve'), false);
  assert.deepEqual(await promise, { approvedIds: ['doc-1'] });
});

test('same model call id in different streams has independent decisions', async () => {
  const first = reviewFixture();
  const second = reviewFixture(undefined, first.queue);
  const a = first.review(call(remove), { id: 'doc-1' });
  const b = second.review(call(remove), { id: 'doc-1' });
  await Promise.resolve();
  const id = first.events[0].data.id;
  assert.notEqual(id, second.events[0].data.id);
  first.queue.decide(id, 'reject');
  second.queue.decide(second.events[0].data.id, 'approve');
  assert.equal((await a).status, 'rejected');
  assert.deepEqual(await b, {});
  assert.equal((await first.review(call(clear), {})).status, 'rejected');
  assert.equal(first.events.length, 1);
});

test('approval timeout never permits a late confirmation', async () => {
  const { review, queue, events } = reviewFixture(12);
  assert.equal((await review(call(clear), {})).status, 'expired');
  assert.equal(queue.decide(events[0].data.id, 'approve'), false);
});

test('disconnect removes pending import and exposes only a preview to the stream', async () => {
  const { review, controller, events, queue } = reviewFixture();
  const args = { documents: [{ name: 'test.md', blocks: [{ text: 'test' }] }] };
  const promise = review(call(insert, args), args);
  const { id, documents } = events[0].data;
  assert.equal(documents[0].content, 'test');
  controller.abort();
  await assert.rejects(promise, { name: 'AbortError' });
  assert.equal(queue.decide(id, 'approve'), false);
});

for (const decision of ['approve', 'reject']) {
  test('stream pauses before MCP and returns ' + decision + ' result to model', async () => {
    const { controller, queue, review, events, emit } = reviewFixture();
    const executed = [];
    const messages = [];
    const task = runStreamingChat({
      messages, tools: [{ type: 'function', function: { name: clear } }],
      signal: controller.signal, reviewTool: review, onEvent: emit,
      requestCompletion: async () => {
        const choice = messages.length
          ? { delta: { content: 'ok' }, finish_reason: 'stop' }
          : { delta: { tool_calls: [call(clear)] }, finish_reason: 'tool_calls' };
        return new Response('data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n');
      },
      executeTool: async (tool, ids) => {
        executed.push(ids);
        return { args: {}, citations: [], resultPayload: { ok: true }, resultText: 'ok' };
      }
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events.map(item => item.event), ['approval']);
    assert.equal(executed.length, 0);
    queue.decide(events[0].data.id, decision);
    await task;
    const approved = decision === 'approve';
    assert.deepEqual(executed, approved ? [['doc-1']] : []);
    assert.equal(JSON.parse(messages.at(-1).content).ok, approved);
    assert.equal(events.at(-1).data.tools[0].status, approved ? 'success' : 'rejected');
    assert.ok(!JSON.stringify(events.at(-1)).includes(events[0].data.id));
  });
}
