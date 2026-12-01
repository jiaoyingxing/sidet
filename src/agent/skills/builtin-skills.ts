import type { MessageAttachment } from "../../types";

export interface BuiltInSkill {
  id: string;
  name: string;
  triggerTerms: string[];
  useWhen: string;
  constraints: string[];
  protocol?: string[];
  source: string;
  sourcePath?: string;
}

interface ScoredSkill {
  card: BuiltInSkill;
  score: number;
  matchedTerms: string[];
}

const BUILT_IN_SKILLS: BuiltInSkill[] = [
  {
    id: "obsidian-markdown",
    name: "Obsidian Markdown",
    // 触发词只收 Obsidian 专属语法；裸「笔记 / 引用 / 标签 / 属性」会把每一条
    // 提到笔记的普通问题都带上整张卡，而通用 Markdown 本身就是模型已知项。
    triggerTerms: [
      "wikilink",
      "双链",
      "frontmatter",
      "callout",
      "embed",
      "嵌入",
      "properties"
    ],
    useWhen: "需要生成、整理或解释 Obsidian 专属 Markdown 语法（双链、属性、嵌入、callout）时使用。",
    constraints: [
      "优先输出 Obsidian 可直接使用的 Markdown。",
      "引用库内对象时优先使用 [[双链]] 或清晰路径。",
      "不要把聊天流水伪装成长期笔记事实。"
    ],
    source: "内置 Skill：obsidian-markdown"
  },
  {
    id: "obsidian-bases",
    name: "Obsidian Bases",
    // `.base` 在写入拒绝清单里，这张卡只服务于“怎么设计 / 怎么查”的解释性提问，
    // 所以不收「表格 / 视图 / 过滤 / 筛选」这类通用词。
    triggerTerms: [
      "base",
      "bases",
      ".base",
      "属性表",
      "卡片视图"
    ],
    useWhen: "需要规划 Obsidian Bases 的表格、卡片、过滤、公式或基于属性的视图时使用。",
    constraints: [
      "先明确数据来自哪些 Markdown 属性。",
      "先做轻视图，不把 Bases 当成完整数据库系统。",
      "避免在不知道库内字段时虚构属性名。",
      "Sidet 只能写 .md 与 .canvas，.base 文件写不了；需要落盘时说清要手动创建。"
    ],
    source: "内置 Skill：obsidian-bases"
  },
  {
    id: "json-canvas",
    name: "JSON Canvas",
    triggerTerms: [
      "canvas",
      ".canvas",
      "json canvas",
      "画布",
      "白板",
      "思维导图",
      "mindmap",
      "关系图",
      "节点",
      "连线"
    ],
    useWhen: "需要生成 Obsidian Canvas 白板或思维导图，或调整其中节点、连线、分组与关系结构时使用。",
    constraints: [
      "白板必须写成 JSON Canvas 文件：targetPath 用 .canvas 后缀，正文是 JSON 对象，不是 Markdown。",
      "顶层只有 nodes 与 edges 两个数组；每个节点必须有 id、type、x、y、width、height。",
      "节点 type 只能是 text / file / link / group，分别需要 text / file / url / label。",
      "连线必须有 id、fromNode、toNode，两端 id 必须指向已存在的节点。",
      "先处理节点和连线语义，再考虑布局坐标；坐标只要不重叠即可，不必精确排布。",
      "不要为了可视化复制长篇正文，节点正文保持在手机端也能一眼读完的粒度。"
    ],
    protocol: [
      "```sidet-action",
      "tool: create_note",
      "targetPath: Sidet/Drafts/示例.canvas",
      "title: 创建白板",
      "---",
      "{\"nodes\":[{\"id\":\"a1\",\"type\":\"text\",\"text\":\"中心主题\",\"x\":0,\"y\":0,\"width\":240,\"height\":80}],\"edges\":[]}",
      "```"
    ],
    source: "内置 Skill：json-canvas"
  }
];

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function buildQuery(text: string, attachments: MessageAttachment[]): string {
  const attachmentText = attachments.map((attachment) => {
    if (attachment.type === "markdown") {
      return `${attachment.name} ${attachment.path}`;
    }
    if (attachment.type === "webpage") {
      return `${attachment.name} ${attachment.url}`;
    }
    return `${attachment.name} ${attachment.mimeType}`;
  }).join(" ");
  return normalizeText(`${text} ${attachmentText}`);
}

function scoreSkill(card: BuiltInSkill, query: string): ScoredSkill | null {
  const matchedTerms = card.triggerTerms.filter((term) => query.includes(term.toLowerCase()));
  if (matchedTerms.length === 0) {
    return null;
  }

  return {
    card,
    score: matchedTerms.length,
    matchedTerms
  };
}

export function findRelevantBuiltInSkills(
  text: string,
  attachments: MessageAttachment[],
  maxCards: number
): BuiltInSkill[] {
  const query = buildQuery(text, attachments);
  const scored = BUILT_IN_SKILLS
    .map((card) => scoreSkill(card, query))
    .filter((item): item is ScoredSkill => item !== null)
    .sort((left, right) => right.score - left.score);

  return scored.slice(0, maxCards).map((item) => item.card);
}
