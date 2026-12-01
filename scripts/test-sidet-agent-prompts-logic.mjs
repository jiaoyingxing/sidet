import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-agent-prompts-"));
  tempDirs.push(tempDir);
  const outfile = path.join(tempDir, `${path.basename(relativePath, ".ts")}.mjs`);

  await build({
    entryPoints: [path.join(rootDir, relativePath)],
    bundle: true,
    format: "esm",
    platform: "node",
    alias: {
      obsidian: path.join(rootDir, "scripts", "test-stubs", "obsidian.ts")
    },
    outfile,
    logLevel: "silent"
  });

  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

function assertToolActionPrompts(module) {
  const fullContext = module.buildSidetFileToolContext();
  assert.match(fullContext, /直接输出 sidet-action；卡片本身就是确认入口/);
  assert.match(fullContext, /块后不得再输出任何文字/);
  assert.match(fullContext, /外层用三个反引号/);
  assert.match(fullContext, /卡片会展示完整预览并等待用户确认/);
  assert.match(fullContext, /不要写“同上”“见上文”“完整内容如上述预览”/);
  assert.match(fullContext, /不要编造 URL 或数据/);
  assert.match(fullContext, /输出完结束围栏即结束回复/);
  assert.match(fullContext, /不要创建空模板、占位笔记或“待更新”笔记/);
  assert.match(fullContext, /默认路径：草稿 -> Sidet\/Drafts；网页剪藏 -> Sidet\/Web Clippings/);
  assert.match(fullContext, /\.md`：Markdown 正文，不要写 YAML frontmatter/);
  assert.match(fullContext, /卡片会展示完整预览并等待用户确认，这是唯一的确认步骤/);
  // 协议里没有 sources 字段，旧提示词却让模型“省略 sources”；这类无效指令不能回流。
  assert.ok(
    !/sources\s*[:：]/.test(fullContext),
    "action header has no sources field; prompt must not invent one"
  );
  assert.match(fullContext, /动作主题必须对应用户当前要求/);
  assert.match(fullContext, /外部网页用 \[标题\]\(URL\)/);
  assert.match(fullContext, /也不要建议创建空白笔记或模板/);
  assert.match(fullContext, /视为明确的写入要求/);
  assert.match(fullContext, /不要重复同一 targetPath 和内容/);
  // 新建不必反查；append / replace 只给笔记名时才需要先找准确路径。
  // 旧文案“你没有列目录能力，不要反查”会让模型拿标题猜路径，确认时才失败。
  assert.match(fullContext, /append \/ replace 需要准确路径/);
  assert.match(fullContext, /有检索工具就查/);
  assert.ok(
    !/没有列目录能力/.test(fullContext),
    "prompt must not claim the model cannot look up a note path"
  );

  const summaryContext = module.buildSidetFileToolSummaryContext();
  assert.match(summaryContext, /直接输出一条 sidet-action/);
  assert.match(summaryContext, /唯一的确认步骤/);
  assert.match(summaryContext, /sidet-action 放在回复最后/);
  assert.match(summaryContext, /不要创建空模板、占位笔记或“待更新”笔记/);
  assert.ok(
    !/sources\s*[:：]/.test(summaryContext),
    "compact prompt must not invent a sources field either"
  );
  // 摘要版也必须有格式骨架，否则模型会自己发明 action / path / content 字段。
  assert.ok(summaryContext.includes("```sidet-action"));
  assert.match(summaryContext, /tool \/ targetPath \/ title \/ reason/);
  assert.match(summaryContext, /create_note \/ append_note \/ replace_note/);
  assert.match(summaryContext, /append \/ replace 需要准确路径/);
  assert.match(summaryContext, /不要用 YAML \/ JSON/);
  // 摘要版是「生成思维导图 / 白板」这类请求唯一注入的提示词（full 版靠笔记类关键词触发），
  // 这里不声明格式，canvas 就只能靠模型猜后缀。
  assert.match(summaryContext, /正文格式由 targetPath 后缀决定/);
  assert.match(summaryContext, /\.canvas.*JSON Canvas/);
  assert.match(summaryContext, /思维导图 \/ 白板 \/ 关系图用 `\.canvas`/);
}

/** 两版提示词对格式的声明必须方向一致，不能一版让写 Markdown、另一版让写 JSON。 */
function assertPromptFormatParity(module) {
  const fullContext = module.buildSidetFileToolContext();
  const summaryContext = module.buildSidetFileToolSummaryContext();

  for (const [label, context] of [["full", fullContext], ["compact", summaryContext]]) {
    assert.match(context, /\.canvas/, `${label} 版必须声明 .canvas 后缀`);
    assert.match(context, /create_note \/ replace_note/, `${label} 版必须说明 canvas 只能创建 / 覆盖`);
  }
  assert.match(fullContext, /不能 append_note/);
  assert.match(fullContext, /nodes.*edges/);
}

function assertWebSearchPrompts(module) {
  const decisionContext = module.buildSidetResearchDecisionContext();
  // 真不变量是「联网阶段必须放行 sidet-action」，不是把格式正文抄进每个阶段；
  // 格式由文件动作协议唯一负责，这里只要提到 sidet-action 且没被搜索协议禁令带走。
  assert.match(decisionContext, /sidet-action/);
  assert.ok(
    !/不要输出 sidet-action|禁止.*sidet-action/.test(decisionContext),
    "web research must not ban sidet-action along with the search protocol blocks"
  );
  assert.match(decisionContext, /question 只写自然语言研究问题/);

  const queryContext = module.buildSidetResearchQueryContext("测试问题", new Date("2026-11-27T00:00:00+08:00"), 4);
  assert.match(queryContext, /先理解再搜索/);
  assert.match(queryContext, /\{"intent":/);
  assert.match(queryContext, /answerNeed/);
  assert.match(queryContext, /2-8 个词/);
  assert.match(queryContext, /不超过 32 个字/);
  assert.match(queryContext, /查询优先写中文/);
  assert.match(queryContext, /不要给用户没提到的产品/);

  const retryContext = module.buildSidetResearchQueryContext(
    "测试问题",
    new Date("2026-11-27T00:00:00+08:00"),
    4,
    [{
      question: "测试问题",
      queries: ["旧查询"],
      hosts: ["pc6.com"],
      pageCount: 0
    }]
  );
  assert.match(retryContext, /已经试过的查询：旧查询/);
  assert.match(retryContext, /pc6\.com/);
  assert.match(retryContext, /必须换角度/);

  assert.match(decisionContext, /答前自检/);

  const finalAnswerContext = module.buildSidetResearchFinalAnswerContext({
    hasEvidence: true,
    exhausted: false
  });
  assert.match(finalAnswerContext, /sidet-action/);
  assert.match(finalAnswerContext, /不要先问是否确认/);
  assert.match(finalAnswerContext, /不要输出 sidet-research/);

  const repairContext = module.buildSidetResearchFinalAnswerRepairContext();
  assert.match(repairContext, /sidet-action/);
}

function assertPromptMode(module) {
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "再帮我创建一条" }), "full");
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "一条完整的笔记" }), "full");
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "我要写入笔记" }), "full");
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "帮我查一下最近的新闻" }), "compact");
  // 真实用户说法：量词在中间，不能退回没有格式样例的摘要版。
  assert.equal(
    module.resolveSidetFileToolPromptMode({
      text: "帮我把孝心安8号的相关卖点和规则整理成一篇笔记"
    }),
    "full",
    "整理成一篇笔记 must get the full action protocol"
  );
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "整理一份笔记" }), "full");
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "写一篇读书笔记" }), "full");
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "把这篇文章做成一篇笔记" }), "full");
  assert.equal(
    module.resolveSidetFileToolPromptMode({ text: "帮我看看这篇笔记的结构" }),
    "compact",
    "reading a note must not be treated as a write request"
  );
  // 弱对象只配明确落盘动作：普通问答 / 代码续写 / 文档状态询问都不该注入完整协议。
  for (const text of [
    "又写错了",
    "继续写这个函数",
    "这个文档更新了吗",
    "写个 md 示例",
    "生成一段 markdown",
    "写一个 markdown 表格示例"
  ]) {
    assert.equal(
      module.resolveSidetFileToolPromptMode({ text }),
      "compact",
      `${text} must stay on the compact prompt`
    );
  }
  // 明确落盘动作 + 弱对象仍然是写入请求。
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "把日报存成 md" }), "full");
  assert.equal(module.resolveSidetFileToolPromptMode({ text: "新建一个 canvas 白板" }), "full");
}

