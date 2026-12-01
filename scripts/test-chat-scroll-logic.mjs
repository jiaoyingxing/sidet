import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-chat-scroll-logic-"));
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

function installFakeWindow() {
  const frameQueue = [];
  const cancelled = new Set();
  const timeoutQueue = [];
  const clearedTimeouts = new Set();
  let nextFrameId = 1;
  let nextTimeoutId = 1;

  globalThis.window = {
    requestAnimationFrame(callback) {
      const id = nextFrameId++;
      frameQueue.push({ id, callback });
      return id;
    },
    cancelAnimationFrame(id) {
      cancelled.add(id);
    },
    setTimeout(callback, delay = 0) {
      const id = nextTimeoutId++;
      timeoutQueue.push({ id, callback, delay });
      return id;
    },
    clearTimeout(id) {
      clearedTimeouts.add(id);
    }
  };

  return {
    flushFrames() {
      while (frameQueue.length > 0) {
        const { id, callback } = frameQueue.shift();
        if (cancelled.has(id)) {
          continue;
        }
        callback(0);
      }
    },
    flushTimeouts() {
      timeoutQueue.sort((left, right) => left.delay - right.delay);
      while (timeoutQueue.length > 0) {
        const { id, callback } = timeoutQueue.shift();
        if (clearedTimeouts.has(id)) {
          continue;
        }
        callback();
      }
    }
  };
}

function createRendering(module, options = {}) {
  const scrollHost = {
    scrollTop: 160,
    scrollHeight: 1200,
    clientHeight: 400
  };
  let pinnedToBottom = false;
  let syncCalls = 0;

  const rendering = new module.ChatViewAssistantRendering({
    getApp: () => ({
      workspace: {
        getActiveFile: () => null
      }
    }),
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    getScrollHost: () => scrollHost,
    setScrollHostTop: (scrollTop) => {
      scrollHost.scrollTop = scrollTop;
    },
    syncScrollAffordances: () => {
      syncCalls += 1;
    },
    getScrollBottomTarget: (host = scrollHost) => Math.max(0, host.scrollHeight - host.clientHeight),
    getScrollPinnedToBottom: () => pinnedToBottom,
    setScrollPinnedToBottom: (value) => {
      pinnedToBottom = value;
    },
    getLastConversationId: () => null,
    getLastRenderedMessageCount: () => 0,
    setLastRenderedMessageCount: () => undefined,
    getMarkdownRenderGeneration: () => 0,
    buildMessageRevision: () => null,
    setLastMessageRevision: () => undefined,
    syncComposerButtons: () => undefined,
    getConversationForCurrentLeaf: () => options.conversation ?? null,
    getConversationById: () => null,
    getCurrentConversationId: () => null,
    getMessagesListEl: () => null,
    renderConversation: () => undefined,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    importWebSearchResultUrl: () => undefined
  });

  return {
    rendering,
    scrollHost,
    getPinnedToBottom: () => pinnedToBottom,
    getSyncCalls: () => syncCalls
  };
}

function createFakeContentElement() {
  return {
    textContent: "",
    ownerDocument: {
      createElement: () => createFakeContentElement()
    },
    empty() {
      this.textContent = "";
    },
    removeClass() {
      // no-op
    },
    addClass() {
      // no-op
    },
    setText(text) {
      this.textContent = text;
    },
    querySelectorAll() {
      return [];
    },
    appendChild() {
      // no-op
    }
  };
}

function assertAfterSendRestoresBottomInRaf(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom, getSyncCalls } = createRendering(module);
  let clearCalls = 0;

  const nextState = rendering.restoreMessageScroll(
    {
      conversationId: "conv-1",
      scrollTop: 160,
      pinnedToBottom: false
    },
    "conv-1",
    "conv-1:2:user:done:15:0:0",
    {
      lastConversationId: "conv-1",
      lastMessageRevision: "conv-1:1:user:done:5:0:0",
      pendingScrollIntent: "after-send"
    },
    {
      clearPendingScrollIntent: () => {
        clearCalls += 1;
      }
    }
  );

  assert.equal(nextState.lastConversationId, "conv-1");
  assert.equal(nextState.lastMessageRevision, "conv-1:2:user:done:15:0:0");
  assert.equal(clearCalls, 0, "pending scroll intent should not clear before RAF applies bottom scroll");
  assert.equal(scrollHost.scrollTop, 160, "scroll position should stay untouched before RAF runs");

  windowHarness.flushFrames();

  assert.equal(clearCalls, 1, "pending scroll intent should clear after RAF bottom scroll runs");
  assert.equal(scrollHost.scrollTop, 800, "after-send should scroll to the live bottom target");
  assert.equal(getPinnedToBottom(), true, "after-send should pin the scroll state to bottom");
  assert.equal(getSyncCalls(), 1, "after-send should resync affordances once after applying bottom scroll");
}

function assertRevealIntentSkipsBottomScroll(module) {
  installFakeWindow();
  const { rendering, scrollHost, getSyncCalls } = createRendering(module);
  let clearCalls = 0;

  const nextState = rendering.restoreMessageScroll(
    {
      conversationId: "conv-1",
      scrollTop: 160,
      pinnedToBottom: true
    },
    "conv-1",
    "conv-1:2:user:done:15:0:0",
    {
      lastConversationId: "conv-1",
      lastMessageRevision: "conv-1:1:user:done:5:0:0",
      pendingScrollIntent: "reveal-message"
    },
    {
      clearPendingScrollIntent: () => {
        clearCalls += 1;
      }
    }
  );

  assert.equal(clearCalls, 1, "reveal intent should clear immediately");
  assert.equal(scrollHost.scrollTop, 160, "reveal intent must not jump to the bottom");
  assert.equal(getSyncCalls(), 0, "reveal intent should leave scrolling to the message reveal step");
  assert.equal(nextState.lastConversationId, "conv-1");
  assert.equal(nextState.lastMessageRevision, "conv-1:2:user:done:15:0:0");
}

