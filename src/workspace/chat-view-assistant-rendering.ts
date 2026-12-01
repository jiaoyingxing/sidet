import { App, Component, MarkdownRenderer, setIcon } from "obsidian";
import { parseWebSearchImportLink } from "../context/web-search-service";
import type { ConversationRecord, MessageMetaPanel, MessageRecord, MessageSource } from "../types";
import { recordChatRenderTrace } from "./chat-view-render-trace";
import { recordChatScrollTrace } from "./chat-scroll-trace";
import {
  findAssistantAnswerActions,
  findAssistantAnswerVersions,
  findAssistantInlineActions,
  findAssistantLinks,
  findAssistantMessageContent,
  findAssistantMetaPanels,
  findAssistantMetaPanelParts,
  findAssistantStatusLines
} from "./assistant-message-dom";
import { decorateCitationMarkers } from "./chat-view-citation-dom";
import { hasPartialErrorContent } from "./chat-view-answer-presentation";
import { installSmoothDetailsToggle } from "./details-smooth-toggle";
import { StreamingTextFade } from "./streaming-text-fade";
import {
  buildProcessStreamLayout,
  getAssistantDisplayText as getProcessAssistantDisplayText,
  getAssistantTrailingTextOffset,
  stripAssistantProcessText,
  supportsProcessStream
} from "./assistant-process-events";
import {
  buildMetaPanelSignature,
  buildMetaPanelStructureSignature,
  buildMetaPanelTextSignature,
  isElementVerticallyVisible,
  shouldFlushStreamingMarkdown,
  resolveContentGrowthFollow,
  resolveStreamingFollowStep,
  resolveStreamingRevealProgress,
  trimStreamingRevealToWord,
  shouldUpdateMetaPanelPreview,
} from "./chat-view-render-policy";
import type { AnswerSourceTarget } from "./chat-view-source-modal";

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export interface PendingStreamingMarkdownRender {
  contentEl: HTMLDivElement;
  markdown: string;
  conversationId: string;
  messageId: string;
  /** 发起渲染时的正文起点；动作面板插入会改它。 */
  textOffset?: number;
}

interface RenderAssistantMarkdownOptions {
  conversationId: string;
  renderGeneration: number;
  messageId?: string;
  requireStreaming?: boolean;
  staged?: boolean;
  managedScrollRestore?: boolean;
  streaming?: boolean;
  /** 流式渲染发起时的正文起点；完成时起点变了就丢弃这次结果。 */
  expectedTextOffset?: number;
  /** 发起渲染时的回答版本；切换版本后旧版本的异步渲染必须丢弃。 */
  expectedAnswerVariantIndex?: number;
  sources?: MessageSource[];
}

interface ChatViewAssistantRenderingOptions {
  getApp: () => App;
  addChild: (component: Component) => void;
  trackMessageRenderComponent: (component: Component) => void;
  getScrollHost: () => HTMLElement;
  setScrollHostTop: (scrollTop: number) => void;
  syncScrollAffordances: () => void;
  getScrollBottomTarget: (scrollHost?: HTMLElement) => number;
  getScrollPinnedToBottom: () => boolean;
  setScrollPinnedToBottom: (value: boolean) => void;
  refreshPinnedToBottom?: () => void;
  /** 用户开合过程面板 / 来源等折叠块；参数为开启方向。 */
  onUserContentToggle?: (open: boolean) => void;
  getLastConversationId: () => string | null;
  getLastRenderedMessageCount: () => number;
  setLastRenderedMessageCount: (count: number) => void;
  getMarkdownRenderGeneration: () => number;
  buildMessageRevision: (conversation: ConversationRecord | null) => string | null;
  setLastMessageRevision: (revision: string | null) => void;
  syncComposerButtons: () => void;
  getConversationForCurrentLeaf: () => ConversationRecord | null;
  getConversationById: (conversationId: string) => ConversationRecord | null;
  getCurrentConversationId: () => string | null;
  getMessagesListEl: () => HTMLDivElement | null;
  renderConversation: () => void;
  setPlainMessageContent: (contentEl: HTMLDivElement, text: string) => void;
  /** 这条消息的正文是否正压着还没写完的协议块；只读 store 里的瞬态标记。 */
  isAssistantContentHeld: (messageId: string) => boolean;
  renderMarkdown: (parentEl: HTMLElement, markdown: string) => void;
  renderInlineToolAction: (parentEl: HTMLElement, conversation: ConversationRecord, message: MessageRecord) => void;
  renderAnswerSources: (parentEl: HTMLElement, message: MessageRecord) => void;
  renderAnswerActions: (
    parentEl: HTMLElement,
    conversation: ConversationRecord,
    message: MessageRecord
  ) => void;
  importWebSearchResultUrl: (url: string) => void;
  openSourceModal: (target: AnswerSourceTarget) => void;
}

interface RenderedStatusLine {
  kind: string;
  text: string;
}

interface RenderedMetaPanelSection {
  kind: string;
  label: string;
  text?: string;
  sources?: MessageMetaPanel["sources"];
}

interface RenderedMetaPanelBlock {
  kind: string;
  label: string;
  text?: string;
  sources?: MessageMetaPanel["sources"];
  sections?: RenderedMetaPanelSection[];
}

interface RenderedMetaLayout {
  statusLines: RenderedStatusLine[];
  panels: RenderedMetaPanelBlock[];
}

type RenderedProcessBlock =
  | { type: "panel"; key: string; panel: RenderedMetaPanelBlock }
  | { type: "text"; key: string; text: string };

interface StepGroupInfo {
  group: string;
  label: string;
}

const META_PANEL_GROUP_ORDER = new Map<string, number>([
  ["group:deep-thinking", 0],
  ["group:web-search", 1]
]);

const HIDDEN_DEEP_THINKING_STEP_LABELS = new Set([
  "模型思考",
  "联网搜索",
  "网页搜索",
  "网页抓取",
  "过程说明",
  "过程"
]);

const HIDDEN_WEB_SEARCH_STEP_LABELS = new Set([
  "联网搜索",
  "联网搜索中",
  "联网过程",
  "网页搜索",
  "网页抓取",
  "过程说明",
  "过程"
]);

/**
 * 流式刷新的兜底间隔。rAF 在窗口不可见或失焦时会停摆，这时靠它继续出字；
 * 正常前台环境下 rAF 会先到，这个定时器不会生效。
 */
const STREAMING_FLUSH_FALLBACK_MS = 50;

export class ChatViewAssistantRendering {
  private static readonly BOTTOM_REANCHOR_THRESHOLD = 96;
  /**
   * 手势静默多久算结束。
   *
   * 触摸抬起后原生惯性仍在推进，期间每次滚动都会重新计时；只有真的停下才
   * 放开。取 160ms：比一帧长得多（不会在惯性中误判结束），又短到用户松手
   * 后下一批内容还能正常跟随。
   */
  private static readonly USER_SCROLL_GESTURE_IDLE_MS = 160;
  /**
   * 指针从按下到被判定为滚动手势所需的纵向位移。
   *
   * 点击展开 / 切换版本时指针也会按下、抬起，但没有滚动位移。按下本身不能
   * 进入手势让位，否则展开动画期间的同帧锚定会被整段跳过；只有真的拖动超过
   * 这个距离，才说明用户要自己掌控滚动位置。
   */
  private static readonly POINTER_SCROLL_SLOP_PX = 4;
  /**
   * 显式回底后锁住贴底意图的时长。手机端发送过渡里键盘收起、留白重算与
   * spacer 写入会继续产生布局滚动；这段时间必须当作程序化滚动，不能被
   * 判成用户上滑，否则随后增长的回答不再跟随。
   */
  private static readonly EXPLICIT_BOTTOM_HOLD_MS = 1200;

  private streamingMessagePatchFrame: number | null = null;
  private pendingStreamingMarkdownRender: PendingStreamingMarkdownRender | null = null;
  private streamingMarkdownRenderInFlight = false;
  private streamingMarkdownRenderTimer: number | null = null;
  /** rAF 兜底：窗口不可见 / 失焦 / 帧被节流时 rAF 会停摆，用它保证仍能刷新。 */
  private streamingMarkdownRenderFallbackTimer: number | null = null;
  /**
   * 出字调度：已经"放出来"的字符数。到达的内容可能远多于它，剩余部分
   * 按固定速度匀速放出，网络抖动因此不会直接体现在观感上。
   */
  private streamingRevealedChars = 0;
  /**
   * 当前出字速度（字/秒）。欠账驱动模型的状态量：速度自己也要平滑，
   * 否则单个大 chunk 会让速度当场跳台阶。跟着一条回答的生命周期走。
   */
  private streamingRevealRatePerSecond = 0;
  /**
   * 慢窗口估计的到达速率（字/秒）。阶段一用它当出字目标速度——它只看这个
   * 平滑过的速率，不看瞬时欠账，所以模型停顿不会把出字拽慢。
   */
  private streamingArrivingRatePerSecond = 0;
  /** 上一帧看到的已到达字数，用于判断到达是否还在增长。 */
  private streamingPreviousTargetChars = 0;
  /** 已到达字数连续没增长的时长；超过门限就进入收尾提速。 */
  private streamingRevealIdleMs = 0;
  private streamingRevealUpdatedAt = 0;
  /**
   * 当前出字进度属于哪条消息。
   *
   * 整页重绘要区分两种情况：同一条消息的重绘（进度必须原样保留，欠账与速度都
   * 不动，重绘对节奏透明）与切入另一条正在流式的消息（进度必须重新对齐，否则
   * 会用上一条的进度去截断新消息）。只有这个 id 与目标消息一致时进度才算有效。
   */
  private streamingRevealOwnerMessageId: string | null = null;
  private lastStreamingMarkdownRenderAt = 0;
  private streamingMarkdownRenderComponent: Component | null = null;
  private bottomFollowFrame: number | null = null;
  private bottomFollowProgrammaticScrollTop: number | null = null;
  private bottomFollowIntentUntil = 0;
  /**
   * 用户正在消息内部的可滚动阅读区里翻阅（过程面板展开体 / 来源 footer /
   * 写入卡差异区）。期间暂停外层自动跟随：内容继续增长，但页面不跟着走。
   *
   * 只在手势落进这些区域时置位，离开时清掉。它不影响"显式回到底部"。
   */
  private innerScrollReading = false;
  /**
   * 真实手势进行中（手指按住 / 滚轮在滚 / 惯性未停）。
   *
   * 手势期间一切自动跟随都必须让位：手指位移与跟随写入落在同一个
   * `scrollTop` 上，两股位移每帧互相抵消又叠加，观感是整屏高频颤动。
   *
   * `pointerHeld` 与 `userScrollGesture` 分开：真正拖起来之后，手指按着不动
   * 时静默窗口不应把让位状态收掉——手势并没有结束，只有手指抬起后才交给
   * 惯性静默窗口判断结束，不按固定时长猜。
   */
  private pointerHeld = false;
  private userScrollGesture = false;
  private userScrollGestureEndTimer: number | null = null;
  /**
   * 指针已按下、但还没有产生滚动位移。只记起点，不进入手势让位；
   * 超过 `POINTER_SCROLL_SLOP_PX` 才转成真正的滚动手势。
   */
  private pendingPointerScroll: {
    pointerId: number;
    startX: number;
    startY: number;
  } | null = null;
  /**
   * 用户主动展开 / 版本切换造成的生长窗口。窗口内即使末条仍在流式，也必须
   * 走同帧锚定：这些生长来自一次布局动作，底栏不能被顶出去再追回来。
   */
  private contentGrowthAnchorUntil = 0;
  private bottomAnchorRequestVersion = 0;
  private lastStreamingMarkdownLength = 0;
  /**
   * 上一次真正画出正文时显示的字符数。与这一帧要显示的长度相同就跳过重画——
   * 30 字/秒下每帧推进不到 1 字，整词挂起时更是几帧都不变，不判断等于按刷新率
   * 重画整篇 Markdown。
   */
  private lastRenderedRevealLength = 0;
  /**
   * 深度思考等过程面板正文的出字进度，按面板 key 分开记。
   *
   * 面板正文和主回答是两条独立的渲染路径：主回答走 `flushStreamingMarkdownRender`
   * 的调度器，面板正文则是 `renderMetaPanelBody` 每 140ms 用 textContent 整体
   * 覆盖。所以它原本完全没有出字节奏——文本到多少就一次性显示多少，也没有渐显。
   * 这里给每个面板挂一份同款进度账本，让它也走同一条速率模型。
   */
  private metaPanelRevealState = new Map<string, {
    revealed: number;
    rate: number;
    arriving: number;
    previousTarget: number;
    updatedAt: number;
    renderedLength: number;
  }>();
  /**
   * 面板正文的逐字淡入账本，按面板 key 分开。
   *
   * `StreamingTextFade` 的 `seen` / `ranges` 是相对「当前容器纯文本」的偏移，
   * 不能和主回答共用：面板一 apply 就把 `seen` 改成面板长度，主回答下一批会把
   * 从面板长度到当前长度的整段当成新字重放淡入；主回答再 apply 又反过来让面板
   * 套用错误区间。两边交替，观感就是整段频闪。
   */
  private metaPanelTextFades = new Map<string, StreamingTextFade>();
  /**
   * 逐字淡入记账器。跟着一条回答的生命周期走，`resetStreamingMarkdownRenderer`
   * 时归零，避免上一条的字符偏移串到这一条。
   */
  private streamingTextFade = new StreamingTextFade();
  private lastContentHeight: number | null = null;
  private suppressContentResizeUntil = 0;
  private strippedTextCache: {
    messageId: string;
    textLength: number;
    textOffset: number;
    variantIndex: number;
    status: MessageRecord["status"];
    text: string;
  } | null = null;
  private readonly metaPanelStates = new WeakMap<HTMLDetailsElement, {
    panel: RenderedMetaPanelBlock;
    signature: string;
    /** 当前 DOM 里已经渲染出的结构签名；正文增长时结构不变，只更新文本节点。 */
    structureSignature: string;
    lastPreviewAt: number;
    bodyStale: boolean;
    /** 上一次同步时面板是否展开：用来识别"刚展开"，重置出字账本。 */
    wasOpen: boolean;
  }>();

