import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * 主页图标编辑链逻辑（2026-12-01 主页接管设置页「主页」板块）。
 *
 * 覆盖三件机械可判的事：
 * 1. 网格插入点的纯几何（拖动吸附落点）；
 * 2. 移动运行时的进入 / 退出 / 顺序提交与监听清理；
 * 3. 编辑菜单、控制器写入口与设置页退场后的静态契约。
 */
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-home-command-editor-"));

async function loadModule(relativePath, name) {
  const outfile = path.join(tempDir, name);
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

const read = (relativePath) => readFileSync(path.join(rootDir, relativePath), "utf8");

function assertInsertionGeometry(module) {
  // 合成网格 3 列两行（格宽 72、水平间距 15、行高 96），只用来验纯几何；
  // 实际列数由 `styles.css` 的 `.sidet-home-command-grid` 决定（桌面 5、手机 4）。
  // 语义是**绝对格号**——落点落在哪一格就返回哪一格，占位槽据此摆位。
  const rects = [
    { left: 0, top: 0, width: 72, height: 72 },
    { left: 87, top: 0, width: 72, height: 72 },
    { left: 174, top: 0, width: 72, height: 72 },
    { left: 0, top: 96, width: 72, height: 72 },
    { left: 87, top: 96, width: 72, height: 72 },
    { left: 174, top: 96, width: 72, height: 72 }
  ];

  assert.equal(
    module.resolveHomeCommandInsertionIndex(rects, { x: 10, y: 20 }),
    0,
    "a point inside the first icon belongs to the first slot"
  );
  assert.equal(
    module.resolveHomeCommandInsertionIndex(rects, { x: 90, y: 20 }),
    1,
    "a point inside the second icon belongs to the second slot"
  );
  assert.equal(
    module.resolveHomeCommandInsertionIndex(rects, { x: 190, y: 20 }),
    2,
    "a point inside the third icon belongs to the third slot"
  );
  assert.equal(
    module.resolveHomeCommandInsertionIndex(rects, { x: 10, y: 130 }),
    3,
    "the second row starts at index 3"
  );
  assert.equal(
    module.resolveHomeCommandInsertionIndex(rects, { x: 260, y: 130 }),
    6,
    "past the last icon must append"
  );
  assert.equal(
    module.resolveHomeCommandInsertionIndex([], { x: 10, y: 10 }),
    0,
    "an empty grid has exactly one insertion slot"
  );

  // 无死区：同一格内的任意横向位置都返回同一个格号。
  // 上一版按「插到邻居前面」判定，占位槽恰好已在该邻居前面时 insertBefore
  // 变成空操作，落点会卡死（实测「盖住 130% 偶尔也不动」）。
  for (let slot = 0; slot < 6; slot += 1) {
    const left = rects[slot].left;
    const y = rects[slot].top + 36;
    assert.equal(
      module.resolveHomeCommandInsertionIndex(rects, { x: left + 2, y }),
      slot,
      `the left edge of slot ${slot} must resolve to slot ${slot}`
    );
    assert.equal(
      module.resolveHomeCommandInsertionIndex(rects, { x: left + 70, y }),
      slot,
      `the right edge of slot ${slot} must resolve to the same slot ${slot}`
    );
  }

  // 抓取偏移：按下点在一枚图标的左边缘时，点早过了隔壁中心，
  // 但图标中心还没过——落点必须跟着图标中心走。
  const grabbed = { left: 0, top: 0, width: 72, height: 72 };
  const grabbedAtLeftEdge = { x: 2, y: 36 };
  const offset = module.resolveHomeCommandGrabOffset(grabbed, grabbedAtLeftEdge);
  assert.deepEqual(
    offset,
    { x: 34, y: 0 },
    "the grab offset must be the vector from the pointer to the icon centre"
  );
  assert.deepEqual(
    module.resolveHomeCommandDropPoint(grabbedAtLeftEdge, offset),
    { x: 36, y: 36 },
    "the drop point must be the icon centre, not the pointer"
  );

  // 回归守卫：盖住邻居多少都不能停在死区，格号必须是绝对值。
  // 之前两版分别栽在「等中心越过中心（差 7px 永不换）」与
  // 「插到邻居前面（占位槽已在该邻居前面时 insertBefore 是空操作）」。
  // overlap = 被拖图标与邻居的重叠比例；中心位置 = 邻居中心 − 格宽×(1−overlap)/1。
  const pair = [
    { left: 0, top: 0, width: 72, height: 72 },
    { left: 87, top: 0, width: 72, height: 72 }
  ];
  for (const overlap of [0.5, 0.9, 1.3]) {
    // 重叠 overlap 时，被拖图标中心落在邻居中心左侧 (1-overlap)×格宽 处。
    const draggedCentre = { x: 87 + 36 - 72 * (1 - overlap), y: 36 };
    assert.equal(
      module.resolveHomeCommandInsertionIndex(pair, draggedCentre),
      1,
      `a ${Math.round(overlap * 100)}% overlap must resolve to the neighbour's slot, not a dead zone`
    );
  }
}

function assertMoveRuntime(module) {
  const events = [];
  const rootEl = new FakeElement("div", { cls: "sidet-home" });
  const gridEl = rootEl.createDiv({ cls: "sidet-home-command-grid" });
  const first = createCommandItem(gridEl, "sidet:one");
  const second = createCommandItem(gridEl, "sidet:two");

  const runtime = new module.HomeCommandMoveRuntime({
    getItemEls: () => [first, second],
    onCommitOrder: async (commandIds) => {
      events.push(commandIds);
    }
  });
  runtime.bind(rootEl, gridEl);

  assert.equal(runtime.isMoveMode(), false, "home must not start in move mode");
  runtime.enter(rootEl, gridEl);
  assert.equal(runtime.isMoveMode(), true);
  assert.ok(rootEl.classList.contains("is-home-move-mode"));
  assert.ok(gridEl.classList.contains("is-home-move-mode"));

  // 退出时不提交顺序：拖动没发生就不该写盘。
  runtime.exit({ commit: false });
  assert.equal(runtime.isMoveMode(), false);
  assert.equal(events.length, 0, "leaving without dragging must not write the order");

  // 再进一次，手动换位后退出：提交的正是当前 DOM 顺序，且不含「添加」槽位。
  runtime.enter(rootEl, gridEl);
  const addSlot = gridEl.createDiv({ cls: "sidet-home-command-item sidet-home-command-add" });
  gridEl.insertBefore(second, first);
  runtime.exit();
  assert.equal(events.length, 1, "leaving move mode must commit exactly once");
  assert.deepEqual(events[0], ["sidet:two", "sidet:one"], "the add slot must never enter the order");

  // 手机空白点按退出：触摸按下只记候选，抬手没滑动才退出；
  // 手指滑动（想滚主页）不能把移动模式一起结束掉。
  runtime.enter(rootEl, gridEl);
  rootEl.dispatch("pointerdown", {
    pointerType: "touch",
    pointerId: 7,
    clientX: 5,
    clientY: 5,
    target: null
  });
  assert.equal(runtime.isMoveMode(), true, "a touch press on blank must wait for pointerup");
  rootEl.dispatch("pointermove", { pointerId: 7, clientX: 24, clientY: 5 });
  rootEl.dispatch("pointerup", { pointerId: 7, clientX: 24, clientY: 5 });
  assert.equal(runtime.isMoveMode(), true, "a swipe on blank must not exit move mode");

  rootEl.dispatch("pointerdown", {
    pointerType: "touch",
    pointerId: 8,
    clientX: 5,
    clientY: 5,
    target: null
  });
  rootEl.dispatch("pointerup", { pointerId: 8, clientX: 7, clientY: 6 });
  assert.equal(runtime.isMoveMode(), false, "a tap on blank must exit move mode on touch");

  runtime.dispose();
  assert.equal(addSlot.parentElement, gridEl);
}

function assertEditorAndSettingsContract() {
  const chatHomeSource = read("src/workspace/chat-home.ts");
  const editorSource = read("src/workspace/home-command-editor.ts");
  const moveSource = read("src/workspace/home-command-move-runtime.ts");
  const controllerSource = read("src/workspace/workspace-controller.ts");
  const settingsTabSource = read("src/settings/setting-tab.ts");
  const urlSectionSource = read("src/settings/setting-tab-url-launcher-section.ts");

  // 菜单四项与删除确认。
  for (const label of ["重命名", "更改图标", "移动", "删除"]) {
    assert.match(
      editorSource,
      new RegExp(`title: "${label}"`),
      `the icon menu must offer ${label}`
    );
  }
  assert.match(
    editorSource,
    /confirmSidetModal/,
    "deleting a home icon must go through the shared confirm modal"
  );
  assert.match(
    editorSource,
    /HomeCommandPickerModal/,
    "the add slot must reuse the command picker shared with URL settings"
  );
  assert.match(
    editorSource,
    /defaultLabel/,
    "rename must be able to fall back to the command's own name"
  );

  // 写入口只有控制器一条；主页不直接改 settings。
  assert.match(controllerSource, /async addHomePinnedCommand\(/);
  assert.match(controllerSource, /async removeHomePinnedCommand\(/);
  assert.match(controllerSource, /async updateHomePinnedCommand\(/);
  assert.match(controllerSource, /async reorderHomePinnedCommands\(/);
  assert.doesNotMatch(
    chatHomeSource,
    /settings\.homePinnedCommands\s*=/,
    "the home view must not write settings directly"
  );

  // 移动模式：只靠压暗表达状态 + 虚线落点 + 只提交一次。
  assert.match(moveSource, /class HomeCommandMoveRuntime/);
  assert.match(moveSource, /is-home-move-mode/);
  assert.match(moveSource, /sidet-home-command-placeholder/);
  assert.match(moveSource, /Escape/, "move mode must be dismissible without a mouse");
  assert.match(moveSource, /dispose\(\)/, "the runtime must be disposable with the home DOM");
  // 落点按「绝对格号」摆位：参与计算的格子里必须包含占位槽自己，
  // 否则位置整体错一格；末尾添加槽位必须排除。
  assert.match(
    moveSource,
    /childEl === placeholderEl/,
    "the placeholder itself occupies a grid cell and must take part in the slot maths"
  );
  assert.match(
    moveSource,
    /!childEl\.classList\.contains\("sidet-home-command-add"\)/,
    "the add slot must not be a drop candidate: it carries no command id"
  );
  assert.match(
    moveSource,
    /slotEls\.indexOf\(placeholderEl\) === targetIndex/,
    "the slot must be positioned by absolute index, not by insert-before-neighbour"
  );
  // 参照物必须取自「不含占位槽自己」的列表：用含自己的下标去 insertBefore，
  // 占位槽已经站在目标位前面时是空操作（实测 484→700 整整两格不动）。
  assert.match(
    moveSource,
    /const withoutPlaceholder = slotEls\.filter\(\(slotEl\) => slotEl !== placeholderEl\)/,
    "the insertion reference must exclude the placeholder itself"
  );
  assert.match(
    moveSource,
    /gridEl\.insertBefore\(placeholderEl, referenceEl\)/,
    "a target slot must place the placeholder against a reference that is not itself"
  );
  assert.doesNotMatch(
    moveSource,
    /insertBefore\(placeholderEl, slotEls\[targetIndex\]\)/,
    "inserting before a self-indexed neighbour is a no-op when the slot already sits there"
  );
  assert.match(
    moveSource,
    /const targetIndex = resolveHomeCommandInsertionIndex\(/,
    "the placeholder must consult the shared geometry helper"
  );
  assert.doesNotMatch(
    moveSource,
    /placeholderEl\.nextSibling !== beforeEl/,
    "insert-before-neighbour is a dead zone when the slot already sits before it"
  );
  // 落位时被占位符顶替的图标要「被挤开」：源图标必须退出网格布局，
  // 否则它仍占一格、网格只多出一个飘着的空槽，周围图标不动。
  assert.match(
    moveSource,
    /gridEl\.insertBefore\(itemEl, placeholderEl\);\s*\}\s*itemEl\.removeClass\("is-move-source"\)/s,
    "the dragged icon must be placed into the grid before it rejoins the layout"
  );

  const css = read("styles.css");
  // 移动状态：只调压暗档位，不加外框 / 底色（用户目测：套框多余）。
  const moveModeStart = css.indexOf(".sidet-home-command-grid.is-home-move-mode .sidet-home-command-item");
  const moveModeBlock = css.slice(moveModeStart, moveModeStart + 260);
  const moveModeOpacity = Number(
    /opacity:\s*(0\.\d+);/.exec(moveModeBlock)?.[1] ?? "1"
  );
  assert.ok(
    moveModeOpacity <= 0.5,
    `move mode must push the icons clearly back (got ${moveModeOpacity}); 0.86 read as "barely dimmed"`
  );
  assert.doesNotMatch(
    css,
    /\.sidet-home-command-grid\.is-home-move-mode\s*\{/,
    "move mode must not wrap the whole grid in a decorative frame"
  );
  // 编辑态图标边框：原生 dashed，线宽 1.75px 让线段比「添加」槽稍长，
  // 边框色提到 --text-faint，0.5 压暗下仍可辨。
  assert.match(
    css,
    /\.sidet-home-command-item:not\(\.sidet-home-command-add\)[\s\S]*?\.sidet-home-command\s*\{[^}]*border-style:\s*dashed[^;]*;[^}]*border-width:\s*1\.75px[^;]*;[^}]*border-color:\s*var\(--text-faint\)/s,
    "move mode must render a slightly longer, readable dashed icon border"
  );
  // 「添加」不参与排序：移动模式下收起，退出后原位回来。
  assert.match(
    css,
    /\.sidet-home-command-grid\.is-home-move-mode \.sidet-home-command-add\s*\{[^}]*visibility:\s*hidden/,
    "the add slot must step aside while sorting"
  );
  // 「挤开」效果：被拖走的图标不再占格，占位符顶替它，周围图标跟着重排。
  const moveSourceBlock = css.slice(
    css.indexOf(".sidet-home-command-item.is-move-source"),
    css.indexOf(".sidet-home-command-placeholder {")
  );
  assert.match(
    moveSourceBlock,
    /display:\s*none/,
    "the dragged icon must leave the grid so its neighbours get pushed, like Square"
  );
  assert.doesNotMatch(
    moveSourceBlock,
    /opacity/,
    "a fade-out would keep the cell occupied and the neighbours would not move"
  );
  // 拖动浮层纯净，但图标自己的方形底纹必须保留。
  const ghostStart = css.indexOf(".sidet-home-command-ghost {");
  const ghostBlock = css.slice(ghostStart, ghostStart + 420);
  assert.doesNotMatch(ghostBlock, /box-shadow:\s*var\(--shadow/, "the drag ghost must not cast a shadow");
  assert.doesNotMatch(ghostBlock, /scale\(/, "the drag ghost must not grow while dragging");
  assert.doesNotMatch(
    ghostBlock,
    /\.sidet-home-command-ghost \.sidet-home-command\s*\{/,
    "the drag ghost must keep the icon tile surface instead of stripping it"
  );

  // 重命名弹窗：标题「修改显示名称」，正文只留命令全称一行，输入框用固定提示词。
  assert.match(editorSource, /HOME_COMMAND_RENAME_PLACEHOLDER = "留空按默认显示"/);
  assert.match(
    editorSource,
    /this\.titleEl\.setText\("修改显示名称"\)/,
    "the rename modal title must describe the action, not the icon"
  );
  assert.match(
    editorSource,
    /text: this\.options\.commandFullName/,
    "the command full name must stand alone on its own line"
  );
  assert.doesNotMatch(
    editorSource,
    /当前命令：/,
    "no label prefix in front of the command name"
  );
  assert.doesNotMatch(
    editorSource,
    /留空保存即按默认名称显示/,
    "the placeholder already says it; the extra sentence is noise"
  );
  assert.match(editorSource, /commandFullName: resolveCommandFullName\(info\)/);
  assert.match(
    editorSource,
    /return `\$\{sourceLabel\}: \$\{commandName\}`/,
    "a core command without a prefix must still show its source"
  );
  assert.match(
    editorSource,
    /commandName\.startsWith\(`\$\{sourceLabel\}:/,
    "commands that already carry their source must not repeat it"
  );

  // 设置页：主页页退场，URL 启动保留在「启动」页内。
  assert.doesNotMatch(settingsTabSource, /SETTINGS_ROOT_PAGE\.home/);
  assert.doesNotMatch(settingsTabSource, /主页快捷方式/);
  assert.match(settingsTabSource, /name:\s*SETTINGS_ROOT_PAGE\.startup/);
  assert.doesNotMatch(urlSectionSource, /homePinnedCommands/);
  assert.match(urlSectionSource, /URL_LAUNCHER_LIMIT/);
}

class FakeClassList {
  constructor(initial = "") {
    this.names = new Set(initial.split(/\s+/).filter(Boolean));
  }

  add(...names) {
    for (const name of names) {
      this.names.add(name);
    }
  }

  remove(...names) {
    for (const name of names) {
      this.names.delete(name);
    }
  }

  contains(name) {
    return this.names.has(name);
  }

  toggle(name, force) {
    const next = force ?? !this.names.has(name);
    if (next) {
      this.names.add(name);
    } else {
      this.names.delete(name);
    }
    return next;
  }
}

/** 只模拟移动运行时真正用到的 DOM 面：类名、子节点顺序、dataset 与事件。 */
class FakeElement {
  constructor(tagName = "div", options = {}) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(options.cls ?? "");
    this.children = [];
    this.parentElement = null;
    this.dataset = Object.create(null);
    this.listeners = new Map();
    this.ownerDocument = {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      body: { appendChild: () => undefined }
    };
  }

  createDiv(options = {}) {
    const child = new FakeElement("div", options);
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  addClass(name) {
    this.classList.add(name);
  }

  removeClass(name) {
    this.classList.remove(name);
  }

  setAttribute() {
    // no-op
  }

  setCssProps() {
    // no-op
  }

  insertBefore(child, reference) {
    const from = this.children.indexOf(child);
    if (from >= 0) {
      this.children.splice(from, 1);
    } else {
      child.parentElement = this;
    }
    const index = reference ? this.children.indexOf(reference) : -1;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    return child;
  }

  appendChild(child) {
    return this.insertBefore(child, null);
  }

  get lastElementChild() {
    return this.children[this.children.length - 1] ?? null;
  }

  get nextSibling() {
    if (!this.parentElement) {
      return null;
    }
    const index = this.parentElement.children.indexOf(this);
    return this.parentElement.children[index + 1] ?? null;
  }

  detach() {
    if (!this.parentElement) {
      return;
    }
    const index = this.parentElement.children.indexOf(this);
    if (index >= 0) {
      this.parentElement.children.splice(index, 1);
    }
    this.parentElement = null;
  }

  addEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }

  removeEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    this.listeners.set(
      name,
      listeners.filter((entry) => entry !== listener)
    );
  }

  dispatch(name, event = {}) {
    for (const listener of this.listeners.get(name) ?? []) {
      listener({
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...event
      });
    }
  }

  querySelectorAll(selector) {
    const match = /^\.([\w-]+)(?::not\(\.([\w-]+)\))?$/.exec(selector.trim());
    if (!match) {
      return [];
    }
    const [, className, excludedClassName] = match;
    return this.findByClass(className).filter(
      (element) => !excludedClassName || !element.classList.contains(excludedClassName)
    );
  }

  findByClass(className) {
    const result = this.classList.contains(className) ? [this] : [];
    for (const child of this.children) {
      result.push(...child.findByClass(className));
    }
    return result;
  }
}

function createCommandItem(parent, commandId) {
  const item = parent.createDiv({ cls: "sidet-home-command-item" });
  item.dataset.commandId = commandId;
  return item;
}

try {
  const geometry = await loadModule(
    "src/workspace/home-command-sort-geometry.ts",
    "home-command-sort-geometry.mjs"
  );
  const moveRuntime = await loadModule(
    "src/workspace/home-command-move-runtime.ts",
    "home-command-move-runtime.mjs"
  );
  assertInsertionGeometry(geometry);
  assertMoveRuntime(moveRuntime);
  assertEditorAndSettingsContract();
  console.log("home command editor logic test passed");
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