function assertQueueScrollIntentCancelsComposerRestore(module) {
  let composerRestoreCancelCalls = 0;
  const runtime = new module.ChatViewConversationRuntime({
    controller: {},
    leaf: {},
    assistantRendering: {},
    messageActions: {},
    getMessagesListEl: () => null,
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    resetMessageRenderComponents: () => undefined,
    renderAssistantMetaBlocks: () => undefined,
    shouldRenderAssistantMessageMarkdown: () => false,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    openWebpageAttachmentPreview: () => undefined,
    syncComposerButtons: () => undefined,
    syncLeafHeader: () => undefined,
    syncScrollAffordances: () => undefined,
    getScrollHost: () => ({ scrollTop: 0 }),
    getScrollPinnedToBottom: () => false,
    setScrollHostTop: () => undefined,
    setScrollPinnedToBottom: () => undefined,
    closeInlineSuggests: () => undefined,
    cancelComposerScrollRestore: () => {
      composerRestoreCancelCalls += 1;
    }
  });

  runtime.queueScrollIntent("after-send");

  assert.equal(composerRestoreCancelCalls, 1, "queueing explicit scroll should cancel composer restore");
}

function assertOlderAnswerVariantSwitchInvalidatesConversationRender(module) {
  const runtime = new module.ChatViewConversationRuntime({
    controller: {},
    leaf: {},
    assistantRendering: {},
    messageActions: {},
    getMessagesListEl: () => null,
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    resetMessageRenderComponents: () => undefined,
    renderAssistantMetaBlocks: () => undefined,
    shouldRenderAssistantMessageMarkdown: () => false,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    openWebpageAttachmentPreview: () => undefined,
    syncComposerButtons: () => undefined,
    syncLeafHeader: () => undefined,
    syncScrollAffordances: () => undefined,
    getScrollHost: () => ({ scrollTop: 0 }),
    getScrollPinnedToBottom: () => false,
    setScrollHostTop: () => undefined,
    setScrollPinnedToBottom: () => undefined,
    closeInlineSuggests: () => undefined,
    cancelComposerScrollRestore: () => undefined
  });
  const conversation = {
    id: "conv-variants",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      {
        id: "assistant-1",
        role: "assistant",
        text: "第二版",
        status: "done",
        answerVariants: [
          { id: "assistant-0", text: "第一版", status: "done", createdAt: 1 }
        ],
        activeAnswerVariantIndex: 1
      },
      { id: "user-2", role: "user", text: "继续", status: "done" },
      { id: "assistant-2", role: "assistant", text: "最新回答", status: "done" }
    ]
  };

  const beforeRevision = runtime.buildMessageRevision(conversation);
  const beforeOtherRevision = runtime.buildOtherMessagesRevision(conversation);
  conversation.messages[1].text = "第一版";
  conversation.messages[1].answerVariants[0].text = "第二版";
  conversation.messages[1].activeAnswerVariantIndex = 0;
  const afterRevision = runtime.buildMessageRevision(conversation);
  const afterOtherRevision = runtime.buildOtherMessagesRevision(conversation);

  assert.notEqual(afterRevision, beforeRevision, "an older answer version switch should invalidate the conversation revision");
  assert.notEqual(
    afterOtherRevision,
    beforeOtherRevision,
    "the non-latest message signature must catch version switches on older answers"
  );
  assert.equal(
    runtime.buildOtherMessagesRevision({ id: "conv-single", messages: [conversation.messages[3]] }),
    "",
    "a single-message conversation has no other-message revision"
  );
}

function assertLegacyMobileScrollCompensationsStayRemoved() {
  const composerSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view-mobile-composer.ts"),
    "utf8"
  );
  const layerSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view-mobile-composer-layer.ts"),
    "utf8"
  );
  const chatViewSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view.ts"),
    "utf8"
  );
  const css = readFileSync(path.join(rootDir, "styles.css"), "utf8");

  for (const source of [composerSource, chatViewSource]) {
    assert.doesNotMatch(
      source,
      /MobileComposerBlurScrollRestore|mobile-blur-scroll-restore/,
      "blur must not replay a delayed scrollTop compatibility chain"
    );
    assert.doesNotMatch(
      source,
      /FocusLock|focus-locked|shouldLockShortMobileComposerFocus/,
      "short conversations must not use a second focus-lock state"
    );
  }
  assert.doesNotMatch(
    composerSource,
    /getMobileFocusedReservedSpace|shouldReserveMobileFocusedComposerSpace/,
    "focused composer spacing must be derived from the active body layer, not a second reserve formula"
  );
  assert.doesNotMatch(
    composerSource,
    /mobile-toolbar|mobile-navbar|workspace-drawer\.mod-bottom|mobileBottomChromeFallback/,
    "the resting baseline must not scan private host chrome selectors"
  );
  assert.doesNotMatch(
    layerSource,
    /attachmentFocusRestoreTimers|\[80,\s*220\]/,
    "attachment return must use one focus handoff instead of timer retries"
  );
  assert.doesNotMatch(
    css,
    /is-mobile-composer-focus-locked/,
    "the retired focus-lock presentation must not remain in CSS"
  );
  assert.doesNotMatch(
    css,
    /scroll-padding-bottom:\s*var\(--sidet-composer-reserved-space\)/,
    "the message spacer must be the single reserved-space representation"
  );
}

