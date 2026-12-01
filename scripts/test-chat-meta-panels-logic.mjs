import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parseHTML } from "linkedom";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-chat-meta-panels-"));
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

function createRenderingHarness(ChatViewAssistantRendering) {
  return new ChatViewAssistantRendering({
    getApp: () => ({}),
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    getScrollHost: () => ({ scrollTop: 0, scrollHeight: 0, clientHeight: 0 }),
    setScrollHostTop: () => undefined,
    syncScrollAffordances: () => undefined,
    getScrollBottomTarget: () => 0,
    getScrollPinnedToBottom: () => true,
    setScrollPinnedToBottom: () => undefined,
    getLastConversationId: () => null,
    getLastRenderedMessageCount: () => 0,
    setLastRenderedMessageCount: () => undefined,
    getMarkdownRenderGeneration: () => 0,
    buildMessageRevision: () => null,
    setLastMessageRevision: () => undefined,
    syncComposerButtons: () => undefined,
    getConversationForCurrentLeaf: () => null,
    getConversationById: () => null,
    getCurrentConversationId: () => null,
    getMessagesListEl: () => null,
    renderConversation: () => undefined,
    setPlainMessageContent: () => undefined,
    renderMarkdown: () => undefined,
    renderInlineToolAction: () => undefined,
    renderWikiMaintenancePlanAction: () => undefined,
    renderAnswerSources: () => undefined,
    renderAnswerActions: () => undefined,
    importWebSearchResultUrl: () => undefined,
    openSourceModal: () => undefined
  });
}

function createMockElement(tagName = "div") {
  return {
    tagName,
    textContent: "",
    classes: [],
    children: [],
    empty() {
      this.children = [];
      this.textContent = "";
    },
    addClass(cls) {
      this.classes.push(cls);
    },
    setText(text) {
      this.textContent = text;
    },
    createDiv(options = {}) {
      const child = createMockElement("div");
      if (options.cls) {
        child.classes.push(options.cls);
      }
      if (options.text) {
        child.textContent = options.text;
      }
      this.children.push(child);
      return child;
    },
    createEl(tag, options = {}) {
      const child = createMockElement(tag);
      if (options.cls) {
        child.classes.push(options.cls);
      }
      if (options.text) {
        child.textContent = options.text;
      }
      if (options.href) {
        child.href = options.href;
      }
      this.children.push(child);
      return child;
    }
  };
}

function assertWebSearchPanelsSplitFromDeepThinking(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const layout = rendering.buildMetaLayout({
    id: "assistant-1",
    role: "assistant",
    text: "最终回答",
    reasoningText: "今天是 2026 年 6 月 2 日。",
    createdAt: Date.now(),
    status: "done",
    metaPanels: [
      {
        kind: "web-step-search-1",
        label: "网页搜索",
        display: "step",
        group: "web-search",
        groupLabel: "联网搜索",
        text: "我先看一下最新新闻。",
        sources: [
          {
            title: "新闻 1",
            url: "https://example.com/news"
          }
        ]
      },
      {
        kind: "other",
        label: "引用来源",
        text: "保留独立面板。"
      }
    ]
  });

  assert.equal(layout.statusLines.length, 0, "web search flow should no longer emit separate outer status lines");
  assert.equal(layout.panels.length, 3, "reasoning, web search, and unrelated panels should stay separate");
  assert.equal(layout.panels[0].kind, "group:deep-thinking");
  assert.equal(layout.panels[0].label, "深度思考");
  assert.equal(
    layout.panels[0].sections?.length ?? 0,
    1,
    "deep thinking panel should only keep model reasoning"
  );
  assert.equal(layout.panels[1].kind, "group:web-search");
  assert.equal(layout.panels[1].label, "联网搜索");
  assert.equal(
    layout.panels[1].sections?.length ?? 0,
    1,
    "web search panel should keep its own ordered steps"
  );
  assert.equal(layout.panels[1].sections?.[0]?.label, "网页搜索");
  assert.equal(layout.panels[1].sections?.[0]?.sources?.length ?? 0, 1, "search result sources should stay on the matching step");
  assert.equal(layout.panels[2].label, "引用来源", "unrelated panels should remain separate");

  const bodyEl = createMockElement();
  rendering.renderMetaPanelBody(bodyEl, layout.panels[1]);
  const renderedLabels = [];
  const stack = [...bodyEl.children];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node) {
      continue;
    }
    if (node.classes.includes("sidet-message-meta-panel-step-label")) {
      renderedLabels.push(node.textContent);
    }
    stack.unshift(...node.children);
  }

  assert.deepEqual(renderedLabels, [], "generic web-search step labels should stay hidden inside the web-search module");
}

