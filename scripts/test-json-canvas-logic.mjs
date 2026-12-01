import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

/**
 * JSON Canvas 判定与摘要的纯逻辑：不依赖 Obsidian、不碰 DOM。
 * 写入链（执行器）与预览层共用同一个校验函数，这里锁定它的松紧度。
 */
async function loadModule() {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-json-canvas-"));
  tempDirs.push(tempDir);
  const outfile = path.join(tempDir, "json-canvas.mjs");
  await build({
    entryPoints: [path.join(rootDir, "src/agent/actions/json-canvas.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent"
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

function node(id, extra) {
  return { id, type: "text", text: id, x: 0, y: 0, width: 100, height: 50, ...extra };
}

function canvas(nodes, edges = []) {
  return JSON.stringify({ nodes, edges });
}

function assertValidCanvas(module) {
  const result = module.validateJsonCanvas(canvas(
    [node("a"), node("b"), { id: "g", type: "group", label: "分组", x: 0, y: 0, width: 10, height: 10 }],
    [{ id: "e1", fromNode: "a", toNode: "b" }]
  ));
  assert.equal(result.ok, true);
  assert.equal(result.summary.nodeCount, 3);
  assert.equal(result.summary.edgeCount, 1);
  assert.equal(result.summary.nodes[2].label, "分组");
  assert.match(module.formatJsonCanvasSummaryLine(result.summary), /^3 个节点 · 1 条连线$/);
}

/** 空画布是合法的：新建一个空白白板不应该被拦。 */
function assertEmptyCanvasValid(module) {
  const result = module.validateJsonCanvas(canvas([], []));
  assert.equal(result.ok, true);
  assert.equal(result.summary.nodeCount, 0);
  assert.match(module.formatJsonCanvasSummaryLine(result.summary), /^0 个节点 · 0 条连线$/);
}

function assertLabelExtraction(module) {
  const result = module.validateJsonCanvas(canvas([
    node("a", { text: "# 标题行\n正文段落" }),
    node("b", { type: "file", file: "Notes/目标笔记.md", text: undefined }),
    node("c", { type: "link", url: "https://example.com", text: undefined })
  ]));
  assert.equal(result.ok, true);
  assert.equal(result.summary.nodes[0].label, "标题行", "文本节点取首行并去掉 # 前缀");
  assert.equal(result.summary.nodes[1].label, "Notes/目标笔记.md");
  assert.equal(result.summary.nodes[2].label, "https://example.com");
}

function assertInvalidRejected(module) {
  const cases = [
    ["非 JSON", "这不是 JSON"],
    ["顶层不是对象", "[]"],
    ["缺 nodes", JSON.stringify({ edges: [] })],
    ["edges 不是数组", JSON.stringify({ nodes: [node("a")], edges: {} })],
    ["节点不是对象", JSON.stringify({ nodes: ["a"], edges: [] })],
    ["节点缺 id", JSON.stringify({ nodes: [{ type: "text", text: "x", x: 0, y: 0, width: 1, height: 1 }] })],
    ["未知节点类型", JSON.stringify({ nodes: [node("a", { type: "unknown" })] })],
    ["缺坐标", JSON.stringify({ nodes: [{ id: "a", type: "text", text: "x" }] })],
    ["坐标非数字", JSON.stringify({ nodes: [node("a", { x: "左" })] })],
    ["文本节点缺 text", JSON.stringify({ nodes: [{ id: "a", type: "text", x: 0, y: 0, width: 1, height: 1 }] })],
    ["文件节点缺 file", JSON.stringify({ nodes: [{ id: "a", type: "file", x: 0, y: 0, width: 1, height: 1 }] })],
    ["链接节点缺 url", JSON.stringify({ nodes: [{ id: "a", type: "link", x: 0, y: 0, width: 1, height: 1 }] })],
    ["重复 id 不影响校验", canvas([node("a"), node("a")])],
    ["连线缺 id", JSON.stringify({ nodes: [node("a")], edges: [{ fromNode: "a", toNode: "a" }] })],
    ["连线缺 toNode", JSON.stringify({ nodes: [node("a")], edges: [{ id: "e", fromNode: "a" }] })],
    ["连线指向不存在节点", JSON.stringify({ nodes: [node("a")], edges: [{ id: "e", fromNode: "a", toNode: "ghost" }] })]
  ];

  for (const [label, content] of cases) {
    if (label === "重复 id 不影响校验") {
      // 重复 id 不是打开白板的阻断项，宿主自己会处理；这里只要求不倒。
      assert.equal(module.validateJsonCanvas(content).ok, true, label);
      continue;
    }
    const result = module.validateJsonCanvas(content);
    assert.equal(result.ok, false, `${label} 应被拒绝`);
    assert.ok(typeof result.error === "string" && result.error.length > 0, `${label} 应给出原因`);
  }
}

/** 摘要行数有上界：大画布不能把卡片撑爆，但总数要如实报。 */
function assertSummaryBounded(module) {
  const nodes = Array.from({ length: 60 }, (_, index) => node(`n${index}`));
  const result = module.validateJsonCanvas(canvas(nodes));
  assert.equal(result.ok, true);
  assert.equal(result.summary.nodeCount, 60);
  assert.equal(result.summary.nodes.length, 40, "摘要节点数有上界");
}

const module = await loadModule();

try {
  assertValidCanvas(module);
  assertEmptyCanvasValid(module);
  assertLabelExtraction(module);
  assertInvalidRejected(module);
  assertSummaryBounded(module);
  console.log("json canvas logic test passed");
} finally {
  for (const tempDir of tempDirs) {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