function assertEmptyConversationRenderKeepsSendIntent(module) {
  const listEl = {
    childElementCount: 1,
    createDiv(spec) {
      const el = {
        cls: spec?.cls ?? "",
        setText() {
          return el;
        },
        createDiv() {
          return { setText() {} };
        }
      };
      return el;
    },
    empty() {
      // no-op
    }
  };
  const runtime = new module.ChatViewConversationRuntime({
    controller: {},
    leaf: {},
    assistantRendering: { release: () => undefined },
    messageActions: {},
    getMessagesListEl: () => listEl,
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    resetMessageRenderComponents: () => undefined,
    renderAssistantMetaBlocks: () => undefined,
    shouldRenderAssistantMessageMarkdown: () => false,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    openWebpageAttachmentPreview: () => undefined,
    syncComposerButtons: () => undefined,
    syncLeafHeader: () => undefined,
    syncScrollAffordances: () => undefined,
    getScrollHost: () => ({ scrollTop: 0 }),
    getScrollPinnedToBottom: () => false,
    setScrollHostTop: () => undefined,
    setScrollPinnedToBottom: () => undefined,
    closeInlineSuggests: () => undefined,
    cancelComposerScrollRestore: () => undefined
  });

  runtime.queueScrollIntent("after-send");
  assert.equal(runtime.getPendingScrollIntent(), "after-send", "fixture should hold the send intent");

  // 新对话的首条消息：控制器先建会话，此时还没落消息，渲染的是空态。
  // 这次空态渲染不能把发送意图清掉，否则消息落下时只剩 follow-latest，
  // 首条消息不会跟到底部（2026-11-29 iPhone 实测）。
  runtime.renderEmptyState("这个对话还是空的。发第一条消息开始。", {
    conversationId: "conv-new",
    messageRevision: "conv-new:empty"
  });

  assert.equal(
    runtime.getPendingScrollIntent(),
    "after-send",
    "an empty-conversation render inside the send window must keep the send intent"
  );
}

function assertPinnedRefreshRespectsFollowIntent(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);

  rendering.holdBottomFollowIntent(1200);
  assert.equal(getPinnedToBottom(), true, "holding the intent must pin the bottom");

  // 真机键盘收起的收口会调用 updatePinnedToBottom()：此时流式正文已经长高，
  // 一帧之内离底距离必然超过阈值。这个刷新只看几何、不看意图，就会把发送
  // 窗口内的贴底锁翻成 false，回答继续增长便不再跟随（2026-11-29 iPhone 实测：
  // 键盘收起后回复往下跑，屏幕不动）。
  scrollHost.scrollHeight = 1800;
  const isPinned = rendering.updatePinnedToBottom(40);

  assert.equal(
    isPinned,
    true,
    "a pinned refresh inside the follow window must not unpin a follow that is still in progress"
  );
  assert.equal(
    getPinnedToBottom(),
    true,
    "the geometry-only refresh must respect the still-valid follow intent"
  );

  // 意图过期后，几何刷新必须恢复正常语义：离底就是没贴着底。
  rendering.releaseBottomFollowIntent();
  const afterRelease = rendering.updatePinnedToBottom(40);
  assert.equal(afterRelease, false, "after the intent expires a far-from-bottom refresh must unpin");
  assert.equal(getPinnedToBottom(), false, "the pin must follow live geometry again once intent is gone");

  windowHarness.flushFrames();
}

function assertSendIntentSurvivesComposerBlur(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);

  rendering.restoreMessageScroll(
    {
      conversationId: "conv-1",
      scrollTop: 200,
      pinnedToBottom: false
    },
    "conv-1",
    "conv-1:2:user:done:15:0:0",
    {
      lastConversationId: "conv-1",
      lastMessageRevision: "conv-1:1:user:done:5:0:0",
      pendingScrollIntent: "after-send"
    },
    {
      clearPendingScrollIntent: () => undefined
    }
  );
  windowHarness.flushFrames();
  assert.equal(getPinnedToBottom(), true, "fixture should be pinned after the send scroll");

  // 键盘聚焦时发送：键盘随发送收起，composer 必然失焦。失焦路径上的
  // releaseBottomFollowIntent() 不得把发送窗口内的贴底意图一起取消，
  // 否则紧随其后的布局滚动又把 pin 翻掉，回答增长不再跟随。
  rendering.releaseBottomFollowIntentFromBlur();
  scrollHost.scrollTop = 770;
  assert.equal(
    rendering.handleScroll(770),
    true,
    "the send follow intent must survive the composer blur that comes with the keyboard closing"
  );
  assert.equal(
    getPinnedToBottom(),
    true,
    "composer blur during the send window must not unpin the send follow"
  );

  // 用户真实手势仍然必须立即解除，键盘聚焦与否都不改变这一点。
  rendering.releaseBottomFollowIntent();
  scrollHost.scrollTop = 100;
  assert.equal(
    rendering.handleScroll(100),
    false,
    "an explicit gesture release must still end the send follow"
  );
}

