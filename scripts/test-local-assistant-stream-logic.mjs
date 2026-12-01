import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

if (typeof globalThis.window === "undefined") {
  globalThis.window = globalThis;
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-local-assistant-stream-"));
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

function createStoreHarness() {
  const conversation = {
    id: "conversation-1",
    title: "测试对话",
    createdAt: 1,
    updatedAt: 1,
    isPinned: false,
    folderId: null,
    modelConfigId: "model-1",
    messages: []
  };

  return {
    conversation,
    hasConversation: (conversationId) => conversationId === conversation.id,
    appendUserMessage: async (_conversationId, text, _attachments, options = {}) => {
      const message = {
        id: `user-${conversation.messages.length + 1}`,
        role: "user",
        text,
        createdAt: Date.now(),
        status: "done",
        knowledgeBaseRouting: options.knowledgeBaseRouting
      };
      conversation.messages.push(message);
      return message;
    },
    buildProviderMessages: () => [],
    beginAssistantMessage: async (_conversationId) => {
      const message = {
        id: `assistant-${conversation.messages.length + 1}`,
        role: "assistant",
        text: "",
        createdAt: Date.now(),
        status: "streaming"
      };
      conversation.messages.push(message);
      return message;
    },
    appendAssistantReasoningChunk: (_conversationId, messageId, chunk) => {
      const message = conversation.messages.find((item) => item.id === messageId);
      message.reasoningText = `${message.reasoningText ?? ""}${chunk}`;
    },
    updateMessageKnowledgeBaseRouting: (_conversationId, messageId, knowledgeBaseRouting) => {
      const message = conversation.messages.find((item) => item.id === messageId);
      message.knowledgeBaseRouting = knowledgeBaseRouting;
    },
    appendAssistantChunk: (_conversationId, messageId, chunk) => {
      const message = conversation.messages.find((item) => item.id === messageId);
      message.text += chunk;
    },
    appendAssistantMetaPanelChunk: () => undefined,
    replaceAssistantMetaPanelSources: () => undefined,
    finishAssistantMessage: async (_conversationId, messageId) => {
      const message = conversation.messages.find((item) => item.id === messageId);
      message.status = "done";
    },
    removeMessage: async (_conversationId, messageId) => {
      const index = conversation.messages.findIndex((item) => item.id === messageId);
      if (index >= 0) {
        conversation.messages.splice(index, 1);
      }
    },
    captureConversationSnapshot: () => null,
    restoreConversationSnapshot: async () => undefined,
    getConversation: () => conversation,
    setConversationContextSummary: async (_conversationId, summary) => {
      conversation.contextSummary = summary ?? undefined;
    },
    failAssistantMessage: async (_conversationId, messageId, errorText) => {
      const message = conversation.messages.find((item) => item.id === messageId);
      message.status = "error";
      message.text = errorText;
    }
  };
}

/**
 * 多对话 harness：每条对话各自一段消息数组，用来验证两路生成互不干扰。
 * 与单对话 harness 保持同一组方法名，session 无需区分。
 */
function createMultiConversationStore(conversationIds) {
  const conversations = new Map(
    conversationIds.map((conversationId) => [
      conversationId,
      {
        id: conversationId,
        title: conversationId,
        createdAt: 1,
        updatedAt: 1,
        isPinned: false,
        folderId: null,
        modelConfigId: "model-1",
        messages: []
      }
    ])
  );
  const requireConversation = (conversationId) => {
    const conversation = conversations.get(conversationId);
    if (!conversation) {
      throw new Error(`Missing conversation: ${conversationId}`);
    }
    return conversation;
  };
  const requireMessage = (conversationId, messageId) =>
    requireConversation(conversationId).messages.find((message) => message.id === messageId);

  return {
    conversations,
    hasConversation: (conversationId) => conversations.has(conversationId),
    appendUserMessage: async (conversationId, text) => {
      const conversation = requireConversation(conversationId);
      const message = {
        id: `${conversationId}-user-${conversation.messages.length + 1}`,
        role: "user",
        text,
        createdAt: Date.now(),
        status: "done"
      };
      conversation.messages.push(message);
      return message;
    },
    buildProviderMessages: () => [],
    beginAssistantMessage: async (conversationId) => {
      const conversation = requireConversation(conversationId);
      const message = {
        id: `${conversationId}-assistant-${conversation.messages.length + 1}`,
        role: "assistant",
        text: "",
        createdAt: Date.now(),
        status: "streaming"
      };
      conversation.messages.push(message);
      return message;
    },
    appendAssistantReasoningChunk: (conversationId, messageId, chunk) => {
      const message = requireMessage(conversationId, messageId);
      message.reasoningText = `${message.reasoningText ?? ""}${chunk}`;
    },
    appendAssistantChunk: (conversationId, messageId, chunk) => {
      const message = requireMessage(conversationId, messageId);
      message.text += chunk;
    },
    appendAssistantMetaPanelChunk: () => undefined,
    replaceAssistantMetaPanelSources: () => undefined,
    finishAssistantMessage: async (conversationId, messageId) => {
      requireMessage(conversationId, messageId).status = "done";
    },
    removeMessage: async (conversationId, messageId) => {
      const conversation = requireConversation(conversationId);
      conversation.messages = conversation.messages.filter((message) => message.id !== messageId);
    },
    captureConversationSnapshot: () => null,
    restoreConversationSnapshot: async () => undefined,
    getConversation: (conversationId) => conversations.get(conversationId) ?? null,
    setConversationContextSummary: async () => undefined,
    failAssistantMessage: async (conversationId, messageId, errorText) => {
      const message = requireMessage(conversationId, messageId);
      message.status = "error";
      message.text = errorText;
    }
  };
}

function createResolvedModelConfig() {
  return {
    id: "model-1",
    name: "测试模型",
    providerId: "siliconflow",
    providerLabel: "硅基流动",
    presetId: "siliconflow-deepseek-v3",
    model: "test-model",
    baseUrl: "https://example.com",
    reasoningEnabled: false,
    reasoningCompatibilityMode: "none"
  };
}

async function assertLocalAssistantStreamingStopsEarly(module) {
  let chunkCount = 0;
  const provider = {
    async *streamReply() {
      chunkCount += 1;
      yield { type: "content", text: "```sidet-search\nquery1: sidet\n" };
      chunkCount += 1;
      yield { type: "content", text: "reason: 查一下公开资料\n```" };
      chunkCount += 1;
      yield { type: "content", text: "\nTHIS SHOULD NOT BE CONSUMED" };
    }
  };
  const store = createStoreHarness();
  const modelConfig = createResolvedModelConfig();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  let streamedReply = null;
  await session.sendLocalAssistantTask(
    store.conversation.id,
    modelConfig,
    "测试联网流式早停",
    [],
    async (runtime) => {
      streamedReply = await runtime.streamModelReply([], {
        shouldStop: ({ contentText }) => contentText.trimEnd().endsWith("```")
      });
    }
  );

  assert.equal(chunkCount, 2, "local assistant streaming should stop as soon as the protocol block closes");
  assert.equal(streamedReply?.stoppedEarly, true, "streamed reply should report early stop");
  assert.match(streamedReply?.contentText ?? "", /sidet-search/, "streamed reply should retain the collected protocol block");
  assert.doesNotMatch(streamedReply?.contentText ?? "", /THIS SHOULD NOT BE CONSUMED/, "streamed reply should not include chunks after early stop");
}

async function assertLocalAssistantStreamingCollectsFullReply(module) {
  const provider = {
    async *streamReply() {
      yield { type: "reasoning", text: "先想一下。" };
      yield { type: "content", text: "第一段" };
      yield { type: "content", text: "第二段" };
    }
  };
  const store = createStoreHarness();
  const modelConfig = createResolvedModelConfig();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  let streamedReply = null;
  await session.sendLocalAssistantTask(
    store.conversation.id,
    modelConfig,
    "测试本地流式完整收集",
    [],
    async (runtime) => {
      streamedReply = await runtime.streamModelReply([]);
    }
  );

  assert.equal(streamedReply?.stoppedEarly, false, "streamed reply should report normal completion when no early stop is requested");
  assert.equal(streamedReply?.reasoningText, "先想一下。", "streamed reply should collect reasoning chunks");
  assert.equal(streamedReply?.contentText, "第一段第二段", "streamed reply should collect all content chunks");
}

function createAbortError() {
  return new DOMException("已取消", "AbortError");
}

function waitForAbort(signal) {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(createAbortError());
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function assertLocalAssistantTaskStopsAndFinishesPartialReply(module) {
  let firstChunkResolve;
  const firstChunk = new Promise((resolve) => {
    firstChunkResolve = resolve;
  });
  const provider = {
    async *streamReply({ signal }) {
      yield { type: "content", text: "先查一下。" };
      await waitForAbort(signal);
    }
  };
  const store = createStoreHarness();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  const run = session.sendLocalAssistantTask(
    store.conversation.id,
    createResolvedModelConfig(),
    "测试会话取消",
    [],
    async (runtime) => {
      await runtime.streamModelReply([], {
        onContentChunk: (chunk) => {
          runtime.appendContent(chunk);
          firstChunkResolve();
        }
      });
    }
  );
  await firstChunk;

  assert.equal(session.isStreaming(), true, "local task should report streaming while the provider is running");
  assert.deepEqual(
    session.getActiveConversationIds(),
    [store.conversation.id],
    "local task should expose its conversation while running"
  );

  const stopAndWait = session.stopAndWait();
  await run;
  await stopAndWait;

  assert.equal(session.isStreaming(), false, "stop should settle the local task and clear streaming state");
  assert.deepEqual(session.getActiveConversationIds(), [], "stopped local task should clear the active conversation ids");
  const assistantMessage = store.conversation.messages.find((message) => message.role === "assistant");
  assert.equal(assistantMessage?.status, "done", "partial local assistant output should finish instead of staying streaming");
  assert.equal(assistantMessage?.text, "先查一下。", "partial local assistant output should be preserved after stop");
}

async function assertLocalAssistantTaskRemovesEmptyReplyOnStop(module) {
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const provider = {
    async *streamReply({ signal }) {
      startedResolve();
      await waitForAbort(signal);
    }
  };
  const store = createStoreHarness();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  const run = session.sendLocalAssistantTask(
    store.conversation.id,
    createResolvedModelConfig(),
    "测试空回复取消",
    [],
    async (runtime) => {
      await runtime.streamModelReply([]);
    }
  );
  await started;
  session.stop();
  await run;

  assert.equal(session.isStreaming(), false, "empty cancelled local task should clear streaming state");
  assert.equal(store.conversation.messages.length, 1, "empty cancelled assistant message should be removed");
  assert.equal(store.conversation.messages[0].role, "user", "cancelled local task should keep the user message");
}

async function assertLocalAssistantTaskAbortSignalCancelsModelRequest(module) {
  let capturedSignal = null;
  let caughtErrorName = null;
  const provider = {
    async *streamReply({ signal }) {
      yield { type: "content", text: "第一段" };
      await waitForAbort(signal);
    }
  };
  const store = createStoreHarness();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  await session.sendLocalAssistantTask(
    store.conversation.id,
    createResolvedModelConfig(),
    "测试外部取消信号",
    [],
    async (runtime) => {
      capturedSignal = runtime.getAbortSignal();
      try {
        await runtime.streamModelReply([], {
          signal: capturedSignal,
          onContentChunk: (chunk) => {
            runtime.appendContent(chunk);
            session.stop();
          }
        });
      } catch (error) {
        caughtErrorName = error?.name ?? null;
      }
    }
  );

  assert.ok(capturedSignal, "local task runtime should expose its abort signal");
  assert.equal(capturedSignal.aborted, true, "session.stop should abort the local task signal");
  assert.equal(caughtErrorName, "AbortError", "external signal abort should cancel the model request with AbortError");
  assert.equal(session.isStreaming(), false, "aborted model request should settle the local task");
  const assistantMessage = store.conversation.messages.find((message) => message.role === "assistant");
  assert.equal(assistantMessage?.status, "done", "partial reply before external abort should finish normally");
}

async function assertLocalAssistantTaskForceStopFallback(module) {
  let releaseProvider;
  const providerWaiting = new Promise((resolve) => {
    releaseProvider = resolve;
  });
  let firstChunkResolve;
  const firstChunk = new Promise((resolve) => {
    firstChunkResolve = resolve;
  });
  const provider = {
    async *streamReply() {
      yield { type: "content", text: "卡住的输出" };
      await providerWaiting;
    }
  };
  const store = createStoreHarness();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  const run = session.sendLocalAssistantTask(
    store.conversation.id,
    createResolvedModelConfig(),
    "测试停止兜底",
    [],
    async (runtime) => {
      await runtime.streamModelReply([], {
        onContentChunk: (chunk) => {
          runtime.appendContent(chunk);
          firstChunkResolve();
        }
      });
    }
  );
  await firstChunk;
  session.stop();
  await new Promise((resolve) => setTimeout(resolve, 1300));

  assert.equal(
    session.isStreaming(),
    false,
    "stop fallback should clear streaming state even when the provider ignores abort"
  );
  const assistantMessage = store.conversation.messages.find((message) => message.role === "assistant");
  assert.equal(assistantMessage?.status, "done", "stop fallback should finish a partially written assistant message");

  releaseProvider();
  await run;
  assert.equal(session.isStreaming(), false, "late provider completion after force stop should not reopen streaming state");
}

async function assertLocalAssistantTaskFailureStillFails(module) {
  const provider = {
    async *streamReply() {
      throw new Error("模型请求失败");
    }
  };
  const store = createStoreHarness();
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  await assert.rejects(
    session.sendLocalAssistantTask(
      store.conversation.id,
      createResolvedModelConfig(),
      "测试非取消错误",
      [],
      async (runtime) => {
        await runtime.streamModelReply([]);
      }
    ),
    /模型请求失败/
  );

  assert.equal(session.isStreaming(), false, "non-cancel failure should still clear streaming state");
  const assistantMessage = store.conversation.messages.find((message) => message.role === "assistant");
  assert.equal(assistantMessage?.status, "error", "non-cancel failure should keep the existing assistant error path");
}

async function assertAgentToolStepPresenter(module) {
  const panelWrites = [];
  const contentWrites = [];
  const presenter = module.createAgentToolStepPresenter({
    appendPanelText: (panel, chunk) => panelWrites.push({ panel, chunk }),
    appendVisibleContent: (chunk) => contentWrites.push(chunk)
  });

  presenter.appendVisibleContent("我先查一下。");
  presenter.handleStep({ tool: "search_notes", status: "running", summary: "检索笔记：Alpha" });
  assert.equal(panelWrites.length, 0, "running tool steps must not append panel text");

  presenter.handleStep({
    tool: "search_notes",
    status: "ok",
    summary: "检索笔记：Alpha",
    detail: "命中 2 篇笔记。"
  });
  assert.deepEqual(panelWrites[0], {
    panel: {
      kind: "tool-step-1",
      label: "检索笔记：Alpha",
      display: "step",
      group: "agent-tool",
      groupLabel: "工具过程"
    },
    chunk: "命中 2 篇笔记。"
  });

  presenter.appendVisibleContent("\n");
  presenter.appendVisibleContent("根据结果");
  presenter.appendVisibleContent("。");
  assert.deepEqual(
    contentWrites,
    ["我先查一下。", "\n", "\n\n", "根据结果", "。"],
    "only the first non-whitespace visible chunk after a tool step should get one separator"
  );

  presenter.handleStep({
    tool: "search_notes",
    status: "error",
    summary: "检索笔记：Alpha",
    detail: "重复调用已跳过"
  });
  assert.equal(panelWrites[1].panel.kind, "tool-step-2", "duplicate completion without running should get its own step panel");
  assert.equal(panelWrites[1].chunk, "失败：重复调用已跳过", "error detail should use the failure prefix");

  presenter.handleStep({ tool: "read_note", status: "ok", summary: "读取笔记：Beta" });
  assert.equal(panelWrites[2].panel.kind, "tool-step-3", "completion without running should still get a step panel");
  assert.equal(panelWrites[2].chunk, "完成", "missing detail should fall back to a completed label");

  const freshPanelWrites = [];
  const freshContentWrites = [];
  const freshPresenter = module.createAgentToolStepPresenter({
    appendPanelText: (panel, chunk) => freshPanelWrites.push({ panel, chunk }),
    appendVisibleContent: (chunk) => freshContentWrites.push(chunk)
  });
  freshPresenter.handleStep({
    tool: "read_note",
    status: "ok",
    summary: "读取笔记：Beta",
    detail: "path: Beta.md"
  });
  freshPresenter.appendVisibleContent("直接回答。");
  assert.deepEqual(freshContentWrites, ["直接回答。"], "no separator should be added when no visible preamble exists");
}

async function assertProviderMessagesAreBudgeted(module) {
  const store = createStoreHarness();
  const modelConfig = createResolvedModelConfig();
  const longHistory = [
    { id: "user-old", role: "user", text: "x".repeat(40000), createdAt: 1, status: "done" },
    { id: "assistant-old", role: "assistant", text: "y".repeat(40000), createdAt: 2, status: "done" },
    { id: "user-current", role: "user", text: "current question", createdAt: 3, status: "done" }
  ];
  store.buildProviderMessages = () => longHistory;
  const provider = {
    async *streamReply() {
      yield { type: "content", text: "ok" };
    }
  };
  const session = new module.ConversationSession(
    store,
    provider,
    () => "test-api-key"
  );

  let capturedMessages = null;
  await session.sendLocalAssistantTask(
    store.conversation.id,
    modelConfig,
    "current question",
    [],
    async (runtime) => {
      capturedMessages = runtime.buildRequestMessages(null);
    }
  );

  assert.ok(capturedMessages, "the task should build request messages");
  assert.equal(
    capturedMessages[0]?.role,
    "system",
    "a trimmed provider history should start with a system notice"
  );
  assert.match(capturedMessages[0]?.text ?? "", /省略/, "the notice should explain the omission");
  assert.equal(
    capturedMessages[capturedMessages.length - 1]?.id,
    "user-current",
    "the current user message must stay the last request message"
  );
  assert.equal(
    capturedMessages.some((message) => message.id === "user-old"),
    false,
    "older oversized history should be omitted from the provider request"
  );
}

async function assertProviderMessagesUseContextSummary(module) {
  const store = createStoreHarness();
  const modelConfig = createResolvedModelConfig();
  const history = Array.from({ length: 20 }, (_value, index) => ({
    id: index === 9 ? "anchor-message" : `history-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    text: `历史 ${index} ` + "x".repeat(100),
    createdAt: index,
    status: "done"
  }));
  store.buildProviderMessages = () => history;
  store.conversation.contextSummary = {
    text: "早期摘要内容",
    summarizedThroughMessageId: "anchor-message",
    updatedAt: 1
  };
  const provider = {
    async *streamReply() {
      yield { type: "content", text: "ok" };
    }
  };
  const session = new module.ConversationSession(store, provider, () => "test-api-key");

  let capturedMessages = null;
  await session.sendLocalAssistantTask(
    store.conversation.id,
    modelConfig,
    "当前问题",
    [],
    async (runtime) => {
      capturedMessages = runtime.buildRequestMessages(null);
    }
  );

  assert.ok(capturedMessages);
  assert.equal(capturedMessages[0].role, "system");
  assert.match(capturedMessages[0].text, /较早对话摘要/);
  assert.match(capturedMessages[0].text, /早期摘要内容/);
  assert.equal(
    capturedMessages.some((message) => message.id === "anchor-message"),
    false,
    "summarized messages should not be sent raw"
  );
  assert.equal(
    capturedMessages.some((message) => message.id === "history-5"),
    false,
    "messages before the summary anchor should be omitted"
  );
  assert.equal(
    capturedMessages.some((message) => message.id === "history-12"),
    true,
    "messages after the summary anchor should stay raw"
  );
}

async function assertBackgroundContextSummaryRunsAfterTurn(module) {
  const store = createStoreHarness();
  const modelConfig = createResolvedModelConfig();
  for (let index = 0; index < 20; index += 1) {
    store.conversation.messages.push({
      id: `history-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      text: `历史 ${index}`,
      createdAt: index,
      status: "done"
    });
  }
  const provider = {
    async *streamReply() {
      yield { type: "content", text: "压缩后的背景摘要" };
    }
  };
  const session = new module.ConversationSession(store, provider, () => "test-api-key");

  await session.sendLocalAssistantTask(
    store.conversation.id,
    modelConfig,
    "当前问题",
    [],
    async () => undefined
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(
    store.conversation.contextSummary?.text,
    "压缩后的背景摘要",
    "a completed turn should trigger a background context summary"
  );
  assert.equal(
    store.conversation.contextSummary?.summarizedThroughMessageId,
    store.conversation.messages[5].id,
    "the summary anchor should cover everything before the 16-message raw window"
  );
}

/**
 * 两条对话同时生成：各自收到自己的内容，互不顶掉。
 *
 * 这是本轮并发能力的核心行为断言——旧实现（单槽位）在第二条发送时会抛
 * "当前已有回复正在生成"，本用例在旧实现上必红。
 */
async function assertTwoConversationsStreamConcurrently(module) {
  const store = createMultiConversationStore(["conversation-a", "conversation-b"]);
  const started = [];
  const release = [];
  const provider = {
    async *streamReply({ messages }) {
      const marker = messages.length === 0 ? "empty" : "given";
      const slot = started.length;
      started.push(marker);
      yield { type: "content", text: `第${slot + 1}路开头` };
      await new Promise((resolve) => release.push(resolve));
      yield { type: "content", text: "结尾" };
    }
  };
  const session = new module.ConversationSession(store, provider, () => "test-api-key", () => 4);
  const modelConfig = createResolvedModelConfig();

  const runA = session.sendLocalAssistantTask("conversation-a", modelConfig, "A 的问题", [], async (runtime) => {
    await runtime.streamModelReply([], {
      onContentChunk: (chunk) => runtime.appendContent(chunk)
    });
  });
  const runB = session.sendLocalAssistantTask("conversation-b", modelConfig, "B 的问题", [], async (runtime) => {
    await runtime.streamModelReply([], {
      onContentChunk: (chunk) => runtime.appendContent(chunk)
    });
  });

  // 两路都进入 provider 才说明第二条没有被守卫拦下。
  await waitUntil(() => started.length === 2, "both conversations should reach the provider");
  assert.deepEqual(
    session.getActiveConversationIds().sort(),
    ["conversation-a", "conversation-b"],
    "both conversations should report streaming at the same time"
  );

  for (const resume of release) {
    resume();
  }
  await Promise.all([runA, runB]);

  assert.equal(session.isStreaming(), false, "both streams should settle once they finish");

  const messagesA = store.conversations.get("conversation-a").messages;
  const messagesB = store.conversations.get("conversation-b").messages;
  assert.equal(messagesA.at(-1).status, "done", "conversation A should finish normally");
  assert.equal(messagesB.at(-1).status, "done", "conversation B should finish normally");
  assert.match(messagesA.at(-1).text, /第1路开头结尾/, "conversation A should only collect its own reply");
  assert.match(messagesB.at(-1).text, /第2路开头结尾/, "conversation B should only collect its own reply");
}

/**
 * 停止一条对话不牵连另一条：这是"两个都在跑、一次看一个"必须成立的行为。
 */
async function assertStoppingOneConversationKeepsTheOtherStreaming(module) {
  const store = createMultiConversationStore(["conversation-a", "conversation-b"]);
  const abortObserved = [];
  const startedSlots = [];
  let releaseB = () => undefined;
  const bGate = new Promise((resolve) => {
    releaseB = resolve;
  });
  const provider = {
    async *streamReply({ messages, signal }) {
      const slot = startedSlots.length;
      startedSlots.push(slot);
      yield { type: "content", text: `第${slot + 1}路开头` };
      if (slot === 0) {
        try {
          await waitForAbort(signal);
        } catch (error) {
          abortObserved.push(slot);
          throw error;
        }
        return;
      }
      await bGate;
      yield { type: "content", text: "结尾" };
    }
  };
  const session = new module.ConversationSession(store, provider, () => "test-api-key", () => 4);
  const modelConfig = createResolvedModelConfig();

  const runA = session.sendLocalAssistantTask("conversation-a", modelConfig, "A 的问题", [], async (runtime) => {
    await runtime.streamModelReply([], { onContentChunk: (chunk) => runtime.appendContent(chunk) });
  });
  const runB = session.sendLocalAssistantTask("conversation-b", modelConfig, "B 的问题", [], async (runtime) => {
    await runtime.streamModelReply([], { onContentChunk: (chunk) => runtime.appendContent(chunk) });
  });

  await waitUntil(() => startedSlots.length === 2, "both conversations should start before stopping one");
  session.stop("conversation-a");
  await runA;

  assert.deepEqual(abortObserved, [0], "stopping one conversation should abort only that request");
  assert.deepEqual(
    session.getActiveConversationIds(),
    ["conversation-b"],
    "the untouched conversation should keep streaming after the other stops"
  );

  releaseB();
  await runB;
  assert.equal(session.isStreaming(), false, "both conversations should settle in the end");
  assert.equal(
    store.conversations.get("conversation-a").messages.at(-1).status,
    "done",
    "the stopped conversation should keep its partial reply as done"
  );
  assert.match(
    store.conversations.get("conversation-b").messages.at(-1).text,
    /第2路开头结尾/,
    "the untouched conversation should still receive its full reply"
  );
}

/**
 * 超过平台上限时拒绝新的生成，而不是把已有回答顶掉。
 */
async function assertConcurrencyLimitRejectsExtraStream(module) {
  const store = createMultiConversationStore(["conversation-a", "conversation-b", "conversation-c"]);
  const startedSlots = [];
  let releaseFirstTwo = () => undefined;
  const gate = new Promise((resolve) => {
    releaseFirstTwo = resolve;
  });
  const provider = {
    async *streamReply() {
      startedSlots.push(startedSlots.length);
      yield { type: "content", text: "开头" };
      if (startedSlots.length <= 2) {
        await gate;
      }
      yield { type: "content", text: "结尾" };
    }
  };
  const session = new module.ConversationSession(store, provider, () => "test-api-key", () => 2);
  const modelConfig = createResolvedModelConfig();
  const runTask = (conversationId) => session.sendLocalAssistantTask(
    conversationId,
    modelConfig,
    "问题",
    [],
    async (runtime) => {
      await runtime.streamModelReply([], { onContentChunk: (chunk) => runtime.appendContent(chunk) });
    }
  );

  const runA = runTask("conversation-a");
  const runB = runTask("conversation-b");
  await waitUntil(() => startedSlots.length === 2, "the first two conversations should occupy both slots");

  await assert.rejects(
    () => runTask("conversation-c"),
    /同时最多生成 2 条回复/,
    "a third conversation should be rejected at the platform limit"
  );

  releaseFirstTwo();
  await Promise.all([runA, runB]);
  assert.equal(session.isStreaming(), false, "the limit check should not leave state behind");
}

/**
 * 同一条对话不允许并行：第二次发送必须被挡下，不能顶掉正在生成的那条。
 */
async function assertSameConversationCannotStartTwice(module) {
  const store = createMultiConversationStore(["conversation-a"]);
  const startedSlots = [];
  const provider = {
    async *streamReply() {
      startedSlots.push(startedSlots.length);
      yield { type: "content", text: "开头" };
      await new Promise(() => undefined);
    }
  };
  const session = new module.ConversationSession(store, provider, () => "test-api-key", () => 4);
  const modelConfig = createResolvedModelConfig();
  const runTask = () => session.sendLocalAssistantTask(
    "conversation-a",
    modelConfig,
    "问题",
    [],
    async (runtime) => {
      await runtime.streamModelReply([], { onContentChunk: (chunk) => runtime.appendContent(chunk) });
    }
  );

  void runTask();
  await waitUntil(() => startedSlots.length === 1, "the first send should reach the provider");

  await assert.rejects(
    () => runTask(),
    /这条对话正在生成回复/,
    "a second send on the same conversation should be rejected"
  );

  session.stop("conversation-a");
}

async function waitUntil(predicate, message, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out: ${message}`);
}

async function main() {
  try {
    const sessionModule = await loadBundledModule("src/conversations/conversation-session.ts");
    const presenterModule = await loadBundledModule("src/workspace/agent-tool-step-presenter.ts");
    await assertLocalAssistantStreamingStopsEarly(sessionModule);
    await assertProviderMessagesAreBudgeted(sessionModule);
    await assertProviderMessagesUseContextSummary(sessionModule);
    await assertBackgroundContextSummaryRunsAfterTurn(sessionModule);
    await assertLocalAssistantStreamingCollectsFullReply(sessionModule);
    await assertLocalAssistantTaskStopsAndFinishesPartialReply(sessionModule);
    await assertLocalAssistantTaskRemovesEmptyReplyOnStop(sessionModule);
    await assertLocalAssistantTaskAbortSignalCancelsModelRequest(sessionModule);
    await assertLocalAssistantTaskForceStopFallback(sessionModule);
    await assertLocalAssistantTaskFailureStillFails(sessionModule);
    await assertTwoConversationsStreamConcurrently(sessionModule);
    await assertStoppingOneConversationKeepsTheOtherStreaming(sessionModule);
    await assertConcurrencyLimitRejectsExtraStream(sessionModule);
    await assertSameConversationCannotStartTwice(sessionModule);
    await assertAgentToolStepPresenter(presenterModule);
    console.log("local assistant stream logic test passed");
  } finally {
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
