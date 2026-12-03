import type {
  DialogPluginSettings,
  DialogRuntimeState,
  HomePinnedCommandSetting,
  ModelConfigRecord,
  ModelPreset,
  ModelProviderId,
  ModelProviderPreset,
  WebSearchMode
} from "./types";

export const PLUGIN_ID = "sidet";
export const PLUGIN_NAME = "Sidet";
export const PLUGIN_AUTHOR = "Jiao Yingxing";

export const BROWSER_VIEW_TYPE = "sidet-browser-view";
export const CHAT_VIEW_TYPE = "sidet-chat-view";
export const CHAT_VIEW_ICON = "message-circle";

export const SILICONFLOW_SECRET_ID = "sidet-siliconflow-api-key";
export const PLUGIN_DATA_DIR = `.obsidian/plugins/${PLUGIN_ID}`;
export const THREADS_DIR = `${PLUGIN_DATA_DIR}/threads`;
export const FOLDERS_FILE = `${PLUGIN_DATA_DIR}/folders.json`;
export const DEFAULT_HOME_ACTION_COMMAND_ID = "file-explorer:new-file";
/**
 * 主页图标上限（2026-11-30 用户拍板 8→12）：主页承担宿主空白页作用后，
 * 新建笔记、快速切换等都要能直接放进首屏。桌面一行 5 格、手机一行 4 格
 * （2026-12-01 桌面由 6 格改 5 格：6 列在电脑上排得过挤，看着臃肿）。
 */
export const HOME_PINNED_COMMAND_LIMIT = 12;
/** URL 启动入口沿用旧上限 8：与主页图标互不影响，不随主页上限一起放宽。 */
export const URL_LAUNCHER_LIMIT = 8;

/**
 * 同时生成的对话数上限。
 *
 * 手机只留两路：多一路就多一份 Markdown 解析、写盘和模型额度，移动端出字
 * 观感与功耗都按单路调过，双路已经是能给到的上限。桌面用宿主原生标签 / 分屏
 * 承接，用户自己决定开几个，给到 4 路既够用又不至于把额度打散。
 */
export const MAX_CONCURRENT_STREAMS_ON_MOBILE = 2;
export const MAX_CONCURRENT_STREAMS_ON_DESKTOP = 4;

export const DEFAULT_MODEL_PROVIDER_ID: ModelProviderId = "siliconflow";
export const DEFAULT_MODEL_PRESET_ID = "siliconflow-deepseek-v3";
export const CUSTOM_MODEL_PRESET_ID = "custom";
export const DEFAULT_MODEL_CONFIG_ID = "model-default";
/**
 * 全局自动联网开关（设置页「模型服务」）：`auto` = 普通对话的工具表里带联网工具，
 * 由模型自己判断；`off` = 不带。手动「联网搜索」是另一条显式模式，不受此值影响。
 */
export const DEFAULT_WEB_SEARCH_MODE: WebSearchMode = "auto";

/**
 * 服务商预设：新增模型时只带出服务商名称与接口地址，模型 ID 一律留空。
 * `defaultModel` 现在用于输入框示例与旧数据缺模型时的兜底，不再作为预填值。
 */
export const MODEL_PROVIDER_PRESETS: ModelProviderPreset[] = [
  {
    id: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V4.1-Flash"
  },
  {
    id: "mimo",
    label: "小米 MiMo",
    baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
    defaultModel: "mimo-v2.6-pro",
    supportsReasoning: true
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6-luna"
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash"
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openrouter/auto"
  },
  {
    id: "custom",
    label: "自定义 OpenAI 兼容",
    // 仅作旧数据缺地址时的兜底；新增表单不会预填自定义服务商。
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-v4.1-flash"
  }
];

export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: "siliconflow-deepseek-v3",
    label: "DeepSeek-V3（硅基流动）",
    providerId: "siliconflow",
    model: "deepseek-ai/DeepSeek-V3",
    baseUrl: "https://api.siliconflow.cn/v1",
    contextWindowTokens: 64000
  },
  {
    id: "siliconflow-deepseek-r1",
    label: "DeepSeek-R1（硅基流动）",
    providerId: "siliconflow",
    model: "deepseek-ai/DeepSeek-R1",
    baseUrl: "https://api.siliconflow.cn/v1",
    contextWindowTokens: 64000
  },
  {
    id: "mimo-v25-pro",
    label: "MiMo-V2.5-Pro（小米 MiMo）",
    providerId: "mimo",
    model: "mimo-v2.5-pro",
    baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
    contextWindowTokens: 64000
  },
  {
    id: "mimo-v25",
    label: "MiMo-V2.5（小米 MiMo）",
    providerId: "mimo",
    model: "mimo-v2.5",
    baseUrl: "https://token-plan-cn.xiaomimimo.com/v1",
    contextWindowTokens: 64000
  },
  {
    id: "openai-gpt-4o",
    label: "GPT-4o（OpenAI）",
    providerId: "openai",
    model: "gpt-4o",
    baseUrl: "https://api.openai.com/v1",
    contextWindowTokens: 128000
  },
  {
    id: "deepseek-chat",
    label: "DeepSeek Chat（DeepSeek）",
    providerId: "deepseek",
    model: "deepseek-chat",
    baseUrl: "https://api.deepseek.com/v1",
    contextWindowTokens: 64000
  },
  {
    id: "openrouter-auto",
    label: "Auto（OpenRouter）",
    providerId: "openrouter",
    model: "openrouter/auto",
    baseUrl: "https://openrouter.ai/api/v1",
    contextWindowTokens: 32000
  }
];