/**
 * 深度思考正文也要走出字调度：不能"到多少就一次性显示多少"。
 *
 * 回归的是"深度思考里还是老方法"——面板正文原来走 renderMetaPanelBody 的
 * textContent 整体覆盖，完全没有节奏，与主回答接调度之前的毛病一致。
 */
function assertMetaPanelRevealIsPaced(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  rendering.resetStreamingMarkdownRenderer();
  const full = "深度思考内容".repeat(50); // 300 字
  const panel = {
    kind: "group:deep-thinking",
    label: "深度思考",
    text: full
  };
  const lengths = [];
  // 面板在 0 字时已经展开：账本从 0 开始，后续到达才逐帧放出。
  const opened = rendering.advanceMetaPanelReveal("panel-1", { ...panel, text: "" }, {
    signatureChanged: true,
    streaming: true,
    now: 0,
    opened: true
  });
  assert.equal(opened.changed, false, "opening with no arrived text must not render an empty body");
  // 模拟模型每 100ms 到达 30 字，逐帧推进
  for (let elapsed = 16.7; elapsed <= 3000; elapsed += 16.7) {
    const arrived = Math.min(full.length, Math.floor(elapsed / 100 * 30));
    const reveal = rendering.advanceMetaPanelReveal("panel-1", { ...panel, text: full.slice(0, arrived) }, {
      signatureChanged: true,
      streaming: true,
      now: elapsed,
      opened: false
    });
    if (reveal.changed && reveal.textBySection) {
      const shown = reveal.textBySection.get("");
      const length = (shown ?? "").length;
      if (lengths[lengths.length - 1] !== length) lengths.push(length);
    }
  }
  assert.equal(
    lengths.length > 5,
    true,
    `panel text must be revealed progressively, not in one overwrite (only ${lengths.length} distinct lengths)`
  );
  assert.equal(
    lengths.every((value, index) => index === 0 || value >= lengths[index - 1]),
    true,
    "panel reveal must never go backwards"
  );
  assert.equal(lengths[lengths.length - 1], full.length, "panel text should end fully revealed");
}

/**
 * 流式中途展开深度思考：不能把已经到达的正文重画成空。
 *
 * 面板收起时只更新预览，不走正文出字账本；用户展开时 toggle 回调已经用全文
 * 画过 body。若紧接着的流式同步仍按 0 字进度推进，就会把 body 清空重画，
 * 表现成"展开看不到内容，收起反而能看到预览在动"。
 */