  constructor(private readonly options: ChatViewAssistantRenderingOptions) {}

  release(): void {
    this.cancelStreamingMessagePatch();
    this.cancelBottomFollow();
    this.resetStreamingMarkdownRenderer();
    this.bottomFollowProgrammaticScrollTop = null;
    // 手势状态是"谁在写位置"的瞬时事实，不跨重绘存活：release() 发生在每次
    // 整段重绘前，把定时器一起收掉，否则会留下一个迟到的回调改写下一次渲染
    // 期间的手势判断。
    this.userScrollGesture = false;
    this.pendingPointerScroll = null;
    if (this.userScrollGestureEndTimer !== null) {
      window.clearTimeout(this.userScrollGestureEndTimer);
      this.userScrollGestureEndTimer = null;
    }
    // 不在这里清 bottomFollowIntentUntil：release() 在每次整段重绘前都会跑，
    // 而发送会连续重绘（用户消息 → assistant 占位）。把仍在有效期内的贴底
    // 意图清掉，紧随其后的键盘 / 留白布局滚动就会把 pin 翻成 false，回答
    // 增长时不再跟随（2026-11-29 iPhone 实测）。意图按自身时长自然过期。
    this.strippedTextCache = null;
  }

  /**
   * 消息内容自身高度变化（展开 / 收起、切换回答版本、图片与异步 Markdown 补齐）
   * 时，贴底阅读继续保持贴底；非贴底阅读保持原位。
   *
   * ResizeObserver 在绘制前回调，这里同步把滚动位置补到新底部：底栏与操作排
   * 原地不动，新增空间从上方推出，缩短时底部同样不动。若改成下一帧平滑追底，
   * 底部会先被顶出去一帧再追回来，形成可见闪烁。手动收起期间仍由调用方抑制。
   * 走同帧锚定、连续跟随还是不动，由 `resolveContentGrowthFollow()` 按固定
   * 优先级决定；这里只分发结果。
   */
  handleContentResize(): void {
    const scrollHost = this.options.getScrollHost();
    const height = scrollHost.scrollHeight;
    const previousHeight = this.lastContentHeight;
    this.lastContentHeight = height;
    if (previousHeight === null || height === previousHeight) {
      return;
    }
    // 优先级只在 `resolveContentGrowthFollow()` 维护：抑制 / 未贴底 / 手势 /
    // 内滚 / 用户动作 / 流式。这里只分发结果，不在调用方复制条件链。
    const followMode = resolveContentGrowthFollow({
      suppressed: nowMs() < this.suppressContentResizeUntil,
      pinnedToBottom: this.options.getScrollPinnedToBottom(),
      userScrolling: this.userScrollGesture,
      innerScrollReading: this.innerScrollReading,
      fromUserAction: nowMs() < this.contentGrowthAnchorUntil,
      lastMessageStreaming: this.isLastMessageStreaming()
    });
    if (followMode === "none") {
      return;
    }
    if (followMode === "smooth") {
      this.requestBottomFollow("smooth");
      return;
    }
    this.cancelBottomFollow();
    this.options.setScrollHostTop(this.options.getScrollBottomTarget(scrollHost));
    this.options.setScrollPinnedToBottom(true);
    this.options.syncScrollAffordances();
  }

  /** 末条是否为流式消息：决定长高时走连续跟随还是同帧硬锚定。 */
  private isLastMessageStreaming(): boolean {
    const conversation = this.options.getConversationForCurrentLeaf();
    const last = conversation?.messages[conversation.messages.length - 1];
    return last?.status === "streaming";
  }

  /** 建立高度基线；首次渲染 / 重新观察列表时调用，避免把初始挂载当成变高。 */
  resetContentHeightBaseline(): void {
    this.lastContentHeight = this.options.getScrollHost().scrollHeight;
  }

  /** 卡片手动收展期间临时压住高度跟随，避免动画与贴底滚动互相抢。 */
  suppressContentResizeFollow(durationMs = 240): void {
    this.suppressContentResizeUntil = nowMs() + Math.max(0, durationMs);
  }

  handleScroll(scrollTop: number): boolean {
    // 用户动作触发的展开 / 版本切换：内容变化期间浏览器会因夹紧、重排产生
    // 滚动事件，它们不是用户滚动。真实手势（滚轮 / 触摸）会提前解除锁定。
    if (nowMs() < this.bottomFollowIntentUntil) {
      this.options.setScrollPinnedToBottom(true);
      return true;
    }
    if (
      this.bottomFollowProgrammaticScrollTop !== null &&
      Math.abs(scrollTop - this.bottomFollowProgrammaticScrollTop) <= 1
    ) {
      this.bottomFollowProgrammaticScrollTop = null;
      return true;
    }
    this.bottomFollowProgrammaticScrollTop = null;
    return false;
  }

  /**
   * 在用户动作开始前锁定「继续贴底」的意图：期间布局引起的滚动事件不清 pin，
   * 内容增长仍走现有贴底跟随。用户真实手势由视图层调用 release 解除。
   */
  holdBottomFollowIntent(durationMs = 900): void {
    this.bottomFollowIntentUntil = nowMs() + Math.max(0, durationMs);
    this.options.setScrollPinnedToBottom(true);
  }

  /**
   * 标记一次用户主动的内容变化（展开过程面板 / 来源 / 写入卡，切换回答版本）。
   *
   * 窗口内的高度变化按同帧锚定处理，即使末条回答仍在流式。流式的连续跟随
   * 只服务"正文逐批长高"，不能接管用户点开一块内容这种一次性的布局增长。
   */
  holdContentGrowthAnchor(durationMs = 1200): void {
    this.contentGrowthAnchorUntil = nowMs() + Math.max(0, durationMs);
  }

  releaseBottomFollowIntent(): void {
    this.bottomFollowIntentUntil = 0;
    // 真实滚动开始时，正在跑的跟随闭环必须一起停掉。
    //
    // 只解除意图窗口不够：意图只影响滚动事件怎么解释，不阻止已经排进下一帧
    // 的 `step`。手势期间它继续每帧把位置写回底部，与手指位移互相抵消；松手
    // 后 WebView 原生惯性还带着速度，跟随继续反向写，两股位移叠在同一个
    // `scrollTop` 上，观感就是整屏高频颤动、幅度随惯性衰减。跟随不是"必须
    // 追到某个位置"的动作，用户一开始拖动就该让位——位置恢复由下一次增长或
    // 显式回底重新发起。
    this.cancelBottomFollow();
    this.holdUserScrollGesture();
  }

  /**
   * 指针按下：只记录候选手势的起点，不进入手势让位。
   *
   * 点击展开内容 / 切换版本同样会产生 pointerdown。若按下就取消跟随，展开
   * 动画期间的 `handleContentResize()` 会整段让位，底部先被新内容顶出去，
   * 动画结束才补回来——正是"底栏闪一下"的回归形态。真正的滚动信号是位移：
   * 指针纵移超过阈值、`touchmove`，或滚轮。
   *
   * 触摸 / 手写笔额外记"按住"：这两类输入带隐式指针捕获，抬手事件一定回到
   * 按下时的目标上，手势不会漏收尾。鼠标拖滚动条没有这个保证：在宿主外松手
   * 收不到 pointerup，按住位会永久挂住、自动跟随再也不恢复。鼠标只靠静默
   * 窗口判定结束——它每次拖动都产生滚动，窗口自然续期。
   */
  armPointerScrollGesture(pointerType: string, pointerId: number, clientX: number, clientY: number): void {
    if (pointerType !== "mouse") {
      this.pointerHeld = true;
    }
    this.pendingPointerScroll = { pointerId, startX: clientX, startY: clientY };
  }

  /**
   * 指针移动：纵向位移超过阈值才把候选手势转成真实滚动手势。
   *
   * 返回 true 表示这次移动激活了手势让位，调用方据此同步移动端聚焦跟随
   * 的取消标记。已经处于手势状态时只续期，不重复返回激活。
   */
  notifyPointerScrollMotion(pointerId: number, clientX: number, clientY: number, buttons: number): boolean {
    const pending = this.pendingPointerScroll;
    if (!pending || pending.pointerId !== pointerId) {
      return false;
    }
    // 鼠标在宿主外抬起会漏掉 pointerup；之后的悬停 buttons=0，用它清掉残留
    // 候选，避免下一次悬停按旧起点误判成拖动。触摸的 pointerHeld 为真，不受
    // 某些内核把 buttons 报成 0 的影响。
    if (buttons === 0 && !this.pointerHeld) {
      this.pendingPointerScroll = null;
      return false;
    }
    if (this.userScrollGesture) {
      this.holdUserScrollGesture();
      return false;
    }
    if (Math.abs(clientY - pending.startY) < ChatViewAssistantRendering.POINTER_SCROLL_SLOP_PX) {
      return false;
    }
    this.releaseBottomFollowIntent();
    return true;
  }

  /**
   * 手势仍在进行：先按下状态，再由静默窗口判定何时结束。
   *
   * 用"一段时间内没有新位移"而不是写死的动画时长来判断惯性是否停下——
   * iOS 的减速度随手势初速度变化，按固定毫秒数猜会在快甩时提前收工、
   * 慢推时白等。
   */
  private holdUserScrollGesture(): void {
    this.userScrollGesture = true;
    this.scheduleUserScrollGestureEnd();
  }

  private scheduleUserScrollGestureEnd(): void {
    if (this.userScrollGestureEndTimer !== null) {
      window.clearTimeout(this.userScrollGestureEndTimer);
    }
    // 手指还按着：静默只是"这一小会儿没动"，不是手势结束。
    if (this.pointerHeld) {
      this.userScrollGestureEndTimer = null;
      return;
    }
    this.userScrollGestureEndTimer = window.setTimeout(() => {
      this.userScrollGestureEndTimer = null;
      this.userScrollGesture = false;
    }, ChatViewAssistantRendering.USER_SCROLL_GESTURE_IDLE_MS);
  }

  /** 手指抬起：交出控制权，由惯性静默窗口判断是否真的停下。 */
  endUserScrollGesture(): void {
    this.pendingPointerScroll = null;
    if (!this.pointerHeld) {
      return;
    }
    this.pointerHeld = false;
    // 只是点了一下、没有产生滚动位移：没有手势让位需要结束，不排静默窗口。
    if (this.userScrollGesture) {
      this.scheduleUserScrollGestureEnd();
    }
  }

  /**
   * 惯性仍在推进：只在手势已经建立后保活，不自行发起手势。
   *
   * 滚动事件分不清"用户带的"和"我们自己写的"以外还有一档：虚拟窗口挂载、
   * 延迟水合、composer 留白重算都会改滚动位置，它们同样走到这里。若在这里
   * 无条件建立手势，这些普通布局写入也会把跟随压住一段时间。所以只有手势
   * 已经开始（手指确实落下过）才续命。
   */
  notifyUserScrollMotion(): void {
    if (!this.userScrollGesture) {
      return;
    }
    this.scheduleUserScrollGestureEnd();
  }

