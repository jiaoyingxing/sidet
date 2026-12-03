export type MessageRole = "user" | "assistant" | "system";
export type MessageStatus = "streaming" | "done" | "error";
export interface ImageMessageAttachment {
  id: string;
  type: "image";
  name: string;
  mimeType: string;
  size: number;
  dataUrl: string;
}

export interface MarkdownMessageAttachment {
  id: string;
  type: "markdown";
  name: string;
  path: string;
  content: string;
  truncated: boolean;
  size: number;
}

export interface WebpageMessageAttachment {
  id: string;
  type: "webpage";
  name: string;
  url: string;
  content: string;
  /** 抽取后的原始 Markdown；content 是带元数据包装的上下文块。 */
  rawContent?: string;
  truncated: boolean;
  size: number;
}

export type MessageAttachment = ImageMessageAttachment | MarkdownMessageAttachment | WebpageMessageAttachment;

export interface MessageMetaPanelSource {
  title: string;
  url?: string;
  host?: string;
  note?: string;
}

export type MessageSourceReadDepth = "full" | "summary";

export type MessageSourceKind = "web" | "note";

/**
 * 回答的结构化来源；网页来源正文里的 [n] 与数组序号一一对应。
 * 笔记来源（kind = "note"）没有 [n] 角标，追加在网页来源之后，
 * 按库内 path 展示与打开；旧消息没有 kind 时按网页来源渲染。
 */
export interface MessageSource {
  title: string;
  kind?: MessageSourceKind;
  url?: string;
  host?: string;
  /** 笔记来源的库内完整路径（含 .md 后缀）。 */
  path?: string;
  note?: string;
  readDepth?: MessageSourceReadDepth;
}

export type MessageMetaPanelDisplay = "panel" | "status" | "step";

export interface MessageMetaPanel {
  kind: string;
  label: string;
  text?: string;
  sources?: MessageMetaPanelSource[];
  display?: MessageMetaPanelDisplay;
  group?: string;
  groupLabel?: string;
  /** 面板创建时的推理文本长度；新消息用来把推理按事件切段。旧消息没有。 */
  reasoningBefore?: number;
  /** 面板创建时的正文长度；新消息用来把正文段插回动作之间。旧消息没有。 */
  textBefore?: number;
}

/**
 * 一条历史回答版本。MessageRecord 的主字段始终表示当前激活版本，
 * answerVariants 只保存其余版本，按生成时间顺序排列。
 */
export interface MessageAnswerVariant {
  id: string;
  text: string;
  reasoningText?: string;
  reasoningLabel?: string;
  metaPanels?: MessageMetaPanel[];
  sources?: MessageSource[];
  status: "done" | "error";
  errorText?: string;
  createdAt: number;
}

export interface MessageAgentActionState {
  /** 提案签名；跨重启匹配同一条写入动作，避免重复执行。 */
  signature: string;
  /** 实际写入路径；用户可能在调整弹窗里改过目标。 */
  targetPath: string;
  executedAt: number;
}

export interface MessageRecord {
  id: string;
  role: MessageRole;
  text: string;
  reasoningText?: string;
  reasoningLabel?: string;
  /** 1 = 生成时记录了动作边界，按「推理 / 动作 / 正文」事件流渲染；旧消息没有。 */
  processStreamVersion?: number;
  createdAt: number;
  status: MessageStatus;
  /** 失败原因；有部分正文时正文保留，原因单独展示。 */
  errorText?: string;
  attachments?: MessageAttachment[];
  metaPanels?: MessageMetaPanel[];
  sources?: MessageSource[];
  /** 已成功写入的提案记录；失败或待确认不落库。 */
  agentAction?: MessageAgentActionState;
  /** 其余回答版本；当前版本仍在主字段，不重复存放。 */
  answerVariants?: MessageAnswerVariant[];
  /** 当前版本在全部版本中的 0 基下标。 */
  activeAnswerVariantIndex?: number;
}

export interface ConversationContextSummary {
  text: string;
  /** 摘要覆盖到的最后一条消息；之后的消息仍原样发给模型。 */
  summarizedThroughMessageId: string;
  updatedAt: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  isPinned: boolean;
  isArchived: boolean;
  archivedAt: number | null;
  folderId?: string | null;
  draft?: string;
  modelConfigId: string | null;
  messages: MessageRecord[];
  /** 较早对话的后台压缩摘要；不展示给用户，只进入 provider 上下文。 */
  contextSummary?: ConversationContextSummary;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  isPinned: boolean;
  isArchived: boolean;
  archivedAt: number | null;
  folderId: string | null;
  messageCount: number;
  /** 该对话是否正在生成；仅侧栏列表用来显示「正在生成」指示，不落盘。 */
  isStreaming?: boolean;
}

