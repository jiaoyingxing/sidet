import { Notice } from "obsidian";
import {
  resolveHomeCommandDropPoint,
  resolveHomeCommandGrabOffset,
  resolveHomeCommandInsertionIndex,
  type HomeCommandPoint,
  type HomeCommandRect
} from "./home-command-sort-geometry";

interface HomeCommandMoveRuntimeOptions {
  /** 可拖动的图标按钮（网格子项，按当前展示顺序）。 */
  getItemEls: () => HTMLElement[];
  /** 提交新顺序（commandId 数组）。 */
  onCommitOrder: (commandIds: string[]) => Promise<void>;
}

const DRAG_THRESHOLD = 6;
/** 触摸点空白退出允许的滑动距离：超过就按滚动 / 拖动处理，不算一次点按。 */
const BLANK_TAP_SLOP = 10;

/** 量一个元素的矩形；量不到（未布局 / 已卸载）时返回全零。 */
function readRect(el: HTMLElement): HomeCommandRect {
  const rect = el.getBoundingClientRect();
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height
  };
}

/**
 * 主页移动模式（2026-12-01 由设置页列表拖拽迁移到主页，交互基线取自本仓
 * Square 的排序模式）：
 *
 * - 进入：整页变淡，图标换成可拖动；版面上出现一格虚线空槽，表示松手后的落点。
 * - 拖动：按住任一图标抬起一枚浮层，空槽实时吸附到最近的插入位。
 * - 退出：点空白（鼠标按下即退出，触摸抬手未滑动才退出）、按 Esc 或点末尾
 *   「添加」槽位；退出时落一次顺序。
 *
 * 只改展示顺序（`homePinnedCommands` 数组），不改命令 ID、图标覆盖或执行语义。
 * 拖拽期间不接管滚动：主页网格最多 12 格，F 三行内可见。
 */
export class HomeCommandMoveRuntime {
  private moveMode = false;
  private rootEl: HTMLElement | null = null;
  private gridEl: HTMLElement | null = null;
  private placeholderEl: HTMLElement | null = null;
  private ghostEl: HTMLElement | null = null;
  private dragItemEl: HTMLElement | null = null;
  private pointerId: number | null = null;
  private startX = 0;
  private startY = 0;
  private hasMoved = false;
  private dragRect = { width: 0, height: 0 };
  private grabOffset: HomeCommandPoint = { x: 0, y: 0 };
  private outsidePointerBound = false;
  /** 触摸在空白处按下后的候选点按；抬手未滑动才退出移动模式。 */
  private pendingBlankTap: {
    pointerId: number;
    startX: number;
    startY: number;
  } | null = null;

  constructor(private readonly options: HomeCommandMoveRuntimeOptions) {}

  isMoveMode(): boolean {
    return this.moveMode;
  }

  bind(rootEl: HTMLElement, gridEl: HTMLElement): void {
    this.rootEl = rootEl;
    this.gridEl = gridEl;
    rootEl.addEventListener("pointerdown", this.handleRootPointerDown, { capture: true });
    rootEl.addEventListener("pointermove", this.handleRootPointerMove, { capture: true });
    rootEl.addEventListener("pointerup", this.handleRootPointerUp, { capture: true });
    rootEl.addEventListener("pointercancel", this.handleRootPointerCancel, { capture: true });
    rootEl.addEventListener("keydown", this.handleKeyDown);
    for (const itemEl of this.options.getItemEls()) {
      itemEl.addEventListener("pointerdown", this.handleItemPointerDown);
    }
  }

  /** 主页重绘 / 视图关闭：退出移动模式并撤掉所有监听，不写回顺序。 */
  dispose(): void {
    this.exit({ commit: false });
    this.rootEl?.removeEventListener("pointerdown", this.handleRootPointerDown, { capture: true });
    this.rootEl?.removeEventListener("pointermove", this.handleRootPointerMove, { capture: true });
    this.rootEl?.removeEventListener("pointerup", this.handleRootPointerUp, { capture: true });
    this.rootEl?.removeEventListener("pointercancel", this.handleRootPointerCancel, { capture: true });
    this.rootEl?.removeEventListener("keydown", this.handleKeyDown);
    for (const itemEl of this.options.getItemEls()) {
      itemEl.removeEventListener("pointerdown", this.handleItemPointerDown);
    }
    this.rootEl = null;
    this.gridEl = null;
  }