  /** 当前是否处在真实手势 / 惯性期间。 */
  isUserScrollGestureActive(): boolean {
    return this.userScrollGesture;
  }

  /**
   * 用户开始在消息内部的可滚动阅读区里翻阅：暂停外层自动跟随。
   *
   * 不解除贴底锁（那会让随后任何增长都停住且不再自愈），只是让"内容长高
   * 就拉页面"这条路径暂时让位。用户回到普通手势或点回到底部即恢复。
   */
  pauseBottomFollowForInnerScroll(): void {
    this.innerScrollReading = true;
    this.cancelBottomFollow();
  }

  /** 用户回到外层滚动（或显式回底）：恢复自动跟随。 */
  resumeBottomFollowAfterInnerScroll(): void {
    this.innerScrollReading = false;
  }

  /** 是否正处在"读消息内部可滚动区"的状态。 */
  isInnerScrollReading(): boolean {
    return this.innerScrollReading;
  }

  /**
   * composer 失焦时调用：键盘收起、输入层交接都会失焦，焦点变化不是用户滚动。
   *
   * 发送时键盘正开着，键盘随发送收起必然触发一次 blur。若这里像真实手势一样
   * 清掉意图，发送窗口内的贴底锁就没了，紧随其后的布局滚动会把 pin 翻掉，
   * 回答增长时停在原位（2026-11-29 iPhone 实测）。这里只在保留期内不清；
   * 真实滚轮 / 触摸 / 按下仍走 releaseBottomFollowIntent() 立即解除。
   */
  releaseBottomFollowIntentFromBlur(): void {
    if (nowMs() < this.bottomFollowIntentUntil) {
      return;
    }
    this.bottomFollowIntentUntil = 0;
  }

  updatePinnedToBottom(bottomPinThreshold: number): boolean {
    // 意图保留期内，几何只是过渡态：真机键盘收起时正文还在长高，这一帧
    // 离底必然超过阈值，若照几何翻 pin，跟随会在键盘收起的收口处断掉。
    // 用户真实手势会先解除意图，所以这里让意图优先。
    if (nowMs() < this.bottomFollowIntentUntil) {
      this.options.setScrollPinnedToBottom(true);
      return true;
    }
    const scrollHost = this.options.getScrollHost();
    const distanceFromBottom =
      scrollHost.scrollHeight - scrollHost.scrollTop - scrollHost.clientHeight;
    const isPinned = distanceFromBottom <= bottomPinThreshold;
    this.options.setScrollPinnedToBottom(isPinned);
    if (!isPinned) {
      this.cancelBottomFollow();
    }
    return isPinned;
  }

  restoreMessageScroll(
    snapshot: { conversationId: string | null; scrollTop: number; pinnedToBottom: boolean } | null,
    conversationId: string | null,
    messageRevision: string | null,
    state: {
      lastConversationId: string | null;
      lastMessageRevision: string | null;
      pendingScrollIntent: "none" | "after-send" | "conversation-switch-or-initial-open" | "reveal-message";
    },
    callbacks: {
      clearPendingScrollIntent: () => void;
    }
  ): { lastConversationId: string | null; lastMessageRevision: string | null } {
    if (state.pendingScrollIntent === "reveal-message") {
      callbacks.clearPendingScrollIntent();
      return {
        lastConversationId: conversationId,
        lastMessageRevision: messageRevision
      };
    }

    const isConversationChanged = conversationId !== state.lastConversationId;
    const isMessageChanged = messageRevision !== state.lastMessageRevision;
    const shouldScrollForSend =
      state.pendingScrollIntent === "after-send" && conversationId !== null && isMessageChanged;
    const shouldScrollForConversation =
      state.pendingScrollIntent === "conversation-switch-or-initial-open" &&
      conversationId !== null &&
      isConversationChanged;
    const wasPinnedToBottomBeforeRender = snapshot?.pinnedToBottom ?? this.options.getScrollPinnedToBottom();
    const shouldFollowLatest =
      conversationId !== null &&
      !isConversationChanged &&
      isMessageChanged &&
      wasPinnedToBottomBeforeRender;

    if (shouldScrollForSend || shouldScrollForConversation) {
      recordChatScrollTrace("restore-message-scroll-to-bottom", {
        reason: shouldScrollForSend ? "after-send" : "conversation-switch-or-initial-open",
        snapshotScrollTop: snapshot?.scrollTop ?? null,
        conversationId,
        messageRevision
      });
      this.scrollMessagesToBottom({
        onAfterScroll: callbacks.clearPendingScrollIntent
      });
    } else if (shouldFollowLatest) {
      recordChatScrollTrace("restore-message-scroll-follow-latest", {
        conversationId,
        messageRevision,
        snapshotScrollTop: snapshot?.scrollTop ?? null,
        snapshotPinnedToBottom: snapshot?.pinnedToBottom ?? null
      });
      this.scrollMessagesToBottom({ keepPinned: true });
    } else if (snapshot) {
      recordChatScrollTrace("restore-message-scroll-snapshot", {
        conversationId,
        messageRevision,
        snapshotScrollTop: snapshot.scrollTop
      });
      window.requestAnimationFrame(() => {
        this.options.setScrollHostTop(snapshot.scrollTop);
        this.options.syncScrollAffordances();
      });
    } else {
      this.options.syncScrollAffordances();
    }

    return {
      lastConversationId: conversationId,
      lastMessageRevision: messageRevision
    };
  }

  scrollMessagesToBottom(options: { keepPinned?: boolean; onAfterScroll?: () => void } = {}): void {
    this.cancelBottomFollow();
    // 显式回底就是"我要看最新内容"，阅读区状态必须让位；否则用户点了
    // 回到底部，页面到位置后又因为旧状态停止跟随。
    this.innerScrollReading = false;
    // 显式回底同样是"位置由程序接管"：手机上惯性未停时会先停住滚动再跳，
    // 这里放开手势让位状态，否则点完按钮仍被当成手势期而不跟随。
    this.userScrollGesture = false;
    this.pendingPointerScroll = null;
    if (this.userScrollGestureEndTimer !== null) {
      window.clearTimeout(this.userScrollGestureEndTimer);
      this.userScrollGestureEndTimer = null;
    }
    this.bottomAnchorRequestVersion += 1;
    // 显式回底（发送 / 会话切换）落地后，手机端键盘、留白与 spacer 还会继续
    // 产生布局滚动；这里提前锁住贴底意图，避免它们把 pin 翻掉，导致紧接着的
    // 一次渲染（如 assistant 占位）改成按「原来是否贴底」判断而不再跟随。
    // 只在带显式意图的调用上锁定；常规跟底仍按实时 pin 判断。
    if (options.onAfterScroll) {
      this.holdBottomFollowIntent(ChatViewAssistantRendering.EXPLICIT_BOTTOM_HOLD_MS);
    }
    window.requestAnimationFrame(() => {
      const activeScrollHost = this.options.getScrollHost();
      recordChatScrollTrace("apply-scroll-messages-to-bottom", {
        currentScrollTop: activeScrollHost.scrollTop,
        targetScrollTop: this.options.getScrollBottomTarget(activeScrollHost),
        keepPinned: Boolean(options.keepPinned)
      });
      this.options.setScrollHostTop(this.options.getScrollBottomTarget(activeScrollHost));
      this.options.setScrollPinnedToBottom(true);
      this.options.syncScrollAffordances();
      if (options.keepPinned) {
        this.requestBottomFollow("smooth");
      }
      options.onAfterScroll?.();
    });
  }

  requestBottomFollow(mode: "instant" | "smooth"): void {
    // 读消息内部可滚动区期间不自动跟随；显式回底（instant）不受影响，
    // 那是用户主动要求跳到最新内容。
    if (mode === "smooth" && this.innerScrollReading) {
      this.options.syncScrollAffordances();
      return;
    }
    // 手势 / 惯性期间同样不自动跟随，理由同 handleContentResize。
    if (mode === "smooth" && this.userScrollGesture) {
      this.options.syncScrollAffordances();
      return;
    }
    const scrollHost = this.options.getScrollHost();
    if (mode === "smooth") {
      const distanceFromBottom =
        scrollHost.scrollHeight - scrollHost.scrollTop - scrollHost.clientHeight;
      if (!this.options.getScrollPinnedToBottom() && distanceFromBottom > ChatViewAssistantRendering.BOTTOM_REANCHOR_THRESHOLD) {
        this.options.syncScrollAffordances();
        return;
      }
      if (distanceFromBottom <= ChatViewAssistantRendering.BOTTOM_REANCHOR_THRESHOLD) {
        this.options.setScrollPinnedToBottom(true);
      }
    }

    const bottomTarget = this.options.getScrollBottomTarget(scrollHost);
    if (mode === "instant") {
      this.cancelBottomFollow();
      // 显式回底就是"我要看最新内容"：阅读区暂停状态必须一起清掉，
      // 否则跳到位置后又因为旧状态停住跟随。
      this.innerScrollReading = false;
      recordChatScrollTrace("apply-request-bottom-follow-instant", {
        currentScrollTop: scrollHost.scrollTop,
        targetScrollTop: bottomTarget
      });
      this.options.setScrollHostTop(bottomTarget);
      this.options.setScrollPinnedToBottom(true);
      this.options.syncScrollAffordances();
      return;
    }

    if (this.bottomFollowFrame !== null) {
      return;
    }

    const step = () => {
      this.bottomFollowFrame = null;
      if (!this.options.getScrollPinnedToBottom()) {
        return;
      }

      const activeScrollHost = this.options.getScrollHost();
      const target = this.options.getScrollBottomTarget(activeScrollHost);
      const current = activeScrollHost.scrollTop;
      const delta = target - current;

      if (delta <= 1) {
        recordChatScrollTrace("apply-request-bottom-follow-final", {
          currentScrollTop: current,
          targetScrollTop: target
        });
        this.options.setScrollHostTop(target);
        this.options.setScrollPinnedToBottom(true);
        this.options.syncScrollAffordances();
        return;
      }

      // 固定比例会让距离大时一步跨很远、距离小时卡在最小步长上慢慢挪，
      // 每批文字间断供给下会看出加速减速的周期。改按固定像素推进，落后太多
      // 时直接贴住，保证跟随不慢于文字增长。
      const next = current + resolveStreamingFollowStep(delta);
      recordChatScrollTrace("apply-request-bottom-follow-step", {
        currentScrollTop: current,
        nextScrollTop: Math.min(target, next),
        targetScrollTop: target
      });
      this.options.setScrollHostTop(Math.min(target, next));
      this.bottomFollowProgrammaticScrollTop = activeScrollHost.scrollTop;
      this.options.setScrollPinnedToBottom(true);
      this.options.syncScrollAffordances();
      this.bottomFollowFrame = window.requestAnimationFrame(step);
    };

    this.bottomFollowFrame = window.requestAnimationFrame(step);
  }

  cancelBottomFollow(): void {
    if (this.bottomFollowFrame === null) {
      return;
    }

    window.cancelAnimationFrame(this.bottomFollowFrame);
    this.bottomFollowFrame = null;
  }

  /**
   * 键盘表面动画期间，底部留白每帧都由 composer 的实时位置重算。
   * 这里在同一帧把滚动补到新底部，让内容与输入框成为同一条运动；
   * 若改成下一帧平滑追底，内容会滞后一截再慢慢爬回来（真机实测峰值 120px）。
   * 不走滚动 trace，避免每次留白变化把诊断缓冲刷满。
   */
  anchorBottomForKeyboardPresentation(): void {
    const scrollHost = this.options.getScrollHost();
    this.cancelBottomFollow();
    this.options.setScrollHostTop(this.options.getScrollBottomTarget(scrollHost));
    this.options.setScrollPinnedToBottom(true);
    this.options.syncScrollAffordances();
  }

  setPendingAssistantPlaceholder(contentEl: HTMLDivElement): void {
    if (contentEl.classList.contains("is-pending-reply") && contentEl.querySelector(".sidet-pending-reply-dots")) {
      return;
    }
    contentEl.empty();
    contentEl.removeClass("-plain");
    contentEl.addClass("markdown-rendered");
    contentEl.addClass("is-pending-reply");
    const dotsEl = contentEl.createDiv({ cls: "sidet-pending-reply-dots" });
    for (let index = 0; index < 3; index += 1) {
      dotsEl.createSpan({ cls: "sidet-pending-reply-dot" });
    }
  }

