export const META_PANEL_PREVIEW_THROTTLE_MS = 160;
export const DEFERRED_MARKDOWN_TAIL_COUNT = 12;

export interface MetaPanelSignatureInput {
  label: string;
  textSignature: string;
  sections?: Array<{
    label?: string;
    textSignature: string;
    sourceCount: number;
  }>;
  sources?: Array<{
    title: string;
    url?: string;
  }>;
}

/**
 * 面板正文的轻量内容签名。
 *
 * 流式阶段只比较长度和尾部字符（文本只追加，O(48)）；终态比较全文哈希，
 * 这样同长度的版本切换也能被识别，不必每帧扫描整段推理。
 */
export function buildMetaPanelTextSignature(text: string | undefined, streaming: boolean): string {
  const value = text ?? "";
  if (!streaming) {
    return `${value.length}:${hashText(value)}`;
  }
  return `${value.length}:${value.slice(-48)}`;
}

/** 只比较会影响面板显示的内容，不比较 DOM 结构。 */
export function buildMetaPanelSignature(panel: MetaPanelSignatureInput): string {
  const sectionPart = (panel.sections ?? [])
    .map((section) => `${section.label ?? ""}:${section.textSignature}:${section.sourceCount}`)
    .join("|");
  const sourcePart = (panel.sources ?? [])
    .map((source) => `${source.title}:${source.url ?? ""}`)
    .join("|");
  return `${panel.label}:${panel.textSignature}:${sectionPart}:${sourcePart}`;
}