function assertAfterSendKeepsFollowingThroughLayoutScrolls(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);

  const nextState = rendering.restoreMessageScroll(
    {
      conversationId: "conv-1",
      scrollTop: 300,
      pinnedToBottom: false
    },
    "conv-1",
    "conv-1:2:user:done:15:0:0",
    {
      lastConversationId: "conv-1",
      lastMessageRevision: "conv-1:1:user:done:5:0:0",
      pendingScrollIntent: "after-send"
    },
    {
      clearPendingScrollIntent: () => undefined
    }
  );

  assert.equal(nextState.lastConversationId, "conv-1");
  windowHarness.flushFrames();
  assert.equal(scrollHost.scrollTop, 800, "after-send should land on the live bottom target first");
  assert.equal(getPinnedToBottom(), true, "after-send should pin the scroll state");
  rendering.resetContentHeightBaseline();

  // 手机端发送过渡期，键盘 / 留白 / spacer 还会继续改内容高度并产生布局滚动；
  // 它们不是用户滚动，不得把刚建立的贴底意图翻掉，否则回答长高后不再跟随。
  scrollHost.scrollTop = 760;
  assert.equal(
    rendering.handleScroll(760),
    true,
    "layout-induced scrolls right after an after-send scroll must not be treated as user scrolling"
  );
  assert.equal(getPinnedToBottom(), true, "the send follow intent must survive the layout scroll");

  // 发送会连续触发多次整段重绘（用户消息一次、assistant 占位一次），每次
  // renderConversation 都会先 release() 再重新请求回底；中间那次 release
  // 不能把仍在有效期内的贴底意图清掉，否则紧随其后的布局滚动又能翻掉 pin。
  rendering.release();
  scrollHost.scrollTop = 730;
  assert.equal(
    rendering.handleScroll(730),
    true,
    "a mid-send rerender must not drop the still-valid send follow intent"
  );
  assert.equal(
    getPinnedToBottom(),
    true,
    "release() during the send window must not clear the follow intent"
  );

  windowHarness.flushFrames();
  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();
  assert.equal(
    scrollHost.scrollTop,
    1280,
    "the first content growth after send must anchor to the settled bottom"
  );

  rendering.releaseBottomFollowIntent();
  scrollHost.scrollTop = 120;
  assert.equal(
    rendering.handleScroll(120),
    false,
    "a real gesture after the send window must still release the follow intent"
  );
}

function assertFollowLatestUsesSnapshotPinnedState(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom, getSyncCalls } = createRendering(module);
  scrollHost.scrollTop = 0;

  const nextState = rendering.restoreMessageScroll(
    {
      conversationId: "conv-1",
      scrollTop: 876,
      pinnedToBottom: true
    },
    "conv-1",
    "conv-1:6:assistant:streaming:0:0:0",
    {
      lastConversationId: "conv-1",
      lastMessageRevision: "conv-1:5:user:done:15:0:0",
      pendingScrollIntent: "none"
    },
    {
      clearPendingScrollIntent: () => undefined
    }
  );

  assert.equal(nextState.lastConversationId, "conv-1");
  assert.equal(nextState.lastMessageRevision, "conv-1:6:assistant:streaming:0:0:0");

  windowHarness.flushFrames();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    800,
    "full rerender should still snap back to bottom when snapshot says the user was pinned before render"
  );
  assert.equal(getPinnedToBottom(), true, "follow-latest should keep pinned state true after rerender");
  assert.ok(getSyncCalls() >= 1, "follow-latest should resync affordances after restoring bottom");
}

async function assertManagedConversationRenderOwnsScrollRestoration(module) {
  const windowHarness = installFakeWindow();
  const scrollHost = {
    scrollTop: 0,
    scrollHeight: 1200,
    clientHeight: 400
  };
  const setScrollCalls = [];

  const rendering = new module.ChatViewAssistantRendering({
    getApp: () => ({
      workspace: {
        getActiveFile: () => null
      }
    }),
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    getScrollHost: () => scrollHost,
    setScrollHostTop: (scrollTop) => {
      setScrollCalls.push(scrollTop);
      scrollHost.scrollTop = scrollTop;
    },
    syncScrollAffordances: () => undefined,
    getScrollBottomTarget: (host = scrollHost) => Math.max(0, host.scrollHeight - host.clientHeight),
    getScrollPinnedToBottom: () => false,
    setScrollPinnedToBottom: () => undefined,
    getLastConversationId: () => "conv-1",
    getLastRenderedMessageCount: () => 2,
    setLastRenderedMessageCount: () => undefined,
    getMarkdownRenderGeneration: () => 1,
    buildMessageRevision: () => "rev-1",
    setLastMessageRevision: () => undefined,
    syncComposerButtons: () => undefined,
    getConversationForCurrentLeaf: () => null,
    getConversationById: () => null,
    getCurrentConversationId: () => "conv-1",
    getMessagesListEl: () => null,
    renderConversation: () => undefined,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    importWebSearchResultUrl: () => undefined
  });

  await rendering.renderAssistantMarkdown(createFakeContentElement(), "hello", {}, {
    conversationId: "conv-1",
    renderGeneration: 1,
    managedScrollRestore: true
  });
  windowHarness.flushFrames();

  assert.deepEqual(
    setScrollCalls,
    [],
    "full conversation render should not let markdown renderer replay its own preserved scroll snapshot"
  );
}

async function assertPatchedAssistantRenderCanStillRestorePreservedScroll(module) {
  const windowHarness = installFakeWindow();
  const scrollHost = {
    scrollTop: 0,
    scrollHeight: 1200,
    clientHeight: 400
  };
  const setScrollCalls = [];

  const rendering = new module.ChatViewAssistantRendering({
    getApp: () => ({
      workspace: {
        getActiveFile: () => null
      }
    }),
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    getScrollHost: () => scrollHost,
    setScrollHostTop: (scrollTop) => {
      setScrollCalls.push(scrollTop);
      scrollHost.scrollTop = scrollTop;
    },
    syncScrollAffordances: () => undefined,
    getScrollBottomTarget: (host = scrollHost) => Math.max(0, host.scrollHeight - host.clientHeight),
    getScrollPinnedToBottom: () => false,
    setScrollPinnedToBottom: () => undefined,
    getLastConversationId: () => "conv-1",
    getLastRenderedMessageCount: () => 2,
    setLastRenderedMessageCount: () => undefined,
    getMarkdownRenderGeneration: () => 1,
    buildMessageRevision: () => "rev-1",
    setLastMessageRevision: () => undefined,
    syncComposerButtons: () => undefined,
    getConversationForCurrentLeaf: () => null,
    getConversationById: () => ({
      id: "conv-1",
      messages: [{ id: "msg-1", status: "done" }]
    }),
    getCurrentConversationId: () => "conv-1",
    getMessagesListEl: () => null,
    renderConversation: () => undefined,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    importWebSearchResultUrl: () => undefined
  });

  await rendering.renderAssistantMarkdown(createFakeContentElement(), "hello", {}, {
    conversationId: "conv-1",
    renderGeneration: 1,
    messageId: "msg-1"
  });
  windowHarness.flushFrames();

  assert.deepEqual(
    setScrollCalls,
    [0],
    "patched assistant render should keep its local preserved-scroll replay behavior"
  );
}