  /**
   * 正文末尾的"仍在生成"提示。
   *
   * 与占位气泡分开：正文已经有内容时不能清空正文，只在最后补一组三点。模型
   * 开始写 `sidet-action` 后整块内容会被压住（块要完整才认），可见正文停止
   * 增长；这里让那几秒仍有进展感，块写完转成卡片时不会显得突兀。
   *
   * 三点是纯附加节点：不参与正文的 Markdown 渲染，也不改变已有块，因此不会
   * 引发重排或淡入重播。
   */
  syncContentHoldIndicator(contentEl: HTMLDivElement, holding: boolean): void {
    const existing = contentEl.querySelector(".sidet-pending-reply-dots.is-content-hold");
    if (!holding) {
      existing?.remove();
      return;
    }
    if (existing) {
      return;
    }
    // 正文还空着时由占位气泡统一负责，避免两处各画一组三点。
    if (contentEl.classList.contains("is-pending-reply")) {
      return;
    }
    const dotsEl = contentEl.createDiv({ cls: "sidet-pending-reply-dots is-content-hold" });
    for (let index = 0; index < 3; index += 1) {
      dotsEl.createSpan({ cls: "sidet-pending-reply-dot" });
    }
  }

  scheduleStreamingMessagePatch(): void {
    if (this.streamingMessagePatchFrame !== null) {
      return;
    }

    this.streamingMessagePatchFrame = window.requestAnimationFrame(() => {
      this.streamingMessagePatchFrame = null;
      if (!this.patchLatestAssistantMessage()) {
        this.options.renderConversation();
      }
    });
  }

  cancelStreamingMessagePatch(): void {
    if (this.streamingMessagePatchFrame === null) {
      return;
    }

    window.cancelAnimationFrame(this.streamingMessagePatchFrame);
    this.streamingMessagePatchFrame = null;
  }

  resetStreamingMarkdownRenderer(): void {
    this.pendingStreamingMarkdownRender = null;
    this.streamingMarkdownRenderInFlight = false;
    this.cancelStreamingMarkdownRenderSchedule();
    this.lastStreamingMarkdownRenderAt = 0;
    this.lastStreamingMarkdownLength = 0;
    // 出字调度与逐字淡入都随本轮流式归零，避免上一条回答的状态串到这一条。
    // 过程面板（深度思考等）的正文进度同样归零：它按面板 key 记账，不归零的话
    // 换到新回答时前几十字会被判成"早就显示过"。
    this.metaPanelRevealState.clear();
    this.metaPanelTextFades.clear();
    this.streamingRevealedChars = 0;
    this.streamingRevealRatePerSecond = 0;
    this.streamingArrivingRatePerSecond = 0;
    this.streamingPreviousTargetChars = 0;
    this.streamingRevealIdleMs = 0;
    this.streamingRevealUpdatedAt = 0;
    this.streamingRevealOwnerMessageId = null;
    this.lastRenderedRevealLength = 0;
    // 逐字淡入的字符偏移与上一条回答无关，必须归零；未归零时新回答的前几十字
    // 会被判成"早就出现过"，反而不渐显。
    this.streamingTextFade.reset();
    this.streamingMarkdownRenderComponent?.unload();
    this.streamingMarkdownRenderComponent = null;
  }

  canPatchLatestAssistantMessage(conversation: ConversationRecord | null): boolean {
    const messagesListEl = this.options.getMessagesListEl();
    if (!conversation || !messagesListEl) {
      return false;
    }

    if (conversation.id !== this.options.getLastConversationId()) {
      return false;
    }

    if (conversation.messages.length === 0 || conversation.messages.length !== this.options.getLastRenderedMessageCount()) {
      return false;
    }

    const lastMessage = conversation.messages[conversation.messages.length - 1];
    if (!lastMessage || lastMessage.role !== "assistant") {
      return false;
    }

    // 编辑态可能隐藏了更早的消息；以最后一条消息的 DOM 身份判断补丁面，
    // 不再要求子节点数与消息总数一致。
    const lastItemEl = messagesListEl.lastElementChild;
    if (!lastItemEl || lastItemEl.getAttribute("data-message-id") !== lastMessage.id) {
      return false;
    }

    if ((lastMessage.attachments?.length ?? 0) > 0) {
      return false;
    }

    return lastMessage.status === "streaming" || lastMessage.status === "done";
  }

  patchLatestAssistantMessage(): boolean {
    const patchStartedAt = nowMs();
    const conversation = this.options.getConversationForCurrentLeaf();
    const messagesListEl = this.options.getMessagesListEl();
    if (!conversation || !this.canPatchLatestAssistantMessage(conversation) || !messagesListEl) {
      return false;
    }

    const lastMessage = conversation.messages[conversation.messages.length - 1];
    const lastItemEl = messagesListEl.lastElementChild;
    if (!(lastItemEl instanceof HTMLDivElement)) {
      return false;
    }
    if (lastItemEl.getAttribute("data-message-id") !== lastMessage.id) {
      return false;
    }

    const contentEl = findAssistantMessageContent(lastItemEl);
    if (!(contentEl instanceof HTMLDivElement)) {
      return false;
    }

    const displayText = this.getAssistantDisplayText(lastMessage);
    lastItemEl.classList.remove("-user");
    lastItemEl.classList.add("-assistant");
    lastItemEl.classList.toggle("-error", lastMessage.status === "error");
    findAssistantInlineActions(lastItemEl).forEach((element) => {
      element.remove();
    });
    findAssistantAnswerVersions(lastItemEl).forEach((element) => {
      element.remove();
    });
    findAssistantAnswerActions(lastItemEl).forEach((element) => {
      element.remove();
    });

    this.syncMetaBlocks(lastItemEl, contentEl, lastMessage);
    const nextText = displayText.trim() ? displayText : "";
    const isStreaming = lastMessage.status === "streaming";
    const holding = isStreaming && this.options.isAssistantContentHeld(lastMessage.id);
    if (isStreaming && displayText.trim()) {
      contentEl.removeClass("is-pending-reply");
      // 流式阶段只有一个显示 owner：出字调度。以前这里分两条路——带 Markdown
      // 语法的走调度，纯文本走 setPlainMessageContent 直接铺满整段已到达内容。
      // 后者绕开了调度，于是开头那句先无渐显地整句露出，等正文带上 Markdown
      // 语法后再被调度从 0 字重画一遍，观感是"多出一句、闪一下、又重新渐显"。
      // 现在两种形态都进调度，由 flush 按当前显示进度决定走 Markdown 还是纯文本。
      this.scheduleStreamingMarkdownRender({
        contentEl,
        markdown: displayText,
        conversationId: conversation.id,
        messageId: lastMessage.id,
        textOffset: getAssistantTrailingTextOffset(lastMessage)
      });
    } else if (isStreaming && !nextText) {
      this.resetStreamingMarkdownRenderer();
      this.setPendingAssistantPlaceholder(contentEl);
    } else if (!isStreaming && this.shouldRenderAssistantMarkdown(lastMessage)) {
      this.resetStreamingMarkdownRenderer();
      contentEl.removeClass("is-pending-reply");
      const renderComponent = new Component();
      this.options.addChild(renderComponent);
      this.options.trackMessageRenderComponent(renderComponent);
      void this.renderAssistantMarkdown(contentEl, displayText, renderComponent, {
        conversationId: conversation.id,
        renderGeneration: this.options.getMarkdownRenderGeneration(),
        messageId: lastMessage.id,
        expectedAnswerVariantIndex: lastMessage.activeAnswerVariantIndex ?? 0,
        // 完成态补丁（重新生成收尾 / 切换更长版本）不要在渲染期间先清空正文：
        // 内容塌缩会让贴底位置被浏览器夹紧并丢失 pinned，长回答切换后停在半空。
        staged: true,
        sources: lastMessage.sources
      });
    } else if (!nextText) {
      contentEl.removeClass("is-pending-reply");
      contentEl.empty();
      contentEl.removeClass("-plain");
      contentEl.addClass("markdown-rendered");
    } else if (!contentEl.classList.contains("-plain") || contentEl.textContent !== nextText) {
      contentEl.removeClass("is-pending-reply");
      this.options.setPlainMessageContent(contentEl, nextText);
    }
    this.syncContentHoldIndicator(contentEl, holding);

    this.options.renderAnswerSources(lastItemEl, lastMessage);
    this.options.renderInlineToolAction(lastItemEl, conversation, lastMessage);
    this.options.renderAnswerActions(lastItemEl, conversation, lastMessage);
    recordChatRenderTrace("assistant-patch", {
      durationMs: Math.round((nowMs() - patchStartedAt) * 10) / 10,
      messageId: lastMessage.id,
      streaming: isStreaming,
      markdownLength: displayText.length,
      metaPanelCount: lastMessage.metaPanels?.length ?? 0
    });
    this.options.setLastRenderedMessageCount(conversation.messages.length);
    this.options.setLastMessageRevision(this.options.buildMessageRevision(conversation));
    this.options.syncComposerButtons();

    if (this.options.getScrollPinnedToBottom()) {
      this.requestBottomFollow("smooth");
      return true;
    }

    this.options.syncScrollAffordances();
    return true;
  }

  /** 失败兜底只复核生成代 / 会话 / 回答版本，不要求目标是最新一条消息。 */
  private isStaleAnswerVariantRender(options: RenderAssistantMarkdownOptions): boolean {
    if (
      options.renderGeneration !== this.options.getMarkdownRenderGeneration()
      || this.options.getCurrentConversationId() !== options.conversationId
      || options.expectedAnswerVariantIndex === undefined
    ) {
      return options.renderGeneration !== this.options.getMarkdownRenderGeneration()
        || this.options.getCurrentConversationId() !== options.conversationId;
    }
    const conversation = this.options.getConversationById(options.conversationId);
    const message = options.messageId
      ? conversation?.messages.find((item) => item.id === options.messageId) ?? null
      : conversation?.messages[conversation.messages.length - 1] ?? null;
    return message !== null
      && (message.activeAnswerVariantIndex ?? 0) !== options.expectedAnswerVariantIndex;
  }

  /** 异步渲染完成时复核：生成代、会话、消息、流式状态、正文起点与回答版本都没变。 */
  private isStaleAssistantRender(options: RenderAssistantMarkdownOptions): boolean {
    if (
      options.renderGeneration !== this.options.getMarkdownRenderGeneration()
      || this.options.getCurrentConversationId() !== options.conversationId
    ) {
      return true;
    }
    if (!options.messageId && !options.requireStreaming) {
      return false;
    }
    const currentConversation = this.options.getConversationById(options.conversationId);
    const currentLastMessage = currentConversation?.messages[currentConversation.messages.length - 1] ?? null;
    if (
      currentLastMessage?.id !== options.messageId
      || (options.requireStreaming && currentLastMessage?.status !== "streaming")
    ) {
      return true;
    }
    // 动作面板插入后，正文起点会变；在途的流式渲染不能再把旧正文换回来。
    if (
      options.expectedTextOffset !== undefined
      && currentLastMessage
      && getAssistantTrailingTextOffset(currentLastMessage) !== options.expectedTextOffset
    ) {
      return true;
    }
    return options.expectedAnswerVariantIndex !== undefined
      && currentLastMessage !== null
      && (currentLastMessage.activeAnswerVariantIndex ?? 0) !== options.expectedAnswerVariantIndex;
  }

  private getAssistantDisplayText(message: MessageRecord): string {
    const textOffset = getAssistantTrailingTextOffset(message);
    if (
      this.strippedTextCache
      && this.strippedTextCache.messageId === message.id
      && this.strippedTextCache.textLength === message.text.length
      && this.strippedTextCache.textOffset === textOffset
      && this.strippedTextCache.variantIndex === (message.activeAnswerVariantIndex ?? 0)
      && this.strippedTextCache.status === message.status
    ) {
      return this.strippedTextCache.text;
    }
    const text = getProcessAssistantDisplayText(message);
    this.strippedTextCache = {
      messageId: message.id,
      textLength: message.text.length,
      textOffset,
      variantIndex: message.activeAnswerVariantIndex ?? 0,
      status: message.status,
      text
    };
    return text;
  }

  shouldRenderAssistantMarkdown(message: MessageRecord): boolean {
    if (message.role !== "assistant" || !message.text.trim()) {
      return false;
    }
    return message.status === "done" || (message.status === "error" && hasPartialErrorContent(message));
  }

