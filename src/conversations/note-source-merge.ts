import type { MessageSource } from "../types";

/** 一条回答里笔记来源的条数上界，与联网来源 footer 的 8 条口径一致。 */
export const MAX_MESSAGE_NOTE_SOURCES = 8;

/**
 * 笔记来源按库内 path 去重合并：重复命中只保留首条，read_note 读过
 * 同一篇就升级为已读全文；全文读过的排在前，其余按首现顺序，超限截断。
 * 笔记来源没有正文 [n] 角标，重排不影响角标编号。
 */
export function mergeNoteSources(
  existing: readonly MessageSource[],
  incoming: readonly MessageSource[]
): MessageSource[] {
  const byPath = new Map<string, MessageSource>();
  for (const source of existing) {
    if (source.path) {
      byPath.set(source.path, { ...source });
    }
  }
  for (const source of incoming) {
    if (!source.path) {
      continue;
    }
    const previous = byPath.get(source.path);
    if (!previous) {
      byPath.set(source.path, { ...source });
    } else if (source.readDepth === "full") {
      byPath.set(source.path, { ...previous, readDepth: "full" });
    }
  }

  const merged = [...byPath.values()];
  const fullReads = merged.filter((source) => source.readDepth === "full");
  const summaryHits = merged.filter((source) => source.readDepth !== "full");
  return [...fullReads, ...summaryHits].slice(0, MAX_MESSAGE_NOTE_SOURCES);
}