function assertMetaPanelOpeningMidStreamKeepsArrivedText(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  rendering.resetStreamingMarkdownRenderer();
  const full = "已经到达的思考内容".repeat(10); // 90 字
  const panel = {
    kind: "group:deep-thinking",
    label: "深度思考",
    text: full
  };

  const opened = rendering.advanceMetaPanelReveal("panel-open", panel, {
    signatureChanged: true,
    streaming: true,
    now: 1000,
    opened: true
  });
  assert.equal(
    opened.changed,
    false,
    "opening a panel mid-stream must keep the body already rendered by the toggle callback"
  );
  assert.equal(opened.pending, false, "opening must not schedule a catch-up loop from zero");

  const grown = full + "后来到达的新内容。";
  let next = null;
  for (let now = 1100; now <= 4000; now += 100) {
    next = rendering.advanceMetaPanelReveal("panel-open", { ...panel, text: grown }, {
      signatureChanged: true,
      streaming: true,
      now,
      opened: false
    });
    if (next.changed) {
      break;
    }
  }
  const shown = next?.textBySection?.get("") ?? "";
  assert.equal(
    next?.changed === true && shown.startsWith(full),
    true,
    "new text after opening must continue from the arrived point, not replay from zero"
  );

  // 收起期间内容继续到达，再次展开也不能退回旧进度。
  const beforeClose = "收起前已经显示的思考内容。";
  rendering.advanceMetaPanelReveal("panel-reopen", { ...panel, text: beforeClose }, {
    signatureChanged: true,
    streaming: true,
    now: 2000,
    opened: true
  });
  const grownWhileClosed = beforeClose + "收起期间又到达的一段。";
  const reopen = rendering.advanceMetaPanelReveal("panel-reopen", { ...panel, text: grownWhileClosed }, {
    signatureChanged: true,
    streaming: true,
    now: 3000,
    opened: true
  });
  assert.equal(
    reopen.changed,
    false,
    "reopening after content arrived while closed must resync to the arrived text"
  );
}

/**
 * 面板正文的淡入偏移必须按面板独立记账，不能和主回答共用。
 *
 * `StreamingTextFade` 的 seen / ranges 是相对当前容器纯文本的偏移。共用一份时，
 * 面板 apply 会把 seen 改成面板长度，主回答下一批就把从面板长度到当前长度的
 * 整段当成新字重放；主回答再 apply 又让面板套用错误区间。两边交替，观感就是
 * 整段内容不断频闪。
 */
function assertMetaPanelFadeLedgersAreIsolated(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const first = rendering.getMetaPanelTextFade("panel-a");
  const same = rendering.getMetaPanelTextFade("panel-a");
  const other = rendering.getMetaPanelTextFade("panel-b");

  assert.equal(first, same, "the same panel must keep one fade ledger");
  assert.notEqual(first, other, "different panels must not share fade offsets");
  assert.notEqual(
    first,
    rendering.streamingTextFade,
    "a panel must not share the main answer's fade ledger"
  );
}

/**
 * 结构没变时只更新文本节点，不重建 section / label / sources。
 *
 * 这是面板能按帧出字的前提：如果每次出字都 `empty()` 整块重建，就只能靠
 * 140ms 节流压成本，观感是一批 7–8 个字一起出现；复用结构后单字变化也能上屏。
 */
function assertMetaPanelIncrementalUpdateKeepsStructure(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const { document } = parseHTML("<html><body><div id='body'></div></body></html>");
  const proto = Object.getPrototypeOf(document.createElement("div"));
  proto.createDiv = function createDiv(options = {}) {
    const el = document.createElement("div");
    if (options.cls) el.className = options.cls;
    if (options.text) el.textContent = options.text;
    this.appendChild(el);
    return el;
  };
  proto.createEl = function createEl(tag, options = {}) {
    const el = document.createElement(tag);
    if (options.cls) el.className = options.cls;
    if (options.text) el.textContent = options.text;
    if (options.href) el.setAttribute("href", options.href);
    this.appendChild(el);
    return el;
  };
  proto.empty = function empty() {
    while (this.firstChild) {
      this.removeChild(this.firstChild);
    }
  };
  proto.addClass = function addClass(cls) {
    this.classList.add(cls);
  };
  const body = document.getElementById("body");
  const panel = {
    kind: "group:deep-thinking",
    label: "深度思考",
    sections: [
      { kind: "reasoning", label: "步骤 A", text: "第一段完整内容" },
      {
        kind: "action",
        label: "步骤 B",
        text: "第二段完整内容",
        sources: [{ title: "来源", url: "https://example.com" }]
      }
    ]
  };

  rendering.renderMetaPanelBody(body, panel);
  const firstSteps = [...body.children];
  const firstLabel = firstSteps[0].querySelector(".sidet-message-meta-panel-step-label");
  const secondSources = firstSteps[1].querySelector(".sidet-message-meta-panel-sources");
  assert.equal(firstSteps.length, 2, "fixture should render two sections");

  rendering.updateMetaPanelBodyText(body, panel, new Map([
    ["reasoning", "第一段新"],
    ["action", "第二段新"]
  ]));
  const nextSteps = [...body.children];
  assert.equal(nextSteps[0], firstSteps[0], "the first section wrapper must be reused");
  assert.equal(nextSteps[1], firstSteps[1], "the second section wrapper must be reused");
  assert.equal(
    nextSteps[0].querySelector(".sidet-message-meta-panel-step-label"),
    firstLabel,
    "the label node must be reused"
  );
  assert.equal(
    nextSteps[1].querySelector(".sidet-message-meta-panel-sources"),
    secondSources,
    "the sources node must be reused"
  );
  assert.equal(
    nextSteps[0].querySelector(".sidet-message-meta-panel-text")?.textContent,
    "第一段新"
  );
  assert.equal(
    nextSteps[1].querySelector(".sidet-message-meta-panel-text")?.textContent,
    "第二段新"
  );
}

