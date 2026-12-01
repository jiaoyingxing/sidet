/**
 * JSON Canvas 的最小结构校验与预览摘要。
 *
 * 只校验「能被宿主画布打开」的最低要求：可解析的 JSON 对象、`nodes` / `edges`
 * 数组、节点必备字段与合法的节点类型。不做坐标越界、excalidraw 兼容、
 * 颜色语义等完整 schema 校验——那是宿主画布自己的事，写进来再报错对用户更糟，
 * 但挡在「一份打不开的白板」之前就够了。
 *
 * 规范：https://github.com/obsidianmd/jsoncanvas
 */

export const JSON_CANVAS_NODE_TYPES = ["text", "file", "link", "group"] as const;

export interface JsonCanvasSummaryNode {
  id: string;
  type: string;
  /** 节点可读标题：文本首行 / 文件名 / 链接，或分组名。 */
  label: string;
}

export interface JsonCanvasSummary {
  nodeCount: number;
  edgeCount: number;
  nodes: JsonCanvasSummaryNode[];
}

export interface JsonCanvasValidationResult {
  ok: boolean;
  /** 失败原因，直接给用户看。 */
  error?: string;
  summary?: JsonCanvasSummary;
}

const MAX_SUMMARY_NODES = 40;
const MAX_LABEL_CHARS = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLabel(node: Record<string, unknown>): string {
  // type 已在 validateNode 收窄成字符串；这里仍按 unknown 取，避免任何强转。
  const type = typeof node.type === "string" ? node.type : "";
  const raw = type === "text"
    ? node.text
    : type === "file"
      ? node.file
      : type === "link"
        ? node.url
        : node.label;
  const text = typeof raw === "string" ? raw : "";
  const firstLine = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "";
  const label = firstLine.replace(/^#{1,6}\s+/, "").trim();
  return label.length > MAX_LABEL_CHARS ? `${label.slice(0, MAX_LABEL_CHARS)}…` : label;
}

function validateNode(node: unknown, index: number): string | null {
  if (!isRecord(node)) {
    return `节点 ${index + 1} 不是对象。`;
  }
  const id = node.id;
  if (typeof id !== "string" || !id.trim()) {
    return `节点 ${index + 1} 缺少 id。`;
  }
  const type = node.type;
  if (typeof type !== "string" || !(JSON_CANVAS_NODE_TYPES as readonly string[]).includes(type)) {
    return `节点 ${index + 1} 的 type 必须是 ${JSON_CANVAS_NODE_TYPES.join(" / ")}。`;
  }
  for (const field of ["x", "y", "width", "height"]) {
    if (typeof node[field] !== "number" || !Number.isFinite(node[field])) {
      return `节点 ${index + 1} 的 ${field} 必须是数字。`;
    }
  }
  if (type === "text" && typeof node.text !== "string") {
    return `节点 ${index + 1} 是文本节点，缺少 text。`;
  }
  if (type === "file" && typeof node.file !== "string") {
    return `节点 ${index + 1} 是文件节点，缺少 file。`;
  }
  if (type === "link" && typeof node.url !== "string") {
    return `节点 ${index + 1} 是链接节点，缺少 url。`;
  }
  return null;
}

function validateEdge(edge: unknown, index: number, nodeIds: Set<string>): string | null {
  if (!isRecord(edge)) {
    return `连线 ${index + 1} 不是对象。`;
  }
  if (typeof edge.id !== "string" || !edge.id.trim()) {
    return `连线 ${index + 1} 缺少 id。`;
  }
  for (const field of ["fromNode", "toNode"]) {
    const value = edge[field];
    if (typeof value !== "string" || !value.trim()) {
      return `连线 ${index + 1} 缺少 ${field}。`;
    }
    if (!nodeIds.has(value)) {
      return `连线 ${index + 1} 的 ${field} 指向不存在的节点 ${value}。`;
    }
  }
  return null;
}

/**
 * 校验并同时产出预览摘要。内容不是 JSON、缺 `nodes`、节点字段不合法都直接失败：
 * 写入链只在预览就说清楚，不让「点了确认才炸」。
 */
export function validateJsonCanvas(content: string): JsonCanvasValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "";
    return { ok: false, error: `不是合法的 JSON${detail ? `：${detail}` : ""}。` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: "JSON Canvas 的顶层必须是对象。" };
  }
  if (!Array.isArray(parsed.nodes)) {
    return { ok: false, error: "缺少 nodes 数组。" };
  }
  const rawEdges = parsed.edges ?? [];
  if (!Array.isArray(rawEdges)) {
    return { ok: false, error: "edges 必须是数组。" };
  }

  const nodeIds = new Set<string>();
  const nodes: JsonCanvasSummaryNode[] = [];
  const rawNodes: unknown[] = parsed.nodes;
  for (let index = 0; index < rawNodes.length; index += 1) {
    const node: unknown = rawNodes[index];
    const error = validateNode(node, index);
    if (error) {
      return { ok: false, error };
    }
    // validateNode 通过后 node 一定是对象，且 id / type 已确认是字符串。
    const record = node as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    nodeIds.add(id);
    if (nodes.length < MAX_SUMMARY_NODES) {
      nodes.push({
        id,
        type: typeof record.type === "string" ? record.type : "",
        label: readLabel(record)
      });
    }
  }

  for (let index = 0; index < rawEdges.length; index += 1) {
    const edge: unknown = rawEdges[index];
    const error = validateEdge(edge, index, nodeIds);
    if (error) {
      return { ok: false, error };
    }
  }

  return {
    ok: true,
    summary: {
      nodeCount: rawNodes.length,
      edgeCount: rawEdges.length,
      nodes
    }
  };
}

/** 预览区的一行摘要：`12 个节点 · 9 条连线`。 */
export function formatJsonCanvasSummaryLine(summary: JsonCanvasSummary): string {
  return `${summary.nodeCount} 个节点 · ${summary.edgeCount} 条连线`;
}
