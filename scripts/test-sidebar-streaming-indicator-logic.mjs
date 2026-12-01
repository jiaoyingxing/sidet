import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 侧栏「正在生成」三点的落位契约。
 *
 * 这些断言盯的是"放进 Obsidian 后会不会变形"的几条硬事实，而不是像素级外观：
 * 1. 三点是行尾图标区里的普通弹性项，槽位与置顶图钉一致，不贴行右缘。
 * 2. 它不覆盖「更多」按钮，因此不存在悬停让位，进出布局也不该有可见跳动。
 * 3. 尺寸比聊天里那套更小，颜色用基础文字色而不是主题强调色。
 * 4. 列表签名包含生成状态，否则开跑 / 收尾不重绘。
 */
const styles = readFileSync(path.join(rootDir, "styles.css"), "utf8");

function ruleBody(selector) {
  const pattern = new RegExp(
    `^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`,
    "m"
  );
  const body = styles.match(pattern)?.[1] ?? "";
  // 规则体里可能带注释；断言只看生效的声明，否则注释里提到 right 会误判。
  return body.replace(/\/\*[\s\S]*?\*\//g, "").trim();
}

// 1. 定位：进图标区、进正常流，与图钉同一个槽位。
const indicatorRule = ruleBody(".sidet-browser-row-streaming");
assert.ok(indicatorRule, "the indicator needs its own rule");
assert.doesNotMatch(
  indicatorRule,
  /position: absolute;/,
  "the indicator must flow inside the actions container, not float over the row's right edge"
);
assert.doesNotMatch(
  indicatorRule,
  /^\s*right: \d+px;/m,
  "no right-pinning: the dots sit in the pin's slot, not flush against the row edge"
);
assert.match(
  indicatorRule,
  /pointer-events: none;/,
  "the indicator must never steal clicks from the row"
);
// 与图钉同一量级即可：它是图标区里的一项，不是整条行尾通栏。
// 图钉 16px，三点略宽（三个 4px 点 + 两道 3px 间距 = 18px），差超过 8px 就说明
// 它又变成一块横向占位，会明显挤动标题。
const indicatorWidth = Number(indicatorRule.match(/width: (\d+)px;/)?.[1] ?? NaN);
assert.ok(Number.isFinite(indicatorWidth), "the indicator needs an explicit width");
const pinRule = ruleBody(".sidet-browser-row-pin");
const pinWidth = Number(pinRule.match(/width: (\d+)px;/)?.[1] ?? NaN);
assert.ok(Number.isFinite(pinWidth), "the pin needs an explicit width");
assert.ok(
  Math.abs(indicatorWidth - pinWidth) <= 8,
  `indicator (${indicatorWidth}px) and pin (${pinWidth}px) must stay icon-sized, not a full-width block`
);
// 三点自身宽度必须由点尺寸 + 间距算得出来，改点或改间距都不会与声明打架。
const dotWidth = Number(ruleBody(".sidet-browser-row-streaming-dot").match(/width: (\d+)px;/)?.[1] ?? NaN);
const gap = Number(indicatorRule.match(/gap: (\d+)px;/)?.[1] ?? NaN);
assert.equal(
  dotWidth * 3 + gap * 2,
  indicatorWidth,
  `declared width ${indicatorWidth}px must equal 3 dots (${dotWidth}px) + 2 gaps (${gap}px)`
);

// 2. 点尺寸：比聊天里那套（5px）小一档。动画用独立的侧栏关键帧而不是直接复用
//    聊天里那条：聊天那条会降到 opacity 0.28，4px 点在深色底上等于消失、三点糊成省略号。
const dotRule = ruleBody(".sidet-browser-row-streaming-dot");
assert.match(dotRule, /width: 4px;/, "dots must be one step smaller than the chat pending-reply dots");
assert.match(
  dotRule,
  /animation: sidet-sidebar-streaming-pulse/,
  "the sidebar dots must use their own pulse that never fades to invisible"
);
assert.doesNotMatch(
  dotRule,
  /animation: sidet-pending-reply-pulse/,
  "reusing the chat pulse would fade 4px dots to invisible on dark themes"
);
const pulseRule = styles.match(/@keyframes sidet-sidebar-streaming-pulse \{([\s\S]*?)\n\}/)?.[1] ?? "";
assert.ok(pulseRule, "the sidebar pulse keyframes must exist");
const pulseOpacities = [...pulseRule.matchAll(/opacity: ([\d.]+);/g)].map((m) => Number(m[1]));
assert.ok(pulseOpacities.length > 0, "the sidebar pulse must animate opacity");
const pulseMin = Math.min(...pulseOpacities);
assert.ok(
  pulseMin >= 0.4,
  `the pulse must never fade below 0.4 so 4px dots stay visible on dark backgrounds, got ${pulseMin}`
);

// 3. 颜色：基础文字色，不用主题强调色。
assert.match(
  indicatorRule,
  /color: var\(--text-muted\);/,
  "the indicator must use the base muted text color, not the accent color"
);
assert.doesNotMatch(
  indicatorRule,
  /--interactive-accent/,
  "the indicator must not be tinted with the theme accent"
);

// 4. 不得再有悬停让位：它已经不在「更多」按钮底下了。
const fadeBlocks = [...styles.matchAll(/^([^\n{}][^{}]*)\{([^}]*)\}/gm)]
  .filter((match) => match[1].includes(".sidet-browser-row-streaming") && match[2].includes("opacity: 0;"));
