import express from 'express';
import cors from 'cors';
import multer from 'multer';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parseUploadedDocument } from './document-processing.js';
import { runStreamingChat } from './chat-stream.js';
import { createContext, DEFAULT_INPUT_TOKENS, DEFAULT_RECENT_TOKENS } from './context.js';
import { createApprovalQueue, createToolReviewer } from './approvals.js';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();
const approvals = createApprovalQueue();
const upload = multer({ storage: multer.memoryStorage() });

app.use(cors());
app.use(express.json({ limit: '4mb' }));

const config = {
  recentLimit: Math.max(128, Math.floor(Number(process.env.CONTEXT_RECENT_TOKENS) || DEFAULT_RECENT_TOKENS)),
  inputLimit: Math.max(4096, Math.floor(Number(process.env.CONTEXT_INPUT_TOKENS) || DEFAULT_INPUT_TOKENS)),
  apiKey: process.env.QWEN_API_KEY,
  baseUrl: (process.env.QWEN_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, ''),
  model: process.env.QWEN_MODEL || 'qwen-plus',
  port: Number(process.env.SERVER_PORT || 8787)
};

function createAppError(code, message, details = '', status = 500) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  error.status = status;
  return error;
}

function getErrorPayload(error, fallbackMessage) {
  if (error && typeof error === 'object' && 'message' in error) {
    return {
      code: error.code || 'UNKNOWN_ERROR',
      message: error.message || fallbackMessage,
      details: error.details || '',
      status: error.status || 500
    };
  }

  return {
    code: 'UNKNOWN_ERROR',
    message: fallbackMessage,
    details: '',
    status: 500
  };
}

