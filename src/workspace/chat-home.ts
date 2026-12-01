import { Notice, Platform, setIcon, setTooltip } from "obsidian";
import { HOME_PINNED_COMMAND_LIMIT } from "../constants";
import { renderComposerChip } from "./chat-attachment-rendering";
import { openHomeCommandMenu, openHomeCommandPicker } from "./home-command-editor";
import { HomeCommandMoveRuntime } from "./home-command-move-runtime";
import type { HomePinnedCommandInfo, WorkspaceController } from "./workspace-controller";

export interface ChatHomeRenderOptions {
  /** 是否要在手机上渲染输入态迷你命令行（与大图标同源）。 */
  miniCommandRow?: boolean;
}

export interface ChatHomeRenderResult {
  composerSlotEl: HTMLDivElement;
  /**
   * 输入态的迷你命令行。手机聚焦后由 `ChatView` 移进 composer wrapper，
   * 静止态留在主页流里并由 CSS 隐藏；内容与大图标区来自同一份主页快捷方式。
   */
  miniCommandRowEl: HTMLDivElement | null;
  /**
   * 移动模式运行时：主页重绘或视图关闭时由 `ChatView` 调 `dispose()`，
   * 不把键 / 指针监听留在已卸载的 DOM 上。
   */
  moveRuntime: HomeCommandMoveRuntime | null;
}

/** 输入态迷你命令的尺寸与点击区由这份常量控制，和大图标共用同一份数据源。 */
const MINI_COMMAND_ICON = "command";
/** 手机长按打开图标菜单的时长；与本仓对话列表行的手感保持一致。 */
const HOME_COMMAND_LONG_PRESS_MS = 520;
/** 长按与宿主补发的 contextmenu 之间的互斥窗口，避免同一个手势开两次菜单。 */
const HOME_COMMAND_MENU_GUARD_MS = 600;

export function renderChatHome(
  parentEl: HTMLElement,
  controller: WorkspaceController,
  options: ChatHomeRenderOptions = {}
): ChatHomeRenderResult {
  const home = parentEl.createDiv({ cls: "sidet-home" });
  home.createEl("h1", {
    cls: "sidet-home-title",
    text: "sidet"
  });

  // 输入态迷你命令行：位置与大图标区一致（输入框上方），但只承担“同源快捷”
  // 这一个职责。手机聚焦后移入 composer wrapper，静止态隐藏。
  const miniCommandRowEl = options.miniCommandRow === false
    ? null
    : renderMiniCommandRow(home, controller);

  const composerSlotEl = home.createDiv({ cls: "sidet-home-composer-slot" });
  const actionInfos = controller.getHomePinnedCommandInfos();
  const actionGrid = home.createDiv({ cls: "sidet-home-command-grid" });
  const moveRuntime = renderCommandGrid(home, actionGrid, actionInfos, controller);

  return {
    composerSlotEl,
    miniCommandRowEl,
    moveRuntime
  };
}

/**
 * 大图标区：现役主页命令 + 末尾固定的「添加」槽位。
 *
 * 「添加」槽位是主页接管设置页后唯一的增项入口，不参与排序（移动模式里不
 * 可拖动）；满 12 个时原地变灰显示「已满」，点击给出上限提示。图标右键
 * （手机长按）打开同一份编辑菜单，移动模式由该菜单进入。
 */