/**
 * 整页重绘不是"重新出字"：已有正文必须一次画全，不能从 0 字重放。
 *
 * 回归的是"开头多出一句、闪一下、再渐显重写"：整页重绘曾经直接铺满正文，
 * 随后第一次流式 flush 又按 0 字进度重画一遍。
 */
function assertStreamingRedrawAbsorbsReveal(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const existing = "已经显示过的开头一句话，后面还会继续写。";

  // 先模拟这条回答刚开始出字：进度压在 0 附近。
  rendering.resetStreamingMarkdownRenderer();
  const shown = rendering.absorbStreamingReveal(existing);
  assert.equal(shown, existing, "a full re-render should show the whole text at once");

  // 重绘之后再走正常出字：新增内容才应该按进度放出来。
  const grown = existing + "这是后来到达的新内容。";
  const arrived = rendering.buildStreamingRevealText(grown);
  assert.equal(
    arrived.startsWith(existing),
    true,
    "after absorbing, the existing text must stay visible instead of restarting from zero"
  );
  assert.equal(
    arrived.length,
    existing.length,
    "absorbing leaves the reveal progress exactly at the absorbed length"
  );
}


function assertLegacyWebProcessPanelMapsToWebSearch(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const layout = rendering.buildMetaLayout({
    id: "assistant-legacy",
    role: "assistant",
    text: "最终回答",
    createdAt: Date.now(),
    status: "done",
    metaPanels: [
      {
        kind: "web-process",
        label: "联网过程",
        text: "正在搜索",
        sources: [
          {
            title: "历史来源",
            url: "https://example.com/legacy"
          }
        ]
      }
    ]
  });

  assert.equal(layout.panels.length, 1, "legacy web-process panel should still render one grouped module");
  assert.equal(layout.panels[0].kind, "group:web-search");
  assert.equal(layout.panels[0].label, "联网搜索");
  assert.equal(layout.panels[0].sections?.[0]?.label, "联网过程");
  assert.equal(layout.panels[0].sections?.[0]?.text, "正在搜索");
}

function assertReasoningFallbackLabelIsHidden(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const layout = rendering.buildMetaLayout({
    id: "assistant-2",
    role: "assistant",
    text: "最终回答",
    reasoningText: "这是正常的思考内容。",
    createdAt: Date.now(),
    status: "done",
    metaPanels: []
  });

  assert.equal(layout.panels.length, 1, "reasoning-only assistant reply should still render one deep thinking panel");
  assert.equal(layout.panels[0].label, "深度思考");
  assert.equal(layout.panels[0].sections?.[0]?.label ?? "", "", "reasoning-only step should not inject a fallback subheading");

  const bodyEl = createMockElement();
  rendering.renderMetaPanelBody(bodyEl, layout.panels[0]);

  const renderedLabels = [];
  const stack = [...bodyEl.children];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node) {
      continue;
    }
    if (node.classes.includes("sidet-message-meta-panel-step-label")) {
      renderedLabels.push(node.textContent);
    }
    stack.unshift(...node.children);
  }

  assert.deepEqual(renderedLabels, [], "reasoning-only panel should not render a visible fallback label");
}