  async renderAssistantMarkdown(
    contentEl: HTMLDivElement,
    markdown: string,
    renderComponent: Component,
    options: RenderAssistantMarkdownOptions
  ): Promise<void> {
    const renderStartedAt = nowMs();
    const scrollHost = this.options.getScrollHost();
    const preservedScrollTop = scrollHost.scrollTop;
    const wasPinnedToBottom = this.options.getScrollPinnedToBottom();
    const bottomAnchorVersionAtStart = this.bottomAnchorRequestVersion;
    recordChatScrollTrace("render-assistant-markdown-start", {
      conversationId: options.conversationId,
      preservedScrollTop,
      wasPinnedToBottom,
      bottomAnchorVersionAtStart,
      staged: Boolean(options.staged)
    });
    const renderTarget = options.staged
      ? contentEl.ownerDocument.createElement("div")
      : contentEl;

    try {
      contentEl.removeClass("is-pending-reply");
      renderTarget.empty();
      renderTarget.removeClass("is-pending-reply");
      renderTarget.removeClass("-plain");
      renderTarget.addClass("markdown-rendered");
      if (!markdown.trim()) {
        renderTarget.setText(" ");
      } else {
        await MarkdownRenderer.render(
          this.options.getApp(),
          markdown,
          renderTarget,
          this.options.getApp().workspace.getActiveFile()?.path ?? "",
          renderComponent
        );
        // 流式阶段只保留正文；链接解析与角标装饰留到 done 的最终渲染，
        // 避免每次 flush 都遍历整棵树。
        if (!options.streaming) {
          this.hydrateSpecialLinks(renderTarget);
          decorateCitationMarkers(
            renderTarget,
            options.sources ?? [],
            (target) => this.options.openSourceModal(target)
          );
        }
      }
    } catch (error) {
      recordChatRenderTrace("assistant-markdown-error", {
        durationMs: Math.round((nowMs() - renderStartedAt) * 10) / 10,
        markdownLength: markdown.length,
        streaming: Boolean(options.streaming)
      });
      console.error("Sidet：渲染 AI Markdown 失败", error);
      // 失败路径也不能把已切换走的旧版本写回仍然存活的容器；非最新消息的
      // 容器本身仍归它自己，不受「最后一条」检查影响。
      if (!this.isStaleAnswerVariantRender(options)) {
        this.options.setPlainMessageContent(contentEl, markdown);
      }
      return;
    }

    recordChatRenderTrace("assistant-markdown", {
      durationMs: Math.round((nowMs() - renderStartedAt) * 10) / 10,
      markdownLength: markdown.length,
      streaming: Boolean(options.streaming),
      staged: Boolean(options.staged),
      sourceCount: options.sources?.length ?? 0
    });

    if (this.isStaleAssistantRender(options)) {
      return;
    }

    if (options.staged) {
      contentEl.empty();
      contentEl.removeClass("-plain");
      contentEl.addClass("markdown-rendered");
      while (renderTarget.firstChild) {
        contentEl.appendChild(renderTarget.firstChild);
      }
    }

    window.requestAnimationFrame(() => {
      if (bottomAnchorVersionAtStart !== this.bottomAnchorRequestVersion) {
        recordChatScrollTrace("render-assistant-markdown-follow-bottom-anchor", {
          conversationId: options.conversationId,
          preservedScrollTop,
          bottomAnchorVersionAtStart,
          currentBottomAnchorVersion: this.bottomAnchorRequestVersion
        });
        this.requestBottomFollow("smooth");
        return;
      }

      const activeScrollHost = this.options.getScrollHost();
      const distanceFromBottom =
        activeScrollHost.scrollHeight - activeScrollHost.scrollTop - activeScrollHost.clientHeight;
      if (
        wasPinnedToBottom &&
        (this.options.getScrollPinnedToBottom() || distanceFromBottom <= ChatViewAssistantRendering.BOTTOM_REANCHOR_THRESHOLD)
      ) {
        recordChatScrollTrace("render-assistant-markdown-follow-pinned-bottom", {
          conversationId: options.conversationId,
          preservedScrollTop,
          distanceFromBottom
        });
        this.requestBottomFollow("smooth");
        return;
      }
      if (options.managedScrollRestore) {
        recordChatScrollTrace("render-assistant-markdown-skip-managed-restore", {
          conversationId: options.conversationId,
          activeScrollTop: activeScrollHost.scrollTop,
          preservedScrollTop
        });
        this.options.syncScrollAffordances();
        return;
      }
      // 流式刷新每帧都会重画正文，绝不能在收尾时回写"发起渲染时"的位置。
      // 用户滚动会经 `refreshStreamingMarkdownAfterScroll()` 反过来触发刷新，
      // 于是每一帧都把用户刚滚到的位置拉回几十毫秒前：手指往上带、代码往下
      // 拽，两股位移落在同一个 scrollTop 上，观感就是整屏高频颤动、幅度随手
      // 指速度衰减。正文只在末尾追加，本来也不会改变上方已读内容的坐标，
      // 因此这里不回写就是正确行为；位置 writer 只保留跟随循环、真实手势与
      // 显式回底三条。
      if (options.streaming) {
        this.options.syncScrollAffordances();
        return;
      }
      if (Math.abs(activeScrollHost.scrollTop - preservedScrollTop) <= 48) {
        recordChatScrollTrace("render-assistant-markdown-restore-preserved", {
          conversationId: options.conversationId,
          activeScrollTop: activeScrollHost.scrollTop,
          preservedScrollTop
        });
        this.options.setScrollHostTop(preservedScrollTop);
      }
      this.options.syncScrollAffordances();
    });
  }

  /** 用户把流式消息滚回视口时补一次刷新；离屏期间跳过的 Markdown 不再等待下一块 chunk。 */
  refreshStreamingMarkdownAfterScroll(): void {
    if (this.pendingStreamingMarkdownRender) {
      this.scheduleStreamingMarkdownRender(this.pendingStreamingMarkdownRender);
    }
  }

  private scheduleStreamingMarkdownRender(render: PendingStreamingMarkdownRender): void {
    this.pendingStreamingMarkdownRender = render;
    if (this.streamingMarkdownRenderInFlight || this.streamingMarkdownRenderTimer !== null) {
      return;
    }

    if (!shouldFlushStreamingMarkdown({
      visible: this.isMessageVisible(render.contentEl),
      pinnedToBottom: this.options.getScrollPinnedToBottom()
    })) {
      return;
    }

    // 帧节流：以"下一个绘制帧"为节奏，期间到达的 chunk 合并成一次渲染，
    // 频率由刷新率封顶，不按字数或毫秒攒批。
    //
    // 但只靠 rAF 会在窗口不可见、失焦或被宿主角逐时停摆（桌面端常见），
    // 表现为流式完全不刷新、最后一次性出全文。所以同时挂一个定时器兜底，
    // 谁先到谁触发，触发后互相取消。
    const run = (): void => {
      this.cancelStreamingMarkdownRenderSchedule();
      this.streamingMarkdownRenderInFlight = true;
      void this.flushStreamingMarkdownRender();
    };
    this.streamingMarkdownRenderTimer = window.requestAnimationFrame(run);
    this.streamingMarkdownRenderFallbackTimer = window.setTimeout(run, STREAMING_FLUSH_FALLBACK_MS);
  }

  /** 取消已排队的帧 / 兜底定时器。两者必须一起清，避免重复 flush。 */
  private cancelStreamingMarkdownRenderSchedule(): void {
    if (this.streamingMarkdownRenderTimer !== null) {
      window.cancelAnimationFrame(this.streamingMarkdownRenderTimer);
      this.streamingMarkdownRenderTimer = null;
    }
    if (this.streamingMarkdownRenderFallbackTimer !== null) {
      window.clearTimeout(this.streamingMarkdownRenderFallbackTimer);
      this.streamingMarkdownRenderFallbackTimer = null;
    }
  }

  private isMessageVisible(contentEl: HTMLElement): boolean {
    const host = this.options.getScrollHost();
    const itemRect = contentEl.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    return isElementVerticallyVisible({
      itemTop: itemRect.top,
      itemBottom: itemRect.bottom,
      hostTop: hostRect.top,
      hostBottom: hostRect.bottom
    });
  }

  private async flushStreamingMarkdownRender(): Promise<void> {
    const render = this.pendingStreamingMarkdownRender;
    if (!render) {
      this.streamingMarkdownRenderInFlight = false;
      return;
    }

    this.pendingStreamingMarkdownRender = null;
    this.lastStreamingMarkdownRenderAt = Date.now();
    this.lastStreamingMarkdownLength = render.markdown.length;
    const currentConversationId = this.options.getCurrentConversationId();
    const currentConversation = currentConversationId
      ? this.options.getConversationById(currentConversationId)
      : null;
    const currentLastMessage = currentConversation?.messages[currentConversation.messages.length - 1] ?? null;
    if (
      currentConversationId !== render.conversationId ||
      currentLastMessage?.id !== render.messageId ||
      currentLastMessage.status !== "streaming"
    ) {
      // 回答已经结束：把还没放完的字一次性放出，随后交给终态渲染接管。
      // 用户不必为最后的排字等待——这也是"最后一下沉"的收尾动作。
      this.streamingRevealedChars = render.markdown.length;
      if (this.pendingStreamingMarkdownRender) {
        window.requestAnimationFrame(() => {
          void this.flushStreamingMarkdownRender();
        });
      } else {
        this.streamingMarkdownRenderInFlight = false;
      }
      return;
    }

    // 统一调度：显示进度按固定速度追赶"已到达"的内容，而不是到多少显示多少。
    // 欠账驱动的自适应出字：欠得多就快、欠得少就慢，全程是一条连续曲线。
    // 没有档位、没有阈值、没有上下限——出字速度会自然跟随到达速度。
    const arrived = render.markdown;
    const nowTs = nowMs();
    const elapsed = this.streamingRevealUpdatedAt > 0 ? nowTs - this.streamingRevealUpdatedAt : 0;
    const reveal = resolveStreamingRevealProgress({
      revealedChars: this.streamingRevealedChars,
      ratePerSecond: this.streamingRevealRatePerSecond,
      previousTargetChars: this.streamingPreviousTargetChars,
      targetChars: arrived.length,
      arrivingRatePerSecond: this.streamingArrivingRatePerSecond,
      elapsedMs: elapsed
    });
    this.streamingRevealedChars = reveal.revealedChars;
    this.streamingRevealRatePerSecond = reveal.ratePerSecond;
    this.streamingArrivingRatePerSecond = reveal.arrivingRatePerSecond;
    this.streamingPreviousTargetChars = arrived.length;
    this.streamingRevealUpdatedAt = nowTs;
    this.streamingRevealOwnerMessageId = render.messageId;
    const revealedMarkdown = trimStreamingRevealToWord(
      arrived.slice(0, Math.max(0, Math.floor(this.streamingRevealedChars)))
    );
    const revealPending = this.streamingRevealedChars < arrived.length;
    // 只有"真正要显示的字数"变了才重画。
    //
    // 两层原因：一是 30 字/秒下每帧只推进 0.5 字左右，隔一两帧才跨过一次整数
    // 边界，不判断就等于按刷新率整篇重画 Markdown，手机上直接把主线程占满；
    // 二是整词挂起时进度在涨、可见文本却没变，那些帧本来就没有东西要画。
    // 重画频率因此自然落在"每秒字数"的量级上。
    if (revealedMarkdown.length === this.lastRenderedRevealLength) {
      if (revealPending) {
        // 还有没放完的字：继续按帧推进，但这一帧不碰 DOM。
        this.pendingStreamingMarkdownRender = { ...render };
        this.streamingMarkdownRenderInFlight = false;
        this.scheduleStreamingMarkdownRender({ ...render });
        return;
      }
      this.streamingMarkdownRenderInFlight = false;
      return;
    }
    this.lastRenderedRevealLength = revealedMarkdown.length;

    // 显示进度还没放出任何字：此时不要画正文，否则一帧空白会把占位三点顶掉，
    // 用户看到"三点消失 → 空白 → 文字出现"。保持占位，等有字可显示再画。
    if (!revealedMarkdown.trim()) {
      if (revealPending) {
        this.pendingStreamingMarkdownRender = { ...render };
        this.streamingMarkdownRenderInFlight = false;
        this.scheduleStreamingMarkdownRender({ ...render });
        return;
      }
      this.streamingMarkdownRenderInFlight = false;
      return;
    }

    this.streamingMarkdownRenderComponent?.unload();
    this.streamingMarkdownRenderComponent = new Component();
    this.options.addChild(this.streamingMarkdownRenderComponent);

    // 正文还没有 Markdown 语法时走纯文本：MarkdownRenderer 对纯文本也会包一层
    // <p>，与后面的 Markdown 阶段来回切换会让段落边距抖动。纯文本路径同样要
    // 吃掉字淡入，两种形态观感一致。
    // 保留 `-plain`：它有 `white-space: pre-wrap`，纯文本阶段靠它保住换行；
    // 一旦正文带上 Markdown 语法，下面 renderAssistantMarkdown 会自行摘掉它。
    if (!this.shouldRenderStreamingMarkdown(revealedMarkdown)) {
      this.options.setPlainMessageContent(render.contentEl, revealedMarkdown);
      this.syncContentHoldIndicator(
        render.contentEl,
        this.options.isAssistantContentHeld(render.messageId)
      );
      this.streamingTextFade.apply(render.contentEl);
      if (this.pendingStreamingMarkdownRender) {
        window.requestAnimationFrame(() => {
          void this.flushStreamingMarkdownRender();
        });
        return;
      }
      if (revealPending) {
        this.pendingStreamingMarkdownRender = { ...render };
        this.streamingMarkdownRenderInFlight = false;
        this.scheduleStreamingMarkdownRender({ ...render });
        return;
      }
      this.streamingMarkdownRenderInFlight = false;
      return;
    }

    // 整篇重画而不是只拼增量：Markdown 有跨段结构（松散列表、引用延续、围栏），
    // 按段落切块单独渲染会在边界处渲染成不同的东西。Copilot 的渐出同样是"整篇
    // 重画 + 按字记账淡入"，靠后者消除重画带来的闪烁，而不是靠少重画。
    await this.renderAssistantMarkdown(render.contentEl, revealedMarkdown, this.streamingMarkdownRenderComponent, {
      conversationId: render.conversationId,
      renderGeneration: this.options.getMarkdownRenderGeneration(),
      messageId: render.messageId,
      requireStreaming: true,
      staged: true,
      streaming: true,
      expectedTextOffset: render.textOffset,
      sources: currentLastMessage.sources
    });

    // 重画会清掉附加节点，压块提示要在渲染完成之后补回。
    this.syncContentHoldIndicator(
      render.contentEl,
      this.options.isAssistantContentHeld(render.messageId)
    );

    // 逐字淡入必须在 DOM 定稿之后跑：它按"整篇正文的纯文本总量"记账，量到的
    // 就是用户此刻能看到的全部文字。整篇重画把节点全换掉也不会重播——动画按
    // 每批字第一次出现的时间把 currentTime 拨回去。
    this.streamingTextFade.apply(render.contentEl);

    if (this.pendingStreamingMarkdownRender) {
      window.requestAnimationFrame(() => {
        void this.flushStreamingMarkdownRender();
      });
      return;
    }

    // 还有没放完的字：继续调度，把剩余内容匀速放出去，而不是一次性砸出。
    if (revealPending) {
      this.pendingStreamingMarkdownRender = { ...render };
      this.streamingMarkdownRenderInFlight = false;
      this.scheduleStreamingMarkdownRender({ ...render });
      return;
    }

    this.streamingMarkdownRenderInFlight = false;
  }

