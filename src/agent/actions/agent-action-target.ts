/**
 * 写入目标的格式判定：扩展名是唯一格式声明。
 *
 * 不做内容嗅探——一份 JSON Canvas 和普通代码块、YAML frontmatter 与笔记正文都可能
 * 撞形；模型写出什么，扩展名就说是什么，宿主再按扩展名选渲染器。
 *
 * 识别分三档：
 * - 支持写入：`.md`（普通笔记）、`.canvas`（JSON Canvas，只允许创建 / 覆盖）；
 * - 明确拒绝：模型会误写出的其他文件类型，保留原名并拒绝写入，而不是静默改名
 *   （历史缺陷：`思维导图.canvas` 曾被补成 `思维导图.canvas.md`）；
 * - 其余（含中文标题里的点号，如 `3.5 倍增长`）：按无扩展名处理，补 `.md`。
 */

export type AgentActionTargetFormat = "markdown" | "canvas";

export type AgentActionWriteKind = "create-note" | "append-note" | "replace-note";

const FORMAT_BY_EXTENSION: Record<string, AgentActionTargetFormat> = {
  md: "markdown",
  canvas: "canvas"
};

/**
 * 只登记模型真的会输出、且用户能一眼认出的文件类型；登记在这里的后缀会被
 * 显式拒绝，而不是补成 `.md`。未登记的后缀继续按无扩展名处理，避免把
 * `报告 v1.2` 这类标题误判成扩展名。
 */
const REJECTED_EXTENSIONS = new Set([
  "json",
  "base",
  "excalidraw",
  "pdf",
  "html",
  "htm",
  "txt",
  "csv",
  "doc",
  "docx",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "zip"
]);

/** 只把 ASCII 短串当扩展名；中文标题里的点号不算。 */
const EXTENSION_PATTERN = /^[A-Za-z0-9]{1,10}$/;

export function readAgentActionTargetExtension(path: string): string | null {
  const lastSegment = path.slice(path.lastIndexOf("/") + 1);
  const dotIndex = lastSegment.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === lastSegment.length - 1) {
    return null;
  }
  const candidate = lastSegment.slice(dotIndex + 1);
  return EXTENSION_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

/**
 * 安全归一化之后的目标路径：没有扩展名补 `.md`，已声明的后缀原样保留。
 * 不支持的显式后缀也保留原名，交给写入前的格式闸拒绝——静默补 `.md` 正是
 * `思维导图.canvas` 被写成 `思维导图.canvas.md` 的原因。
 */
export function applyAgentActionDefaultExtension(normalizedBase: string): string {
  const extension = readAgentActionTargetExtension(normalizedBase);
  return extension ? normalizedBase : `${normalizedBase}.md`;
}

/** 目标路径声明的格式；无扩展名或声明了不支持的类型时为 null。 */
export function detectAgentActionTargetFormat(path: string): AgentActionTargetFormat | null {
  const extension = readAgentActionTargetExtension(path);
  return extension ? FORMAT_BY_EXTENSION[extension] ?? null : null;
}

export type AgentActionTargetCheck =
  | { ok: true; format: AgentActionTargetFormat }
  | { ok: false; message: string };

/**
 * 写入前的唯一格式闸：同时按扩展名和动作类型判定。Markdown 全支持；JSON Canvas
 * 是结构化文档，末尾追加没有语义，只允许创建 / 覆盖。
 *
 * 未登记的未知后缀按无扩展名处理（走 `.md`），只有 `REJECTED_EXTENSIONS` 里
 * 明确登记的类型会被拒——拒绝名单而不是白名单，避免误伤中文标题里的点号。
 */
export function checkAgentActionTarget(path: string, kind: AgentActionWriteKind): AgentActionTargetCheck {
  const extension = readAgentActionTargetExtension(path);
  if (extension && REJECTED_EXTENSIONS.has(extension)) {
    return {
      ok: false,
      message: `Sidet 只能写 Markdown 笔记（.md）和 JSON Canvas（.canvas），不支持 .${extension} 文件。`
    };
  }
  const format = extension ? FORMAT_BY_EXTENSION[extension] : "markdown";
  if (format === "canvas" && kind === "append-note") {
    return { ok: false, message: "JSON Canvas 是结构化文档，只能创建或整体覆盖，不能末尾追加。" };
  }
  return { ok: true, format: format ?? "markdown" };
}

export function formatAgentActionFormatLabel(format: AgentActionTargetFormat): string {
  return format === "canvas" ? "JSON Canvas" : "Markdown";
}