function renderCommandGrid(
  home: HTMLElement,
  actionGrid: HTMLElement,
  actionInfos: HomePinnedCommandInfo[],
  controller: WorkspaceController
): HomeCommandMoveRuntime {
  const moveRuntime = new HomeCommandMoveRuntime({
    getItemEls: () =>
      Array.from(actionGrid.querySelectorAll<HTMLElement>(".sidet-home-command-item")),
    onCommitOrder: (commandIds) => controller.reorderHomePinnedCommands(commandIds)
  });
  const canMove = actionInfos.length > 1;
  const enterMoveMode = (): void => {
    moveRuntime.enter(home, actionGrid);
  };

  for (const actionInfo of actionInfos) {
    const actionItem = actionGrid.createDiv({ cls: "sidet-home-command-item" });
    actionItem.setAttr("data-command-id", actionInfo.commandId);
    if (!actionInfo.available) {
      actionItem.addClass("is-missing");
    }

    const actionButton = actionItem.createEl("button", {
      cls: `sidet-home-command${actionInfo.available ? "" : " is-disabled"}`
    });
    actionButton.type = "button";
    actionButton.disabled = !actionInfo.available;
    actionButton.setAttr("aria-label", actionInfo.label);
    setTooltip(
      actionButton,
      actionInfo.available
        ? `${actionInfo.commandName}${actionInfo.sourceLabel ? ` · ${actionInfo.sourceLabel}` : ""}`
        : `命令不可用：${actionInfo.commandId}`
    );

    const iconWrap = actionButton.createSpan({ cls: "sidet-home-command-icon" });
    iconWrap.setAttr("aria-hidden", "true");
    setIcon(iconWrap, actionInfo.icon);

    actionButton.addEventListener("click", () => {
      if (moveRuntime.isMoveMode()) {
        return;
      }
      void controller.executeHomePinnedCommand(actionInfo.commandId);
    });

    // 同一个手势可能既触发本插件的长按定时器、又被宿主补一次 contextmenu：
    // 用时间窗去重，先到的那一次开菜单。
    let menuOpenedUntil = 0;
    const openMenu = (event?: MouseEvent): void => {
      if (moveRuntime.isMoveMode()) {
        return;
      }
      if (Date.now() < menuOpenedUntil) {
        return;
      }
      menuOpenedUntil = Date.now() + HOME_COMMAND_MENU_GUARD_MS;
      openHomeCommandMenu({
        app: controller.getApp(),
        anchorEl: actionItem,
        info: actionInfo,
        controller,
        canMove,
        event,
        onEnterMoveMode: enterMoveMode
      });
    };

    // 挂在图标外框而不是按钮上：命令不可用时按钮是 disabled（浏览器不派发
    // 鼠标事件），但用户仍需要通过菜单删除这个死图标。
    actionItem.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openMenu(event);
    });
    bindTouchLongPress(actionItem, moveRuntime, () => {
      openMenu();
    });

    actionItem.createDiv({
      cls: "sidet-home-command-label",
      text: actionInfo.label
    });
  }

  renderAddSlot(actionGrid, controller, moveRuntime);
  moveRuntime.bind(home, actionGrid);
  return moveRuntime;
}

/** 末尾固定的添加槽位：与设置页原「添加命令」按钮同源（同一个命令选择器）。 */
function renderAddSlot(
  actionGrid: HTMLElement,
  controller: WorkspaceController,
  moveRuntime: HomeCommandMoveRuntime
): void {
  const isFull = controller.isHomePinnedCommandsFull();
  const addItem = actionGrid.createDiv({
    cls: `sidet-home-command-item sidet-home-command-add${isFull ? " is-full" : ""}`
  });
  const addButton = addItem.createEl("button", {
    cls: "sidet-home-command sidet-home-command-add-button"
  });
  addButton.type = "button";
  addButton.setAttr("aria-label", isFull ? "主页图标已满" : "添加主页图标");
  setTooltip(
    addButton,
    isFull
      ? `主页图标最多 ${HOME_PINNED_COMMAND_LIMIT} 个，删除一个后再添加`
      : "添加主页图标"
  );
  if (isFull) {
    addButton.disabled = true;
  }

  const iconWrap = addButton.createSpan({ cls: "sidet-home-command-icon" });
  iconWrap.setAttr("aria-hidden", "true");
  setIcon(iconWrap, "plus");

  addButton.addEventListener("click", () => {
    if (moveRuntime.isMoveMode()) {
      moveRuntime.exit();
      return;
    }
    if (isFull) {
      new Notice(`主页图标最多 ${HOME_PINNED_COMMAND_LIMIT} 个，删除一个后再添加。`, 2600);
      return;
    }
    openHomeCommandPicker(controller);
  });
  addItem.createDiv({
    cls: "sidet-home-command-label sidet-home-command-add-label",
    text: isFull ? "已满" : "添加"
  });
}