  /**
   * 整页重绘流式消息时，决定这次重绘该画出多少正文。
   *
   * 分两种情况：
   *
   * - **同一条消息的重绘**（布局重算、窗口重挂）：进度原样保留，欠账与速度都
   *   不动，重绘对出字节奏完全透明。不能把进度抬到"全部已到达"——那会把欠账
   *   一次性吞成 0，紧接着速度被算成 0，下次 chunk 到达又要从零加速，观感是
   *   一次"卡住再起步"。
   * - **切入另一条正在流式的消息**（切会话）：进度不属于它，必须重新对齐到
   *   已到达内容，否则会用上一条的进度去截断新消息，出现"正文只显示一半"。
   */
  absorbStreamingReveal(markdown: string, messageId: string): string {
    if (this.streamingRevealOwnerMessageId === messageId) {
      const revealed = this.buildStreamingRevealText(markdown);
      this.lastRenderedRevealLength = revealed.length;
      return revealed;
    }
    this.streamingRevealOwnerMessageId = messageId;
    this.streamingRevealedChars = markdown.length;
    this.streamingRevealRatePerSecond = 0;
    this.streamingArrivingRatePerSecond = 0;
    this.streamingPreviousTargetChars = markdown.length;
    this.streamingRevealIdleMs = 0;
    this.streamingRevealUpdatedAt = nowMs();
    this.lastRenderedRevealLength = markdown.length;
    return markdown;
  }

  /**
   * 当前显示进度对应的正文（按词尾裁齐）。
   *
   * 只读：不推进进度。整页重绘用它决定"该画出多少字"，测试也用它验证
   * absorb 之后既有正文不会被从 0 字重放。
   */
  buildStreamingRevealText(markdown: string): string {
    return trimStreamingRevealToWord(
      markdown.slice(0, Math.max(0, Math.floor(this.streamingRevealedChars)))
    );
  }

  /** 整页重绘后把逐字淡入的记账对齐到当前正文，避免旧内容整体淡入一遍。 */
  settleStreamingTextFade(contentEl: HTMLElement): void {
    this.streamingTextFade.settle(contentEl);
  }

