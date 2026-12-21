import { randomUUID } from 'node:crypto';

const reads = new Set(['retrieve_knowledge', 'list_knowledge_documents', 'get_current_time']);
const writes = new Map([
  ['ingest_knowledge_documents', 'import'],
  ['delete_knowledge_document', 'delete'],
  ['clear_knowledge_documents', 'clear']
]);

// Only the live SSE stream receives this one-use handle. The POST cannot supply tool arguments.
export function createApprovalQueue(timeoutMs = 120_000) {
  const pending = new Map();

  function wait(request, emit, signal) {
    signal.throwIfAborted();
    const id = randomUUID();
    const expiresAt = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
      function finish(decision) {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        clearInterval(heartbeat);
        signal.removeEventListener('abort', abort);
        if (decision === 'abort') reject(signal.reason);
        else resolve(decision);
      }
      const abort = () => finish('abort');
      const timer = setTimeout(() => finish('expired'), timeoutMs);
      const heartbeat = setInterval(() => emit('heartbeat', {}), 15000);
      pending.set(id, { finish, expiresAt });
      signal.addEventListener('abort', abort, { once: true });
      emit('approval', { ...request, id, timeoutMs });
    });
  }

  function decide(id, decision) {
    if (decision !== 'approve' && decision !== 'reject') return false;
    const entry = pending.get(id);
    if (!entry) return false;
    if (Date.now() >= entry.expiresAt) {
      entry.finish('expired');
      return false;
    }
    entry.finish(decision);
    return true;
  }
  return { wait, decide };
}

function blocked(message, status = 'error') {
  return { status, message };
}

// One reviewer per response. A refusal also vetoes later mutations in the same model turn.
export function createToolReviewer({ queue, listDocuments, emit, signal }) {
  let veto;
  return async function review(call, args) {
    const name = call.function.name;
    if (reads.has(name)) return {};
    const action = writes.get(name);
    if (!action) return blocked('此工具未配置执行权限。');
    if (veto) return veto;

    let documents;
    if (action === 'import') {
      if (!Array.isArray(args.documents) || !args.documents.length ||
          args.documents.some(doc => !doc?.name || typeof doc.name !== 'string')) {
        return blocked('缺少有效的待导入文件。');
      }
      documents = args.documents.map(doc => ({
        name: doc.name,
        content: Array.isArray(doc.blocks) && doc.blocks.length
          ? doc.blocks.map(block => block?.text).join('\n\n') : doc.content
      }));
    } else {
      const all = await listDocuments();
      documents = action === 'delete' ? all.filter(doc => doc.id === args.id) : all;
      if (!documents.length) return blocked(action === 'delete' ? '指定文档不存在，请先查询文档列表。' : '知识库已为空。');
    }

    const decision = await queue.wait({ callId: call.id, action, documents }, emit, signal);
    signal.throwIfAborted();
    if (decision !== 'approve') {
      veto = decision === 'reject'
        ? blocked('用户已拒绝，本次及本轮后续写入均未执行。请勿重试。', 'rejected')
        : blocked('确认已超时，本次及本轮后续写入均未执行。请勿重试。', 'expired');
      return veto;
    }
    // Use only the server's snapshot. Ignore any scope provided by the model.
    return action === 'clear' ? { approvedIds: documents.map(doc => doc.id) } : {};
  };
}