  enter(rootEl: HTMLElement, gridEl: HTMLElement): void {
    if (this.moveMode) {
      return;
    }
    this.moveMode = true;
    this.pendingBlankTap = null;
    rootEl.addClass("is-home-move-mode");
    gridEl.addClass("is-home-move-mode");
    new Notice("拖动图标调整顺序，点空白处结束。", 2600);
    if (!this.outsidePointerBound) {
      rootEl.ownerDocument.addEventListener("pointerdown", this.handleOutsidePointerDown, { capture: true });
      this.outsidePointerBound = true;
    }
  }

  exit(options: { commit?: boolean } = {}): void {
    if (!this.moveMode) {
      return;
    }
    this.finishDrag(false);
    this.pendingBlankTap = null;
    this.moveMode = false;
    this.rootEl?.removeClass("is-home-move-mode");
    this.gridEl?.removeClass("is-home-move-mode");
    this.placeholderEl?.detach();
    this.placeholderEl = null;
    const doc = this.rootEl?.ownerDocument;
    if (doc && this.outsidePointerBound) {
      doc.removeEventListener("pointerdown", this.handleOutsidePointerDown, { capture: true });
      this.outsidePointerBound = false;
    }
    if (options.commit !== false && this.gridEl) {
      const orderedIds = Array.from(this.gridEl.querySelectorAll<HTMLElement>(".sidet-home-command-item"))
        .map((itemEl) => itemEl.dataset.commandId ?? "")
        .filter(Boolean);
      if (orderedIds.length > 0) {
        void this.options.onCommitOrder(orderedIds);
      }
    }
  }