export const DEFAULT_MODEL = "deepseek-ai/DeepSeek-V3";
export const DEFAULT_BASE_URL = "https://api.siliconflow.cn/v1";
export const DEFAULT_MODEL_CONFIG: ModelConfigRecord = {
  id: DEFAULT_MODEL_CONFIG_ID,
  name: DEFAULT_MODEL,
  providerId: DEFAULT_MODEL_PROVIDER_ID,
  providerLabel: "硅基流动",
  presetId: DEFAULT_MODEL_PRESET_ID,
  model: DEFAULT_MODEL,
  baseUrl: DEFAULT_BASE_URL,
  reasoningEnabled: false,
  reasoningCompatibilityMode: "none"
};
export const DEFAULT_EXPORT_FOLDER = "Sidet/chat";
export const DEFAULT_AGENT_DRAFT_FOLDER = "Sidet/Drafts";
export const DEFAULT_WEB_CLIPPING_FOLDER = "Sidet/Web Clippings";
export const UNTITLED_CONVERSATION_TITLE = "新对话";
export const STORAGE_DEBOUNCE_MS = 320;
export const MAX_NOTE_CONTEXT_CHARS = 12000;
export const MAX_SELECTION_CONTEXT_CHARS = 6000;
export const MAX_MARKDOWN_ATTACHMENT_CONTEXT_CHARS = 6000;
export const MAX_AGENT_CONTEXT_CHARS = 10000;
export const MAX_AGENT_ROUTER_CONTEXT_CHARS = 6000;
export const MAX_AGENT_BUILT_IN_SKILLS = 3;

// 首版护栏：只读工具的第一版上界，按真实命中率与上下文占用调整，不是永久参数。
export const MAX_AGENT_TOOL_RESULT_CHARS = 4000;
export const MAX_AGENT_TOOL_SEARCH_FILES = 400;
export const MAX_AGENT_TOOL_SEARCH_RESULTS = 5;
export const MAX_AGENT_TOOL_LINK_RESULTS = 20;
export const MAX_AGENT_TOOL_ROUNDS = 4;

// 请求历史装填预算：按模型预设的上下文窗口折算字符，预留回答与图片成本。
// 0.9 是中文偏保守的 chars/token 估算，不是精确 tokenizer；工具循环追加结果
// 仍由 MAX_AGENT_TOOL_* 单独约束。
export const DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS = 32000;
export const PROVIDER_CONTEXT_CHARS_PER_TOKEN = 0.9;
export const PROVIDER_RESPONSE_RESERVE_TOKENS = 6000;
export const PROVIDER_IMAGE_CONTEXT_COST_CHARS = 4000;

/**
 * 主页默认图标：固定五项，与宿主 1.15.1 原生空白页的动作一一对应。
 *
 * 宿主 `empty` 视图的 `updateActions()` 是写死的五项（新建笔记、新建数据库、
 * 新建白板、打开文件、打开网页浏览器），没有开放动作注册接口。这里不做核心插件
 * 启用状态判断，五项一律默认出现：用户不需要的可在设置里自行删除；对应插件没开
 * 时该项显示为不可用（现役 `available` 语义），不隐藏。
 *
 * 名称与图标按官方空白页显示：宿主空白页给切换器的文案是「打开文件」，图标依次为
 * `square-pen` / `layout-list` / `layout-dashboard` / `search` / `globe-2`。
 *
 * 「关闭当前标签页」不在宿主清单里，不设默认；「新建标签页」放上去只会回到同一个
 * 主页（`workspace:new-tab` 已从可固定命令里隐藏）。
 */
export const DEFAULT_HOME_PINNED_COMMANDS: HomePinnedCommandSetting[] = [
  {
    commandId: DEFAULT_HOME_ACTION_COMMAND_ID,
    labelOverride: "",
    iconOverride: "square-pen"
  },
  {
    commandId: "bases:new-file",
    labelOverride: "",
    iconOverride: "layout-list"
  },
  {
    commandId: "canvas:new-file",
    labelOverride: "",
    iconOverride: "layout-dashboard"
  },
  {
    commandId: "switcher:open",
    // 命令自身名为「快速切换: 打开快速切换」，官方空白页上显示的是「打开文件」。
    labelOverride: "打开文件",
    iconOverride: "search"
  },
  {
    commandId: "webviewer:open",
    labelOverride: "",
    // 宿主该命令未注册 icon，空白页用的是 globe-2。
    iconOverride: "globe-2"
  }
];
export const SIDET_OPEN_CHAT_ACTION = "open-chat";
export const SIDET_URL_LAUNCH_ACTION = "sidet-launch";

export const DEFAULT_SETTINGS: DialogPluginSettings = {
  modelConfigs: [
    {
      ...DEFAULT_MODEL_CONFIG
    }
  ],
  defaultModelConfigId: DEFAULT_MODEL_CONFIG_ID,
  webSearchMode: DEFAULT_WEB_SEARCH_MODE,
  // 默认关闭：手机端新建标签通常只是回到主页快捷入口，不需要自动聚焦 / 弹键盘。
  focusComposerOnNewTab: false,
  exportFolder: DEFAULT_EXPORT_FOLDER,
  homePinnedCommands: DEFAULT_HOME_PINNED_COMMANDS,
  urlLaunchers: []
};

export const DEFAULT_RUNTIME_STATE: DialogRuntimeState = {};
