import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-displayable-answer-"));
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

function assertDisplayableTextHidesProtocol(module) {
  assert.equal(
    module.computeDisplayableAnswerText("先给你结果。\n```sidet-search\nquery: sidet"),
    "先给你结果。",
    "unfinished protocol block should stay hidden from visible text"
  );

  assert.equal(
    module.computeDisplayableAnswerText("```sidet-direct\nreason: 直接回答\n```"),
    "",
    "finished protocol block should be fully stripped from visible text"
  );

  assert.equal(
    module.computeDisplayableAnswerText("这是正文。\n```sidet-direct\nreason: hidden\n```\n补一句。"),
    "这是正文。\n\n补一句。",
    "protocol blocks inside the reply should be stripped while keeping surrounding visible text"
  );

  assert.equal(
    module.computeDisplayableAnswerText("示例：\n```js\nconst a = 1;\n```"),
    "示例：\n```js\nconst a = 1;\n```",
    "a completed code block at the end must keep its closing fence"
  );
}

function assertProtocolPreambleDetection(module) {
  assert.equal(module.looksLikeSidetProtocolPreamble(""), true);
  assert.equal(module.looksLikeSidetProtocolPreamble("```"), true);
  assert.equal(module.looksLikeSidetProtocolPreamble("```sid"), true);
  assert.equal(module.looksLikeSidetProtocolPreamble("  ```sidet-search"), true);
  assert.equal(module.looksLikeSidetProtocolPreamble("先回答一句"), false);
}

function assertResearchProtocolPreambleDetection(module) {
  assert.equal(module.looksLikeResearchProtocolPreamble(""), true);
  assert.equal(module.looksLikeResearchProtocolPreamble("sidet-"), true);
  assert.equal(module.looksLikeResearchProtocolPreamble("sidet-research\nquestion: x"), true);
  assert.equal(module.looksLikeResearchProtocolPreamble("```sidet-search\nquery: x"), true);
  assert.equal(module.looksLikeResearchProtocolPreamble("```sidet-action\naction: x"), false);
  assert.equal(module.looksLikeResearchProtocolPreamble("```js"), false);
  assert.equal(module.looksLikeResearchProtocolPreamble("先回答一句"), false);
}

function assertResearchPreambleHoldsBareProtocol(module) {
  const emitted = [];
  const streamer = module.createDisplayableAnswerStreamer(
    (chunk) => {
      emitted.push(chunk);
    },
    { holdResearchProtocolPreamble: true }
  );

  streamer.sync("s");
  streamer.sync("sidet-research\nquestion: 没有围栏的协议");
  streamer.finish("sidet-research\nquestion: 没有围栏的协议");
  assert.deepEqual(emitted, [], "a bare research protocol attempt must not leak into the body");

  const normalEmitted = [];
  const normalStreamer = module.createDisplayableAnswerStreamer(
    (chunk) => {
      normalEmitted.push(chunk);
    },
    { holdResearchProtocolPreamble: true }
  );
  normalStreamer.sync("先回答一句");
  assert.deepEqual(normalEmitted, ["先回答一句"], "normal prose should release the preamble hold");
}

function assertStreamerEmitsVisibleDiffOnly(module) {
  const emitted = [];
  const streamer = module.createDisplayableAnswerStreamer((chunk) => {
    emitted.push(chunk);
  });

  assert.equal(streamer.sync("第一句"), "第一句");
  assert.deepEqual(emitted, ["第一句"]);

  assert.equal(streamer.sync("第一句\n```sidet-search\nquery: sidet"), "第一句");
  assert.deepEqual(emitted, ["第一句"], "unfinished protocol tail should not emit extra visible text");

  assert.equal(
    streamer.finish("第一句\n```sidet-search\nquery: sidet\n```\n第二句"),
    "第一句\n\n第二句"
  );
  assert.deepEqual(
    emitted,
    ["第一句", "\n\n第二句"],
    "finish should only emit the remaining visible diff after protocol blocks are stripped"
  );
}

function assertBareFenceNeverReachesVisibleText(module) {
  assert.equal(
    module.computeDisplayableAnswerText("先说明。\n\n```"),
    "先说明。",
    "a bare fence whose protocol tag has not arrived must not render as an empty code block"
  );

  const emitted = [];
  const streamer = module.createDisplayableAnswerStreamer((chunk) => {
    emitted.push(chunk);
  });
  for (const snapshot of [
    "先说明。",
    "先说明。\n\n`",
    "先说明。\n\n``",
    "先说明。\n\n```",
    "先说明。\n\n```s",
    "先说明。\n\n```sidet-",
    "先说明。\n\n```sidet-tool\ntool: x"
  ]) {
    streamer.sync(snapshot);
  }
  streamer.finish("先说明。\n\n```sidet-tool\ntool: x\n```");
  assert.deepEqual(emitted, ["先说明。"], "partial and complete tool blocks must stay out of visible text");

  const afterBlock = [];
  const followStreamer = module.createDisplayableAnswerStreamer((chunk) => {
    afterBlock.push(chunk);
  });
  followStreamer.sync("先说明。");
  followStreamer.sync("先说明。\n\n```sidet-tool\ntool: x");
  followStreamer.finish("先说明。\n\n```sidet-tool\ntool: x\n```\n\n后面这句话");
  assert.equal(
    afterBlock.join(""),
    "先说明。\n\n后面这句话",
    "text after a hidden protocol block must not skip its first characters"
  );

  const codeBlock = [];
  const codeStreamer = module.createDisplayableAnswerStreamer((chunk) => {
    codeBlock.push(chunk);
  });
  codeStreamer.sync("示例：");
  codeStreamer.sync("示例：\n\n```");
  codeStreamer.sync("示例：\n\n```j");
  codeStreamer.finish("示例：\n\n```js\nconst a = 1;\n```");
  assert.equal(
    codeBlock.join(""),
    "示例：\n\n```js\nconst a = 1;\n```",
    "a real code block must be emitted once its language arrives"
  );
}

