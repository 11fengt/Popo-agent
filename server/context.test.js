import assert from 'node:assert/strict';
import test from 'node:test';
import { createContext } from './context.js';

const pair = (n, size = 10) => [
  { role: 'user', content: '问'.repeat(size) },
  { role: 'assistant', id: 'a' + n, content: '答'.repeat(size) }
];
const question = { role: 'user', content: '那第三作者呢？' };
const previous = { text: '之前讨论论文。', turns: 2, endId: 'a2' };
function start(history, options = {}) {
  const events = [];
  const context = createContext({
    messages: [...history, question],
    recentLimit: 60, inputLimit: 4096,
    summarize: async () => '新摘要',
    emit: (type, data) => events.push({ type, ...data }),
    ...options
  });
  return {
    events,
    prepare: (extra = []) => context.prepare({
      tools: [{ type: 'function' }],
      messages: [{ role: 'system', content: '助手' }, context.question, ...extra]
    })
  };
}

test('short turns beyond 12 messages survive, no orphan assistant or internal ids', async () => {
  const history = Array.from({ length: 8 }, (_, i) => pair(i)).flat();
  const { events, prepare } = start([{ role: 'assistant', content: '欢迎' }, ...history], { recentLimit: 300 });
  const { messages } = await prepare();
  assert.equal(messages.length, 18);
  assert.ok(messages.every(message => !message.id));
  assert.deepEqual(messages.at(-1), question);
  assert.deepEqual(events.map(e => e.type), ['context']);
  assert.equal(events[0].context.recentTurns, 8);
});

test('only new old turns join the summary, retaining the newest complete pair', async () => {
  let data;
  const { events, prepare } = start([...pair(3), ...pair(4), ...pair(5)], {
    summary: previous,
    summarize: async messages => { data = JSON.parse(messages[1].content); return '新摘要'; }
  });
  const { messages } = await prepare();
  assert.equal(data.previous, previous.text);
  assert.equal(data.additions.length, 2);
  assert.deepEqual(events[1].summary, { text: '新摘要', turns: 4, endId: 'a4' });
  assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'user', 'assistant', 'user']);
  assert.match(messages[1].content, /新摘要/);
  assert.equal(events.at(-1).context.recentTurns, 1);
  assert.deepEqual(events.at(-1).context.recentAnswerIds, ['a5']);
});

test('failed summary preserves saved note and reports dropped turns', async () => {
  const { events, prepare } = start([...pair(3), ...pair(4), ...pair(5)], {
    summary: previous, summarize: async () => { throw Error('timeout'); }
  });
  const { messages } = await prepare();
  assert.match(messages[1].content, /之前讨论论文/);
  assert.equal(events.at(-1).context.omittedTurns, 1);
  assert.ok(events.at(-1).context.warning);
  assert.ok(!events.some(e => e.type === 'summary'));
});

test('tool rounds recalculate budget without separating calls and results or repeating summary', async () => {
  const { events, prepare } = start([...pair(1), ...pair(2), ...pair(3)]);
  await prepare();
  const tools = [
    { role: 'assistant', content: '', tool_calls: [{ id: 'x' }] },
    { role: 'tool', tool_call_id: 'x', content: '知'.repeat(3980) }
  ];
  const { messages } = await prepare(tools);
  assert.deepEqual(messages.slice(-3), [question, ...tools]);
  assert.equal(events.filter(e => e.type === 'summary').length, 1);
  const stats = events.at(-1).context;
  assert.equal(stats.round, 2);
  assert.ok(stats.breakdown.tools >= 3980);
  assert.ok(stats.used <= stats.inputLimit);
  assert.equal(stats.used, Object.values(stats.breakdown).reduce((a, b) => a + b, 0));
  await assert.rejects(prepare([{ role: 'tool', content: '知'.repeat(5000) }]), /预算/);
});

test('aborted compression does not commit or send a completion', async () => {
  const controller = new AbortController();
  const { events, prepare } = start([ ...pair(1, 50) ], {
    signal: controller.signal,
    summarize: async () => { controller.abort(); return '丢弃'; }
  });
  await assert.rejects(prepare(), { name: 'AbortError' });
  assert.deepEqual(events.map(e => e.type), ['summarizing']);
});

test('old sessions get a bounded prefix summary with an accurate cursor', async () => {
  const { events, prepare } = start(Array.from({ length: 12 }, (_, i) => pair(i, 300)).flat());
  await prepare();
  const { turns, endId } = events[1].summary;
  assert.ok(turns > 0 && turns < 12);
  assert.equal(endId, 'a' + (turns - 1));
  assert.equal(events.at(-1).context.omittedTurns, 12 - turns);
});
