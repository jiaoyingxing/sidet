import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-render-policy-"));
  tempDirs.push(tempDir);
  const outfile = path.join(tempDir, `${path.basename(relativePath, ".ts")}.mjs`);

  await build({
    entryPoints: [path.join(rootDir, relativePath)],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent"
  });

  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

async function main() {
  try {
    const policy = await loadBundledModule("src/workspace/chat-view-render-policy.ts");

    const basePanel = {
      label: "深度思考",
      textSignature: policy.buildMetaPanelTextSignature("推理内容".repeat(30), false),
      sections: [
        {
          label: "步骤一",
          textSignature: policy.buildMetaPanelTextSignature("步骤正文".repeat(10), false),
          sourceCount: 1
        }
      ],
      sources: [
        { title: "来源一", url: "https://example.com/1" }
      ]
    };
    const baseSignature = policy.buildMetaPanelSignature(basePanel);
    assert.equal(
      policy.buildMetaPanelSignature({ ...basePanel }),
      baseSignature,
      "the panel signature should be stable for identical content"
    );
    assert.notEqual(
      policy.buildMetaPanelSignature({
        ...basePanel,
        textSignature: policy.buildMetaPanelTextSignature("推理内容".repeat(30) + "继续", false)
      }),
      baseSignature,
      "text growth should change the panel signature"
    );
    assert.notEqual(
      policy.buildMetaPanelSignature({
        ...basePanel,
        sections: [{
          label: "步骤一",
          textSignature: policy.buildMetaPanelTextSignature("步骤正文".repeat(10), false),
          sourceCount: 2
        }]
      }),
      baseSignature,
      "section source changes should change the panel signature"
    );
    assert.notEqual(
      policy.buildMetaPanelSignature({
        ...basePanel,
        sources: [{ title: "来源二", url: "https://example.com/2" }]
      }),
      baseSignature,
      "source changes should change the panel signature"
    );

    const sameLengthA = "甲乙丙丁".repeat(20);
    const sameLengthB = "甲乙丙戊".repeat(20);
    assert.equal(sameLengthA.length, sameLengthB.length);
    assert.notEqual(
      policy.buildMetaPanelTextSignature(sameLengthA, false),
      policy.buildMetaPanelTextSignature(sameLengthB, false),
      "terminal signatures must detect same-length content changes (version switches)"
    );
    assert.equal(
      policy.buildMetaPanelTextSignature("abcdef", true),
      "6:abcdef",
      "streaming signatures should stay cheap and include the tail"
    );

    assert.equal(
      policy.shouldUpdateMetaPanelPreview({
        signatureChanged: false,
        elapsedMs: 1000,
        streaming: true
      }),
      false,
      "unchanged preview content should be skipped"
    );
    assert.equal(
      policy.shouldUpdateMetaPanelPreview({
        signatureChanged: true,
        elapsedMs: 50,
        streaming: true
      }),
      false,
      "a streaming panel should throttle preview updates even when expanded"
    );
    assert.equal(
      policy.shouldUpdateMetaPanelPreview({
        signatureChanged: true,
        elapsedMs: 200,
        streaming: true
      }),
      true,
      "a streaming panel should update after the preview throttle"
    );
    assert.equal(
      policy.shouldUpdateMetaPanelPreview({
        signatureChanged: true,
        elapsedMs: 0,
        streaming: false
      }),
      true,
      "a terminal panel should update its preview without throttling"
    );

    // 面板结构签名：正文长度变化不影响结构；标签、来源、段落数变化才需要重建。
    const structure = (overrides = {}) => policy.buildMetaPanelStructureSignature({
      sections: [
        { label: "思考", sources: [{ title: "A", url: "https://a" }] }
      ],
      ...overrides
    });
    const baseStructure = structure();
    assert.equal(structure(), baseStructure, "the same structure must produce the same signature");
    assert.notEqual(
      structure({ sections: [{ label: "思考 2", sources: [{ title: "A", url: "https://a" }] }] }),
      baseStructure,
      "a label change must rebuild the body"
    );
    assert.notEqual(
      structure({ sections: [{ label: "思考", sources: [{ title: "B", url: "https://b" }] }] }),
      baseStructure,
      "a source change must rebuild the body"
    );
    assert.notEqual(
      structure({
        sections: [
          { label: "思考", sources: [{ title: "A", url: "https://a" }] },
          { label: "动作", sources: [] }
        ]
      }),
      baseStructure,
      "a new section must rebuild the body"
    );
    assert.equal(
      policy.buildMetaPanelStructureSignature({ sources: [{ title: "A", url: "https://a" }] }),
      policy.buildMetaPanelStructureSignature({ sources: [{ title: "A", url: "https://a" }] }),
      "the same top-level sources must keep the structure"
    );
    assert.notEqual(
      policy.buildMetaPanelStructureSignature({ sources: [{ title: "A" }] }),
      policy.buildMetaPanelStructureSignature({ sources: [{ title: "B" }] }),
      "a top-level source change must rebuild the body"
    );

    // 不攒批：只看可见性，节奏交给 rAF。
    assert.equal(
      policy.shouldFlushStreamingMarkdown({ visible: true, pinnedToBottom: false }),
      true,
      "a visible streaming message should flush on the next frame regardless of size"
    );
    assert.equal(
      policy.shouldFlushStreamingMarkdown({ visible: false, pinnedToBottom: true }),
      true,
      "pinned-to-bottom messages should keep flushing even when only partly visible"
    );
    assert.equal(
      policy.shouldFlushStreamingMarkdown({ visible: false, pinnedToBottom: false }),
      false,
      "off-screen streaming markdown should wait until the user returns"
    );

    assert.equal(
      policy.isElementVerticallyVisible({
        itemTop: 200,
        itemBottom: 300,
        hostTop: 100,
        hostBottom: 400
      }),
      true
    );
    assert.equal(
      policy.isElementVerticallyVisible({
        itemTop: 50,
        itemBottom: 90,
        hostTop: 100,
        hostBottom: 400
      }),
      false
    );

    assert.equal(
      policy.shouldDeferMessageMarkdown({
        messageIndex: 0,
        messageCount: 40,
        forceHydrateAll: false
      }),
      true,
      "older messages outside the tail should defer Markdown"
    );
    assert.equal(
      policy.shouldDeferMessageMarkdown({
        messageIndex: 27,
        messageCount: 40,
        forceHydrateAll: false
      }),
      true,
      "the 13th message from the end should still defer"
    );
    assert.equal(
      policy.shouldDeferMessageMarkdown({
        messageIndex: 28,
        messageCount: 40,
        forceHydrateAll: false
      }),
      false,
      "the last 12 messages should render immediately"
    );
    assert.equal(
      policy.shouldDeferMessageMarkdown({
        messageIndex: 0,
        messageCount: 40,
        forceHydrateAll: true
      }),
      false,
      "a reveal request should force all messages to hydrate"
    );
    assert.equal(
      policy.shouldDeferMessageMarkdown({
        messageIndex: 0,
        messageCount: 4,
        tailCount: 3,
        forceHydrateAll: false
      }),
      true
    );
    assert.equal(
      policy.shouldDeferMessageMarkdown({
        messageIndex: 1,
        messageCount: 4,
        tailCount: 3,
        forceHydrateAll: false
      }),
      false
    );

    // 新消息入场只给真正新增的消息；打开会话与滚动重挂载都不播。
    assert.equal(
      policy.shouldAnimateMessageEntrance({ messageIndex: 0, previousMessageCount: 0 }),
      false,
      "opening a conversation must not animate every existing message"
    );
    assert.equal(
      policy.shouldAnimateMessageEntrance({ messageIndex: 3, previousMessageCount: 4 }),
      false,
      "a message that already existed must not animate again"
    );
    assert.equal(
      policy.shouldAnimateMessageEntrance({ messageIndex: 4, previousMessageCount: 4 }),
      true,
      "a message appended after the previous render should animate"
    );
    assert.equal(
      policy.shouldAnimateMessageEntrance({ messageIndex: 5, previousMessageCount: 4 }),
      true,
      "both the user message and the assistant placeholder should animate"
    );

    // 内容生长跟随：优先级固定，调用方只分发 sync / smooth / none。
    const growth = (overrides = {}) => policy.resolveContentGrowthFollow({
      suppressed: false,
      pinnedToBottom: true,
      userScrolling: false,
      innerScrollReading: false,
      fromUserAction: false,
      lastMessageStreaming: false,
      ...overrides
    });
    assert.equal(growth(), "sync", "a finished answer at the bottom anchors in the same frame");
    assert.equal(
      growth({ lastMessageStreaming: true }),
      "smooth",
      "streaming text growth at the bottom follows continuously"
    );
    assert.equal(
      growth({ fromUserAction: true, lastMessageStreaming: true }),
      "sync",
      "a user-triggered expand during streaming must still anchor"
    );
    assert.equal(
      growth({ pinnedToBottom: false }),
      "none",
      "a reader away from the bottom keeps the position"
    );
    assert.equal(
      growth({ userScrolling: true }),
      "none",
      "a real scroll gesture takes over the position"
    );
    assert.equal(
      growth({ innerScrollReading: true }),
      "none",
      "reading an inner panel pauses outer follow"
    );
    assert.equal(
      growth({ suppressed: true }),
      "none",
      "the manual collapse suppression wins"
    );
    assert.equal(
      growth({ suppressed: true, fromUserAction: true, lastMessageStreaming: true }),
      "none",
      "suppression outranks every follow mode"
    );

    // 跟随步长：缓出（距离越大步长越大），落后太多直接贴住。
    assert.equal(policy.resolveStreamingFollowStep(0), 0, "no gap means no movement");
    const near = policy.resolveStreamingFollowStep(6);
    assert.equal(near <= 6 && near > 0, true, "a small gap closes without overshooting");
    const mid = policy.resolveStreamingFollowStep(60);
    const far = policy.resolveStreamingFollowStep(180);
    assert.equal(far > mid, true, "ease-out means a larger gap advances faster");
    assert.equal(
      mid <= policy.STREAMING_FOLLOW_PX_PER_FRAME,
      true,
      "stepping never exceeds the per-frame cap"
    );
    const lag = policy.resolveStreamingFollowStep(policy.STREAMING_FOLLOW_MAX_LAG_PX + 50);
    assert.equal(
      lag,
      policy.STREAMING_FOLLOW_MAX_LAG_PX + 50,
      "falling too far behind snaps to the bottom instead of crawling"
    );

    // 出字调度：流式期只跟"慢窗口平均到达速率"，把字流稳住。
    //
    // 这几条盯的是同一条约束：出字速度不能跟着模型"写一段、停一下"的节律抖。
    // 曾经用欠账驱动的比例模型，模型每停一次速度就掉下去、下一批再冲上来，
    // 实测抖动 23.7%；也试过"静默超过 350ms 就当回答结束、提速收尾"，结果是
    // 每次正常思考停顿都被当成结束，抖得更狠。
    const policyReveal = (state, target, elapsed) =>
      policy.resolveStreamingRevealProgress({
        revealedChars: state.revealed,
        ratePerSecond: state.rate,
        previousTargetChars: state.previousTarget,
        targetChars: target,
        arrivingRatePerSecond: state.arriving,
        elapsedMs: elapsed
      });

    const emptyState = () => ({ revealed: 0, rate: 0, arriving: 0, previousTarget: 0 });
    const applyReveal = (state, target, elapsed) => {
      const r = policyReveal(state, target, elapsed);
      return {
        revealed: r.revealedChars,
        rate: r.ratePerSecond,
        arriving: r.arrivingRatePerSecond,
        previousTarget: target
      };
    };

    /**
     * 按给定到达曲线跑一段，返回「欠账充足时」的出字速度采样。
     *
     * 欠账见底时速度必然下降——那时模型没内容可给，不是抖动，必须排除，
     * 否则测出来的全是物理必然而非实现问题。
     */
    const sampleRevealSpeeds = (arrival, seconds, frameMs = 1000 / 60, warmupSeconds = 10) => {
      let state = emptyState();
      const speeds = [];
      let windowStartRevealed = 0;
      let windowStartAt = 0;
      let hadBacklog = true;
      const warmupMs = warmupSeconds * 1000;
      for (let elapsed = frameMs; elapsed <= seconds * 1000; elapsed += frameMs) {
        const target = arrival(elapsed);
        if (target - state.revealed <= 2) hadBacklog = false;
        state = applyReveal(state, target, frameMs);
        if (elapsed - windowStartAt >= 250) {
          const speed = (state.revealed - windowStartRevealed) / ((elapsed - windowStartAt) / 1000);
          // 只统计"欠账充足"的窗口：欠账见底说明模型没内容可给，那时降速是物理
          // 必然，不是抖动。也跳过起步收敛段——估计器要用一段时间才收敛到真实
          // 到达速率，那段长爬坡不代表稳态观感。
          if (hadBacklog && speed > 0.01 && elapsed > warmupMs) speeds.push(speed);
          windowStartRevealed = state.revealed;
          windowStartAt = elapsed;
          hadBacklog = true;
        }
      }
      return speeds;
    };

    const cvOf = (values) => {
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      const std = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
      return { mean, cv: (std / mean) * 100 };
    };

    // 1) 静止：没有欠账就不该再出字，速度持续衰减。
    {
      let state = { revealed: 50, rate: 80, arriving: 100, previousTarget: 50 };
      const first = applyReveal(state, 50, 16);
      assert.equal(first.revealed, 50, "nothing new arrived so nothing more is revealed");
      assert.equal(first.rate < 80, true, "a settled reveal should start coasting down");
      // 速度按指数衰减：应变小而不是一帧归零（那会是台阶）。指数衰减理论上
      // 不会精确到 0，所以判"降到很小的比例"而不是"等于 0"。
      for (let i = 0; i < 180; i += 1) state = applyReveal(state, 50, 16);
      assert.equal(
        state.rate < 80 * 0.05,
        true,
        `after three seconds of no arrivals the rate should decay under 5% of its start, got ${state.rate.toFixed(2)}`
      );
    }
    // 进度永远不超过已到达内容；没有经过时间就不推进。
    assert.equal(
      applyReveal({ revealed: 120, rate: 0, arriving: 0, previousTarget: 120 }, 100, 16).revealed,
      100,
      "revealed progress is clamped to what has arrived"
    );
    assert.equal(
      applyReveal(emptyState(), 100, 0).revealed,
      0,
      "no elapsed time means no progress"
    );

    // 2) 帧率无关：同样的经过时间，不同帧率算出来的进度必须一致。
    //    锁住"速度不被刷新率接管"——曾经每帧至少 1 字，让 120Hz 屏固定 120 字/秒。
    {
      const runAt = (hz, totalMs) => {
        const frameMs = 1000 / hz;
        let state = emptyState();
        // 用整数帧数推进，避免 1000/144 这类不整除的帧长在累加时多跑一帧。
        const frames = Math.floor(totalMs / frameMs);
        for (let frame = 1; frame <= frames; frame += 1) {
          const elapsed = frame * frameMs;
          state = applyReveal(state, Math.floor(150 * elapsed / 1000), frameMs);
        }
        return state.revealed;
      };
      // 容差 25%：低帧率下 Math.floor 的到达台阶会被量化（60Hz 每帧约 2.5 字，
      // 取整把 2.5 摊成 120/180 交替），高帧率反而更接近真值。这里只锁"不能被
      // 刷新率成倍放大"——曾经每帧至少 1 字，导致 144Hz 屏固定 144 字/秒、
      // 60Hz 屏 60 字/秒，差 2.4 倍。
      const at60 = runAt(60, 3000);
      for (const hz of [120, 144]) {
        const value = runAt(hz, 3000);
        assert.equal(
          Math.abs(value - at60) / at60 < 0.25,
          true,
          `reveal after 3s at ${hz}Hz (${value.toFixed(1)}) must stay near 60Hz (${at60.toFixed(1)})`
        );
      }
    }

    // 3) 核心目标：模型"写一段、停一下"时，出字速度必须稳住（抖动 < 5%）。
    //    这是本轮要解决的主症状——观感上的"阶段性时快时慢"。
    for (const [label, writeMs, pauseMs] of [
      ["写 2.5s 停 1s", 2500, 1000],
      ["写 1.5s 停 0.6s", 1500, 600]
    ]) {
      const cycle = writeMs + pauseMs;
      const charsPerSecond = 250;
      const arrival = (t) => {
        const full = Math.floor(t / cycle);
        return full * Math.floor(writeMs * charsPerSecond / 1000)
          + Math.floor(Math.min(t % cycle, writeMs) * charsPerSecond / 1000);
      };
      const speeds = sampleRevealSpeeds(arrival, 60);
      assert.equal(speeds.length > 30, true, `${label}: not enough backlog-rich samples to judge`);
      const { cv } = cvOf(speeds);
      assert.equal(
        cv < 5,
        true,
        `${label}: reveal speed must stay steady while the model pauses (jitter ${cv.toFixed(2)}%, target <5%)`
      );
    }

    // 4) 出字速度仍然跟随到达速度：网快就出得快，不需要任何常数配置。
    for (const arriveCps of [60, 150, 400]) {
      const arrival = (t) => Math.floor(arriveCps * t / 1000);
      const speeds = sampleRevealSpeeds(arrival, 20);
      if (speeds.length < 10) {
        // 低速到达时欠账会一直见底（有字立刻出），这是正确行为，改用总量校验。
        const frameMs = 1000 / 60;
        let state = emptyState();
        for (let elapsed = frameMs; elapsed <= 20000; elapsed += frameMs) {
          state = applyReveal(state, arrival(elapsed), frameMs);
        }
        const measured = state.revealed / 20;
        assert.equal(
          Math.abs(measured - arriveCps) / arriveCps < 0.15,
          true,
          `slow arrival ${arriveCps} chars/s should be revealed as it comes (got ${measured.toFixed(1)})`
        );
        continue;
      }
      const { mean } = cvOf(speeds);
      assert.equal(
        Math.abs(mean - arriveCps) / arriveCps < 0.15,
        true,
        `steady reveal should track an arrival of ${arriveCps} chars/s, got ${mean.toFixed(1)}`
      );
    }

    // 5) 到达突然变快时，出字速度沿曲线爬升，不是一帧跳到新速度。
    {
      const frameMs = 1000 / 60;
      let state = emptyState();
      for (let elapsed = frameMs; elapsed <= 4000; elapsed += frameMs) {
        state = applyReveal(state, Math.floor(100 * elapsed / 1000), frameMs);
      }
      const before = state.rate;
      const base = Math.floor(100 * 4000 / 1000);
      const rates = [];
      let target = base;
      let elapsed = 4000;
      for (let i = 0; i < 40; i += 1) {
        elapsed += frameMs;
        target = Math.floor(base + (elapsed - 4000) * 400 / 1000); // 到达速率提到 400
        state = applyReveal(state, target, frameMs);
        rates.push(state.rate);
      }
      assert.equal(
        rates[0] < before * 2,
        true,
        `one frame after the arrival speeds up must not double the rate (was ${before.toFixed(0)}, went to ${rates[0].toFixed(0)})`
      );
      let rising = 0;
      for (let i = 1; i < rates.length; i += 1) if (rates[i] > rates[i - 1] + 0.01) rising += 1;
      assert.equal(
        rising >= 5,
        true,
        `the rate should ramp across many frames, only rose in ${rising}/39`
      );
    }

    // 英文不露半截单词；中文逐字放出。
    assert.equal(
      policy.trimStreamingRevealToWord("Open the vault and conf"),
      "Open the vault and ",
      "an unfinished trailing word is held back"
    );
    assert.equal(
      policy.trimStreamingRevealToWord("Open the vault and "),
      "Open the vault and ",
      "a finished word stays visible"
    );
    assert.equal(
      policy.trimStreamingRevealToWord("你好世界"),
      "你好世界",
      "unspaced scripts reveal character by character"
    );
    assert.equal(
      policy.trimStreamingRevealToWord("请看 connect"),
      "请看 ",
      "holding back an English word does not swallow CJK text"
    );
    // 中文标点结尾不能被当成"没写完的英文单词"整句压住。
    assert.equal(
      policy.trimStreamingRevealToWord("已经显示过的开头一句话。"),
      "已经显示过的开头一句话。",
      "a CJK sentence ending with punctuation must be shown in full"
    );
    assert.equal(
      policy.trimStreamingRevealToWord("结尾是数字 123"),
      "结尾是数字 123",
      "trailing digits are not an unfinished word"
    );
    const longToken = "x".repeat(policy.STREAMING_REVEAL_UNFINISHED_WORD_MAX + 1);
    assert.equal(
      policy.trimStreamingRevealToWord(`see ${longToken}`),
      `see ${longToken}`,
      "an oversized token is shown instead of stalling the reveal"
    );

    console.log("render policy logic test passed");
  } finally {
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
