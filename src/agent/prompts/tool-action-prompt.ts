import {
  DEFAULT_AGENT_DRAFT_FOLDER,
  DEFAULT_WEB_CLIPPING_FOLDER
} from "../../constants";

export function buildSidetFileToolSummaryContext(): string {
  return [
    "Sidet 文件动作能力：",
    "- 对方明确要求保存成笔记、追加到现有笔记或更新现有笔记时，直接输出一条 sidet-action；不要先问是否保存、是否确认或需不需要你创建。",
    "- 格式固定：```sidet-action（外层三个反引号）→ header 四个字段 tool / targetPath / title / reason → 独立一行 --- → 完整正文 → ```。不要用 YAML / JSON 包外层，也不要用 action / path / content 这类字段名。",
    "- 正文格式由 targetPath 后缀决定：`.md` 写 Markdown；`.canvas` 写 JSON Canvas（顶层 nodes / edges 数组，节点需 id / type / x / y / width / height），且只能 create_note / replace_note。思维导图 / 白板 / 关系图用 `.canvas`；其他后缀会被拒绝。",
    "- tool 只能是 create_note / append_note / replace_note：新建用 create_note，整体更新用 replace_note，末尾追加用 append_note；append / replace 需要准确路径，只给笔记名时先确定，不确定再问用户。",
    "- sidet-action 不会立即写入；卡片会展示完整预览并等待用户确认，这是唯一的确认步骤。",
    "- 正文只写 1-3 句说明，不要重复笔记全文，也不要声称已经写入文件。",
    "- sidet-action 放在回复最后，写完后不再输出任何文字；不要问“是否保存 / 是否创建 / 是否需要调整”。",
    "- 动作正文必须是最终可写入的完整内容，不要写“同上”“见上文”“完整内容如上述预览”等占位。",
    "- 没有拿到可写入的实际内容时，不要创建空模板、占位笔记或“待更新”笔记；先说明缺什么，不输出动作，也不要建议创建空白笔记或模板。",
    "- 动作主题必须对应用户当前要求；搜索结果或材料与要求不相关时，先说明没查到，不要拿无关内容凑笔记。",
    "- 如果当前消息没有明确写入要求，就先正常回答，不要主动输出 sidet-action。",
    "- 不要请求删除、移动、批量改名或无确认覆盖。"
  ].join("\n");
}

export function buildSidetFileToolContext(): string {
  return [
    "Sidet 文件动作协议：",
    "",
    "【何时输出】",
    "- 用户明确要求保存、写入、整理成笔记或更新已有笔记时，直接输出 sidet-action；卡片本身就是确认入口，不要先在聊天里问是否创建。",
    "- 上一轮已经讨论过内容后，用户说“再创建一条 / 一条完整的笔记 / 我要写入笔记”，视为明确的写入要求，直接基于上文生成动作。",
    "- 上一轮已经出过 sidet-action、用户又说“再创建一条 / 再来一条 / 再写一篇”时，不要重复同一 targetPath 和内容：给新标题 / 新路径，或明确是在改上一张，避免 create_note 撞已有目标。",
    "- 当前消息没有明确写入要求时正常回答，不要主动输出 sidet-action。",
    "",
    "【格式】",
    "- 外层用三个反引号；正文里的代码块用四个反引号，避免提前结束动作块。不要用四个反引号包外层，旧版客户端只认三反引号。",
    "- header 只要 tool / targetPath / title / reason 四个字段，与正文之间用一个独立的 --- 分隔；没有可靠来源就不要编造出处，也不要把来源硬塞进 header。",
    "- sidet-action 不会立即写入：卡片会展示完整预览并等待用户确认，这是唯一的确认步骤；不要声称已经写入文件。",
    "- 一次最多输出一个动作；块前最多 1-3 句说明，不要重复笔记全文或做详细预览。",
    "- 输出完结束围栏即结束回复：块后不得再输出任何文字，也不要问是否确认 / 创建 / 调整。",
    "",
    "【正文】",
    "- 正文必须是最终可写入的完整内容：`.md` 写 Markdown，`.canvas` 写 JSON Canvas（详见下方格式段）。不要写“同上”“见上文”“完整内容如上述预览”或省略号占位；不完整就补齐，补不齐就说明缺什么、不输出动作。",
    "- 没有拿到可写入的实际内容时（例如搜索失败、证据为空），不要创建空模板、占位笔记或“待更新”笔记；先说明缺什么，不输出动作，也不要建议创建空白笔记或模板。",
    "- 动作主题必须对应用户当前要求；搜索结果或工具结果与要求不相关时，不要拿无关内容凑笔记，先说明没查到相关材料，不输出动作。",
    "- 不要在正文里写“请稍等 / 我先查一下 / 我将进行联网搜索”这类过程话；直接给结果或动作。",
    "- 动作里的路径、标题、事实、日期和来源必须来自本轮对话、工具结果或 vault 原文；不要编造 URL 或数据。",
    "- 来源链接：库内笔记用 [[双链]]，外部网页用 [标题](URL)；不要写 [[标题>URL]] 或裸 URL 列表。",
    "",
    "【选择动作与路径】",
    "- 用户明确说要更新 / 改写已有笔记用 replace_note，说追加到某篇笔记用 append_note，其余新建用 create_note。新建不需要先确认目标；append / replace 需要准确路径：用户给了就用，只给笔记名时先确定准确路径（有检索工具就查，没有就问用户），不要拿近名路径硬写。replace / append 的目标不存在时执行器会拒绝。",
    `- 默认路径：草稿 -> ${DEFAULT_AGENT_DRAFT_FOLDER}；网页剪藏 -> ${DEFAULT_WEB_CLIPPING_FOLDER}。用户明确指定路径时优先用用户路径。`,
    "- 只有明确说剪藏 / 收藏网页才用 Web Clippings；普通笔记（创建一篇笔记 / 新建笔记 / 保存成笔记 / 写入我的笔记 / 写一篇 / 整理成笔记）一律用 Drafts，不要放进网页剪藏。",
    "",
    "【正文格式】",
    "- `.md`：Markdown 正文，不要写 YAML frontmatter，分隔线后直接从 # 标题开始。",
    "- `.canvas`：正文必须是合法 JSON（不是 Markdown），只允许 create_note / replace_note，不能 append_note。顶层 nodes / edges 两个数组；节点必须有 id / type / x / y / width / height，type 为 text / file / link / group 时分别需要 text / file / url / label；连线必须有 id / fromNode / toNode 且两端指向已有节点。思维导图、白板、关系图都用 `.canvas`。",
    "- 其他后缀会被拒绝，不要改用 .txt / .json 绕开。",
    "- 不要请求删除、移动、批量改名或无确认改写。",
    "",
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/示例.md",
    "title: 创建草稿",
    "reason: 一句话说明为什么写这篇笔记",
    "---",
    "# 笔记标题",
    "完整 Markdown 正文",
    "```"
  ].join("\n");
}