function assertNestedCodeFenceAction(module) {
  const text = [
    "说明",
    "````sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/code.md",
    "title: 代码笔记",
    "reason: 验证四反引号外层",
    "---",
    "# 代码笔记",
    "```javascript",
    "const a = 1",
    "```",
    "## 之后",
    "正文",
    "````",
    "请确认"
  ].join("\n");
  const preview = module.parseSidetToolActionPreview(text, "test");
  assert.ok(preview);
  assert.ok(preview.content.includes("```javascript"));
  assert.ok(preview.content.includes("## 之后"));
  const trimmed = module.trimTextAfterSidetActionBlock(text);
  assert.ok(trimmed.endsWith("````"));
  assert.ok(!trimmed.includes("请确认"));

  const crlf = text.replace(/\n/g, "\r\n");
  const crlfPreview = module.parseSidetToolActionPreview(crlf, "test");
  assert.ok(crlfPreview);
  assert.ok(crlfPreview.content.includes("```javascript"));
  assert.ok(crlfPreview.content.includes("## 之后"));
  const crlfTrimmed = module.trimTextAfterSidetActionBlock(crlf);
  assert.ok(crlfTrimmed.endsWith("````"));
  assert.ok(!crlfTrimmed.includes("请确认"));

  const legacy = [
    "说明",
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/code-legacy.md",
    "title: 代码笔记",
    "reason: 验证旧三反引号外层",
    "---",
    "# 代码笔记",
    "```javascript",
    "const a = 1",
    "```",
    "## 之后",
    "正文",
    "```",
    "请确认"
  ].join("\n");
  const legacyPreview = module.parseSidetToolActionPreview(legacy, "test");
  assert.ok(legacyPreview);
  assert.ok(legacyPreview.content.includes("```javascript"));
  assert.ok(legacyPreview.content.includes("## 之后"));

  const legacyCrlfPreview = module.parseSidetToolActionPreview(legacy.replace(/\n/g, "\r\n"), "test");
  assert.ok(legacyCrlfPreview);
  assert.ok(legacyCrlfPreview.content.includes("```javascript"));
  assert.ok(legacyCrlfPreview.content.includes("## 之后"));

  const unclosed = [
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/code-unclosed.md",
    "title: 代码笔记",
    "reason: 验证漏写外层闭合围栏",
    "---",
    "# 代码笔记",
    "```javascript",
    "console.log(1);",
    "```"
  ].join("\n");
  const unclosedPreview = module.parseSidetToolActionPreview(unclosed, "test");
  assert.ok(unclosedPreview);
  assert.ok(unclosedPreview.content.includes("```javascript"));
  assert.equal((unclosedPreview.content.match(/```/g) ?? []).length, 2);

  // 正文里不带语言标记的三反引号代码块不能被当成外层闭合，否则笔记会被截断。
  const bareFence = [
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/bare-fence.md",
    "---",
    "# 代码笔记",
    "```",
    "const a = 1;",
    "```",
    "## 之后",
    "正文",
    "```"
  ].join("\n");
  const bareFencePreview = module.parseSidetToolActionPreview(bareFence, "test");
  assert.ok(bareFencePreview);
  assert.ok(bareFencePreview.content.includes("const a = 1;"));
  assert.ok(bareFencePreview.content.includes("## 之后"));
  assert.ok(module.trimTextAfterSidetActionBlock(bareFence).endsWith("正文\n```"));

  // 缺 header 分隔线时不能从正文里的 `---` 兜底切分。
  const missingSeparator = [
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/missing.md",
    "# 标题",
    "前言",
    "---",
    "尾部",
    "```"
  ].join("\n");
  assert.equal(module.parseSidetToolActionPreview(missingSeparator, "test"), null);

  // 路径归一化与去引号：预览和写入必须看到同一个目标。
  const normalized = module.parseSidetToolActionPreview([
    "```sidet-action",
    "tool: create_note",
    'targetPath: "./Sidet/Drafts/normalized.md"',
    "---",
    "# 笔记",
    "正文",
    "```"
  ].join("\n"), "test");
  assert.equal(normalized?.targetPath, "Sidet/Drafts/normalized.md");

}

function assertSidetActionTailTrim(module) {
  const withAction = [
    "说明",
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/a.md",
    "title: A",
    "reason: test",
    "---",
    "# A",
    "正文",
    "```",
    "请确认是否创建"
  ].join("\n");
  const trimmed = module.trimTextAfterSidetActionBlock(withAction);
  assert.ok(trimmed.endsWith("```"));
  assert.ok(!trimmed.includes("请确认"));
  assert.ok(trimmed.startsWith("说明"));

  const noAction = "普通回答\n没有动作";
  assert.equal(module.trimTextAfterSidetActionBlock(noAction), noAction);

  const malformed = ["```sidet-action", "tool: create_note", "---", "# A", "```", "尾巴"].join("\n");
  assert.equal(module.trimTextAfterSidetActionBlock(malformed), malformed);

  const realWorld = [
    "根据你的要求，我将创建一篇纯 Markdown 格式的笔记，不含 Wiki 字段或追问内容。以下是拟创建的笔记内容：",
    "```sidet-action",
    "tool: create_note",
    "targetPath: Sidet/Drafts/Sidet 提示词验证五.md",
    "title: Sidet 提示词验证五",
    "reason: 创建用户指定的基础提示词测试笔记",
    "---",
    "# Sidet 提示词验证五",
    "",
    "这是一个普通笔记示例，主要验证：",
    "1. 纯 Markdown 书写格式",
    "2. 不含 Wiki 结构字段",
    "3. 卡片式单次输出完整性",
    "",
    "测试要点：",
    "- 双链测试 [[示例笔记]]",
    "- 列表测试",
    "- 基础排版",
    "",
    "无需追问补充，本条笔记应保持独立完整。",
    "```",
    "",
    "请确认是否创建该笔记，或需要调整内容。笔记将保存在 `Sidet/Drafts/` 目录下，后期可自由移动到其他位置。"
  ].join("\n");
  const realTrimmed = module.trimTextAfterSidetActionBlock(realWorld);
  assert.ok(realTrimmed.endsWith("```"));
  assert.ok(!realTrimmed.includes("请确认"));

  const visible = module.stripSidetActionAndFollowing(realWorld);
  assert.ok(visible.startsWith("根据你的要求"));
  assert.ok(!visible.includes("sidet-action"));
  assert.ok(!visible.includes("请确认"));

  assert.equal(module.stripSidetActionAndFollowing("普通回答"), "普通回答");

  // 卡片不会渲染的动作块（路径非法 / 缺字段）不能从正文裁掉，否则笔记凭空消失。
  const badPath = [
    "下面内容是我整理的笔记，需要你核对。",
    "```sidet-action",
    "tool: create_note",
    "targetPath: ../坏路径.md",
    "---",
    "# 孝心安8号",
    "正文",
    "```"
  ].join("\n");
  assert.equal(
    module.stripSidetActionAndFollowing(badPath),
    badPath,
    "a block that cannot render a card must stay visible instead of being silently dropped"
  );
  assert.equal(module.parseSidetToolActionPreview(badPath, "test"), null);
}

function assertDraftGenerationPrompts(module) {
  const draftBundle = module.buildDraftNotePreviewBundle({
    conversationTitle: "测试对话",
    usefulMessageCount: 3,
    attachmentCount: 0
  });
  assert.equal(draftBundle.kind, "draft-note-preview");
  assert.ok(draftBundle.footer?.some((line) => line.includes("建议保存位置")));
}

function assertBuiltInSkillTriggers(module) {
  const ids = (text) =>
    module.findRelevantBuiltInSkills(text, [], 3).map((card) => card.id);

  // 普通问答不再把整张 Skill 卡带进上下文。
  for (const text of [
    "解释一下这条规则",
    "描述一下这个现象",
    "这个表格怎么筛选",
    "帮我把这段内容整理成一篇笔记"
  ]) {
    assert.deepEqual(ids(text), [], `${text} must not trigger a built-in skill card`);
  }

  // Obsidian 专属语法与 Canvas 仍要命中。
  assert.deepEqual(ids("双链怎么写"), ["obsidian-markdown"]);
  assert.deepEqual(ids("给我一张思维导图"), ["json-canvas"]);
  assert.ok(ids("怎么写一个 canvas").includes("json-canvas"));
  assert.deepEqual(ids("Bases 的卡片视图怎么设计"), ["obsidian-bases"]);
}

async function main() {
  try {
    const draftModule = await loadBundledModule("src/agent/prompts/draft-generation-prompts.ts");
    const toolActionModule = await loadBundledModule("src/agent/prompts/tool-action-prompt.ts");
    const webSearchModule = await loadBundledModule("src/agent/prompts/web-search-prompts.ts");
    const actionProtocolModule = await loadBundledModule("src/agent/actions/agent-tool-protocol.ts");
    const baseContextModule = await loadBundledModule("src/agent/prompts/base-request-context.ts");
    const skillModule = await loadBundledModule("src/agent/skills/builtin-skills.ts");
    assertDraftGenerationPrompts(draftModule);
    assertToolActionPrompts(toolActionModule);
    assertPromptFormatParity(toolActionModule);
    assertWebSearchPrompts(webSearchModule);
    assertNestedCodeFenceAction(actionProtocolModule);
    assertSidetActionTailTrim(actionProtocolModule);
    assertPromptMode(baseContextModule);
    assertBuiltInSkillTriggers(skillModule);
    console.log("sidet agent prompts logic test passed");
  } finally {
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