function assertContentHoldTracksUnfinishedProtocolBlock(module) {
  // 模型开始写 sidet-action 后整块正文（含待写入的笔记全文）都不能露给用户，
  // 可见正文停止增长。界面要靠这个信号保留加载提示，否则这几秒完全没有反馈，
  // 块写完又突然弹出卡片。
  const answer = module.resolveDisplayableAnswer("好的，我来整理。\n\n```sidet-action\ntool: create_note");
  assert.equal(answer.text, "好的，我来整理。", "the unfinished action block stays hidden");
  assert.equal(answer.holding, true, "an unfinished protocol block must report holding");

  const settled = module.resolveDisplayableAnswer("好的，我来整理。\n\n```sidet-action\ntool: create_note\n```");
  assert.equal(settled.holding, false, "a finished block no longer holds the body");

  // 普通代码块输入到一半也会被同一个判断压住，但它随后会正常放行；这里固定
  // 「未确认是 sidet- 协议块时不报 holding」，否则每个代码块开头都会闪一下三点。
  assert.equal(
    module.resolveDisplayableAnswer("示例：\n```").holding,
    false,
    "a bare fence without a sidet- tag is not yet a confirmed protocol block"
  );
  assert.equal(
    module.resolveDisplayableAnswer("示例：\n```si").holding,
    false,
    "a partial sidet- tag is still not a confirmed protocol block"
  );
  assert.equal(
    module.resolveDisplayableAnswer("示例：\n```sidet-").holding,
    true,
    "a partial sidet- tag that can only become sidet-* reports holding"
  );
  assert.equal(
    module.resolveDisplayableAnswer("示例：\n```sidet-action\ntool: create_note").holding,
    true,
    "a confirmed sidet-action block reports holding while unfinished"
  );
  assert.equal(
    module.resolveDisplayableAnswer("示例：\n```js\nconst a = 1;\n```").holding,
    false,
    "a real code block releases the hold once its closing fence arrives"
  );

  const holds = [];
  const streamer = module.createDisplayableAnswerStreamer(() => undefined, {
    onHoldChange: (holding) => holds.push(holding)
  });
  streamer.sync("好的，我来整理。");
  assert.deepEqual(holds, [], "plain prose must not report a hold");
  streamer.sync("好的，我来整理。\n\n```");
  assert.deepEqual(holds, [], "a bare fence must not flash the hold indicator");
  streamer.sync("好的，我来整理。\n\n```sidet-action\ntool: create_note");
  assert.deepEqual(holds, [true], "confirming the action block reports holding once");
  streamer.sync("好的，我来整理。\n\n```sidet-action\ntool: create_note\ntargetPath: A.md");
  assert.deepEqual(holds, [true], "repeat syncs while still holding must not re-notify");
  streamer.finish("好的，我来整理。\n\n```sidet-action\ntool: create_note\ntargetPath: A.md\n```");
  assert.deepEqual(holds, [true, false], "finishing the block releases the hold");
}

function assertHoldReleasedOnAbort(module) {
  // finish 之外，流式中止也不会走 finish；调用方负责在异常路径显式释放。
  // 这里只固定"finish 一定释放"这一条，异常路径由工具循环测试覆盖。
  const holds = [];
  const streamer = module.createDisplayableAnswerStreamer(() => undefined, {
    onHoldChange: (holding) => holds.push(holding)
  });
  streamer.sync("先说明。\n\n```sidet-action\ntool: create_note");
  streamer.finish("先说明。\n\n```sidet-action\ntool: create_note");
  assert.deepEqual(holds, [true, false], "finish releases the hold even when the block is still incomplete");
}

async function main() {
  try {
    const module = await loadBundledModule("src/agent/web-search/displayable-answer-stream.ts");
    assertDisplayableTextHidesProtocol(module);
    assertProtocolPreambleDetection(module);
    assertResearchProtocolPreambleDetection(module);
    assertResearchPreambleHoldsBareProtocol(module);
    assertStreamerEmitsVisibleDiffOnly(module);
    assertBareFenceNeverReachesVisibleText(module);
    assertContentHoldTracksUnfinishedProtocolBlock(module);
    assertHoldReleasedOnAbort(module);
    console.log("displayable answer stream logic test passed");
  } finally {
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