function assertPinnedContentGrowthFollowsBottom(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    1280,
    "expanded content must keep a pinned reader on the new bottom"
  );
  assert.equal(getPinnedToBottom(), true, "content growth must leave the reader pinned");
}

function assertUnpinnedContentGrowthKeepsReadingPosition(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 300;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), false, "fixture should start away from the bottom");

  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    300,
    "content growth must not pull a reader who is not pinned back to the bottom"
  );
  assert.equal(getPinnedToBottom(), false, "content growth must not change an unpinned reader state");
}

/**
 * 用户在过程面板 / 来源 footer / 写入卡差异区里翻阅时，外层页面不能继续
 * 被新内容推着走。这里验证"暂停跟随"而不是"取消贴底"：
 * 暂停期间内容长高不移动页面；离开阅读区后恢复跟随；显式回底始终不受限。
 */
function assertInnerScrollReadingPausesOuterFollow(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  rendering.pauseBottomFollowForInnerScroll();
  assert.equal(rendering.isInnerScrollReading(), true, "the reading state must be observable");

  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();
  rendering.requestBottomFollow("smooth");
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    800,
    "content growth must not move the page while the user reads an inner scroll area"
  );
  assert.equal(
    getPinnedToBottom(),
    true,
    "pausing follow must not cancel the bottom pin, otherwise the state cannot recover"
  );

  // 离开阅读区：下一次增长恢复跟随。
  rendering.resumeBottomFollowAfterInnerScroll();
  assert.equal(rendering.isInnerScrollReading(), false);

  scrollHost.scrollHeight = 1720;
  rendering.handleContentResize();
  windowHarness.flushFrames();
  assert.equal(
    scrollHost.scrollTop,
    1320,
    "follow must resume once the user leaves the inner scroll area"
  );

  // 显式回底不受阅读状态限制。
  rendering.pauseBottomFollowForInnerScroll();
  scrollHost.scrollHeight = 2000;
  rendering.requestBottomFollow("instant");
  assert.equal(
    scrollHost.scrollTop,
    1600,
    "an explicit jump to bottom must ignore the inner reading pause"
  );
  assert.equal(rendering.isInnerScrollReading(), false, "explicit jump to bottom must end the reading pause");
}

function assertContentShrinkAnchorsBottomSynchronously(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  scrollHost.scrollHeight = 1000;
  rendering.handleContentResize();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    600,
    "shrinking content at the bottom must keep the bottom edge anchored"
  );
  assert.equal(getPinnedToBottom(), true, "content shrink must not change the reader state");
}

function assertSuppressedContentGrowthDoesNotFollowBottom(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  rendering.suppressContentResizeFollow(500);
  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    800,
    "a suppressed manual toggle must keep the current scroll position"
  );
  assert.equal(getPinnedToBottom(), true, "suppression must not flip the reader state");
}

function assertBottomFollowIntentSurvivesLayoutScrollEvents(module) {
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.holdBottomFollowIntent(900);
  assert.equal(getPinnedToBottom(), true, "holding the intent must pin the bottom");

  // 内容展开 / 版本切换时浏览器夹紧产生的滚动事件与任何程序化写入都不匹配，
  // 但它们不是用户滚动，不得把贴底意图翻掉。
  scrollHost.scrollTop = 40;
  assert.equal(
    rendering.handleScroll(40),
    true,
    "layout-induced scrolls must be swallowed while the intent is held"
  );
  assert.equal(getPinnedToBottom(), true, "the pin must survive layout scrolls");

  rendering.releaseBottomFollowIntent();
  scrollHost.scrollTop = 120;
  assert.equal(
    rendering.handleScroll(120),
    false,
    "after a real gesture the scroll must be treated as a user scroll"
  );
}

function assertContentGrowthAnchorsBottomSynchronously(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();

  assert.equal(
    scrollHost.scrollTop,
    1280,
    "content growth at the bottom must anchor synchronously so the bottom bar never moves"
  );
  windowHarness.flushFrames();
  assert.equal(
    scrollHost.scrollTop,
    1280,
    "the synchronous anchor must not leave a queued follow behind"
  );

  rendering.release();
  assert.equal(
    scrollHost.scrollTop,
    1280,
    "release after anchoring must not move the view"
  );
}

/**
 * 点开可展开内容不是滚动手势。
 *
 * 回归形态：指针按下 / 抬起把 `userScrollGesture` 置位，展开动画期间的
 * `ResizeObserver` 回调全部让位，底部先被新内容顶出去，动画结束才补锚定，
 * 观感就是底栏 / 操作排闪一下。点击没有产生任何滚动位移，不应进入手势让位。
 */
function assertTapDoesNotPauseExpansionAnchor(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  // 一次轻点：按下、抬起，没有任何滚动位移。
  rendering.armPointerScrollGesture("touch", 1, 100, 500);
  assert.equal(
    rendering.isUserScrollGestureActive(),
    false,
    "a pointer down alone must not suppress automatic follow"
  );
  rendering.endUserScrollGesture();
  assert.equal(
    rendering.isUserScrollGestureActive(),
    false,
    "a tap must leave the scroll gesture inactive"
  );

  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();

  assert.equal(
    scrollHost.scrollTop,
    1280,
    "a tap that expands content must still anchor the bottom in the same frame"
  );
  assert.equal(
    getPinnedToBottom(),
    true,
    "a tap must not leave the reader unpinned"
  );
  windowHarness.flushFrames();
}