  private shouldRenderStreamingMarkdown(markdown: string): boolean {
    return /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|~~~|\|.+\||-{3,}\s*$)|\[[^\]]+\]\([^)]+\)|!\[[^\]]*\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|__[^_]+__/m.test(markdown);
  }

  private hydrateSpecialLinks(root: HTMLElement): void {
    const anchors = findAssistantLinks(root);
    for (const anchor of anchors) {
      const targetUrl = parseWebSearchImportLink(anchor.href);
      if (!targetUrl) {
        continue;
      }

      anchor.classList.add("sidet-web-search-import-link");
      anchor.setAttribute("data-sidet-web-search-import", "true");
      anchor.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.options.importWebSearchResultUrl(targetUrl);
      });
    }
  }

  private buildProcessStreamBlocks(message: MessageRecord): {
    statusLines: RenderedStatusLine[];
    blocks: RenderedProcessBlock[];
  } | null {
    if (!supportsProcessStream(message)) {
      return null;
    }

    const layout = buildProcessStreamLayout(message);
    const blocks: RenderedProcessBlock[] = [];
    for (const event of layout.events) {
      if (event.type === "reasoning") {
        blocks.push({
          type: "panel",
          key: event.key,
          panel: {
            kind: event.key,
            label: event.label,
            text: event.text
          }
        });
      } else if (event.type === "panel") {
        blocks.push({
          type: "panel",
          key: event.key,
          panel: {
            kind: event.panel.kind,
            label: event.panel.label.trim() || "过程",
            text: event.panel.text,
            sources: event.panel.sources
          }
        });
      } else {
        blocks.push({
          type: "text",
          key: event.key,
          text: event.text
        });
      }
    }

    return {
      statusLines: layout.statusLines,
      blocks
    };
  }

  syncMetaBlocks(
    itemEl: HTMLDivElement,
    contentEl: HTMLDivElement,
    message: MessageRecord
  ): void {
    const streamBlocks = this.buildProcessStreamBlocks(message);
    const layout = streamBlocks ? null : this.buildMetaLayout(message);
    const nextStatusLines = streamBlocks?.statusLines ?? layout?.statusLines ?? [];
    const nextBlocks: RenderedProcessBlock[] = streamBlocks?.blocks
      ?? (layout?.panels ?? []).map((panel) => ({
        type: "panel" as const,
        key: panel.kind,
        panel
      }));
    const existingStatusLines = findAssistantStatusLines(itemEl);
    const existingPanels = findAssistantMetaPanels(itemEl);
    const existingTextBlocks = Array.from(
      itemEl.querySelectorAll<HTMLElement>(".sidet-process-text[data-process-text-key]")
    );
    if (nextStatusLines.length === 0 && nextBlocks.length === 0) {
      existingStatusLines.forEach((line) => line.remove());
      existingPanels.forEach((panel) => panel.remove());
      existingTextBlocks.forEach((block) => block.remove());
      return;
    }

    const panelByKind = new Map<string, HTMLDetailsElement>();
    existingPanels.forEach((panel) => {
      if (panel.instanceOf(HTMLDetailsElement)) {
        const kind = panel.getAttribute("data-panel-kind");
        if (kind) {
          panelByKind.set(kind, panel);
        }
      }
    });

    const textBlockByKey = new Map<string, HTMLElement>();
    existingTextBlocks.forEach((block) => {
      const key = block.getAttribute("data-process-text-key");
      if (key) {
        textBlockByKey.set(key, block);
      }
    });

    const streaming = message.status === "streaming";
    const now = Date.now();
    const syncStartedAt = nowMs();
    let bodyBuildCount = 0;
    let previewUpdateCount = 0;
    const orderedBlockEls: HTMLElement[] = [];
    for (const block of nextBlocks) {
      if (block.type === "text") {
        const existingTextBlock = textBlockByKey.get(block.key);
        if (existingTextBlock) {
          textBlockByKey.delete(block.key);
        }
        const displayText = stripAssistantProcessText(block.text);
        if (!displayText.trim()) {
          existingTextBlock?.remove();
          continue;
        }
        let textEl = existingTextBlock;
        if (!textEl) {
          textEl = itemEl.ownerDocument.createElement("div");
          textEl.className = "sidet-process-text markdown-rendered";
          textEl.setAttribute("data-process-text-key", block.key);
        }
        const textSignature = `${displayText.length}:${displayText.slice(-48)}`;
        if (textEl.getAttribute("data-render-signature") !== textSignature) {
          textEl.empty();
          textEl.setAttribute("data-render-signature", textSignature);
          this.options.renderMarkdown(textEl, displayText);
        }
        if (textEl.parentElement !== itemEl) {
          itemEl.insertBefore(textEl, contentEl);
        }
        orderedBlockEls.push(textEl);
        continue;
      }

      const panel = block.panel;
      const panelKey = block.key;
      let detailsEl = panelByKind.get(panelKey);
      let shouldBuildContent = false;
      if (detailsEl) {
        panelByKind.delete(panelKey);
        const existingParts = findAssistantMetaPanelParts(detailsEl);
        shouldBuildContent = !existingParts.iconEl
          || !existingParts.previewEl
          || !existingParts.bodyEl;
      } else {
        detailsEl = itemEl.ownerDocument.createElement("details");
        detailsEl.className = "sidet-message-meta-panel";
        detailsEl.setAttribute("data-panel-kind", panelKey);
        shouldBuildContent = true;
      }

      detailsEl.classList.add("sidet-message-meta-panel");
      detailsEl.setAttribute("data-panel-kind", panelKey);

      if (shouldBuildContent) {
        detailsEl.empty();
        const summaryEl = itemEl.ownerDocument.createElement("summary");
        summaryEl.className = "sidet-message-meta-panel-summary";

        const iconEl = itemEl.ownerDocument.createElement("span");
        iconEl.className = "sidet-message-meta-panel-icon";
        setIcon(iconEl, "chevron-right");
        summaryEl.appendChild(iconEl);

        summaryEl.createSpan({
          cls: "sidet-message-meta-panel-label"
        });
        summaryEl.createSpan({
          cls: "sidet-message-meta-panel-preview"
        });
        detailsEl.appendChild(summaryEl);

        detailsEl.createDiv({
          cls: "sidet-message-meta-panel-body"
        });
        const bodyEl = detailsEl.querySelector<HTMLElement>(":scope > .sidet-message-meta-panel-body");
        if (bodyEl) {
          const renderBody = (): void => {
            const current = this.metaPanelStates.get(detailsEl);
            if (!current) {
              return;
            }
            this.renderMetaPanelBody(bodyEl, current.panel);
            // 展开时画的是全文，先把这份面板的淡入账本对齐到全文；否则下一次
            // 出字 apply 会把整段已显示内容当成新字重放淡入，观感是整段频闪。
            this.getMetaPanelTextFade(panelKey).settle(bodyEl);
            current.structureSignature = buildMetaPanelStructureSignature(current.panel);
            current.bodyStale = false;
          };
          detailsEl.addEventListener("toggle", () => {
            if (detailsEl.open) {
              renderBody();
            }
          });
          installSmoothDetailsToggle(detailsEl, {
            bodyEl,
            onToggle: (open) => {
              this.options.onUserContentToggle?.(open);
            }
          });
        }
      }

      const panelParts = findAssistantMetaPanelParts(detailsEl);
      const panelTextSignature = buildMetaPanelTextSignature(panel.text, streaming);
      const sectionSignatures = panel.sections?.map((section) => ({
        label: section.label,
        textSignature: buildMetaPanelTextSignature(section.text, streaming),
        sourceCount: section.sources?.length ?? 0
      }));
      const signature = buildMetaPanelSignature({
        label: panel.label,
        textSignature: panelTextSignature,
        sections: sectionSignatures,
        sources: panel.sources?.map((source) => ({
          title: source.title,
          url: source.url
        }))
      });
      let panelState = this.metaPanelStates.get(detailsEl);
      if (!panelState) {
        panelState = {
          panel,
          signature: "",
          structureSignature: "",
          lastPreviewAt: 0,
          bodyStale: true,
          wasOpen: false
        };
        this.metaPanelStates.set(detailsEl, panelState);
      }
      panelState.panel = panel;
      const justOpened = detailsEl.open && !panelState.wasOpen;
      panelState.wasOpen = detailsEl.open;
      const signatureChanged = signature !== panelState.signature;
      const nextStructureSignature = buildMetaPanelStructureSignature(panel);
      const structureChanged = nextStructureSignature !== panelState.structureSignature;

      if (panelParts.labelEl instanceof HTMLElement && panelParts.labelEl.textContent !== panel.label) {
        panelParts.labelEl.textContent = panel.label;
      }

      if (
        panelParts.previewEl instanceof HTMLElement
        && shouldUpdateMetaPanelPreview({
          signatureChanged,
          elapsedMs: now - panelState.lastPreviewAt,
          streaming
        })
      ) {
        const nextPreviewText = this.getMetaPanelPreviewText(
          panel,
          panelParts.previewEl.textContent ?? "",
          streaming
        );
        if (nextPreviewText !== null) {
          panelParts.previewEl.textContent = nextPreviewText;
        }
        panelState.lastPreviewAt = now;
        previewUpdateCount += 1;
      }

      if (signatureChanged) {
        panelState.signature = signature;
        panelState.bodyStale = true;
      }

      if (panelParts.bodyEl instanceof HTMLElement && detailsEl.open) {
        // 面板正文也走出字调度：它有自己的进度账本，按"面板 key"分开。
        //
        // 之前这里是"内容变了就整体覆盖"，文本到多少就一次显示多少，既没有
        // 节奏也没有渐显——和主回答接调度之前是同一个毛病。现在把它接到同一
        // 条速率模型上，两个地方的出字观感才一致。
        const reveal = this.advanceMetaPanelReveal(
          panelKey,
          panel,
          { signatureChanged: panelState.bodyStale, streaming, now, opened: justOpened }
        );
        if (reveal.changed) {
          const previousBodyScrollTop = panelParts.bodyEl.scrollTop;
          if (structureChanged) {
            this.renderMetaPanelBody(panelParts.bodyEl, panel, reveal.textBySection);
            panelState.structureSignature = nextStructureSignature;
          } else {
            // 结构没变：只更新文本节点，不重建 section / label / sources。
            // 这样出字可以按帧推进，不必再靠 140ms 节流压住整块重建成本。
            this.updateMetaPanelBodyText(panelParts.bodyEl, panel, reveal.textBySection);
          }
          // 展开体内部滚动是用户的阅读位置；流式更新只接着写，不把内部视口拉回顶部。
          // 这里不按 `> 0` 过滤：用户可能正好停在顶部，而重建本身会清零，
          // 不能因为"看起来是 0"就放弃写回。
          panelParts.bodyEl.scrollTop = previousBodyScrollTop;
          panelState.bodyStale = false;
          bodyBuildCount += 1;
          if (reveal.streaming) {
            const fade = this.getMetaPanelTextFade(panelKey);
            if (reveal.textBySection) {
              fade.apply(panelParts.bodyEl);
            } else {
              // 全文重画（非流式收尾 / 首次观察到展开态）：把已有内容记为已显示，
              // 不让下一次出字把整段重放淡入。
              fade.settle(panelParts.bodyEl);
            }
          }
        }
        // 出字进度还没追上已到达内容：自己续上下一帧。
        //
        // 不能只靠 chunk 事件驱动——模型一停顿就没有新 chunk，而这时进度正在
        // 放缓冲区里的余量。少了这一步，面板正文会在停顿处停住、等下一个 chunk
        // 才追一段，观感是"一段一段地跳"，与主回答的自驱动循环不一致。
        //
        // 只在真的会画出新字时才续：面板正文是 empty + 全量重建，比正文重画
        // 贵得多。`pending` 已经包含了"进度未追上"的判断，这里再要求"展开中"，
        // 收起的面板不会为看不见的内容反复重建。
        if (reveal.pending && detailsEl.open) {
          this.scheduleStreamingMessagePatch();
        }
      }

      orderedBlockEls.push(detailsEl);
    }

    // 事件流按顺序插到正文前：只有位置真的不对才搬动。
    //
    // insertBefore 作用在已挂载节点上时会先摘下再插回，浏览器按"重新挂载"
    // 处理，展开体的内部 scrollTop 会当场归零——用户正在面板里翻阅时，每来
    // 一批流式内容就被拽回顶部。顺序已经正确就一个节点都不碰。
    this.placeOrderedBefore(orderedBlockEls, contentEl, itemEl);

    const statusLineByKind = new Map<string, HTMLDivElement>();
    existingStatusLines.forEach((line) => {
      if (line.instanceOf(HTMLDivElement)) {
        const kind = line.getAttribute("data-status-kind");
        if (kind) {
          statusLineByKind.set(kind, line);
        }
      }
    });

    const statusAnchor: Element = orderedBlockEls[0] ?? contentEl;
    for (const statusLine of nextStatusLines) {
      let lineEl = statusLineByKind.get(statusLine.kind);
      if (lineEl) {
        statusLineByKind.delete(statusLine.kind);
      } else {
        lineEl = itemEl.ownerDocument.createElement("div");
        lineEl.className = "sidet-message-status-line";
        lineEl.setAttribute("data-status-kind", statusLine.kind);
      }

      lineEl.classList.add("sidet-message-status-line");
      lineEl.setAttribute("data-status-kind", statusLine.kind);
      lineEl.textContent = statusLine.text;
      if (lineEl.nextElementSibling !== statusAnchor) {
        itemEl.insertBefore(lineEl, statusAnchor);
      }
    }

    statusLineByKind.forEach((lineEl) => lineEl.remove());
    panelByKind.forEach((panelEl) => panelEl.remove());
    textBlockByKey.forEach((textEl) => textEl.remove());
    recordChatRenderTrace("meta-panels", {
      durationMs: Math.round((nowMs() - syncStartedAt) * 10) / 10,
      panelCount: nextBlocks.filter((block) => block.type === "panel").length,
      textBlockCount: nextBlocks.filter((block) => block.type === "text").length,
      bodyBuildCount,
      previewUpdateCount,
      streaming
    });
  }

  private getMetaPanelPreviewText(
    panel: RenderedMetaPanelBlock,
    previousPreview: string,
    streaming: boolean
  ): string | null {
    const previewTarget = panel.sections?.length ? panel.sections[panel.sections.length - 1] : panel;
    if (previewTarget.sources?.length) {
      const sourceTitles = previewTarget.sources.map((source) => source.title).filter(Boolean);
      if (sourceTitles.length === 0) {
        return previousPreview ? null : "已引用来源";
      }
      const joined = sourceTitles.join(" / ");
      return joined.length > 96 ? `…${joined.slice(-96)}` : joined;
    }

    const text = previewTarget.text?.trim() ?? "";
    // 流式时才需要「稳定文本」避免抖动；终态要展示完整尾部，否则以 URL /
    // 路径 / key: value 结尾的最后一行会被永久截掉。
    const stableText = streaming
      ? this.getStableStreamingText(text, previousPreview)
      : text;
    if (!stableText.trim()) {
      if (previousPreview) {
        return null;
      }
      return this.isReasoningPanel(panel.kind) ? "正在思考…" : "处理中…";
    }

    const collapsed = stableText.replace(/\s+/g, " ").trim();
    return collapsed.length > 96 ? `…${collapsed.slice(-96)}` : collapsed;
  }

  private getStableStreamingText(text: string, previousText: string): string {
    const normalized = text.replace(/\r\n/g, "\n");

    const lastBreak = Math.max(
      normalized.lastIndexOf("\n"),
      normalized.lastIndexOf("。"),
      normalized.lastIndexOf("！"),
      normalized.lastIndexOf("？"),
      normalized.lastIndexOf("；"),
      normalized.lastIndexOf(". "),
      normalized.lastIndexOf("! "),
      normalized.lastIndexOf("? "),
      normalized.lastIndexOf("; ")
    );

    if (lastBreak >= 0) {
      const stableText = normalized.slice(0, lastBreak + 1).trimEnd();
      if (stableText.length >= previousText.trimEnd().length) {
        return stableText;
      }
    }

    return previousText.trim() ? previousText : normalized;
  }

  private isReasoningPanel(kind: string): boolean {
    return kind === "reasoning" || kind.startsWith("reasoning-") || kind === "deep-thinking";
  }

  private isWebSearchPanel(panel: MessageMetaPanel): boolean {
    const kind = panel.kind.trim();
    const label = panel.label.trim();
    const group = panel.group?.trim() || "";
    const groupLabel = panel.groupLabel?.trim() || "";
    return kind === "web-process"
      || kind.startsWith("web-step-")
      || group === "web-search"
      || groupLabel === "联网搜索"
      || label === "联网搜索"
      || label === "联网搜索中"
      || label === "联网过程";
  }

  private buildMetaLayout(message: MessageRecord): RenderedMetaLayout {
    const statusLines: RenderedStatusLine[] = [];
    const groupedPanels = new Map<string, RenderedMetaPanelBlock>();
    const regularPanels: RenderedMetaPanelBlock[] = [];

    const ensureGroupPanel = (group: string, label: string): RenderedMetaPanelBlock => {
      const kind = `group:${group}`;
      let block = groupedPanels.get(kind);
      if (!block) {
        block = {
          kind,
          label,
          sections: []
        };
        groupedPanels.set(kind, block);
      }
      return block;
    };

    const appendStepSection = (
      group: string,
      groupLabel: string,
      section: RenderedMetaPanelSection
    ): void => {
      const block = ensureGroupPanel(group, groupLabel);
      if (!block.sections) {
        block.sections = [];
      }
      const previousSection = block.sections[block.sections.length - 1];
      if (
        previousSection
        && previousSection.label === section.label
        && previousSection.text === section.text
        && JSON.stringify(previousSection.sources ?? []) === JSON.stringify(section.sources ?? [])
      ) {
        return;
      }
      block.sections.push(section);
    };

    const reasoningText = message.reasoningText?.trim() ?? "";
    const reasoningLabel = message.reasoningLabel?.trim() ?? "";
    if (reasoningText) {
      appendStepSection("deep-thinking", "深度思考", {
        kind: "reasoning-stream",
        label: reasoningLabel,
        text: reasoningText
      });
    }

    for (const panel of message.metaPanels ?? []) {
      const hasText = panel.text?.trim();
      const hasSources = (panel.sources?.length ?? 0) > 0;
      if (!hasText && !hasSources) {
        continue;
      }

      if (panel.display === "status") {
        if (hasText) {
          statusLines.push({
            kind: panel.kind,
            text: panel.text!.trim()
          });
        }
        continue;
      }

      if (panel.display === "step") {
        const stepGroup = this.resolveStepGroup(panel);
        appendStepSection(stepGroup.group, stepGroup.label, {
          kind: panel.kind,
          label: panel.label.trim() || "过程",
          text: hasText ? panel.text : undefined,
          sources: hasSources ? panel.sources : undefined
        });
        continue;
      }

      if (this.isWebSearchPanel(panel)) {
        appendStepSection("web-search", "联网搜索", {
          kind: panel.kind,
          label: panel.label.trim() || "过程",
          text: hasText ? panel.text : undefined,
          sources: hasSources ? panel.sources : undefined
        });
        continue;
      }

      if (this.isDeepThinkingPanel(panel)) {
        appendStepSection("deep-thinking", "深度思考", {
          kind: panel.kind,
          label: panel.label.trim() || "过程",
          text: hasText ? panel.text : undefined,
          sources: hasSources ? panel.sources : undefined
        });
        continue;
      }

      regularPanels.push({
        kind: panel.kind,
        label: panel.label,
        text: hasText ? panel.text : undefined,
        sources: hasSources ? panel.sources : undefined
      });
    }

    return {
      statusLines,
      panels: [
        ...Array.from(groupedPanels.values()).sort((left, right) => {
          const leftOrder = META_PANEL_GROUP_ORDER.get(left.kind) ?? Number.MAX_SAFE_INTEGER;
          const rightOrder = META_PANEL_GROUP_ORDER.get(right.kind) ?? Number.MAX_SAFE_INTEGER;
          if (leftOrder !== rightOrder) {
            return leftOrder - rightOrder;
          }
          return 0;
        }),
        ...regularPanels
      ]
    };
  }

  /**
   * 把块按给定顺序排在 `anchorEl` 之前，位置已经正确的节点完全不动。
   *
   * `insertBefore` 对已挂载节点是"先摘下、再插回"，浏览器按重新挂载处理：
   * 展开的 `<details>` 内部 `scrollTop` 会清零。而 `syncMetaBlocks` 每批流式
   * 内容都会跑一次，无条件重排等于把用户正在读的面板每帧拽回顶部。
   *
   * 这里的做法是逐块对齐：从 `anchorEl` 往前倒着走，只在当前节点不是期望
   * 节点时才把它搬过去；顺序本来就对时一次 DOM 写入都不会发生。
   */
  private placeOrderedBefore(
    orderedEls: readonly HTMLElement[],
    anchorEl: Element,
    itemEl: Element
  ): void {
    let cursor: Element | null = anchorEl;
    for (let index = orderedEls.length - 1; index >= 0; index -= 1) {
      const wantEl = orderedEls[index];
      if (wantEl.parentElement !== itemEl) {
        itemEl.insertBefore(wantEl, cursor);
        cursor = wantEl;
        continue;
      }
      if (wantEl.nextElementSibling !== cursor) {
        itemEl.insertBefore(wantEl, cursor);
      }
      cursor = wantEl;
    }
  }

  private isDeepThinkingPanel(panel: MessageMetaPanel): boolean {
    const trimmedLabel = panel.label.trim();
    return this.isReasoningPanel(panel.kind)
      || trimmedLabel === "深度思考"
      || trimmedLabel === "深度思考中"
      || trimmedLabel === "已深度思考"
      || (this.isReasoningPanel(panel.kind) && !trimmedLabel);
  }

  private resolveStepGroup(panel: MessageMetaPanel): StepGroupInfo {
    const normalizedGroup = panel.group?.trim() || "";
    const normalizedGroupLabel = panel.groupLabel?.trim() || "";
    if (this.isWebSearchPanel(panel)) {
      return {
        group: "web-search",
        label: "联网搜索"
      };
    }

    if (
      normalizedGroup === "deep-thinking"
      || normalizedGroupLabel === "深度思考"
      || this.isDeepThinkingPanel(panel)
    ) {
      return {
        group: "deep-thinking",
        label: "深度思考"
      };
    }

    return {
      group: normalizedGroup || "deep-thinking",
      label: normalizedGroupLabel || "深度思考"
    };
  }

  /** 取某个面板自己的淡入账本；主回答与不同面板之间不能共用偏移。 */
  private getMetaPanelTextFade(panelKey: string): StreamingTextFade {
    let fade = this.metaPanelTextFades.get(panelKey);
    if (!fade) {
      fade = new StreamingTextFade();
      this.metaPanelTextFades.set(panelKey, fade);
    }
    return fade;
  }

  /**
   * 推进某个过程面板正文的出字进度，并给出这次该画哪些文本。
   *
   * 与主回答共用同一套速率模型（`resolveStreamingRevealProgress`），两个地方
   * 的速度手感才一致。记账粒度按 section：各段裁到自己的进度，整体进度按
   * "各段已显示字数之和"算。
   */
  private advanceMetaPanelReveal(
    panelKey: string,
    panel: RenderedMetaPanelBlock,
    input: { signatureChanged: boolean; streaming: boolean; now: number; opened: boolean }
  ): { changed: boolean; streaming: boolean; pending: boolean; textBySection: Map<string, string> | null } {
    const sections = panel.sections?.length
      ? panel.sections
      : [{ kind: "", label: "", text: panel.text }];
    const totalArrived = sections.reduce((sum, section) => sum + (section.text?.trim().length ?? 0), 0);

    let state = this.metaPanelRevealState.get(panelKey);
    const firstObservation = !state;
    if (!state) {
      state = {
        revealed: 0,
        rate: 0,
        arriving: 0,
        previousTarget: 0,
        updatedAt: 0,
        renderedLength: -1
      };
      this.metaPanelRevealState.set(panelKey, state);
    }

    // 面板刚展开（或首次观察到展开态）：toggle 回调已经用全文画过 body，
    // 出字账本必须对齐到当前已到达长度。否则紧接着的流式同步会按 0 字进度
    // 重画，把展开体清空——收起时预览正常、展开反而看不到内容。收起期间
    // 内容继续到达，再次展开也走这里，不能退回上次的旧进度。
    if (input.opened || firstObservation) {
      state.revealed = totalArrived;
      state.rate = 0;
      state.arriving = 0;
      state.previousTarget = totalArrived;
      state.updatedAt = input.now;
      state.renderedLength = totalArrived;
      // 刚展开时 toggle 回调已经用全文画过 body，这里不再重画；只有"没有
      // 展开事件、但账本第一次观察到展开态"（例如整页重绘清掉账本而面板仍
      // 开着）才需要补一次全文，避免 body 是空的却没有任何人负责画。
      return {
        changed: !input.opened && firstObservation,
        streaming: input.streaming,
        pending: false,
        textBySection: null
      };
    }

    // 非流式（回答已结束）：不做节奏，直接显示全部，与主回答的收尾一致。
    if (!input.streaming) {
      if (state.revealed >= totalArrived && state.renderedLength === totalArrived) {
        return { changed: false, streaming: false, pending: false, textBySection: null };
      }
      state.revealed = totalArrived;
      state.renderedLength = totalArrived;
      state.previousTarget = totalArrived;
      return { changed: true, streaming: false, pending: false, textBySection: null };
    }

    const elapsed = state.updatedAt > 0 ? input.now - state.updatedAt : 0;
    state.updatedAt = input.now;

    const reveal = resolveStreamingRevealProgress({
      revealedChars: state.revealed,
      ratePerSecond: state.rate,
      previousTargetChars: state.previousTarget,
      targetChars: totalArrived,
      arrivingRatePerSecond: state.arriving,
      elapsedMs: elapsed
    });
    state.revealed = reveal.revealedChars;
    state.rate = reveal.ratePerSecond;
    state.arriving = reveal.arrivingRatePerSecond;
    state.previousTarget = totalArrived;

    const shownTotal = Math.floor(state.revealed);
    // 进度没有跨过整数边界，这一帧不碰 DOM。结构没变时只更新文本节点，
    // 所以这里不再按 140ms 压批；单字变化就可以上屏，与主回答同粒度。
    if (shownTotal === state.renderedLength) {
      return { changed: false, streaming: true, pending: shownTotal < totalArrived, textBySection: null };
    }

    state.renderedLength = shownTotal;

    // 按进度把各段裁到"总共显示 shownTotal 字"为止。
    const textBySection = new Map<string, string>();
    let budget = shownTotal;
    for (const section of sections) {
      const full = section.text?.trim() ?? "";
      const take = Math.max(0, Math.min(full.length, budget));
      budget -= take;
      textBySection.set(
        section.kind,
        take >= full.length ? full : trimStreamingRevealToWord(full.slice(0, take))
      );
    }
    return { changed: true, streaming: true, pending: shownTotal < totalArrived, textBySection };
  }

  /**
   * 结构没变时只更新正文文本节点，不重建 section / label / sources。
   *
   * 面板正文原来每次出字都 `empty()` 后整块重建，只能靠 140ms 节流压成本，
   * 观感是每批 7–8 个字一起出现。结构签名没变时只改文本，成本降到一次
   * `textContent` 写入，才能按帧放出单字，与主回答的渐显粒度一致。
   */
  private updateMetaPanelBodyText(
    bodyEl: HTMLElement,
    panel: RenderedMetaPanelBlock,
    textBySection?: Map<string, string> | null
  ): void {
    if (panel.sections?.length) {
      const stepEls = Array.from(bodyEl.children).filter(
        (child): child is HTMLElement => child.classList.contains("sidet-message-meta-panel-step")
      );
      if (stepEls.length !== panel.sections.length) {
        // DOM 结构和数据对不上（例如上一次渲染失败）：退回整块重建，避免把
        // 文本写进错误的 section。
        this.renderMetaPanelBody(bodyEl, panel, textBySection);
        return;
      }
      panel.sections.forEach((section, index) => {
        const sectionText = textBySection?.has(section.kind)
          ? textBySection.get(section.kind) ?? ""
          : section.text?.trim() ?? "";
        this.updateMetaPanelTextElement(stepEls[index], sectionText);
      });
      return;
    }

    const panelText = textBySection?.has("")
      ? textBySection.get("") ?? ""
      : panel.text?.trim() ?? "";
    this.updateMetaPanelTextElement(bodyEl, panelText);
  }

  private updateMetaPanelTextElement(parentEl: HTMLElement, text: string): void {
    const children = Array.from(parentEl.children);
    const existingTextEl = children.find((child) =>
      child.classList.contains("sidet-message-meta-panel-text")
    );
    if (!text) {
      existingTextEl?.remove();
      return;
    }
    if (existingTextEl) {
      if (existingTextEl.textContent !== text) {
        existingTextEl.textContent = text;
      }
      return;
    }

    const textEl = parentEl.createDiv({ cls: "sidet-message-meta-panel-text" });
    textEl.textContent = text;
    const sourcesEl = children.find((child) =>
      child.classList.contains("sidet-message-meta-panel-sources")
    );
    if (sourcesEl) {
      parentEl.insertBefore(textEl, sourcesEl);
    } else {
      parentEl.appendChild(textEl);
    }
  }

  private renderMetaPanelBody(
    bodyEl: HTMLElement,
    panel: RenderedMetaPanelBlock,
    textBySection?: Map<string, string> | null
  ): void {
    bodyEl.empty();
    if (panel.sections?.length) {
      for (const section of panel.sections) {
        const sectionEl = bodyEl.createDiv({ cls: "sidet-message-meta-panel-step" });
        const sectionLabel = section.label?.trim() ?? "";
        if (this.shouldRenderMetaStepLabel(panel, sectionLabel)) {
          sectionEl.createDiv({
            cls: "sidet-message-meta-panel-step-label",
            text: sectionLabel
          });
        }
        // 有裁剪表就用它（出字进度），否则用全文（终态）。
        const sectionText = textBySection?.has(section.kind)
          ? textBySection.get(section.kind) ?? ""
          : section.text?.trim() ?? "";
        if (sectionText) {
          const textEl = sectionEl.createDiv({ cls: "sidet-message-meta-panel-text" });
          textEl.textContent = sectionText;
        }
        if (section.sources?.length) {
          if (sectionText) {
            sectionEl.addClass("has-text-before-sources");
          }
          this.renderMetaPanelSources(sectionEl, section.sources);
        }
      }
      return;
    }

    const panelText = textBySection?.has("")
      ? textBySection.get("") ?? ""
      : panel.text?.trim() ?? "";
    if (panelText) {
      const textEl = bodyEl.createDiv({ cls: "sidet-message-meta-panel-text" });
      textEl.textContent = panelText;
    }

    if (!panel.sources?.length) {
      return;
    }

    this.renderMetaPanelSources(bodyEl, panel.sources);
  }

  private shouldRenderMetaStepLabel(panel: RenderedMetaPanelBlock, label: string): boolean {
    if (!label) {
      return false;
    }

    if (panel.kind === "group:deep-thinking") {
      if (HIDDEN_DEEP_THINKING_STEP_LABELS.has(label)) {
        return false;
      }
      if (/^网页搜索\s+\d+$/.test(label)) {
        return false;
      }
      return true;
    }

    if (panel.kind === "group:web-search") {
      if (HIDDEN_WEB_SEARCH_STEP_LABELS.has(label)) {
        return false;
      }
      if (/^网页搜索\s+\d+$/.test(label)) {
        return false;
      }
      return true;
    }

    return true;
  }

  private renderMetaPanelSources(parentEl: HTMLElement, sources: NonNullable<MessageMetaPanel["sources"]>): void {
    const listEl = parentEl.createDiv({ cls: "sidet-message-meta-panel-sources" });
    for (const source of sources) {
      const itemEl = listEl.createDiv({ cls: "sidet-message-meta-panel-source" });
      const titleEl = itemEl.createDiv({ cls: "sidet-message-meta-panel-source-title" });
      if (source.url) {
        titleEl.createEl("a", {
          text: source.title,
          href: source.url
        });
      } else {
        titleEl.setText(source.title);
      }

      if (source.host || source.note) {
        const metaEl = itemEl.createDiv({ cls: "sidet-message-meta-panel-source-meta" });
        const parts = [source.host, source.note].filter(Boolean);
        metaEl.setText(parts.join(" · "));
      }
    }
  }
}
