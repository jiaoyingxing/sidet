import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-chat-home-"));

async function loadChatHomeModule() {
  const outfile = path.join(tempDir, "chat-home.mjs");
  await build({
    entryPoints: [path.join(rootDir, "src", "workspace", "chat-home.ts")],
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

async function loadHomePinnedCommandModule() {
  const outfile = path.join(tempDir, "home-pinned-command.mjs");
  await build({
    entryPoints: [path.join(rootDir, "src", "workspace", "home-pinned-command.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent"
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

async function loadMobileHomeRestGeometryModule() {
  const outfile = path.join(tempDir, "mobile-home-rest-geometry.mjs");
  await build({
    entryPoints: [
      path.join(
        rootDir,
        "src",
        "workspace",
        "chat-view-mobile-home-rest-geometry.ts"
      )
    ],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent"
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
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

class FakeElement {
  constructor(tagName = "div", options = {}) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(options.cls ?? "");
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.textContent = options.text ?? "";
    this.hidden = false;
    this.disabled = false;
    this.type = "";
  }

  createDiv(options = {}) {
    return this.createEl("div", options);
  }

  createSpan(options = {}) {
    return this.createEl("span", options);
  }

  createEl(tagName, options = {}) {
    const child = new FakeElement(tagName, options);
    child.parentElement = this;
    child.dataset = Object.create(null);
    this.children.push(child);
    return child;
  }

  querySelectorAll(selector) {
    // 只支持测试用到的「类名（可带 :not）」写法；不模拟宿主选择器引擎。
    const match = /^\.([\w-]+)(?::not\(\.([\w-]+)\))?$/.exec(selector.trim());
    if (!match) {
      return [];
    }
    const [, className, excludedClassName] = match;
    const result = this.findByClass(className);
    return result.filter(
      (element) => !excludedClassName || !element.classList.contains(excludedClassName)
    );
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  setAttr(name, value) {
    this.setAttribute(name, value);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  toggleAttribute(name, force) {
    const next = force ?? !this.attributes.has(name);
    if (next) {
      this.attributes.set(name, "");
    } else {
      this.attributes.delete(name);
    }
    if (name === "hidden") {
      this.hidden = next;
    }
    return next;
  }

  addEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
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

  findByClass(className) {
    const result = [];
    if (this.classList.contains(className)) {
      result.push(this);
    }
    for (const child of this.children) {
      result.push(...child.findByClass(className));
    }
    return result;
  }

  allText() {
    return [this.textContent, ...this.children.map((child) => child.allText())].join(" ");
  }
}

function assertHomeRendersMiniCommandsAndLabeledLaunchers(module) {
  const root = new FakeElement();
  let executedCommand = null;
  let pickerOpened = false;
  const controller = {
    getHomePinnedCommandInfos: () => [
      {
        commandId: "sidet:bookmark",
        label: "书签",
        defaultLabel: "打开书签",
        labelOverride: "",
        commandName: "打开书签",
        sourceLabel: "Sidet",
        icon: "bookmark",
        available: true
      },
      {
        commandId: "bases:new-file",
        label: "新建数据库",
        defaultLabel: "新建数据库",
        labelOverride: "",
        commandName: "数据库: 新建数据库",
        sourceLabel: "数据库",
        icon: "layout-list",
        available: true
      }
    ],
    isHomePinnedCommandsFull: () => false,
    getApp: () => ({}),
    addHomePinnedCommand: async () => {
      pickerOpened = true;
    },
    updateHomePinnedCommand: async () => undefined,
    removeHomePinnedCommand: async () => undefined,
    reorderHomePinnedCommands: async () => undefined,
    executeHomePinnedCommand: async (commandId) => {
      executedCommand = commandId;
    }
  };

  const result = module.renderChatHome(root, controller);

  assert.ok(result.composerSlotEl.classList.contains("sidet-home-composer-slot"));
  assert.ok(result.moveRuntime, "home must hand the move runtime to the view for disposal");

  // 主页不再有常驻能力 chip：网页剪藏 / 联网搜索已退场。
  assert.equal(root.findByClass("sidet-home-capability-row").length, 0);
  assert.equal(root.findByClass("sidet-home-capability-chip").length, 0);
  assert.doesNotMatch(root.allText(), /网页剪藏/);
  assert.doesNotMatch(root.allText(), /联网搜索/);

  // 输入态迷你命令行与大图标同源，条目一一对应。
  const miniRowEl = result.miniCommandRowEl;
  assert.ok(miniRowEl, "home must render the mobile mini command row");
  assert.ok(miniRowEl.classList.contains("sidet-home-mini-command-row"));
  const miniChips = root.findByClass("sidet-home-mini-command");
  assert.equal(miniChips.length, 2, "mini command row must mirror the pinned commands");
  assert.deepEqual(
    miniChips.map((chip) => chip.attributes.get("data-sidet-home-mini-command")),
    ["sidet:bookmark", "bases:new-file"]
  );
  assert.equal(
    miniChips[0].attributes.get("aria-label"),
    "书签",
    "the mini command must announce its label"
  );
  miniChips[0].dispatch("click");
  assert.equal(executedCommand, "sidet:bookmark", "tapping a mini command must execute it");

  const commandLabels = root.findByClass("sidet-home-command-label");
  assert.deepEqual(
    commandLabels.map((element) => element.textContent),
    ["书签", "新建数据库", "添加"],
    "the pinned commands keep their own labels and the grid ends with one fixed add slot"
  );
  assert.doesNotMatch(root.allText(), /快捷程序/);
  assert.doesNotMatch(
    root.allText(),
    /在 Sidet 设置里添加主页命令/,
    "home must not point users at the retired settings page"
  );

  const addItem = root.findByClass("sidet-home-command-add");
  assert.equal(addItem.length, 1, "the add slot must be a single fixed item");
  assert.equal(
    addItem[0].attributes.get("data-command-id") ?? null,
    null,
    "the add slot must not carry a command id, so reordering cannot swallow it"
  );
  const commandItems = root.findByClass("sidet-home-command-item");
  assert.equal(
    commandItems[commandItems.length - 1],
    addItem[0],
    "the add slot must stay at the end of the grid"
  );

  const commandButtons = root.findByClass("sidet-home-command");
  assert.equal(commandButtons.length, 3, "two command icons plus the add slot");
  commandButtons[0].dispatch("click");
  assert.equal(executedCommand, "sidet:bookmark");

  const addButton = root.findByClass("sidet-home-command-add-button");
  assert.equal(addButton.length, 1);
  assert.equal(addButton[0].attributes.get("aria-label"), "添加主页图标");
  assert.equal(addButton[0].disabled, false, "an unfilled grid must keep the add slot clickable");
  const executedBeforeAdd = executedCommand;
  addButton[0].dispatch("click");
  assert.equal(
    executedCommand,
    executedBeforeAdd,
    "the add slot must open the picker instead of running a command"
  );
}

function assertHomeAddSlotFollowsLimit(module) {
  const root = new FakeElement();
  const controller = {
    getHomePinnedCommandInfos: () => [
      {
        commandId: "sidet:bookmark",
        label: "书签",
        defaultLabel: "书签",
        labelOverride: "",
        commandName: "打开书签",
        sourceLabel: "Sidet",
        icon: "bookmark",
        available: true
      }
    ],
    isHomePinnedCommandsFull: () => true,
    getApp: () => ({}),
    addHomePinnedCommand: async () => undefined,
    updateHomePinnedCommand: async () => undefined,
    removeHomePinnedCommand: async () => undefined,
    reorderHomePinnedCommands: async () => undefined,
    executeHomePinnedCommand: async () => undefined
  };

  module.renderChatHome(root, controller);

  const addItem = root.findByClass("sidet-home-command-add");
  assert.equal(addItem.length, 1);
  assert.ok(
    addItem[0].classList.contains("is-full"),
    "a full grid must mark the add slot as full instead of hiding it"
  );
  assert.deepEqual(
    root.findByClass("sidet-home-command-add-label").map((element) => element.textContent),
    ["已满"],
    "the full add slot must say 已满 in place"
  );
  const addButton = root.findByClass("sidet-home-command-add-button");
  assert.equal(addButton[0].disabled, true, "the full add slot must not open the picker");
}

function assertSingleComposerHomeStateProtection() {
  const chatViewSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view.ts"),
    "utf8"
  );
  const layoutMetricsSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view-layout-metrics.ts"),
    "utf8"
  );
  const homeSettingsSource = readFileSync(
    path.join(rootDir, "src", "settings", "setting-tab-url-launcher-section.ts"),
    "utf8"
  );
  const layerSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view-mobile-composer-layer.ts"),
    "utf8"
  );
  const mobileComposerSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view-mobile-composer.ts"),
    "utf8"
  );
  const workspaceOwnershipSource = readFileSync(
    path.join(
      rootDir,
      "src",
      "workspace",
      "chat-view-mobile-workspace-ownership.ts"
    ),
    "utf8"
  );
  const keyboardFollowSource = readFileSync(
    path.join(
      rootDir,
      "src",
      "workspace",
      "chat-view-mobile-keyboard-follow.ts"
    ),
    "utf8"
  );
  const css = readFileSync(path.join(rootDir, "styles.css"), "utf8");
  const contextIntakeSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-view-context-intake.ts"),
    "utf8"
  );
  const chatHomeSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-home.ts"),
    "utf8"
  );
  const attachmentRenderingSource = readFileSync(
    path.join(rootDir, "src", "workspace", "chat-attachment-rendering.ts"),
    "utf8"
  );

  assert.equal(
    [...chatViewSource.matchAll(/createEl\("textarea"/g)].length,
    1,
    "the home state must keep the single existing chat textarea"
  );
  assert.match(
    chatViewSource,
    /classList\.toggle\("is-home-state"/,
    "the existing chat root must own the home presentation state"
  );
  assert.match(
    css,
    /\.sidet-chat-view:not\(\.is-mobile-runtime\) \.sidet-chat-root\.is-home-state\s*>\s*\.sidet-composer-wrap/,
    "desktop home layout must reposition the existing composer wrapper"
  );
  assert.match(
    css,
    /\.sidet-chat-view\.is-phone-layout\.is-mobile-runtime \.sidet-chat-root\.is-home-state\s*>\s*\.sidet-composer-wrap/,
    "mobile resting home layout must reposition the existing composer wrapper"
  );
  assert.doesNotMatch(
    layerSource,
    /"is-home-composer-focused"/,
    "home presentation state must not enter the stable mobile focus layer"
  );
  assert.doesNotMatch(
    css,
    /\.sidet-home-capability-(row|chip)/,
    "the resident home capability chips are retired; nothing may reintroduce them"
  );
  assert.match(
    css,
    /\.sidet-home-mini-command-row \{[^}]*display:\s*none;/s,
    "the mini command row must stay hidden by default and only appear in the mobile input state"
  );
  assert.match(
    chatHomeSource,
    /preserveFocus: true/,
    "the mini command chips must not steal focus from a focused composer"
  );
  assert.match(
    attachmentRenderingSource,
    /if \(options\.preserveFocus\) \{[\s\S]{0,360}?chipEl\.addEventListener\("pointerdown", preserveFocusForPress\);[\s\S]{0,140}?chipEl\.addEventListener\("mousedown", preserveFocusForPress\);/,
    "preserveFocus must cancel the pointer press before the chip can take focus"
  );
  assert.match(
    css,
    /\.sidet-composer-attachment-chip\.is-clickable:focus-visible \{/,
    "keyboard focus must still be visible on composer chips"
  );
  assert.match(
    css,
    /@media \(hover: hover\) \{[\s\S]{0,160}?\.sidet-composer-attachment-chip\.is-clickable:hover \{/,
    "composer chip hover must be limited to hover-capable pointers"
  );
  assert.doesNotMatch(
    css,
    /\.sidet-chat-view:not\(\.is-mobile-runtime\)[^{]*is-home-composer-focused/,
    "desktop home focus must not add a separate composer height"
  );
  assert.doesNotMatch(
    css,
    /--sidet-chat-column-max-width:\s*clamp\(560px,\s*68vw,\s*780px\)/,
    "desktop home and conversation states must share the same composer column width"
  );
  assert.doesNotMatch(
    css,
    /\.sidet-chat-view:not\(\.is-mobile-runtime\)[\s\S]*?\.sidet-chat-root\.is-home-state[\s\S]*?>\s*\.sidet-composer-wrap[\s\S]*?>\s*\.sidet-composer\s*\{[^}]*min-height:/,
    "desktop home must not force a composer height that disappears after the first send"
  );
  assert.match(
    css,
    /\.sidet-chat-view:not\(\.is-mobile-runtime\) \.sidet-chat-root\.is-home-state\s*>\s*\.sidet-composer-wrap\s*\{[^}]*right:\s*0;[^}]*left:\s*0;[^}]*width:\s*auto;/s,
    "desktop home must keep the existing composer centered by the root width"
  );
  assert.doesNotMatch(
    css,
    /\.sidet-chat-view:not\(\.is-mobile-runtime\) \.sidet-chat-root\.is-home-state\s*>\s*\.sidet-composer-wrap\s*>\s*\.sidet-composer\s*\{[^}]*width:\s*100%;/s,
    "desktop home must not override the normal conversation composer width"
  );
  assert.match(
    css,
    /\.sidet-home-composer-slot\s*\{[^}]*height:\s*max\(\s*72px,\s*var\(--sidet-home-composer-slot-height,\s*72px\)\s*\);/s,
    "the desktop home slot must reserve the live composer height"
  );
  assert.match(
    chatViewSource,
    /resolveHomeComposerSlotHeight\([\s\S]*this\.composerEl\.getBoundingClientRect\(\)[\s\S]*--sidet-home-composer-slot-height/,
    "the home slot height must be measured from the same live composer DOM node"
  );
  assert.match(
    chatViewSource,
    /handleComposerResize[\s\S]*scheduleHomeComposerPositionSync\(\)/,
    "composer resize must refresh the home slot reservation"
  );
  assert.match(
    css,
    /\.sidet-chat-view:not\(\.is-mobile-runtime\)[\s\S]*?\.sidet-chat-root\.is-home-state[\s\S]*?\.sidet-messages\s*\{[^}]*padding-right:\s*0;[^}]*padding-left:\s*0;/s,
    "desktop home content must use the same narrow-pane inline boundary as the normal composer"
  );
  assert.doesNotMatch(
    css,
    /is-home-composer-focused/,
    "home focus must not introduce a parallel presentation or geometry state"
  );
  // 2026-12-01 用户拍板：桌面一行 5 格（6 列在电脑上排得过挤），手机仍 4 列。
  assert.match(
    css,
    /\.sidet-home-command-grid\s*\{[^}]*grid-template-columns:\s*repeat\(5,/s,
    "the desktop home grid must stay at five columns"
  );
  assert.match(
    css,
    /@media \(max-width: 700px\)[\s\S]*\.sidet-home-command-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,/s,
    "the phone home grid must keep its four columns"
  );
  assert.match(
    css,
    /\.sidet-home-title\s*\{[^}]*margin-right:\s*max\(16px,\s*env\(safe-area-inset-right\)\);[^}]*margin-left:\s*max\(16px,\s*env\(safe-area-inset-left\)\);/s,
    "the mobile title must keep its existing safe-area-aware side position"
  );
  assert.match(
    css,
    /\.sidet-home-mini-command-row\s*\{[^}]*--sidet-home-inline-right[^}]*--sidet-home-inline-left[^}]*overflow-x:\s*auto;/s,
    "the mobile mini command row must use the independently measured native composer width"
  );
  assert.doesNotMatch(
    css,
    /\.sidet-home-mini-command-row\s*\{[^}]*justify-content:\s*space-between;/s,
    "mini command chips must keep their compact continuous spacing"
  );
  assert.match(
    css,
    /\.sidet-home-mini-command-row\s*\{[^}]*--sidet-home-mini-edge-bleed:\s*2px;[^}]*padding-right:\s*var\(--sidet-home-mini-edge-bleed\);[^}]*padding-left:\s*var\(--sidet-home-mini-edge-bleed\);/s,
    "the mini command scroller must preserve unclipped breathing room around the aligned chip edges"
  );
  assert.match(
    css,
    /\.sidet-chat-view\.is-phone-layout\.is-mobile-runtime\s+\.sidet-chat-root\.is-home-state\s+\.sidet-messages\s*\{[^}]*overflow-x:\s*visible;/s,
    "the mobile home message surface must not clip the capability row before its own scrollport"
  );
  assert.match(
    css,
    /\.sidet-home-composer-slot\s*\{[^}]*--sidet-home-inline-right[^}]*--sidet-home-inline-left/s,
    "the resting composer slot must share the independently measured middle width"
  );
  assert.match(
    layoutMetricsSource,
    /homeRect\.left - contentRect\.left[\s\S]*contentRect\.right - homeRect\.right/,
    "the home middle width must come from live geometry measured against the view content, so drawer workspace transforms cannot glue it to the viewport edge"
  );
  assert.match(
    chatViewSource,
    /resolveHomeComposerInline\(homeRect, contentRect\)[\s\S]*--sidet-home-inline-left/,
    "chat view must use the shared live-geometry helper for home inline insets"
  );
  assert.doesNotMatch(
    chatViewSource,
    /window\.innerWidth - homeRect\.right/,
    "the home insets must not re-introduce viewport-anchored measurement that drifts with sidebar transforms"
  );
  assert.match(
    chatViewSource,
    /enterMobileHomeInputState[\s\S]*insertBefore\(miniCommandRowEl,\s*composerWrapEl\.firstChild\)/,
    "mobile input state must move the existing mini command row into the stable composer wrapper"
  );
  assert.match(
    chatViewSource,
    /onComposerLayerChange:\s*\(active\)\s*=>\s*\{\s*if\s*\(active\)\s*\{[\s\S]{0,320}?this\.enterMobileHomeInputState\(\);\s*\}\s*else\s*\{\s*this\.exitMobileHomeInputState\(\);\s*\}[\s\S]{0,180}?recordMobileHomeInputLifecycle/,
    "the stable body layer must own mini command reparenting before native focus"
  );
  const composerFocusHandlerSource = chatViewSource.slice(
    chatViewSource.indexOf("const onComposerFocusChange = () =>"),
    chatViewSource.indexOf(
      'this.textareaEl.addEventListener("focus", onComposerFocusChange)'
    )
  );
  assert.doesNotMatch(
    composerFocusHandlerSource,
    /enterMobileHomeInputState/,
    "a real focus event must not mutate the focused composer subtree"
  );
  assert.match(
    css,
    /\.sidet-chat-root\.is-home-input-state[\s\S]*:is\(\.sidet-home-title,\s*\.sidet-home-command-grid\)[\s\S]*visibility:\s*hidden;/,
    "mobile input state must hide the background title and command grid without removing their layout"
  );
  assert.match(
    css,
    /\.sidet-mobile-composer-layer[^{}]*>\s*\.sidet-composer-wrap\.is-home-input-state[\s\S]*flex-direction:\s*column;/,
    "focused home capabilities and the composer must share the stable mobile body layer"
  );
  assert.doesNotMatch(
    chatViewSource,
    /beginMobileHomeInputReturn/,
    "blur must keep the home presentation covered until the composer and capabilities are restored"
  );
  assert.doesNotMatch(
    composerFocusHandlerSource,
    /removeClass\("is-home-input-state"\)|exitMobileHomeInputState/,
    "the blur event must not reveal or reparent the home before the stable layer closes"
  );
  const activeLeafChangeSource = chatViewSource.slice(
    chatViewSource.indexOf(
      'this.controller.getApp().workspace.on("active-leaf-change"'
    ),
    chatViewSource.indexOf("override getState()")
  );
  assert.match(
    activeLeafChangeSource,
    /document\.activeElement === this\.textareaEl[\s\S]*this\.textareaEl\?\.blur\(\)/,
    "leaving the chat leaf must still dismiss the native textarea focus"
  );
  assert.match(
    activeLeafChangeSource,
    /else if \(\s*this\.mobileComposer\.isComposerLayerActive\(\)\s*\) \{\s*this\.syncMobileComposerFocusState\(false\);\s*\}/,
    "when the host steals activeElement without a blur event, the active composer layer must still enter the existing focus-end cutover"
  );
  assert.doesNotMatch(
    activeLeafChangeSource,
    /closeMobileComposerLayer/,
    "a sidebar leaf change must not bypass the validated blur and keyboard cutover lifecycle"
  );
  assert.match(
    activeLeafChangeSource,
    /recordMobileHomeInputLifecycle\("active-leaf-change"\)/,
    "sidebar focus loss must leave one bounded mobile-home lifecycle observation"
  );
  const workspaceResizeSource = chatViewSource.slice(
    chatViewSource.indexOf(
      'this.controller.getApp().workspace.on("resize"'
    ),
    chatViewSource.indexOf(
      'this.controller.getApp().workspace.on("active-leaf-change"'
    )
  );
  assert.match(
    workspaceResizeSource,
    /scheduleMobileHomeWorkspaceOwnershipSync\("workspace\.resize"\)/,
    "public workspace resize must validate mobile composer ownership when a drawer moves without changing the active leaf"
  );
  const workspaceOwnershipHintSource = chatViewSource.slice(
    chatViewSource.indexOf(
      "private scheduleMobileHomeWorkspaceOwnershipSync"
    ),
    chatViewSource.indexOf("private getScrollHost")
  );
  assert.match(
    workspaceOwnershipHintSource,
    /this\.mobileComposer\.requestWorkspaceOwnershipCheck\(event\)/,
    "public workspace events must remain optional hints for the body-layer ownership guard"
  );
  assert.doesNotMatch(
    workspaceOwnershipHintSource,
    /document\.activeElement|textareaEl\?\.blur\(\)|closeMobileComposerLayer/,
    "public workspace events must not become another focus or reparent owner"
  );
  assert.match(
    workspaceOwnershipSource,
    /new IntersectionObserver\([\s\S]*this\.evaluateRect\(\s*entry\.boundingClientRect,\s*"intersection"(?:,\s*entry\.intersectionRatio)?\s*\)/,
    "the active body layer must observe its own chat root without private drawer DOM"
  );
  assert.match(
    workspaceOwnershipSource,
    /Math\.abs\(rect\.left - anchor\.left\)[\s\S]*?WORKSPACE_DRIFT_TOLERANCE_PX/,
    "drawer motion must be recognized by the chat root's left-edge translation"
  );
  assert.doesNotMatch(
    workspaceOwnershipSource,
    /Math\.abs\(rect\.(?:right|width) - anchor\.(?:right|width)\)\s*<=/,
    "scrollbar width flicker must not be treated as drawer ownership loss"
  );
  assert.match(
    workspaceOwnershipSource,
    /this\.stop\(\);\s*this\.options\.onOwnershipLoss\(trigger(?:,\s*\{[\s\S]*?\})?\);/,
    "ownership loss must stop observation before starting the terminal handoff"
  );
  const ownershipInterruptionSource = mobileComposerSource.slice(
    mobileComposerSource.indexOf(
      "private interruptForWorkspaceOwnershipLoss"
    ),
    mobileComposerSource.indexOf("private measureComposerLayout")
  );
  assert.match(
    ownershipInterruptionSource,
    /document\.activeElement === textareaEl[\s\S]*textareaEl\?\.blur\(\);[\s\S]*interruptForHostOwnershipLoss\(trigger\);[\s\S]*closeComposerLayer\(\{\s*blur:\s*false\s*\}\)/,
    "drawer interruption must blur once, release keyboard ownership, and restore the same layer immediately"
  );
  assert.match(
    keyboardFollowSource,
    /interruptForHostOwnershipLoss\(trigger:\s*string\)[\s\S]*cancelPendingLayerRestore\(\)[\s\S]*releaseHost\(`host-ownership-loss:\$\{trigger\}`\)[\s\S]*this\.isClosing = false/,
    "drawer interruption must not wait for a native keyboard hide event"
  );
  const mobileHomeLayerChangeSource = chatViewSource.slice(
    chatViewSource.indexOf("onComposerLayerChange: (active) =>"),
    chatViewSource.indexOf("this.draftRuntime = new ChatViewDraftRuntime")
  );
  assert.ok(
    mobileHomeLayerChangeSource.indexOf(
      "this.captureMobileHomeWorkspaceAnchor()"
    ) <
      mobileHomeLayerChangeSource.indexOf(
        "this.enterMobileHomeInputState()"
      ),
    "the rest-state workspace anchor must be captured before the composer enters the body layer"
  );
  const homePositionSource = chatViewSource.slice(
    chatViewSource.indexOf("private syncHomeComposerPosition"),
    chatViewSource.indexOf("private clearHomeComposerPosition")
  );
  assert.match(
    homePositionSource,
    /if\s*\(this\.shouldPreserveMobileHomeWorkspaceAnchor\(\)\)\s*\{[\s\S]*return;[\s\S]*const homeEl/,
    "home position writes must retain the last stable rest geometry while a sidebar or viewport transition is active"
  );
  assert.match(
    chatViewSource,
    /return isMobileHomeRestGeometryDisplaced\(anchor,\s*current\);/,
    "the home writer gate must compare the full pre-focus rest geometry instead of only horizontal workspace drift"
  );
  assert.match(
    composerFocusHandlerSource,
    /recordMobileHomeInputLifecycle\(\s*isFocused\s*\?\s*"focus\.event"\s*:\s*"blur\.event"\s*\)/,
    "the native focus boundary must be visible to the bounded lifecycle probe"
  );
  const focusComposerSource = chatViewSource.slice(
    chatViewSource.indexOf("private focusComposerTextarea"),
    chatViewSource.indexOf("private getScrollHost")
  );
  assert.match(
    focusComposerSource,
    /recordMobileHomeInputLifecycle\("focus\.request\.before"\)[\s\S]*prepareComposerLayerForFocus\(\)[\s\S]*recordMobileHomeInputLifecycle\("focus\.request\.prepared"\)[\s\S]*textareaEl\.focus\(\{\s*preventScroll:\s*true\s*\}\)[\s\S]*recordMobileHomeInputLifecycle\("focus\.request\.after"\)/,
    "the iPhone focus request must expose the pre-layer, prepared, and native-focus return boundaries"
  );
  const mobileHomeExitSource = chatViewSource.slice(
    chatViewSource.indexOf("private exitMobileHomeInputState"),
    chatViewSource.indexOf("private syncHomeCapabilityVisibility")
  );
  assert.ok(
    mobileHomeExitSource.indexOf("insertBefore(") <
      mobileHomeExitSource.indexOf(
        'this.composerWrapEl?.removeClass("is-home-input-state")'
      ) &&
      mobileHomeExitSource.indexOf(
        'this.composerWrapEl?.removeClass("is-home-input-state")'
      ) <
        mobileHomeExitSource.indexOf(
          'this.rootEl?.removeClass("is-home-input-state")'
        ),
    "the capability row must return before the composer and home presentation are revealed"
  );
  const followKeyboardCloseSource = mobileComposerSource.slice(
    mobileComposerSource.indexOf("private shouldFollowKeyboardClose"),
    mobileComposerSource.indexOf("private beginKeyboardCloseFollow")
  );
  assert.match(
    followKeyboardCloseSource,
    /if\s*\(this\.options\.isHomeState\(\)\)\s*\{\s*return false;\s*\}/,
    "home must keep the one-shot layer handoff instead of the conversation close follow"
  );
  assert.match(
    css,
    /\.sidet-chat-root\.is-home-state[\s\S]*:is\(\.sidet-home-title,\s*\.sidet-home-command-grid\)[^{}]*\{[^}]*transition:\s*opacity/s,
    "the returning mobile home background must cross-fade behind the retreating composer"
  );
  assert.match(
    homeSettingsSource,
    /const BUILT_IN_URL_LAUNCHERS[\s\S]*id:\s*"open-chat"[\s\S]*clipboard:\s*false[\s\S]*id:\s*"clipboard-import"[\s\S]*clipboard:\s*true/,
    "URL settings must expose the two built-in open-chat links"
  );
  assert.match(
    homeSettingsSource,
    /for \(const launcher of BUILT_IN_URL_LAUNCHERS\)[\s\S]*renderBuiltInUrlLauncherRow/,
    "built-in URL links must reuse the existing URL launcher list"
  );
  const builtInUrlRowStart = homeSettingsSource.indexOf(
    "private renderBuiltInUrlLauncherRow"
  );
  const customUrlRowStart = homeSettingsSource.indexOf(
    "private renderUrlLauncherRow"
  );
  assert.ok(
    builtInUrlRowStart >= 0 && customUrlRowStart > builtInUrlRowStart,
    "built-in and custom URL rows must keep explicit display responsibilities"
  );
  const builtInUrlRowSource = homeSettingsSource.slice(
    builtInUrlRowStart,
    customUrlRowStart
  );
  assert.match(
    builtInUrlRowSource,
    /copyTextToClipboard/,
    "built-in URL rows must retain the existing copy action"
  );
  assert.doesNotMatch(
    builtInUrlRowSource,
    /trash-2|openRemoveUrlLauncherConfirm/,
    "built-in URL rows must not expose a delete action"
  );

  // 2026-12-01：设置页「主页」页退场，主页自己接管增删改与排序。
  const settingsTabSource = readFileSync(
    path.join(rootDir, "src", "settings", "setting-tab.ts"),
    "utf8"
  );
  assert.doesNotMatch(
    settingsTabSource,
    /SETTINGS_ROOT_PAGE\.home|主页快捷方式|configureHomePinnedRow/,
    "the settings home page must stay retired; pinned commands belong to the home view"
  );
  assert.match(
    settingsTabSource,
    /name:\s*SETTINGS_ROOT_PAGE\.startup/,
    "URL launcher settings must survive the home page retirement inside the startup page"
  );
  const rootIconsSource = readFileSync(
    path.join(rootDir, "src", "settings", "settings-root-icons.ts"),
    "utf8"
  );
  assert.doesNotMatch(
    rootIconsSource,
    /home:\s*"主页"/,
    "the root icon map must not decorate a page that no longer exists"
  );
  assert.doesNotMatch(
    chatHomeSource,
    /在 Sidet 设置里添加主页命令/,
    "home must not send users back to a retired settings page"
  );
  assert.match(
    chatHomeSource,
    /sidet-home-command-add/,
    "home must keep the fixed add slot at the end of the grid"
  );
  assert.match(
    chatHomeSource,
    /openHomeCommandMenu/,
    "home icons must keep the shared edit menu entry"
  );
  assert.match(
    chatHomeSource,
    /HOME_COMMAND_LONG_PRESS_MS[\s\S]*onLongPress/,
    "mobile must reach the same menu by long press"
  );

  // 移动模式：变淡 + 落点空槽，退出时落一次顺序。
  const moveRuntimeSource = readFileSync(
    path.join(rootDir, "src", "workspace", "home-command-move-runtime.ts"),
    "utf8"
  );
  assert.match(
    moveRuntimeSource,
    /class HomeCommandMoveRuntime/,
    "the home move mode must live in its own runtime"
  );
  assert.match(
    css,
    /\.sidet-home-command-grid\.is-home-move-mode/,
    "move mode must dim the grid"
  );
  assert.match(
    css,
    /\.sidet-home-command-placeholder::before\s*\{[^}]*width:\s*54px;[^}]*height:\s*54px;/s,
    "the drop slot must be icon-sized"
  );
  assert.match(
    css,
    /\.sidet-home-command-placeholder::before\s*\{[^}]*border:\s*1\.75px\s+dashed[^;]*color-mix\(in srgb,\s*var\(--interactive-accent\)/s,
    "the drop slot must use a colored dashed border at the shared width"
  );
  assert.doesNotMatch(
    css,
    /\.sidet-home-command-placeholder\s*\{[^}]*border:/s,
    "the drop slot must not outline the whole grid cell"
  );
  assert.doesNotMatch(
    chatViewSource,
    /homeCapabilityRowEl/,
    "the retired capability row must not come back"
  );
}

function assertCompactHomeCommandLabels(module) {
  assert.equal(module.normalizeHomeCommandSourceLabel("插件：书签"), "书签");
  assert.equal(module.normalizeHomeCommandSourceLabel("核心插件: 白板"), "白板");
  assert.equal(module.normalizeHomeCommandSourceLabel(" Obsidian "), "Obsidian");
  assert.equal(module.normalizeHomeCommandSourceLabel("插件管理"), "插件管理");

  // 主页图标显示短名：清掉与来源标签重复的模块名前缀，保留纯动作名。
  assert.equal(
    module.normalizeHomeCommandDisplayName("快速切换: 打开快速切换", "快速切换"),
    "打开快速切换"
  );
  assert.equal(
    module.normalizeHomeCommandDisplayName("EasySync: 立即同步", "EasySync"),
    "立即同步"
  );
  assert.equal(
    module.normalizeHomeCommandDisplayName("新建笔记", "文件列表"),
    "新建笔记",
    "a command name without the source prefix must stay untouched"
  );
  assert.equal(
    module.normalizeHomeCommandDisplayName("书签: 书签", ""),
    "书签: 书签",
    "empty source label must not strip anything"
  );
}

function assertMobileHomeRestGeometryProtection(module) {
  const anchor = {
    rootLeft: 0,
    rootRight: 390,
    rootWidth: 390,
    composerTop: 286,
    composerLeft: 10,
    composerWidth: 370,
    viewportWidth: 390,
    viewportHeight: 844,
    visualViewportHeight: 844,
    visualViewportOffsetTop: 0
  };

  assert.equal(
    module.isMobileHomeRestGeometryDisplaced(anchor, { ...anchor }),
    false,
    "stable rest geometry must allow one normal home-position write"
  );
  assert.equal(
    module.isMobileHomeRestGeometryDisplaced(anchor, {
      ...anchor,
      composerTop: 224
    }),
    true,
    "moving the capability row into the active composer must not overwrite the saved home slot"
  );
  assert.equal(
    module.isMobileHomeRestGeometryDisplaced(anchor, {
      ...anchor,
      rootLeft: 328,
      rootRight: 718
    }),
    true,
    "drawer workspace drift must keep the original rest slot"
  );
  assert.equal(
    module.isMobileHomeRestGeometryDisplaced(anchor, {
      ...anchor,
      rootRight: 385,
      rootWidth: 385,
      composerWidth: 365
    }),
    false,
    "vertical scrollbar width flicker must not keep the home anchor forever"
  );
  assert.equal(
    module.isMobileHomeRestGeometryDisplaced(anchor, {
      ...anchor,
      viewportHeight: 522,
      visualViewportHeight: 478,
      visualViewportOffsetTop: 44
    }),
    true,
    "keyboard and visual-viewport transition geometry must not become a new rest slot"
  );
  assert.equal(
    module.isMobileHomeRestGeometryDisplaced(anchor, {
      ...anchor,
      composerTop: 286.5,
      visualViewportHeight: 843.5
    }),
    false,
    "sub-pixel viewport noise must not keep the anchor forever"
  );
}

async function main() {
  try {
    const module = await loadChatHomeModule();
    const homePinnedCommandModule = await loadHomePinnedCommandModule();
    const mobileHomeRestGeometryModule =
      await loadMobileHomeRestGeometryModule();
    assertHomeRendersMiniCommandsAndLabeledLaunchers(module);
    assertHomeAddSlotFollowsLimit(module);
    assertSingleComposerHomeStateProtection();
    assertCompactHomeCommandLabels(homePinnedCommandModule);
    assertMobileHomeRestGeometryProtection(mobileHomeRestGeometryModule);
    console.log("chat home logic test passed");
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

await main();