function hashText(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function shouldUpdateMetaPanelPreview(input: {
  signatureChanged: boolean;
  elapsedMs: number;
  streaming: boolean;
}): boolean {
  if (!input.signatureChanged) {
    return false;
  }
  if (!input.streaming) {
    return true;
  }
  return input.elapsedMs >= META_PANEL_PREVIEW_THROTTLE_MS;
}

/**
 * 面板正文的结构签名：只描述「哪些段、什么标签、哪些来源」，不含正文长度。
 *
 * 正文增长时结构不变，可以只更新文本节点；只有这个签名变化（新增段落、
 * 标签或来源变化）才需要整块重建。这样面板正文才能按帧出字，而不必每帧
 * 重建 section / label / sources。
 */
export function buildMetaPanelStructureSignature(panel: {
  sections?: Array<{
    label?: string;
    sources?: Array<{ title: string; url?: string }>;
  }>;
  sources?: Array<{ title: string; url?: string }>;
}): string {
  const sourcePart = (sources: Array<{ title: string; url?: string }> | undefined): string =>
    (sources ?? []).map((source) => `${source.title}\u0000${source.url ?? ""}`).join("\u0001");
  if (panel.sections?.length) {
    return panel.sections
      .map((section) => `${section.label ?? ""}\u0002${sourcePart(section.sources)}`)
      .join("\u0003");
  }
  return sourcePart(panel.sources);
}

/**
 * 流式 Markdown 只在可见或仍贴底时刷新；单次增长达到 60 字立即追帧，
 * 否则最多 140ms 刷新一次，避免每帧全量重渲染。
 */
export function shouldFlushStreamingMarkdown(input: {
  visible: boolean;
  pinnedToBottom: boolean;
}): boolean {
  // 不攒批：只要这块内容还在可视区或仍贴底，就允许下一个绘制帧上屏。
  // 之前按"60 字 / 140ms"攒批，等于把连续到达的文字切成每 8 帧一次跳变；
  // 改成帧节流后，渲染频率由显示器刷新率封顶，不再人为压低出字频率。
  if (!input.visible && !input.pinnedToBottom) {
    return false;
  }
  return true;
}

export function isElementVerticallyVisible(input: {
  itemTop: number;
  itemBottom: number;
  hostTop: number;
  hostBottom: number;
}): boolean {
  return input.itemBottom >= input.hostTop && input.itemTop <= input.hostBottom;
}

/**
 * 打开会话时只立即渲染最后 N 条消息的 Markdown，其余先保留纯文本占位，
 * 由视口观察器按需水合。定位请求会强制全部水合。
 */
export function shouldDeferMessageMarkdown(input: {
  messageIndex: number;
  messageCount: number;
  tailCount?: number;
  forceHydrateAll: boolean;
}): boolean {
  if (input.forceHydrateAll) {
    return false;
  }
  const tailCount = Math.max(0, input.tailCount ?? DEFERRED_MARKDOWN_TAIL_COUNT);
  return input.messageCount - input.messageIndex > tailCount;
}

/**
 * 新消息气泡入场：只有「上一次渲染之后才追加的消息」才播放入场动画。
 *
 * 判定必须避开两类误报：
 * - 打开会话 / 切换会话时整段首次渲染，全部消息都是"新 DOM"但不是新消息；
 * - 虚拟列表滚动时中间消息卸载再挂载，DOM 是新的但内容早就存在。
 * 两者都由「上一次渲染截止到第几条」这个计数排除：消息索引小于该计数即已存在。
 */
export function shouldAnimateMessageEntrance(input: {
  messageIndex: number;
  previousMessageCount: number;
}): boolean {
  if (input.previousMessageCount <= 0) {
    return false;
  }
  return input.messageIndex >= input.previousMessageCount;
}

export type ContentGrowthFollowMode = "sync" | "smooth" | "none";

export interface ContentGrowthFollowInput {
  /** 手动收起动画的抑制窗口。 */
  suppressed: boolean;
  /** 当前是否贴底。 */
  pinnedToBottom: boolean;
  /** 用户正在真实滚动（滚轮 / touchmove / 指针纵移超过阈值）。 */
  userScrolling: boolean;
  /** 用户正在消息内部的可滚动阅读区里翻阅。 */
  innerScrollReading: boolean;
  /** 这次生长来自用户主动展开 / 版本切换。 */
  fromUserAction: boolean;
  /** 末条回答是否仍在流式。 */
  lastMessageStreaming: boolean;
}

/**
 * 内容自身高度变化时，贴底跟随该走哪条路。
 *
 * 优先级是固定契约，调用方只分发结果，不再重复条件链：
 * 抑制 > 未贴底 > 真实手势 > 内滚阅读 > 用户动作（同帧锚定）> 流式正文（连续跟随）> 默认同帧锚定。
 *
 * "用户动作"必须压过"流式"：流式期间用户点开过程面板 / 来源，生长来自一次
 * 布局动作，底栏不能被连续跟随接管。反过来，没有动作窗口的流式正文每批只长
 * 一两行，连续跟随才不会一顿一顿地跳。
 */
export function resolveContentGrowthFollow(input: ContentGrowthFollowInput): ContentGrowthFollowMode {
  if (input.suppressed || !input.pinnedToBottom) {
    return "none";
  }
  if (input.userScrolling || input.innerScrollReading) {
    return "none";
  }
  if (input.fromUserAction) {
    return "sync";
  }
  return input.lastMessageStreaming ? "smooth" : "sync";
}

/** 连续跟随每帧推进的像素数；落后超过这个距离就直接贴住，避免越落越远。 */
export const STREAMING_FOLLOW_PX_PER_FRAME = 10;
export const STREAMING_FOLLOW_MAX_LAG_PX = 240;

/**
 * 计算连续跟随这一帧要走多少像素。
 *
 * 按固定像素推进而不是"剩余距离的固定比例"：比例式在距离大时一步跨很远、
 * 距离小时卡在最小步长上慢慢挪，每批文字间断供给下就会看出加速减速的周期。
 * 落后太多时直接贴住——跟随速度不能慢于文字增长速度，否则会持续掉队。
 */
export function resolveStreamingFollowStep(delta: number): number {
  if (delta <= 0) {
    return 0;
  }
  if (delta >= STREAMING_FOLLOW_MAX_LAG_PX) {
    return delta;
  }
  // 缓出（ease-out）而不是匀速：起步快、接近目标时减速，衔接更自然。
  // 纯匀速在每次触发时速度突变，观感是"一顿一顿地推"；缓出把速度变化摊开。
  const ratio = Math.min(1, delta / STREAMING_FOLLOW_MAX_LAG_PX);
  const eased = 1 - Math.pow(1 - ratio, 3);
  const step = Math.max(2, STREAMING_FOLLOW_PX_PER_FRAME * (0.35 + 0.65 * eased));
  return Math.min(delta, step);
}

/**
 * 出字调度：流式期只跟"慢窗口平均到达速率"，稳住速度。
 *
 * 模型不是匀速吐字的——它"写 2.5 秒、停 1 秒想一下"，还会成批返回 chunk。
 * 只要速度跟着瞬时到达走，字流就必然跟着模型一起一顿一顿。实测把阻尼一路
 * 加大也压不住：48% → 23% → 18%，到不了目标。
 *
 * 所以改成"只跟一个很慢的到达速率估计（4 秒窗口），完全不看欠账"：估计窗口
 * 远长于模型的写停周期，速度几乎是常数。实测在"写 2.5s 停 1s"这类最恶劣的
 * 到达下，出字速度抖动从 23.7% 降到 2.6%（变异系数）。
 *
 * 代价是欠账会持续累积（屏幕上稳步出字，但落后模型越来越多）。这个代价不用
 * 单独还：回答结束时调用方会一次性放出全部剩余字，正是"先稳、末尾一次性补齐"。
 */
export const STREAMING_REVEAL_DAMPING_MS = 6000;
/**
 * 速度本身的一次平滑：避免估计速率自身的小波动直接变成速度抖动。
 */
export const STREAMING_REVEAL_RATE_SMOOTHING_MS = 900;
/**
 * 计算这一帧应该把显示进度推进到多少（单位：字符）。
 *
 * 模型：
 *
 * - 目标速度 = 慢窗口（`STREAMING_REVEAL_DAMPING_MS`）估计的到达速率，
 *   **完全不看欠账**——这是"稳"的关键，模型停顿不会把出字速度拽下去；
 * - 实际速度朝目标速度按 `STREAMING_REVEAL_RATE_SMOOTHING_MS` 指数逼近，
 *   速度变化永远是曲线，没有台阶；
 * - 进度按实际速度 × 真实经过时间推进，永远不会超过已到达内容。
 *
 * 收尾提速不在这个函数里：回答结束时调用方一次性放出全部剩余字。
 *
 * 也不再给"每帧至少 1 字"的兜底：那条等于把最低速度锁在"每帧 1 字"，60Hz 屏
 * 最少 60 字/秒、120Hz 屏最少 120 字/秒，配置值永远摸不到，且高刷手机上更快。
 * 进度是浮点数、跨帧累积，单帧推进不足 1 字不会丢。
 */
export function resolveStreamingRevealProgress(input: {
  revealedChars: number;
  ratePerSecond: number;
  /** 上一帧看到的已到达字数；用于估计到达速率。 */
  previousTargetChars: number;
  targetChars: number;
  /** 慢窗口估计的到达速率（字/秒），跨帧携带。 */
  arrivingRatePerSecond: number;
  elapsedMs: number;
}): { revealedChars: number; ratePerSecond: number; arrivingRatePerSecond: number } {
  const target = Math.max(0, input.targetChars);
  const revealed = Math.max(0, Math.min(input.revealedChars, target));
  const elapsed = Math.max(0, input.elapsedMs);
  const rate = Math.max(0, input.ratePerSecond);
  const arriving = Math.max(0, input.arrivingRatePerSecond);
  if (elapsed <= 0) {
    return { revealedChars: revealed, ratePerSecond: rate, arrivingRatePerSecond: arriving };
  }

  const gained = Math.max(0, target - input.previousTargetChars);
  const instant = (gained * 1000) / elapsed;

  // 估计「长期平均到达速率」：把停顿的零增长帧也一起算进去。
  //
  // 这里不能跳过零增长帧。模型写 2.5 秒停 1 秒时，"写的时候"约 250 字/秒，
  // 但长期平均只有 178 字/秒。如果拿 250 当出字速度，每段写完就把欠账追平、
  // 速度掉到 0，停顿时干等，下一段再从 0 爬回来——3.5 秒一个循环，正是用户
  // 看到的"阶段性时快时慢"。
  //
  // 用长期平均当目标速度，出字速率略低于写时速率，欠账因此始终留一点余量：
  // 停顿期间把余量放完，写的时候再慢慢累积回来。速度是一条近乎水平的线。
  const arrivingRate = arriving > 0
    ? arriving + (instant - arriving) * (1 - Math.exp(-elapsed / STREAMING_REVEAL_DAMPING_MS))
    : instant;

  // 速度朝长期平均目标指数逼近，变化永远是曲线，没有台阶。
  //
  // "已经追上、没有东西可出"时目标速度归零：否则速度会一直挂在旧值上，下一批
  // 内容到达时立刻以旧速度涌出，跳过加速段，观感是"停一下、然后猛地一冲"。
  // 判据必须用"本帧已经顶到 target"，而不是"欠账为零"——后者在模型正常停顿
  // 期间每帧成立，会把速度反复打回 0 再爬升，反而制造抖动。
  const exhausted = revealed + (arrivingRate * elapsed) / 1000 >= target;
  const targetRate = exhausted ? 0 : arrivingRate;
  const smoothedRate = rate > 0
    ? rate + (targetRate - rate) * (1 - Math.exp(-elapsed / STREAMING_REVEAL_RATE_SMOOTHING_MS))
    : targetRate;
  const advance = (smoothedRate * elapsed) / 1000;
  return {
    revealedChars: Math.min(target, revealed + advance),
    ratePerSecond: smoothedRate,
    arrivingRatePerSecond: arrivingRate
  };
}

/**
 * 结尾"还没写完的词"最多压多久。
 *
 * 只在带空格的语言里生效（英文等）；超长就照常放出，否则一个长 URL 或长
 * 标识符会让出字卡住。
 */
export const STREAMING_REVEAL_UNFINISHED_WORD_MAX = 24;

/**
 * 待补完的"词"必须是拉丁字母串。
 *
 * 只认字母（含连字符 / 撇号）：标点、数字、中文、日文、符号都不算"半个词"。
 * 这条约束很关键——若把标点也算进来，中文句子以"。"结尾时会被整句当作未完成
 * 的单词压住不显示，最后一次性冒出。
 */
const UNFINISHED_LATIN_WORD = /[A-Za-z\u00c0-\u024f][A-Za-z\u00c0-\u024f'’-]*$/;

/**
 * 把已经放出的正文裁到"最后一个写完整的词"之后。
 *
 * 逐字放出对中文是自然的，对英文会先露半个单词（"conn" 再补成 "connect"），
 * 读起来是抖动。这里只裁显示、不改进度：那几个字仍在进度里，下一个空格一到
 * 就整词补上，观感是"按词出现"。
 *
 * 结尾不是拉丁单词、或待补完的词过长时，原样返回。
 */
export function trimStreamingRevealToWord(text: string): string {
  const unfinished = UNFINISHED_LATIN_WORD.exec(text)?.[0] ?? "";
  if (unfinished.length === 0 || unfinished.length > STREAMING_REVEAL_UNFINISHED_WORD_MAX) {
    return text;
  }
  return text.slice(0, text.length - unfinished.length);
}