/**
 * 指针的小幅抖动仍是点击，纵移超过阈值才算拖动。
 */
function assertPointerSlopSeparatesTapFromDrag(module) {
  const windowHarness = installFakeWindow();
  const { rendering } = createRendering(module);
  rendering.armPointerScrollGesture("mouse", 1, 100, 500);

  assert.equal(
    rendering.notifyPointerScrollMotion(1, 100, 497, 1),
    false,
    "a few pixels of pointer jitter must stay a tap"
  );
  assert.equal(rendering.isUserScrollGestureActive(), false);

  assert.equal(
    rendering.notifyPointerScrollMotion(1, 100, 490, 1),
    true,
    "a real vertical drag must activate the scroll gesture"
  );
  assert.equal(rendering.isUserScrollGestureActive(), true);

  rendering.endUserScrollGesture();
  windowHarness.flushTimeouts();
  assert.equal(rendering.isUserScrollGestureActive(), false);

  // 鼠标在宿主外抬起会漏掉 pointerup：下一次悬停 buttons=0 必须清掉候选，
  // 否则之后一次普通悬停会按旧起点误判成拖动。
  rendering.armPointerScrollGesture("mouse", 2, 100, 500);
  assert.equal(
    rendering.notifyPointerScrollMotion(2, 100, 400, 0),
    false,
    "a hover without a pressed button must clear the stale pointer candidate"
  );
  assert.equal(
    rendering.notifyPointerScrollMotion(2, 100, 400, 1),
    false,
    "a cleared candidate must not activate from a later move"
  );
  assert.equal(rendering.isUserScrollGestureActive(), false);
}

/**
 * 流式期间用户点开过程面板 / 来源：生长来自一次布局动作，必须同帧锚定。
 * 只按"末条是否流式"判断会让这段生长改走连续跟随，底栏先被顶出去再追回来。
 */
function assertUserToggleGrowthAnchorsWhileStreaming(module) {
  const windowHarness = installFakeWindow();
  const streamingConversation = {
    id: "conv-stream",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
    ]
  };
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module, {
    conversation: streamingConversation
  });
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  rendering.holdBottomFollowIntent(1200);
  rendering.holdContentGrowthAnchor(1200);
  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();

  assert.equal(
    scrollHost.scrollTop,
    1280,
    "user-expanded growth must anchor in the same frame even while the last message streams"
  );
  windowHarness.flushFrames();
  assert.equal(
    scrollHost.scrollTop,
    1280,
    "the action anchor must not leave a queued smooth follow behind"
  );
}

/**
 * 对照组：没有用户动作窗口时，流式长高仍走连续跟随，不得退回同帧硬跳。
 */
function assertStreamingGrowthStillUsesContinuousFollow(module) {
  const windowHarness = installFakeWindow();
  const streamingConversation = {
    id: "conv-stream",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
    ]
  };
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module, {
    conversation: streamingConversation
  });
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();

  assert.equal(
    scrollHost.scrollTop,
    800,
    "streaming text growth must not hard-jump to the new bottom"
  );
  windowHarness.flushFrames();
  assert.equal(
    scrollHost.scrollTop,
    1280,
    "the continuous follow loop must still reach the new bottom"
  );
}

function assertKeyboardPresentationAnchorsBottomSynchronously(module) {
  const windowHarness = installFakeWindow();
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module);
  scrollHost.scrollTop = 0;
  scrollHost.scrollHeight = 1500;
  scrollHost.clientHeight = 400;
  rendering.holdBottomFollowIntent(600);
  rendering.requestBottomFollow("smooth");

  scrollHost.scrollHeight = 1700;
  rendering.anchorBottomForKeyboardPresentation();
  assert.equal(
    scrollHost.scrollTop,
    1300,
    "a keyboard reserved-space change must land on the new bottom in the same call"
  );
  assert.equal(getPinnedToBottom(), true);
  windowHarness.flushFrames();
  assert.equal(
    scrollHost.scrollTop,
    1300,
    "the rigid keyboard anchor must cancel the queued smooth follow"
  );
  rendering.release();
}

/**
 * 流式期间用户不贴底、自由上下滚动时，页面不能被每批内容的刷新拉回原位。
 *
 * 旧行为：连续跟随只判断 `pinnedToBottom`，而 pin 是"离底 ≤ 阈值"的几何量。
 * 用户在流式内容里上滑，只要还没滑出阈值，或者上一批增长刚把 pin 设回 true，
 * 跟随就会照常每帧写 `scrollTop`：手指往上带、代码往下拉，两边逐帧互相抵消，
 * 表现为用户报的「整个屏幕高频颤动、幅度渐小」。松手后原生惯性还在，也一样。
 */
function assertStreamingGrowthDoesNotFightAnUnpinnedReader(module) {
  const windowHarness = installFakeWindow();
  const streamingConversation = {
    id: "conv-stream",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
    ]
  };
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module, {
    conversation: streamingConversation
  });
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  // 用户上滑离开底部：几何上已经不在底，pin 随之翻成 false。
  scrollHost.scrollTop = 400;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), false, "an upward gesture must unpin the reader");

  // 之后的流式增长不得把读者拽回去，也不得留下任何排队中的跟随帧。
  scrollHost.scrollHeight = 1680;
  rendering.handleContentResize();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    400,
    "streaming growth must not move a reader who scrolled away from the bottom"
  );
  assert.equal(
    getPinnedToBottom(),
    false,
    "streaming growth must not silently re-pin a reader who left the bottom"
  );
}