async function qwenFetch(endpoint, body, stream = false, signal) {
  if (!config.apiKey) {
    throw createAppError('MISSING_API_KEY', '缺少 Qwen API Key', '请检查服务端 `.env.local` 中的 `QWEN_API_KEY` 配置。', 500);
  }

  let response;
  try {
    response = await fetch(`${config.baseUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify(body),
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw createAppError(
      'NETWORK_UNREACHABLE',
      '无法连接到 Qwen 服务',
      '当前运行环境访问 DashScope 失败。请检查网络、代理、VPN 或防火墙设置。',
      502
    );
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    if (response.status === 401) {
      throw createAppError('INVALID_API_KEY', 'Qwen API Key 无效或已过期', text || '请检查 `QWEN_API_KEY` 是否正确。', 401);
    }

    if (response.status === 429) {
      throw createAppError('RATE_LIMITED', 'Qwen 请求过于频繁', text || '请稍后重试，或检查账户配额是否充足。', 429);
    }

    throw createAppError('QWEN_HTTP_ERROR', `Qwen 请求失败（${response.status}）`, text || '上游模型服务返回异常响应。', 502);
  }

  if (stream) {
    return response;
  }

  return response.json();
}

function sendSse(res, event, data) {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

let mcpSessionPromise = null;

async function createMcpSession() {
  if (mcpSessionPromise) {
    return mcpSessionPromise;
  }

  mcpSessionPromise = (async () => {
    const client = new McpClient({
      name: 'yuan-agent-chat-orchestrator',
      version: '1.0.0'
    });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(__dirname, './mcp-server.js')],
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        NODE_ENV: process.env.NODE_ENV || 'development'
      },
      stderr: 'pipe'
    });

    if (transport.stderr) {
      transport.stderr.on('data', (chunk) => {
        const message = chunk.toString().trim();
        if (message) {
          console.error(`[mcp-server] ${message}`);
        }
      });
    }

    await client.connect(transport);

    const session = {
      client,
      transport,
      async close() {
        mcpSessionPromise = null;
        await client.close().catch(() => {});
        await transport.close().catch(() => {});
      }
    };

    return session;
  })().catch((error) => {
    mcpSessionPromise = null;
    throw error;
  });

  return mcpSessionPromise;
}

function normalizeStructuredContent(result) {
  if (result && typeof result === 'object' && 'structuredContent' in result && result.structuredContent) {
    return result.structuredContent;
  }
  if (result && typeof result === 'object' && 'toolResult' in result) {
    return result.toolResult;
  }
  return {};
}

function contentToText(result) {
  if (!result || typeof result !== 'object' || !('content' in result) || !Array.isArray(result.content)) {
    return '';
  }

  return result.content
    .filter((item) => item && typeof item === 'object' && item.type === 'text')
    .map((item) => item.text || '')
    .join('\n')
    .trim();
}

function buildToolDefinitions(tools) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description || '',
      parameters: tool.name === 'clear_knowledge_documents' ? { type: 'object', properties: {} } : tool.inputSchema || {
        type: 'object',
        properties: {}
      }
    }
  }));
}

async function executeToolCallWithMcp(client, toolCall, signal, approvedIds) {
  const name = toolCall.function?.name || 'unknown';
  const args = toolCall.function?.arguments ? JSON.parse(toolCall.function.arguments) : {};
  const result = await client.callTool({
    name,
    arguments: approvedIds ? { approvedIds } : args
  }, undefined, { signal });

  const structured = normalizeStructuredContent(result);
  const text = contentToText(result);
  const isError = !!(result && typeof result === 'object' && 'isError' in result && result.isError);

  return {
    args,
    isError,
    resultText: text || JSON.stringify(structured, null, 2),
    resultPayload: structured,
    citations: Array.isArray(structured?.citations) ? structured.citations : []
  };
}

app.get('/api/health', async (_, res) => {
  try {
    const session = await createMcpSession();
    const result = await session.client.callTool({
      name: 'list_knowledge_documents',
      arguments: {}
    });

    const structured = normalizeStructuredContent(result);
    if (result.isError) {
      throw createAppError(
        structured.code || 'MCP_TOOL_ERROR',
        structured.message || 'MCP 健康检查失败',
        structured.details || '',
        structured.status || 503
      );
    }
    res.json({
      ok: true,
      documents: Array.isArray(structured.documents) ? structured.documents.length : 0,
      mcp: true
    });
  } catch (error) {
    const payload = getErrorPayload(error, 'MCP 健康检查失败');
    res.status(payload.status).json({
      ok: false,
      code: payload.code,
      error: payload.message,
      details: payload.details
    });
  }
});

app.get('/api/knowledge', async (_, res) => {
  try {
    const session = await createMcpSession();
    const result = await session.client.callTool({
      name: 'list_knowledge_documents',
      arguments: {}
    });

    const structured = normalizeStructuredContent(result);
    if (result.isError) {
      throw createAppError(
        structured.code || 'MCP_TOOL_ERROR',
        structured.message || '加载知识库失败',
        structured.details || '',
        structured.status || 503
      );
    }
    res.json({
      documents: structured.documents || []
    });
  } catch (error) {
    const payload = getErrorPayload(error, '加载知识库失败');
    res.status(payload.status).json({
      error: payload.message,
      code: payload.code,
      details: payload.details
    });
  }
});

app.post('/api/knowledge/upload', upload.array('files'), async (req, res) => {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    const documents = await Promise.all(files.map((file) => parseUploadedDocument(file)));
    const session = await createMcpSession();
    const result = await session.client.callTool({
      name: 'ingest_knowledge_documents',
      arguments: {
        documents
      }
    });

    const structured = normalizeStructuredContent(result);
    if (result.isError) {
      throw createAppError(
        structured.code || 'MCP_TOOL_ERROR',
        structured.message || '知识库导入失败',
        structured.details || '',
        structured.status || 400
      );
    }

    res.json({
      documents: structured.documents || [],
      message: structured.message || '上传成功'
    });
  } catch (error) {
    const payload = getErrorPayload(error, '知识库导入失败');
    res.status(payload.status).json({
      error: payload.message,
      code: payload.code,
      details: payload.details
    });
  }
});

app.delete('/api/knowledge/:id', async (req, res) => {
  try {
    const session = await createMcpSession();
    const result = await session.client.callTool({
      name: 'delete_knowledge_document',
      arguments: { id: req.params.id }
    });

    const structured = normalizeStructuredContent(result);
    if (result.isError) {
      throw createAppError(
        structured.code || 'MCP_TOOL_ERROR',
        structured.message || '删除失败',
        structured.details || '',
        structured.status || 400
      );
    }

    res.json({ ok: true });
  } catch (error) {
    const payload = getErrorPayload(error, '删除失败');
    res.status(payload.status).json({
      error: payload.message,
      code: payload.code,
      details: payload.details
    });
  }
});

app.delete('/api/knowledge', async (_, res) => {
  try {
    const session = await createMcpSession();
    const result = await session.client.callTool({
      name: 'clear_knowledge_documents',
      arguments: {}
    });

    const structured = normalizeStructuredContent(result);
    if (result.isError) {
      throw createAppError(
        structured.code || 'MCP_TOOL_ERROR',
        structured.message || '清空失败',
        structured.details || '',
        structured.status || 400
      );
    }

    res.json({ ok: true });
  } catch (error) {
    const payload = getErrorPayload(error, '清空失败');
    res.status(payload.status).json({
      error: payload.message,
      code: payload.code,
      details: payload.details
    });
  }
});

app.post('/api/chat/approvals', (req, res) => {
  const { id, decision } = req.body ?? {};
  if (typeof id !== 'string' || !['approve', 'reject'].includes(decision)) {
    return res.status(400).json({ error: '无效的确认请求。' });
  }
  if (!approvals.decide(id, decision)) {
    return res.status(409).json({ error: '请求已处理或已失效。' });
  }
  res.status(204).end();
});

app.post('/api/chat/stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = new AbortController();
  const abortOnClose = () => controller.abort();
  res.on('close', abortOnClose);

  try {
    const session = await createMcpSession();
    const availableTools = await session.client.listTools();
    const emit = (event, data) => sendSse(res, event, data);
    const context = createContext({
      messages: Array.isArray(req.body?.messages) ? req.body.messages : [],
      summary: req.body?.summary,
      recentLimit: config.recentLimit,
      inputLimit: config.inputLimit,
      signal: controller.signal,
      emit,
      summarize: async (messages) => {
        const result = await qwenFetch('/chat/completions', {
          model: config.model, messages, temperature: 0, max_tokens: 768, stream: false
        }, false, AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]));
        const choice = result.choices?.[0];
        if (choice?.finish_reason === 'stop') return choice.message?.content;
      }
    });
    const messages = [
      {
        role: 'system',
        content: [
          '你是一个中文 Agent 助手。',
          '你可以通过 MCP 工具检索知识库、查看文档列表、导入或删除文档、获取当前时间。',
          '仅在用户明确要求时发起文档变更。删除单份文档前先查询列表获取准确 ID，清空请调用 clear_knowledge_documents。系统会在执行前向用户展示确认卡。仅根据工具返回结果报告执行情况，拒绝或超时后不要重试。',
          req.body?.ragEnabled === false
            ? '本轮用户关闭了 RAG，不要调用 retrieve_knowledge。'
            : '当用户的问题依赖知识库内容时，优先调用 retrieve_knowledge。',
          '最终回答需要清晰、结构化、简洁。'
        ].join('\n')
      },
      context.question
    ];

    const toolDefinitions = buildToolDefinitions(availableTools.tools || []);
    await runStreamingChat({
      messages,
      tools: toolDefinitions,
      signal: controller.signal,
      requestCompletion: async (body) => qwenFetch('/chat/completions', {
        model: config.model,
        temperature: 0.4,
        ...await context.prepare(body)
      }, true, controller.signal),
      reviewTool: createToolReviewer({
        queue: approvals, emit, signal: controller.signal,
        listDocuments: async () => {
          const result = await session.client.callTool({
            name: 'list_knowledge_documents', arguments: {}
          }, undefined, { signal: controller.signal });
          const documents = normalizeStructuredContent(result)?.documents;
          if (result.isError || !Array.isArray(documents)) throw new Error('无法核对知识库文档，已停止操作。');
          return documents;
        }
      }),
      executeTool: (call, ids) => executeToolCallWithMcp(session.client, call, controller.signal, ids),
      onEvent: emit
    });
    res.end();
  } catch (error) {
    if (controller.signal.aborted || res.destroyed) return;
    const payload = getErrorPayload(error, '服务异常');
    sendSse(res, 'error', {
      code: payload.code,
      message: payload.message,
      details: payload.details
    });
    res.end();
  } finally {
    res.off('close', abortOnClose);
  }
});

app.use(express.static(path.resolve(__dirname, '../dist')));
app.get('*', (_, res) => {
  res.sendFile(path.resolve(__dirname, '../dist/index.html'));
});

app.listen(config.port, '127.0.0.1', () => {
  console.log(`Server running at http://127.0.0.1:${config.port}`);
});
