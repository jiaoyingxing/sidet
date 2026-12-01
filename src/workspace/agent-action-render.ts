/**
 * 写入提案的共享绘制件：卡片与调整弹窗共用同一套差异 / 新内容 DOM。
 * 只负责结构，颜色、间距和滚动由 `styles.css` 的同名类承担。
 */
import {
  splitAgentActionFrontmatter,
  type AgentActionDiff
} from "../agent/actions/agent-action-diff";
import type { AgentActionTargetFormat } from "../agent/actions/agent-action-target";
import {
  formatJsonCanvasSummaryLine,
  validateJsonCanvas
} from "../agent/actions/json-canvas";

export function renderAgentActionDiff(parentEl: HTMLElement, diff: AgentActionDiff): void {
  const diffEl = parentEl.createDiv({ cls: "sidet-agent-action-diff" });
  for (const entry of diff.entries) {
    if (entry.kind === "gap") {
      diffEl.createDiv({
        cls: "sidet-agent-action-gap",
        text: entry.label ?? `… 中间 ${entry.skipped} 行未变 …`
      });
      continue;
    }
    const lineEl = diffEl.createDiv({
      cls: `sidet-agent-action-diff-line is-${entry.line.type}`
    });
    lineEl.createSpan({
      cls: "sidet-agent-action-diff-sign",
      text: entry.line.type === "add" ? "+" : entry.line.type === "remove" ? "−" : ""
    });
    lineEl.createSpan({
      cls: "sidet-agent-action-diff-text",
      text: entry.line.text || " "
    });
  }
}

export function renderAgentActionNewContent(
  parentEl: HTMLElement,
  content: string,
  renderMarkdown: (parentEl: HTMLElement, markdown: string) => void,
  format: AgentActionTargetFormat = "markdown"
): void {
  if (format === "canvas") {
    renderJsonCanvasSummary(parentEl, content);
    return;
  }
  const previewEl = parentEl.createDiv({
    cls: "sidet-agent-action-preview markdown-rendered"
  });
  const parts = splitAgentActionFrontmatter(content);
  renderMarkdown(previewEl, parts.body);
}

/**
 * JSON Canvas 在聊天里不可能真的画出白板，预览只给结构与可读标题：
 * 节点 / 连线数量 + 节点首行。结构不合法时直接说原因，而不是渲染一坨 JSON。
 * 用户想看画布本身，确认写入后点路径打开即可。
 */
function renderJsonCanvasSummary(parentEl: HTMLElement, content: string): void {
  const summaryEl = parentEl.createDiv({
    cls: "sidet-agent-action-preview sidet-agent-action-canvas"
  });
  const result = validateJsonCanvas(content);
  if (!result.ok || !result.summary) {
    summaryEl.createDiv({
      cls: "sidet-agent-action-canvas-error",
      text: `画布内容不合法：${result.error ?? "结构不完整"}`
    });
    return;
  }

  summaryEl.createDiv({
    cls: "sidet-agent-action-canvas-title",
    text: formatJsonCanvasSummaryLine(result.summary)
  });
  if (result.summary.nodes.length === 0) {
    return;
  }
  const listEl = summaryEl.createDiv({ cls: "sidet-agent-action-canvas-nodes" });
  for (const node of result.summary.nodes) {
    const rowEl = listEl.createDiv({ cls: "sidet-agent-action-canvas-node" });
    rowEl.createSpan({
      cls: "sidet-agent-action-canvas-node-type",
      text: node.type
    });
    rowEl.createSpan({
      cls: "sidet-agent-action-canvas-node-label",
      text: node.label || node.id
    });
  }
}
