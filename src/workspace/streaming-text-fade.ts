/**
 * 流式新文字的逐字淡入。
 *
 * 思路移植自外部仓库 Obsidian Copilot（logancyang/obsidian-copilot，MIT）的
 * `streamingTextFade.ts`：不按"块"加动画，而是按"已经出现过多少字"记账——每次
 * 都重新量一遍正文的纯文本长度，只给超出上次的那一段包一层 span 并跑透明度
 * 动画；重画把节点全换掉时，按"这批字第一次出现的时间"把动画的 currentTime
 * 拨回去，所以淡入从被打断的位置继续，而不是从头重播。
 *
 * 这正好是 Sidet 之前调不好的地方：按块加动画时，正在写的那一段每批都被换
 * 掉、每批都从透明重来，观感就是"边写边闪"。按字记账后，已经亮起来的字不会
 * 再变暗，只有真正新出现的字在渐显。
 */

/**
 * 新字淡入时长。
 *
 * 与出字节奏联动：50 字/秒时一个字间隔 20ms，淡入 300ms 意味着同时约 15 个
 * 字处在不同透明度上——观感是连续的渐显，而不是一个个字硬切。太短（<150ms）
 * 等于硬切，太长（>600ms）会让整段长期发灰。调出字速度时这里要一起看。
 */
export const STREAMING_TEXT_FADE_MS = 300;

/** 这些区域里的文字不参与淡入：包 span 会破坏代码高亮、公式与图表的渲染。 */
const UNTOUCHED = "pre, code, svg, .math, mjx-container";

const FADE_SPAN_CLASS = "sidet-streaming-fade";

interface FadeRange {
  /** 这批字的起始偏移（相对整篇正文的纯文本）。 */
  start: number;
  end: number;
  /** 这批字第一次出现的时间戳，用于重画后把动画拨回正确的进度。 */
  at: number;
}

export class StreamingTextFade {
  /** 上一次量到的正文纯文本长度。 */
  private seen = 0;
  private ranges: FadeRange[] = [];

  /** 换一条回答时清空，避免上一条的偏移串到这一条。 */
  reset(): void {
    this.seen = 0;
    this.ranges = [];
  }

  /**
   * 把当前正文标记为"已经出现过"，不播任何淡入。
   *
   * 整页重绘（切会话、窗口重挂、布局重算）会把早就在屏幕上的正文重新挂一遍，
   * 那不是新内容；不把偏移对齐，这些字会被当成新字整体淡入一次。
   */
  settle(container: HTMLElement): void {
    const nodes = collectFadeableTextNodes(container);
    this.seen = nodes.reduce((length, node) => length + node.data.length, 0);
    this.ranges = [];
  }

  apply(container: HTMLElement): void {
    const now = performance.now();
    // 宿主不支持 WAAPI 时直接不做事：文字本来就会正常显示，没必要为跑不起来的
    // 动画去重排整棵树的文本节点。用探针元素判断，比查 defaultView 更可靠
    // （宿主与测试环境的 window 包装不一定一致）。
    if (typeof container.ownerDocument.createElement("span").animate !== "function") {
      return;
    }
    const nodes = collectFadeableTextNodes(container);
    const total = nodes.reduce((length, node) => length + node.data.length, 0);

    // 正文可能因为 Markdown 收尾而变短（如 `**bold` 渲染成 bold，少了两个
    // 星号），所以先把越界的区间裁掉、把起点截到实际长度内，再对齐 seen。
    this.ranges = this.ranges
      .filter((range) => now - range.at < STREAMING_TEXT_FADE_MS && range.start < total)
      .map((range) => ({ ...range, end: Math.min(range.end, total) }));
    if (total > this.seen) {
      this.ranges.push({ start: this.seen, end: total, at: now });
    }
    this.seen = total;
    if (this.ranges.length === 0) {
      return;
    }

    let offset = 0;
    for (const node of nodes) {
      const start = offset;
      const end = offset + node.data.length;
      offset = end;
      if (end <= start) {
        continue;
      }
      // 纯空白节点不包 span：表格列之间的结构空白一旦被包起来，会把一张表
      // 拆成几个独立布局（Copilot 在这上面踩过）。
      if (!node.data.trim()) {
        continue;
      }
      const hits = this.ranges.filter((range) => range.start < end && range.end > start);
      if (hits.length === 0) {
        continue;
      }
      this.wrapTextNode(node, start, end, hits, now);
    }
  }

  /** 把一个文本节点按淡入区间切成"原样文本 + 淡入 span"，再把动画拨到正确进度。 */
  private wrapTextNode(
    node: Text,
    start: number,
    end: number,
    hits: FadeRange[],
    now: number
  ): void {
    const doc = node.ownerDocument;
    const data = node.data;
    const replacement: Node[] = [];
    const fading: Array<{ span: HTMLElement; range: FadeRange }> = [];
    let cursor = start;
    for (const range of hits) {
      const from = Math.max(range.start, start);
      const to = Math.min(range.end, end);
      if (to <= from) {
        continue;
      }
      if (from > cursor) {
        replacement.push(doc.createTextNode(data.slice(cursor - start, from - start)));
      }
      const span = doc.createElement("span");
      span.className = FADE_SPAN_CLASS;
      span.textContent = data.slice(from - start, to - start);
      replacement.push(span);
      fading.push({ span, range });
      cursor = to;
    }
    if (cursor < end) {
      replacement.push(doc.createTextNode(data.slice(cursor - start)));
    }
    if (fading.length === 0) {
      return;
    }

    node.replaceWith(...replacement);
    for (const { span, range } of fading) {
      // 宿主 WebView 不支持 WAAPI 时直接显示：宁可没有淡入，也不要文字看不见。
      if (typeof span.animate !== "function") {
        continue;
      }
      const animation = span.animate(
        [{ opacity: "0" }, { opacity: "1" }],
        { duration: STREAMING_TEXT_FADE_MS, easing: "ease-out", fill: "both" }
      );
      animation.currentTime = Math.min(
        STREAMING_TEXT_FADE_MS,
        Math.max(0, now - range.at)
      );
    }
  }
}

/**
 * 收集参与淡入的文本节点。
 *
 * 用 SHOW_TEXT 走一遍、再用 `closest` 剔除代码 / 公式 / 图表所在的子树：
 * 比让 TreeWalker 在 REJECT 上剪枝更稳，宿主与测试环境行为一致。
 *
 * 不要跳过已经包过的淡入 span：偏移是按"全部可见纯文本"算的，跳过任何一段
 * 都会让后面的字符对不上号。调用方每批都用新渲染的 DOM，span 不会累积。
 */
function collectFadeableTextNodes(container: HTMLElement): Text[] {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, 0x4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!text.data) {
      continue;
    }
    const parent = text.parentElement;
    if (parent && parent.closest(UNTOUCHED)) {
      continue;
    }
    nodes.push(text);
  }
  return nodes;
}