assert.equal(
  fadeBlocks.length,
  0,
  "there must be no hover hand-off rule left: the dots no longer cover the more-button"
);
assert.doesNotMatch(
  styles,
  /is-mobile-runtime[^{]*\.sidet-browser-row-streaming/,
  "no mobile override is needed once the indicator flows in the actions container"
);

// 5. DOM：三点挂在 actions 里，排在置顶图钉之前（同一槽位，三点在场时图钉顺延）。
//    只看 renderConversationRow 方法体，避免串到文件夹行。
const rendererSource = readFileSync(
  path.join(rootDir, "src/workspace/browser-view-row-renderer.ts"),
  "utf8"
);
const methodStart = rendererSource.indexOf("renderConversationRow(");
assert.ok(methodStart >= 0, "renderConversationRow must exist");
const methodEnd = rendererSource.indexOf("\n  renderMessageHitRow(", methodStart);
assert.ok(methodEnd > methodStart, "renderConversationRow method body must be locatable");
const methodBody = rendererSource.slice(methodStart, methodEnd);

const actionsIndex = methodBody.indexOf('item.createDiv({ cls: "sidet-browser-row-actions" })');
const streamingIndex = methodBody.indexOf("actions.createSpan({ cls: \"sidet-browser-row-streaming\" })");
const pinIndex = methodBody.indexOf('actions.createSpan({ cls: "sidet-browser-row-pin" })');
assert.ok(actionsIndex >= 0, "the row must still create the actions container");
assert.ok(
  streamingIndex > actionsIndex,
  "the indicator must be appended to the actions container (the pin's slot), not to the row"
);
assert.ok(
  pinIndex > streamingIndex,
  "the indicator must come before the pin so the pin keeps its inner position when both show"
);

// 6. 无障碍：三点不是纯装饰，要能被读屏念出来。
assert.match(
  methodBody,
  /streaming\.setAttr\("aria-label", "正在生成"\)/,
  "the indicator needs an accessible name"
);

// 7. 列表签名：生成状态变化必须让缓存失效，否则三点不会出现 / 收起。
const listRuntimeSource = readFileSync(
  path.join(rootDir, "src/workspace/browser-view-list-runtime.ts"),
  "utf8"
);
assert.match(
  listRuntimeSource,
  /summary\.isStreaming \? "1" : "0"/,
  "the rendered-list signature must include streaming state"
);

console.log("sidebar streaming indicator contract passed");
