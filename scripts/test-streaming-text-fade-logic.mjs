import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parseHTML } from "linkedom";

/**
 * 逐字淡入的行为测试。
 *
 * 关键约束只有两条：新出现的字才淡入、重画不重播。其余（代码块 / 公式不包、
 * 空白不包、没有 WAAPI 时不卡透明）都是这两条在真实 DOM 上的边界。
 */

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-streaming-fade-"));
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

/** linkedom 不实现 WAAPI；这里接一个只记录调用的假 `animate`。 */
function installFakeAnimations() {
  const calls = [];
  const proto = Object.getPrototypeOf(parseHTML("<html></html>").document.createElement("span"));
  proto.animate = function animate(keyframes, options) {
    const record = { element: this, keyframes, options, currentTime: null };
    calls.push(record);
    return {
      get currentTime() {
        return record.currentTime;
      },
      set currentTime(value) {
        record.currentTime = value;
      }
    };
  };
  return calls;
}

function rendered(html) {
  const { document } = parseHTML(`<html><body><div id="root">${html}</div></body></html>`);
  return document.getElementById("root");
}

const fadedText = (container) =>
  [...container.querySelectorAll("span.sidet-streaming-fade")].map((span) => span.textContent);

async function main() {
  const now = { value: 1000 };
  const originalPerformance = globalThis.performance;
  globalThis.performance = { now: () => now.value };
  const animations = installFakeAnimations();

  try {
    const { StreamingTextFade, STREAMING_TEXT_FADE_MS } = await loadBundledModule(
      "src/workspace/streaming-text-fade.ts"
    );

    // 1. 只淡入"上次之后新出现的字"。
    {
      const fade = new StreamingTextFade();
      const first = rendered("<p>First words</p>");
      fade.apply(first);
      assert.deepEqual(fadedText(first), ["First words"], "the first batch fades in as a whole");

      now.value += STREAMING_TEXT_FADE_MS + 1;
      animations.length = 0;
      const next = rendered("<p>First words and more</p>");
      fade.apply(next);
      assert.deepEqual(
        fadedText(next),
        [" and more"],
        "only the text added since the previous render is wrapped"
      );
      assert.equal(next.textContent, "First words and more", "the visible text is unchanged");
      assert.equal(animations.length, 1, "one fade per new run of text");
      assert.equal(animations[0].currentTime, 0, "a brand-new run starts its fade from the top");
    }

    // 2. 整篇重画把节点全换掉时，不重播已经亮起来的字。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      fade.apply(rendered("<p>Hello</p>"));
      now.value += 120;
      animations.length = 0;
      const next = rendered("<p>Hello there</p>");
      fade.apply(next);
      assert.deepEqual(fadedText(next), ["Hello", " there"], "the settled word is wrapped again");
      const byText = new Map(animations.map((call) => [call.element.textContent, call.currentTime]));
      assert.equal(
        byText.get("Hello"),
        120,
        "a re-render resumes the fade where it was instead of restarting it"
      );
      assert.equal(byText.get(" there"), 0, "the new text starts from transparent");
    }

    // 3. 代码与公式不包 span：包了会破坏语法高亮与 MathJax 的渲染。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      const container = rendered(
        '<p>Use <strong>bold</strong> and <code>code</code></p><span class="math">x</span><pre>y</pre>'
      );
      fade.apply(container);
      assert.deepEqual(
        fadedText(container),
        ["Use ", "bold", " and "],
        "only prose is wrapped; code, math and pre are left alone"
      );
      assert.equal(container.querySelector("code")?.innerHTML, "code", "code keeps its markup");
      assert.equal(container.querySelector(".math")?.innerHTML, "x", "math keeps its markup");
    }

    // 4. 纯空白不包：表格列之间的结构空白一旦被包起来，会把一张表拆成多个布局。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      const container = rendered(
        "<table><thead><tr><th>Project</th><th>Updated</th></tr></thead>" +
          "<tbody><tr><td>Docs</td><td>Nov 9</td></tr></tbody></table>"
      );
      const originalText = container.textContent;
      fade.apply(container);
      assert.equal(
        container.querySelectorAll("table > span, thead > span, tbody > span, tr > span").length,
        0,
        "no span sits between table structure elements"
      );
      assert.equal(container.textContent, originalText, "table text is preserved exactly");
    }

    // 5. Markdown 收尾会让正文变短（`**hello` 渲染成加粗，少两个星号）。
    //    越界区间必须裁掉，不能把后面正在写的字算成"早就出现过"。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      fade.apply(rendered("<p>**hello world </p>"));
      now.value += 10;
      fade.apply(rendered("<p><strong>hello world</strong> </p>"));
      now.value += 10;
      const next = rendered("<p><strong>hello world</strong> again </p>");
      fade.apply(next);
      assert.equal(next.textContent, "hello world again ", "text stays whole across the shrink");
      // 那个空格属于上一批还没淡完的区间，继续按原进度播；只有 "again " 是新区间。
      assert.deepEqual(
        fadedText(next),
        ["hello world", " ", "again "],
        "only the new tail starts a new fade"
      );
    }

    // 6. 全部淡完之后不再包 span：否则每一批都会重建整棵树的文本节点。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      fade.apply(rendered("<p>Done</p>"));
      now.value += STREAMING_TEXT_FADE_MS + 1;
      const same = rendered("<p>Done</p>");
      fade.apply(same);
      assert.equal(same.querySelector("span"), null, "settled text is left untouched");
    }

    // 7. reset 之后重新从零记账：换一条回答时字符偏移不能沿用上一条。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      fade.apply(rendered("<p>Question one answer</p>"));
      fade.reset();
      const fresh = rendered("<p>Answ</p>");
      fade.apply(fresh);
      assert.deepEqual(fadedText(fresh), ["Answ"], "the new answer fades in from the start");
    }

    // 8. 整页重绘时 settle 把现有正文标记成"已出现"，旧的正文不再整体淡入一遍。
    //    重绘（切会话 / 窗口重挂）不是新一轮出字，那些字早就在屏幕上了。
    {
      const fade = new StreamingTextFade();
      now.value += STREAMING_TEXT_FADE_MS + 1;
      const container = rendered("<p>Already on screen</p>");
      fade.settle(container);
      animations.length = 0;
      fade.apply(container);
      assert.equal(
        container.querySelectorAll("span.sidet-streaming-fade").length,
        0,
        "content settled by a full re-render must not fade in again"
      );
      assert.equal(animations.length, 0, "no animation is started for settled content");
    }

    // 9. 没有 WAAPI 时不把文字卡在透明：宁可没有淡入，也不能看不见。
    {
      const savedAnimate = Object.getPrototypeOf(
        parseHTML("<html></html>").document.createElement("span")
      ).animate;
      delete Object.getPrototypeOf(
        parseHTML("<html></html>").document.createElement("span")
      ).animate;
      try {
        const fade = new StreamingTextFade();
        now.value += STREAMING_TEXT_FADE_MS + 1;
        const container = rendered("<p>Visible</p>");
        fade.apply(container);
        assert.equal(container.textContent, "Visible", "text stays visible without WAAPI");
        assert.equal(container.querySelectorAll("span").length, 0, "no span is added either");
      } finally {
        Object.getPrototypeOf(parseHTML("<html></html>").document.createElement("span")).animate =
          savedAnimate;
      }
    }

    console.log("streaming text fade logic test passed");
  } finally {
    globalThis.performance = originalPerformance;
    for (const tempDir of tempDirs) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

await main();