/**
 * 用户手势必须立刻打断正在跑的跟随闭环。
 *
 * 旧行为：用户触摸只解除「贴底意图窗口」，`bottomFollowFrame` 这一串帧不取消。
 * 手势期间跟随继续每帧写 `scrollTop`，与手指位移互相抵消；松手后原生惯性
 * 仍带着速度，跟随继续反着写，形成幅度衰减的高频颤动。
 */
function assertUserGestureCancelsRunningBottomFollow(module) {
  const windowHarness = installFakeWindow();
  const streamingConversation = {
    id: "conv-stream",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
    ]
  };
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module, {
    conversation: streamingConversation
  });
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  // 一批内容长高，跟随开始逐帧追底。
  scrollHost.scrollHeight = 2000;
  rendering.handleContentResize();
  assert.equal(getPinnedToBottom(), true, "fixture should be following the growth");

  // 跟随闭环已排入下一帧；这时用户手指落下（真实手势）。
  rendering.releaseBottomFollowIntent();
  const topWhenGestureStarted = scrollHost.scrollTop;
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    topWhenGestureStarted,
    "a real gesture must cancel the running follow instead of letting it keep writing scrollTop"
  );
}

/**
 * 流式刷新不得回写"发起渲染时"的滚动位置。
 *
 * 这是"不贴底也会震"的那条路径：滚动事件会经
 * `refreshStreamingMarkdownAfterScroll()` 反过来触发一次流式刷新，而刷新收尾
 * 会把 `scrollTop` 拉回发起渲染那一刻的值。用户每滚一点就被拉回几十毫秒前
 * 的位置，下一次滚动事件再触发一次同样的回写——手指和代码逐帧互相扳，就是
 * 整屏高频颤动。正文只往末尾追加，不会改变上方已读内容的坐标，不需要回写。
 */
async function assertStreamingMarkdownRenderDoesNotRestoreStaleScroll(module) {
  const windowHarness = installFakeWindow();
  const scrollHost = {
    scrollTop: 400,
    scrollHeight: 2000,
    clientHeight: 400
  };
  let pinnedToBottom = false;
  const setScrollCalls = [];
  const rendering = new module.ChatViewAssistantRendering({
    getApp: () => ({
      workspace: {
        getActiveFile: () => null
      }
    }),
    addChild: () => undefined,
    trackMessageRenderComponent: () => undefined,
    getScrollHost: () => scrollHost,
    setScrollHostTop: (scrollTop) => {
      setScrollCalls.push(scrollTop);
      scrollHost.scrollTop = scrollTop;
    },
    syncScrollAffordances: () => undefined,
    getScrollBottomTarget: (host = scrollHost) => Math.max(0, host.scrollHeight - host.clientHeight),
    getScrollPinnedToBottom: () => pinnedToBottom,
    setScrollPinnedToBottom: (value) => {
      pinnedToBottom = value;
    },
    getLastConversationId: () => "conv-stream",
    getLastRenderedMessageCount: () => 2,
    setLastRenderedMessageCount: () => undefined,
    getMarkdownRenderGeneration: () => 1,
    buildMessageRevision: () => "rev-1",
    setLastMessageRevision: () => undefined,
    syncComposerButtons: () => undefined,
    getConversationForCurrentLeaf: () => null,
    getConversationById: () => ({
      id: "conv-stream",
      messages: [
        { id: "user-1", role: "user", text: "问题", status: "done" },
        { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
      ]
    }),
    getCurrentConversationId: () => "conv-stream",
    getMessagesListEl: () => null,
    renderConversation: () => undefined,
    setPlainMessageContent: () => undefined,
    renderInlineToolAction: () => undefined,
    importWebSearchResultUrl: () => undefined
  });

  await rendering.renderAssistantMarkdown(createFakeContentElement(), "正在输出更多内容", {}, {
    conversationId: "conv-stream",
    renderGeneration: 1,
    messageId: "assistant-1",
    requireStreaming: true,
    staged: true,
    streaming: true
  });

  // 渲染期间用户又往上滑了一小段。真机上每批刷新只隔几十毫秒，手指在这段
  // 时间里本来也只移动几十像素——正好落在"偏差 ≤ 48px 就回写"这个窗口里，
  // 这才是每帧都被拉回去的实际形态。
  scrollHost.scrollTop = 380;
  windowHarness.flushFrames();

  assert.deepEqual(
    setScrollCalls,
    [],
    "a streaming refresh must not write scrollTop at all; the reader owns the position"
  );
  assert.equal(
    scrollHost.scrollTop,
    380,
    "the position written by the gesture must survive the streaming refresh"
  );
}

/**
 * 手势期间（含松手后的原生惯性）不得重启自动跟随。
 *
 * 用户按住底部慢慢上滑时，内容还在长高。若只在手势开始那一刻取消跟随、随后
 * 又让增长重新发起跟随，就变成"用户拉一点、跟随推回去一点"的逐帧对冲；这
 * 正是用户报的整屏颤动。手势状态必须覆盖整段惯性，直到位移真正静止。
 */
function assertStreamingGrowthStaysPutDuringUserGesture(module) {
  const windowHarness = installFakeWindow();
  const streamingConversation = {
    id: "conv-stream",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
    ]
  };
  const { rendering, scrollHost, getPinnedToBottom } = createRendering(module, {
    conversation: streamingConversation
  });
  rendering.resetContentHeightBaseline();
  scrollHost.scrollTop = 800;
  rendering.updatePinnedToBottom(40);
  assert.equal(getPinnedToBottom(), true, "fixture should start pinned at the bottom");

  // 手指落下开始上滑。
  rendering.releaseBottomFollowIntent();
  assert.equal(rendering.isUserScrollGestureActive(), true, "a real gesture must be tracked");
  const topWhenGestureStarted = scrollHost.scrollTop;

  // 手势期间又来了一批内容：不得把它推回去。
  scrollHost.scrollHeight = 2000;
  rendering.handleContentResize();
  windowHarness.flushFrames();

  assert.equal(
    scrollHost.scrollTop,
    topWhenGestureStarted,
    "content growth during a gesture must not pull the page back"
  );

  // 显式回底（点"回到底部"）必须能立刻接管位置，不被手势状态挡住。
  scrollHost.scrollHeight = 2200;
  rendering.requestBottomFollow("instant");
  assert.equal(
    scrollHost.scrollTop,
    1800,
    "an explicit jump to bottom must still work while the gesture state is set"
  );
}

