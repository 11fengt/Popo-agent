export type Role = 'user' | 'assistant' | 'system' | 'tool';
export type MessageStatus = 'idle' | 'queued' | 'streaming' | 'done' | 'error' | 'interrupted';
export type TaskPhase = 'queued' | 'connecting' | 'summarizing' | 'streaming' | 'tool_running' | 'waiting_approval';
export type ToolStatus = 'pending' | 'running' | 'success' | 'error' | 'rejected' | 'expired' | 'interrupted';

export interface ApprovalRequest {
  id: string;
  callId: string;
  action: 'import' | 'delete' | 'clear';
  documents: { id?: string; name: string; chunkCount?: number; content?: string }[];
  timeoutMs: number;
}

export interface Citation {
  id: string;
  title: string;
  snippet: string;
  source: string;
  score?: number;
  retrieval?: {
    vectorRank: number | null;
    vectorScore: number | null;
    keywordRank: number | null;
    bm25Score: number | null;
    rrfScore: number;
  };
}

export interface ToolInvocation {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: ToolStatus;
  result?: string;
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  createdAt: number;
  status: MessageStatus;
  citations?: Citation[];
  tools?: ToolInvocation[];
}

export interface SessionSummary {
  text: string;
  endId: string;
  turns: number;
}

export interface ContextUsage {
  // Added by the client. Older local snapshots only have the within-turn model round.
  turn?: number;
  used: number;
  inputLimit: number;
  recentLimit: number;
  recentTurns: number;
  recentAnswerIds: string[];
  omittedTurns: number;
  round: number;
  warning: string;
  breakdown: Record<'base' | 'recent' | 'summary' | 'question' | 'tools', number>;
}

export interface ChatSession {
  hasUnread?: boolean;
  summary?: SessionSummary;
  context?: ContextUsage;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface SessionListItem {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
  phase?: TaskPhase;
  queuePosition?: number;
  unread?: 'done' | 'error' | 'interrupted';
}

export interface KnowledgeDocument {
  id: string;
  name: string;
  createdAt: number;
  fileType?: string;
  chunkCount?: number;
}

export interface BackendStreamEvent {
  type: 'token' | 'tool' | 'citations' | 'done' | 'error' | 'summarizing' | 'summary' | 'context' | 'approval';
  approval?: ApprovalRequest;
  summary?: SessionSummary;
  context?: ContextUsage;
  token?: string;
  citations?: Citation[];
  tool?: ToolInvocation;
  tools?: ToolInvocation[];
  message?: string;
  details?: string;
  code?: string;
}

export interface ApiErrorPayload {
  error: string;
  details?: string;
  code?: string;
}

export interface QwenMessage {
  id?: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
}

export interface ServerDocumentResponse {
  id: string;
  name: string;
  createdAt: number;
  fileType?: string;
  chunkCount?: number;
}