function assertCustomStepLabelStillRenders(module) {
  const rendering = createRenderingHarness(module.ChatViewAssistantRendering);
  const bodyEl = createMockElement();
  rendering.renderMetaPanelBody(bodyEl, {
    kind: "group:deep-thinking",
    label: "深度思考",
    sections: [
      {
        kind: "custom-step",
        label: "换个搜索词再试一次",
        text: "这一步不是泛标签，应该继续显示。"
      }
    ]
  });

  const renderedLabels = [];
  const stack = [...bodyEl.children];
  while (stack.length > 0) {
    const node = stack.shift();
    if (!node) {
      continue;
    }
    if (node.classes.includes("sidet-message-meta-panel-step-label")) {
      renderedLabels.push(node.textContent);
    }
    stack.unshift(...node.children);
  }

  assert.deepEqual(renderedLabels, ["换个搜索词再试一次"], "custom step labels should still render");
}

function assertProcessStreamOrder(module) {
  const message = {
    id: "assistant-stream",
    role: "assistant",
    text: "T0T1T2",
    reasoningText: "R1R2R3",
    createdAt: Date.now(),
    status: "done",
    processStreamVersion: 1,
    metaPanels: [
      {
        kind: "step-a",
        label: "搜索",
        text: "A",
        reasoningBefore: 2,
        textBefore: 2
      },
      {
        kind: "step-b",
        label: "读取",
        text: "B",
        reasoningBefore: 4,
        textBefore: 4
      }
    ]
  };

  assert.equal(module.supportsProcessStream(message), true, "new messages should use the process stream");
  const layout = module.buildProcessStreamLayout(message);
  assert.deepEqual(
    layout.events.map((event) => `${event.type}:${event.key}`),
    [
      "reasoning:reasoning-0",
      "text:text-0",
      "panel:panel:step-a",
      "reasoning:reasoning-1",
      "text:text-1",
      "panel:panel:step-b",
      "reasoning:reasoning-2"
    ],
    "reasoning, actions and text segments should stay in generation order"
  );
  assert.equal(layout.events[0].text, "R1");
  assert.equal(layout.events[1].text, "T0");
  assert.equal(layout.events[3].text, "R2");
  assert.equal(layout.events[4].text, "T1");
  assert.equal(layout.events[6].text, "R3");
  assert.equal(layout.trailingTextOffset, 4, "final answer starts after the last action");
  assert.equal(module.getAssistantDisplayText(message), "T2");

  const legacy = {
    ...message,
    processStreamVersion: undefined
  };
  assert.equal(module.supportsProcessStream(legacy), false, "old messages should keep the grouped layout");
  assert.equal(module.buildProcessStreamLayout(legacy).events.length, 0);
  assert.equal(module.getAssistantDisplayText(legacy), "T0T1T2");

  const missingBoundary = {
    ...message,
    metaPanels: [
      {
        kind: "step-a",
        label: "搜索",
        text: "A"
      }
    ]
  };
  assert.equal(
    module.supportsProcessStream(missingBoundary),
    false,
    "a panel without boundaries should fall back instead of guessing"
  );

  // 旧消息可能残留流式阶段的半截围栏；渲染前要清掉，合法代码块不能误删。
  assert.equal(
    module.stripAssistantProcessText("我先在知识库里检索一下。\n\n```"),
    "我先在知识库里检索一下。",
    "a stale hanging fence must not render as an empty code block"
  );
  assert.equal(
    module.stripAssistantProcessText("示例：\n```js\nconst a = 1;\n```"),
    "示例：\n```js\nconst a = 1;\n```",
    "a complete code block must keep its closing fence"
  );
  const staleTail = {
    id: "m-stale",
    role: "assistant",
    text: "我先在知识库里检索一下。\n\n```",
    createdAt: Date.now(),
    status: "done",
    processStreamVersion: 1,
    metaPanels: []
  };
  assert.equal(module.getAssistantDisplayText(staleTail), "我先在知识库里检索一下。");
}