/**
 * 手机长按＝桌面右键：同一份图标菜单。
 *
 * 只补手势，不接管点击：短按仍执行命令；长按后吃掉宿主的合成 click，
 * 避免菜单背后再执行一次命令。移动模式下按下即拖动，不挂长按。
 */
function bindTouchLongPress(
  itemEl: HTMLElement,
  moveRuntime: HomeCommandMoveRuntime,
  onLongPress: () => void
): void {
  if (!(Platform.isMobile || Platform.isPhone)) {
    return;
  }
  let timer: number | null = null;
  let startX = 0;
  let startY = 0;
  let longPressed = false;

  const clearTimer = (): void => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };

  itemEl.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" || moveRuntime.isMoveMode()) {
      return;
    }
    clearTimer();
    longPressed = false;
    startX = event.clientX;
    startY = event.clientY;
    timer = window.setTimeout(() => {
      timer = null;
      longPressed = true;
      navigator.vibrate?.(10);
      onLongPress();
    }, HOME_COMMAND_LONG_PRESS_MS);
  });
  itemEl.addEventListener("pointermove", (event) => {
    if (timer === null) {
      return;
    }
    if (
      Math.abs(event.clientX - startX) > 10 ||
      Math.abs(event.clientY - startY) > 10
    ) {
      clearTimer();
    }
  });
  itemEl.addEventListener("pointerup", (event) => {
    clearTimer();
    if (!longPressed) {
      return;
    }
    // 长按已经开过菜单：不再让这次抬手变成一次命令点击。
    event.preventDefault();
    event.stopPropagation();
  });
  itemEl.addEventListener("pointercancel", () => {
    clearTimer();
  });
  itemEl.addEventListener("pointerleave", () => {
    clearTimer();
  });
  // 长按已经开过菜单：吞掉这次抬手带来的合成 click（含 disabled 按钮外的空白区）。
  itemEl.addEventListener("click", (event) => {
    if (!longPressed) {
      return;
    }
    longPressed = false;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true });
}

/**
 * 迷你命令行：主页快捷方式的紧凑版，只用于手机输入态。
 *
 * 与下方大图标区读同一份 `getHomePinnedCommandInfos()`，用户改设置两边一起变。
 * 不需要单独维护条目、顺序或上限；横向滚动承接超出屏幕的部分。
 */
function renderMiniCommandRow(
  home: HTMLElement,
  controller: WorkspaceController
): HTMLDivElement {
  const rowEl = home.createDiv({ cls: "sidet-home-mini-command-row" });
  const actionInfos = controller.getHomePinnedCommandInfos();
  if (actionInfos.length === 0) {
    return rowEl;
  }

  for (const actionInfo of actionInfos) {
    const chipEl = renderComposerChip(rowEl, {
      label: actionInfo.label,
      icon: actionInfo.icon || MINI_COMMAND_ICON,
      className: `sidet-home-mini-command${actionInfo.available ? "" : " is-disabled"}`,
      clickable: actionInfo.available,
      preserveFocus: true,
      ariaLabel: actionInfo.available
        ? actionInfo.label
        : `${actionInfo.label}（命令不可用）`,
      onClick: () => {
        void controller.executeHomePinnedCommand(actionInfo.commandId);
      }
    });
    chipEl.setAttr("data-sidet-home-mini-command", actionInfo.commandId);
    if (!actionInfo.available) {
      chipEl.setAttribute("aria-disabled", "true");
    }
  }

  return rowEl;
}