/**
 * 手势的结束只由抬手决定；按住期间不因静默而过期。
 *
 * 按下只记录候选，真正拖动超过阈值才进入手势；进入后按住不动 160ms 也不得
 * 自动结束，否则下一批内容增长会重新发起跟随，用户此时一拖动又开始逐帧对冲。
 * 滚轮没有抬手事件，所以它不进入"按住"，只靠静默窗口结束——这一条保证滚轮
 * 不会把跟随永久停掉。
 */
function assertGestureEndOnlyOnRelease(module) {
  const windowHarness = installFakeWindow();
  const streamingConversation = {
    id: "conv-stream",
    messages: [
      { id: "user-1", role: "user", text: "问题", status: "done" },
      { id: "assistant-1", role: "assistant", text: "正在输出", status: "streaming" }
    ]
  };
  const { rendering } = createRendering(module, { conversation: streamingConversation });

  // 只按下：候选状态不产生手势让位，静默窗口到期也不应发生。
  rendering.armPointerScrollGesture("touch", 1, 100, 500);
  windowHarness.flushTimeouts();
  assert.equal(
    rendering.isUserScrollGestureActive(),
    false,
    "holding a finger down without moving must not suppress automatic follow"
  );

  // 真正拖动超过阈值：进入手势；按住期间不因静默窗口结束。
  assert.equal(
    rendering.notifyPointerScrollMotion(1, 100, 480, 1),
    true,
    "crossing the scroll slop must activate the gesture"
  );
  windowHarness.flushTimeouts();
  assert.equal(
    rendering.isUserScrollGestureActive(),
    true,
    "holding a finger down must keep the gesture active past the idle window"
  );

  // 抬手后才交给静默窗口，到期结束。
  rendering.endUserScrollGesture();
  windowHarness.flushTimeouts();
  assert.equal(
    rendering.isUserScrollGestureActive(),
    false,
    "releasing the finger must let the idle window end the gesture"
  );

  // 滚轮只有 release，没有按住：静默窗口到期必须自行结束，否则跟随永久停摆。
  rendering.releaseBottomFollowIntent();
  windowHarness.flushTimeouts();
  assert.equal(
    rendering.isUserScrollGestureActive(),
    false,
    "wheel scrolling has no pointerup, so the idle window must end the gesture on its own"
  );
}

async function main() {
  try {
    const assistantRenderingModule = await loadBundledModule("src/workspace/chat-view-assistant-rendering.ts");
    const conversationRuntimeModule = await loadBundledModule("src/workspace/chat-view-conversation-runtime.ts");
    await assertStreamingMarkdownRenderDoesNotRestoreStaleScroll(assistantRenderingModule);
    assertAfterSendRestoresBottomInRaf(assistantRenderingModule);
    assertAfterSendKeepsFollowingThroughLayoutScrolls(assistantRenderingModule);
    assertSendIntentSurvivesComposerBlur(assistantRenderingModule);
    assertPinnedRefreshRespectsFollowIntent(assistantRenderingModule);
    assertFollowLatestUsesSnapshotPinnedState(assistantRenderingModule);
    assertRevealIntentSkipsBottomScroll(assistantRenderingModule);
    assertPinnedContentGrowthFollowsBottom(assistantRenderingModule);
    assertUnpinnedContentGrowthKeepsReadingPosition(assistantRenderingModule);
    assertContentShrinkAnchorsBottomSynchronously(assistantRenderingModule);
    assertSuppressedContentGrowthDoesNotFollowBottom(assistantRenderingModule);
    assertInnerScrollReadingPausesOuterFollow(assistantRenderingModule);
    assertContentGrowthAnchorsBottomSynchronously(assistantRenderingModule);
    assertTapDoesNotPauseExpansionAnchor(assistantRenderingModule);
    assertPointerSlopSeparatesTapFromDrag(assistantRenderingModule);
    assertUserToggleGrowthAnchorsWhileStreaming(assistantRenderingModule);
    assertStreamingGrowthStillUsesContinuousFollow(assistantRenderingModule);
    assertKeyboardPresentationAnchorsBottomSynchronously(assistantRenderingModule);
    assertBottomFollowIntentSurvivesLayoutScrollEvents(assistantRenderingModule);
    assertStreamingGrowthDoesNotFightAnUnpinnedReader(assistantRenderingModule);
    assertUserGestureCancelsRunningBottomFollow(assistantRenderingModule);
    assertStreamingGrowthStaysPutDuringUserGesture(assistantRenderingModule);
    assertGestureEndOnlyOnRelease(assistantRenderingModule);
    assertQueueScrollIntentCancelsComposerRestore(conversationRuntimeModule);
    assertEmptyConversationRenderKeepsSendIntent(conversationRuntimeModule);
    assertOlderAnswerVariantSwitchInvalidatesConversationRender(conversationRuntimeModule);
    assertLegacyMobileScrollCompensationsStayRemoved();
    await assertManagedConversationRenderOwnsScrollRestoration(assistantRenderingModule);
    await assertPatchedAssistantRenderCanStillRestorePreservedScroll(assistantRenderingModule);
    console.log("chat scroll logic test passed");
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