  private handleRootPointerDown = (event: PointerEvent): void => {
    if (!this.moveMode) {
      return;
    }
    const target = event.target as HTMLElement | null;
    // 图标与「添加」槽位有自己的处理链：图标进入拖动，「添加」在移动模式里隐藏。
    if (target?.closest(".sidet-home-command-item")) {
      return;
    }
    if (target?.closest(".sidet-home-command-add")) {
      return;
    }
    if (event.pointerType === "mouse") {
      // 桌面空白处按下即退出。
      if (event.button === 0) {
        this.exit();
      }
      return;
    }
    // 触摸 / 触控笔不能按下就退：那会把「想滚动主页」也当成结束移动。
    // 先记候选，抬手时没超过点按容差才退出；滑动由 pointercancel 或下面的
    // move 处理取消。
    this.pendingBlankTap = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY
    };
  };

  private handleRootPointerMove = (event: PointerEvent): void => {
    const pending = this.pendingBlankTap;
    if (!pending || event.pointerId !== pending.pointerId) {
      return;
    }
    if (
      Math.abs(event.clientX - pending.startX) > BLANK_TAP_SLOP
      || Math.abs(event.clientY - pending.startY) > BLANK_TAP_SLOP
    ) {
      this.pendingBlankTap = null;
    }
  };

  private handleRootPointerUp = (event: PointerEvent): void => {
    const pending = this.pendingBlankTap;
    if (!pending || event.pointerId !== pending.pointerId) {
      return;
    }
    this.pendingBlankTap = null;
    // 触摸点空白退出。桌面已在 pointerdown 退出，这里不会命中。
    this.exit();
  };

  private handleRootPointerCancel = (event: PointerEvent): void => {
    if (this.pendingBlankTap?.pointerId === event.pointerId) {
      this.pendingBlankTap = null;
    }
  };

  private handleOutsidePointerDown = (event: PointerEvent): void => {
    if (!this.moveMode) {
      return;
    }
    const target = event.target as Node | null;
    if (target && this.rootEl?.contains(target)) {
      return;
    }
    this.exit();
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.moveMode || event.key !== "Escape") {
      return;
    }
    event.preventDefault();
    this.exit();
  };

  private handleItemPointerDown = (event: PointerEvent): void => {
    if (!this.moveMode) {
      return;
    }
    if (event.pointerType === "touch") {
      // 移动模式下的触摸拖动走原生 pointer 事件，阻止合成 click 落到命令按钮。
      event.preventDefault();
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const itemEl = event.currentTarget as HTMLElement;
    if (!itemEl.dataset.commandId || this.dragItemEl) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const pointerId = event.pointerId;
    this.pointerId = pointerId;
    this.dragItemEl = itemEl;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.hasMoved = false;
    // 抓取偏移在按下时算一次：之后一律用「指针 + 偏移」作为落点判定位置，
    // 否则指针按在图标边缘时，图标中心越过隔壁了落点还不跟手（Square 同款）。
    this.grabOffset = resolveHomeCommandGrabOffset(
      readRect(itemEl),
      { x: event.clientX, y: event.clientY }
    );
    try {
      itemEl.setPointerCapture(pointerId);
    } catch {
      // Pointer capture 在部分 WebView 上不可用；window 监听仍能收到移动。
    }

    const handleMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) {
        return;
      }
      moveEvent.preventDefault();
      this.handleDragMove(moveEvent);
    };
    const handleEnd = (endEvent: PointerEvent): void => {
      if (endEvent.pointerId !== pointerId) {
        return;
      }
      this.unbindDragListeners();
      this.finishDrag(true);
    };
    const handleCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) {
        return;
      }
      this.unbindDragListeners();
      this.finishDrag(false);
    };

    this.unbindDragListeners = () => {
      window.removeEventListener("pointermove", handleMove, { capture: true });
      window.removeEventListener("pointerup", handleEnd, { capture: true });
      window.removeEventListener("pointercancel", handleCancel, { capture: true });
    };
    window.addEventListener("pointermove", handleMove, { capture: true, passive: false });
    window.addEventListener("pointerup", handleEnd, { capture: true });
    window.addEventListener("pointercancel", handleCancel, { capture: true });
  };

  private unbindDragListeners = (): void => undefined;

  private handleDragMove(event: PointerEvent): void {
    const itemEl = this.dragItemEl;
    if (!itemEl || !this.gridEl) {
      return;
    }
    const distance = Math.hypot(event.clientX - this.startX, event.clientY - this.startY);
    if (!this.hasMoved) {
      if (distance < DRAG_THRESHOLD) {
        return;
      }
      this.hasMoved = true;
      this.beginDragArtifacts(itemEl);
    }
    // 浮层与落点判定共用同一个「图标中心」：按抓取偏移摆放，按下时图标不会跳一下。
    const dropPoint = resolveHomeCommandDropPoint(
      { x: event.clientX, y: event.clientY },
      this.grabOffset
    );
    if (this.ghostEl) {
      this.ghostEl.style.left = `${dropPoint.x - this.dragRect.width / 2}px`;
      this.ghostEl.style.top = `${dropPoint.y - this.dragRect.height / 2}px`;
    }
    this.movePlaceholder(dropPoint);
  }

  private beginDragArtifacts(itemEl: HTMLElement): void {
    const gridEl = this.gridEl;
    if (!gridEl) {
      return;
    }
    const rect = itemEl.getBoundingClientRect();
    this.placeholderEl?.detach();
    const placeholderEl = gridEl.createDiv({ cls: "sidet-home-command-placeholder" });
    placeholderEl.setAttribute("aria-hidden", "true");
    placeholderEl.setCssProps({
      width: `${rect.width}px`,
      height: `${rect.height}px`
    });
    gridEl.insertBefore(placeholderEl, itemEl);
    this.placeholderEl = placeholderEl;

    // 浮层先按原始矩形摆好，再隐藏源图标：矩形必须在 display:none 之前取。
    const ghostEl = itemEl.cloneNode(true) as HTMLElement;
    ghostEl.addClass("sidet-home-command-ghost");
    ghostEl.setAttribute("aria-hidden", "true");
    ghostEl.setCssProps({
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`
    });
    gridEl.ownerDocument.body.appendChild(ghostEl);
    this.ghostEl = ghostEl;
    this.dragRect = { width: rect.width, height: rect.height };

    itemEl.addClass("is-move-source");
    gridEl.addClass("is-moving-item");
  }

  private movePlaceholder(point: HomeCommandPoint): void {
    const gridEl = this.gridEl;
    const placeholderEl = this.placeholderEl;
    if (!gridEl || !placeholderEl) {
      return;
    }
    // 参与落点计算的必须是**网格里真实的每一格**，包括占位槽自己：
    // 让位之后占位槽就占着某一格，若把它排除在外，它后面所有格子的坐标会
    // 整体错位一格，判定随之拉锯（实测「盖住 130% 偶尔也不动」）。
    // 末尾「添加」槽位仍排除：它不参与排序，落点一律停在它之前。
    const slotEls = (Array.from(gridEl.children) as HTMLElement[]).filter(
      (childEl) =>
        childEl === placeholderEl
        || (childEl.classList.contains("sidet-home-command-item")
          && !childEl.classList.contains("is-move-source")
          && !childEl.classList.contains("sidet-home-command-add")
          && Boolean(childEl.dataset.commandId))
    );
    if (slotEls.length === 0) {
      return;
    }
    const targetIndex = resolveHomeCommandInsertionIndex(
      slotEls.map(readRect),
      point
    );
    // 绝对格号：落点在第几格，占位槽就该落在第几格。
    //
    // 参照物必须取自**不含占位槽自己**的列表：用含自己的 `slotEls[targetIndex]`
    // 当下标时，占位槽已经站在目标位前面，`insertBefore(自己, 自己后面那个)`
    // 是空操作——落点会卡死（实测从 x=484 拖到 x=700 整整两格都不动）。
    if (slotEls.indexOf(placeholderEl) === targetIndex) {
      return;
    }
    const withoutPlaceholder = slotEls.filter((slotEl) => slotEl !== placeholderEl);
    const referenceEl = withoutPlaceholder[targetIndex] ?? this.resolveAddSlotEl();
    if (!referenceEl) {
      if (placeholderEl !== gridEl.lastElementChild) {
        gridEl.appendChild(placeholderEl);
      }
      return;
    }
    gridEl.insertBefore(placeholderEl, referenceEl);
  }

  /** 末尾固定的「添加」槽位：落点必须停在它前面，保证它始终在最后。 */
  private resolveAddSlotEl(): HTMLElement | null {
    return this.gridEl?.querySelector<HTMLElement>(".sidet-home-command-add") ?? null;
  }

  private finishDrag(commit: boolean): void {
    const itemEl = this.dragItemEl;
    const gridEl = this.gridEl;
    const placeholderEl = this.placeholderEl;
    const ghostEl = this.ghostEl;
    const pointerId = this.pointerId;

    if (ghostEl) {
      ghostEl.detach();
    }
    this.ghostEl = null;

    if (itemEl) {
      // 先落位再恢复显示：源图标在 is-move-source 期间不占布局，
      // 顺序反了会在原位闪一下再跳到新位置。
      if (commit && this.hasMoved && placeholderEl && gridEl && placeholderEl.parentElement === gridEl) {
        gridEl.insertBefore(itemEl, placeholderEl);
      }
      itemEl.removeClass("is-move-source");
      try {
        if (pointerId !== null) {
          itemEl.releasePointerCapture(pointerId);
        }
      } catch {
        // noop
      }
    }
    placeholderEl?.detach();
    this.placeholderEl = null;
    gridEl?.removeClass("is-moving-item");
    this.dragItemEl = null;
    this.pointerId = null;
    this.hasMoved = false;
    this.unbindDragListeners = () => undefined;
  }
}