/**
 * 顺序已经正确时，重排逻辑必须一次 DOM 写入都不做。
 *
 * 这是「面板内滚被拽回顶部」的根因保护：`insertBefore` 作用在已挂载节点上
 * 会先摘下再插回，展开的 `<details>` 内部 scrollTop 会归零。用真实 DOM
 * （linkedom）计数 insertBefore，能直接证伪"位置没变却搬动节点"。
 */
function assertOrderedPlacementSkipsCorrectPositions() {
  const { document } = parseHTML(
    '<div id="item"><details id="panel"></details><div id="text"></div><div id="content"></div></div>'
  );
  const item = document.getElementById("item");
  const panel = document.getElementById("panel");
  const text = document.getElementById("text");
  const content = document.getElementById("content");

  let writes = 0;
  const originalInsertBefore = item.insertBefore.bind(item);
  item.insertBefore = (...args) => {
    writes += 1;
    return originalInsertBefore(...args);
  };

  const place = (els) => {
    let cursor = content;
    for (let index = els.length - 1; index >= 0; index -= 1) {
      const wantEl = els[index];
      if (wantEl.parentElement !== item) {
        item.insertBefore(wantEl, cursor);
        cursor = wantEl;
        continue;
      }
      if (wantEl.nextElementSibling !== cursor) {
        item.insertBefore(wantEl, cursor);
      }
      cursor = wantEl;
    }
  };

  place([panel, text]);
  assert.equal(writes, 0, "an already-ordered block list must not touch the DOM");
  assert.deepEqual(
    Array.from(item.children).map((child) => child.id),
    ["panel", "text", "content"],
    "block order must stay unchanged when nothing needs moving"
  );

  // 顺序反了：要搬动，但结果必须正确。
  const { document: reversedDoc } = parseHTML(
    '<div id="item"><details id="a"></details><details id="b"></details><div id="content"></div></div>'
  );
  const reversedItem = reversedDoc.getElementById("item");
  const a = reversedDoc.getElementById("a");
  const b = reversedDoc.getElementById("b");
  const reversedContent = reversedDoc.getElementById("content");
  let reversedCursor = reversedContent;
  for (const wantEl of [a, b].reverse()) {
    if (wantEl.parentElement !== reversedItem) {
      reversedItem.insertBefore(wantEl, reversedCursor);
      reversedCursor = wantEl;
      continue;
    }
    if (wantEl.nextElementSibling !== reversedCursor) {
      reversedItem.insertBefore(wantEl, reversedCursor);
    }
    reversedCursor = wantEl;
  }
  assert.deepEqual(
    Array.from(reversedItem.children).map((child) => child.id),
    ["a", "b", "content"],
    "a wrong order must still be corrected"
  );
}

async function main() {
  try {
    const module = await loadBundledModule("src/workspace/chat-view-assistant-rendering.ts");
    assertWebSearchPanelsSplitFromDeepThinking(module);
    assertLegacyWebProcessPanelMapsToWebSearch(module);
    assertReasoningFallbackLabelIsHidden(module);
    assertCustomStepLabelStillRenders(module);
    assertOrderedPlacementSkipsCorrectPositions();
    assertStreamingRedrawAbsorbsReveal(module);
    assertMetaPanelRevealIsPaced(module);
    assertMetaPanelOpeningMidStreamKeepsArrivedText(module);
    assertMetaPanelFadeLedgersAreIsolated(module);
    assertMetaPanelIncrementalUpdateKeepsStructure(module);

    const processEventsModule = await loadBundledModule("src/workspace/assistant-process-events.ts");
    assertProcessStreamOrder(processEventsModule);
    console.log("chat meta panels logic test passed");
  } finally {
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