export interface ConversationFolderRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationFolderSummary {
  id: string;
  name: string;
  updatedAt: number;
  conversationCount: number;
}

export interface HomePinnedCommandSetting {
  commandId: string;
  labelOverride: string;
  iconOverride: string;
}

export interface UrlLauncherSetting {
  slot: number;
  commandId: string;
}

export type ModelProviderId = "siliconflow" | "mimo" | "openai" | "deepseek" | "openrouter" | "custom";
export type WebSearchMode = "auto" | "on" | "off";
export type ReasoningMode = "auto" | "off" | "low" | "medium" | "high";
export type ReasoningCompatibilityMode = "none" | "mimo";

export interface ModelProviderPreset {
  id: ModelProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  supportsReasoning?: boolean;
}

export interface ModelPreset {
  id: string;
  label: string;
  providerId: ModelProviderId;
  model: string;
  baseUrl: string;
  /** 预设模型的上下文窗口（tokens）；用于请求历史装填预算。 */
  contextWindowTokens: number;
}

export interface ModelConfigRecord {
  id: string;
  name: string;
  providerId: ModelProviderId;
  providerLabel?: string;
  presetId?: string | null;
  model: string;
  baseUrl: string;
  reasoningEnabled: boolean;
  reasoningCompatibilityMode: ReasoningCompatibilityMode;
  supportsImageInput?: boolean;
}

export interface ResolvedModelConfig extends ModelConfigRecord {
  providerLabel: string;
}

export interface DialogPluginSettings {
  modelConfigs: ModelConfigRecord[];
  defaultModelConfigId: string | null;
  webSearchMode: WebSearchMode;
  /** 新建标签页 / 新建对话后是否自动把光标放进输入框；默认关（手机端因此默认不弹键盘）。 */
  focusComposerOnNewTab: boolean;
  exportFolder: string;
  homePinnedCommands: HomePinnedCommandSetting[];
  urlLaunchers: UrlLauncherSetting[];
}

export interface DialogRuntimeState {
  readonly __placeholder?: never;
}

export interface ChatLeafState extends Record<string, unknown> {
  conversationId: string | null;
  draft: string;
  modelConfigId: string | null;
  webSearchEnabled: boolean;
}

export interface ChatLeafExternalImportRequest {
  kind: "text" | "url" | "clipboard";
  text?: string;
  url?: string;
  append?: boolean;
  focusComposer?: boolean;
  source?: "uri";
}

/** 一次性消息定位请求；只在当前 leaf 内传递，不写入持久化状态。 */
export interface ChatLeafMessageRevealRequest {
  conversationId: string;
  messageId: string;
}

export interface ChatLeafViewState {
  composerDraft: string;
  focusComposerNonce: number;
  draftOrigin: string | null;
  suppressEchoToOrigin: boolean;
  externalImportRequest: ChatLeafExternalImportRequest | null;
  externalImportRequestNonce: number;
  messageRevealRequest: ChatLeafMessageRevealRequest | null;
  messageRevealRequestNonce: number;
  modelConfigId: string | null;
  webSearchEnabled: boolean;
}

export interface DialogPluginData {
  settings: DialogPluginSettings;
  runtimeState: DialogRuntimeState;
}

export interface ProviderStreamInput {
  apiKey: string;
  baseUrl: string;
  modelProviderId: ModelProviderId;
  model: string;
  webSearchMode: WebSearchMode;
  reasoningMode: ReasoningMode;
  reasoningCompatibilityMode?: ReasoningCompatibilityMode;
  messages: MessageRecord[];
  signal: AbortSignal;
}

export type ProviderStreamEvent =
  | {
      type: "content";
      text: string;
    }
  | {
      type: "reasoning";
      text: string;
    };

export interface ProviderAdapter {
  streamReply(input: ProviderStreamInput): AsyncIterable<ProviderStreamEvent>;
}

export type StoreListener = () => void;
export type ValueListener<T> = (value: T) => void;
