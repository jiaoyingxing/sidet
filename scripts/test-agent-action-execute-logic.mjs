import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

/**
 * 执行器与测试必须共享同一个 obsidian stub 里的 TFile 类，`instanceof TFile`
 * 才会成立；用 stdin 入口把执行器与 stub 打进同一个 bundle。
 */
async function loadHarness() {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-agent-action-execute-"));
  tempDirs.push(tempDir);
  const outfile = path.join(tempDir, "agent-action-execute-harness.mjs");

  await build({
    stdin: {
      contents: [
        `export { AgentActionExecutor, AgentActionStaleTargetError, normalizeAgentActionTargetPath } from "./src/agent/actions/agent-action";`,
        `export { detectAgentActionTargetFormat, checkAgentActionTarget } from "./src/agent/actions/agent-action-target";`,
        `export { TFile } from "obsidian";`
      ].join("\n"),
      resolveDir: rootDir,
      sourcefile: "agent-action-execute-test-entry.ts",
      loader: "ts"
    },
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

function createVault(Harness, documents) {
  const contents = new Map(documents);
  const files = [];

  function addFile(filePath, content) {
    const file = new Harness.TFile();
    file.path = filePath;
    file.basename = filePath.slice(filePath.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");
    file.extension = filePath.slice(filePath.lastIndexOf(".") + 1);
    files.push(file);
    contents.set(filePath, content);
    return file;
  }

  const vault = {
    getAbstractFileByPath(filePath) {
      return files.find((file) => file.path === filePath) ?? null;
    },
    async create(filePath, content) {
      if (vault.getAbstractFileByPath(filePath)) {
        throw new Error("File already exists.");
      }
      return addFile(filePath, content);
    },
    async process(file, transform) {
      const next = transform(contents.get(file.path) ?? "");
      contents.set(file.path, next);
      return next;
    },
    async read(file) {
      return contents.get(file.path) ?? "";
    },
    async cachedRead(file) {
      return contents.get(file.path) ?? "";
    },
    adapter: {
      async exists() {
        return true;
      },
      async mkdir() {
        // no-op: 目录由测试里的文件路径隐式存在
      }
    }
  };

  for (const [filePath, content] of contents) {
    if (!vault.getAbstractFileByPath(filePath)) {
      addFile(filePath, content);
    }
  }

  return { vault, contents };
}

function createPreview(overrides) {
  return {
    kind: "replace-note",
    title: "测试动作",
    targetPath: "Notes/Target.md",
    content: "新内容",
    sourceLabel: "测试",
    riskNotes: [],
    confirmLabel: "确认",
    successMessage: "已完成",
    ...overrides
  };
}

async function assertLiteralReplacement(Harness) {
  const original = "开头\nOLD-SELECTION\n结尾\n";
  const { vault, contents } = createVault(Harness, new Map([["Notes/Target.md", original]]));
  const executor = new Harness.AgentActionExecutor({ vault });
  const replacement = "代价 $& 前缀 $` 后缀 $' 和 $$ 都保持字面量";
  const preview = createPreview({
    kind: "replace-selection",
    selectionText: "OLD-SELECTION"
  });

  await executor.execute(preview, {
    targetPath: "Notes/Target.md",
    content: replacement,
    expectedExistingContent: original
  });

  assert.equal(
    contents.get("Notes/Target.md"),
    `开头\n${replacement}\n结尾\n`,
    "替换正文里的 $ 模式不能被 String.replace 展开"
  );
}

async function assertStaleTargetRejected(Harness) {
  const { vault, contents } = createVault(Harness, new Map([["Notes/Target.md", "旧内容\n"]]));
  const executor = new Harness.AgentActionExecutor({ vault });

  await assert.rejects(
    () => executor.execute(createPreview({ kind: "replace-note" }), {
      targetPath: "Notes/Target.md",
      content: "新内容",
      expectedExistingContent: "卡片打开时的内容\n"
    }),
    (error) => error instanceof Harness.AgentActionStaleTargetError
  );
  assert.equal(contents.get("Notes/Target.md"), "旧内容\n", "stale 时不得写入");
}

async function assertNonUniqueSelectionRejected(Harness) {
  const original = "重复段落\n中间\n重复段落\n";
  const { vault, contents } = createVault(Harness, new Map([["Notes/Target.md", original]]));
  const executor = new Harness.AgentActionExecutor({ vault });

  await assert.rejects(
    () => executor.execute(
      createPreview({ kind: "replace-selection", selectionText: "重复段落" }),
      {
        targetPath: "Notes/Target.md",
        content: "替换",
        expectedExistingContent: original
      }
    ),
    /不是唯一匹配/
  );
  assert.equal(contents.get("Notes/Target.md"), original, "非唯一匹配时不得写入");
}

async function assertAppendKeepsExistingText(Harness) {
  const original = "第一段\n\n";
  const { vault, contents } = createVault(Harness, new Map([["Notes/Target.md", original]]));
  const executor = new Harness.AgentActionExecutor({ vault });

  await executor.execute(createPreview({ kind: "append-note", content: "追加段" }), {
    targetPath: "Notes/Target.md",
    content: "追加段",
    expectedExistingContent: original
  });

  assert.equal(contents.get("Notes/Target.md"), "第一段\n\n追加段\n");
}

async function assertCreateRejectsExistingPath(Harness) {
  const { vault } = createVault(Harness, new Map([["Notes/Target.md", "已存在\n"]]));
  const executor = new Harness.AgentActionExecutor({ vault });

  await assert.rejects(
    () => executor.execute(createPreview({ kind: "create-note" }), {
      targetPath: "Notes/Target.md",
      content: "新内容"
    }),
    /目标路径已存在/
  );
}

function assertTargetPathGuard(Harness) {
  assert.equal(Harness.normalizeAgentActionTargetPath("Notes/Target"), "Notes/Target.md");
  assert.equal(Harness.normalizeAgentActionTargetPath("Notes\\Target.md"), "Notes/Target.md");
  assert.equal(Harness.normalizeAgentActionTargetPath("../Outside.md"), "", "不得允许 .. 越出 vault");
  assert.equal(Harness.normalizeAgentActionTargetPath("Notes/../../Outside.md"), "", "不得允许中间 .. 段");
  assert.equal(Harness.normalizeAgentActionTargetPath("   "), "", "空路径判无效");
}

/** 扩展名是唯一格式声明：canvas 必须原样保留，不能再被补成 .canvas.md。 */
function assertExtensionDeclaration(Harness) {
  assert.equal(
    Harness.normalizeAgentActionTargetPath("Notes/思维导图.canvas"),
    "Notes/思维导图.canvas",
    "canvas 不得被补成 .canvas.md"
  );
  assert.equal(
    Harness.normalizeAgentActionTargetPath("Notes/概念图.CANVAS"),
    "Notes/概念图.CANVAS",
    "大小写后缀原样保留"
  );
  assert.equal(
    Harness.normalizeAgentActionTargetPath("Notes/3.5 倍增长"),
    "Notes/3.5 倍增长.md",
    "标题里的点号不算扩展名"
  );
  assert.equal(
    Harness.normalizeAgentActionTargetPath("Notes/数据.json"),
    "Notes/数据.json",
    "不支持的显式后缀保留原名，交给格式闸拒绝"
  );
}

function assertFormatGate(Harness) {
  assert.equal(Harness.detectAgentActionTargetFormat("Notes/导图.canvas"), "canvas");
  assert.equal(Harness.detectAgentActionTargetFormat("Notes/笔记.md"), "markdown");
  assert.equal(Harness.detectAgentActionTargetFormat("Notes/数据.json"), null);

  assert.equal(Harness.checkAgentActionTarget("Notes/导图.canvas", "create-note").ok, true);
  assert.equal(Harness.checkAgentActionTarget("Notes/导图.canvas", "replace-note").ok, true);
  const appended = Harness.checkAgentActionTarget("Notes/导图.canvas", "append-note");
  assert.equal(appended.ok, false, "canvas 不能末尾追加");
  assert.match(appended.message, /不能末尾追加/);

  const unsupported = Harness.checkAgentActionTarget("Notes/数据.json", "create-note");
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.message, /只能写 Markdown 笔记/);
}

async function assertCanvasCreateWritesJson(Harness) {
  const canvas = JSON.stringify({
    nodes: [{ id: "a1", type: "text", text: "中心主题", x: 0, y: 0, width: 240, height: 80 }],
    edges: []
  });
  const { vault, contents } = createVault(Harness, new Map());
  const executor = new Harness.AgentActionExecutor({ vault });

  await executor.execute(createPreview({ kind: "create-note" }), {
    targetPath: "Sidet/Drafts/导图.canvas",
    content: canvas
  });
  assert.equal(contents.get("Sidet/Drafts/导图.canvas"), `${canvas}\n`, "canvas 原样落盘");
}

async function assertInvalidCanvasRejected(Harness) {
  const { vault, contents } = createVault(Harness, new Map());

  for (const [label, content] of [
    ["不是 JSON", "# 标题\n正文"],
    ["缺 nodes", JSON.stringify({ edges: [] })],
    ["节点缺坐标", JSON.stringify({ nodes: [{ id: "a1", type: "text", text: "X" }], edges: [] })],
    [
      "连线指向不存在的节点",
      JSON.stringify({
        nodes: [{ id: "a1", type: "text", text: "X", x: 0, y: 0, width: 10, height: 10 }],
        edges: [{ id: "e1", fromNode: "a1", toNode: "missing" }]
      })
    ]
  ]) {
    const executor = new Harness.AgentActionExecutor({ vault });
    await assert.rejects(
      () => executor.execute(createPreview({ kind: "create-note" }), {
        targetPath: "Sidet/Drafts/坏画布.canvas",
        content
      }),
      /JSON Canvas 内容不合法/,
      label
    );
    assert.equal(contents.has("Sidet/Drafts/坏画布.canvas"), false, `${label}：不得落盘`);
  }
}

async function assertUnsupportedExtensionRejected(Harness) {
  const { vault, contents } = createVault(Harness, new Map());
  const executor = new Harness.AgentActionExecutor({ vault });

  await assert.rejects(
    () => executor.execute(createPreview({ kind: "create-note" }), {
      targetPath: "Sidet/Drafts/数据.json",
      content: "{}"
    }),
    /只能写 Markdown 笔记/
  );
  assert.equal(contents.has("Sidet/Drafts/数据.json"), false);
  assert.equal(contents.has("Sidet/Drafts/数据.json.md"), false, "不得静默补 .md");
}

async function assertCanvasAppendRejected(Harness) {
  const canvas = JSON.stringify({ nodes: [], edges: [] });
  const { vault, contents } = createVault(Harness, new Map([["Notes/导图.canvas", canvas]]));
  const executor = new Harness.AgentActionExecutor({ vault });

  await assert.rejects(
    () => executor.execute(createPreview({ kind: "append-note" }), {
      targetPath: "Notes/导图.canvas",
      content: canvas,
      expectedExistingContent: canvas
    }),
    /不能末尾追加/
  );
  assert.equal(contents.get("Notes/导图.canvas"), canvas, "拒绝追加时不得改动原文件");
}

const Harness = await loadHarness();

try {
  await assertLiteralReplacement(Harness);
  await assertStaleTargetRejected(Harness);
  await assertNonUniqueSelectionRejected(Harness);
  await assertAppendKeepsExistingText(Harness);
  await assertCreateRejectsExistingPath(Harness);
  assertTargetPathGuard(Harness);
  assertExtensionDeclaration(Harness);
  assertFormatGate(Harness);
  await assertCanvasCreateWritesJson(Harness);
  await assertInvalidCanvasRejected(Harness);
  await assertUnsupportedExtensionRejected(Harness);
  await assertCanvasAppendRejected(Harness);
  console.log("agent action execute logic test passed");
} finally {
  for (const tempDir of tempDirs) {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
