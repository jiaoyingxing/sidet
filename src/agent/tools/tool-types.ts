
export const AGENT_TOOL_NAMES = [
  "search_notes",
  "read_note",
  "note_links",
  "web_research"
] as const;

export type AgentToolName = typeof AGENT_TOOL_NAMES[number];

export type AgentToolStatus = "ok" | "error";

export interface AgentToolInvocation {
  tool: AgentToolName;
  query: string | null;
  path: string | null;
  heading: string | null;
  limit: number | null;
}

/**
 * vault 工具带出的结构化笔记来源；由回答层并入消息底部的来源 footer。
 * search_notes 命中记为 summary，read_note 实际读过记为 full。
 */
export interface AgentToolNoteSource {
  path: string;
  title: string;
  snippet?: string;
  readDepth: "full" | "summary";
}

export interface AgentToolExecutionResult {
  tool: AgentToolName;
  status: AgentToolStatus;
  content: string;
  /** 本次工具调用产生的笔记来源；没有则不写。 */
  noteSources?: AgentToolNoteSource[];
}

export type AgentToolResultBlock = AgentToolExecutionResult;
