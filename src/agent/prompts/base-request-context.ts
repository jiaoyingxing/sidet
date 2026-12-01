import type { MessageAttachment } from "../../types";

export type SidetFileToolPromptMode = "off" | "compact" | "full";

/**
 * 写入动作动词。单独命中**不算**写入意图：“覆盖率 / 写入放大 / 正则替换 /
 * 追加背景 / 落盘是什么意思”都是普通问答，注入整套写入协议只会浪费预算并
 * 诱导误出卡片。
 */
const WRITE_ACTION_PATTERN = /(?:保存|写入|写到|写进|追加|覆盖|替换|更新|新建|创建|生成|整理|做成|变成|存成|存到|存进|落盘|写)/;

/**
 * 强笔记对象。动作落到这些对象上，基本就是对 vault 的写入请求。
 */
const NOTE_TARGET_PATTERN = /(?:笔记|草稿|剪藏|\.canvas|我的库|vault)/i;

/**
 * 弱对象。它们常出现在普通文档 / 格式问答里，只有配上“保存 / 写入 / 存成 /
 * 新建”这类明确落盘动作才算写入；“写一个 markdown 表格 / 生成文档 /
 * 这个文档更新了吗”仍然按普通问答处理。
 */
const WEAK_NOTE_TARGET_PATTERN = /(?:文档|markdown|\bmd\b|\bcanvas\b)/i;

/** 明确表示“把内容落到文件”的动作；与弱对象组合时才判定为写入。 */
const EXPLICIT_SAVE_ACTION_PATTERN = /(?:保存|写入|写到|写进|追加|覆盖|替换|新建|创建|存成|存到|存进|落盘)/;

/**
 * 不依赖对象词也成立的说法：要么是明确的跟进祈使句，要么自带“笔记”量词。
 * 这一层宁少不多——判成 compact 的代价只是一段更短的说明，判成 full 的代价
 * 是 2k+ 字符注入和误出卡片。
 */
const EXPLICIT_WRITE_PHRASES: RegExp[] = [
  // 裸“写”不在这里：“又写错了 / 继续写这个函数”是普通对话，不是写入请求。
  /(?:再|又|继续)(?:帮我)?(?:创建|保存|生成|整理)(?![了过])/,
  /(?:一篇|一条|一份)(?:完整|全新|新|独立)?的?(?:笔记|草稿)/,
  /保存(?:这段|这次|这轮)?对话/,
  /(?:create|append|replace)_note/i
];

/** 外部注入的“执行模式”前缀本身就是写入指令；当前没有生产者，保留兼容旧调用方。 */
const FILE_TOOL_FULL_CONTEXT_PREFIX_PATTERNS: RegExp[] = [
  /^执行模式：/m,
  /单条写入草稿/,
  /sidet-action/i
];

function normalizePromptContextText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** 动作与对象同时命中，或命中明确的跟进句式，才算写入请求。 */
function isWriteRequest(text: string): boolean {
  return (WRITE_ACTION_PATTERN.test(text) && NOTE_TARGET_PATTERN.test(text))
    || (EXPLICIT_SAVE_ACTION_PATTERN.test(text) && WEAK_NOTE_TARGET_PATTERN.test(text))
    || EXPLICIT_WRITE_PHRASES.some((pattern) => pattern.test(text));
}

export function buildSidetCurrentDateContext(now: Date = new Date()): string {
  const pad = (value: number): string => value.toString().padStart(2, "0");
  const weekday = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][now.getDay()];
  const offsetMinutes = -now.getTimezoneOffset();
  const offsetSign = offsetMinutes >= 0 ? "+" : "-";
  const absoluteOffsetMinutes = Math.abs(offsetMinutes);
  const offsetHours = pad(Math.floor(absoluteOffsetMinutes / 60));
  const offsetRemainderMinutes = pad(absoluteOffsetMinutes % 60);
  const formattedDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const formattedTime = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return [
    `当前时间：${formattedDate} ${weekday} ${formattedTime} (UTC${offsetSign}${offsetHours}:${offsetRemainderMinutes})。`,
    "如果用户提到今天、明天、昨天、最近、最新，请按这个时间理解。"
  ].join("\n");
}

export function resolveSidetFileToolPromptMode(input: {
  text: string;
  attachments?: MessageAttachment[];
  requestContextPrefix?: string | null;
}): SidetFileToolPromptMode {
  const text = normalizePromptContextText(input.text);
  const requestContextPrefix = normalizePromptContextText(input.requestContextPrefix ?? "");
  // 附件名不参与意图判定：插入一篇笔记当上下文后问“解释一下覆盖率”，
  // 并不代表要写文件；有附件时只保证不落回 off。
  const hasAttachments = (input.attachments?.length ?? 0) > 0;

  if (!text && !hasAttachments && !requestContextPrefix) {
    return "off";
  }

  if (requestContextPrefix && FILE_TOOL_FULL_CONTEXT_PREFIX_PATTERNS.some((pattern) => pattern.test(requestContextPrefix))) {
    return "full";
  }

  return isWriteRequest(text) ? "full" : "compact";
}

export function joinSidetRequestContexts(...contexts: Array<string | null | undefined>): string | null {
  const seen = new Set<string>();
  const normalized = contexts
    .map((context) => context?.trim() ?? "")
    .filter(Boolean)
    .filter((context) => {
      if (seen.has(context)) {
        return false;
      }
      seen.add(context);
      return true;
    });

  return normalized.length > 0 ? normalized.join("\n\n") : null;
}
