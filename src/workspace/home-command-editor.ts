import { App, ButtonComponent, Menu, Modal, Notice, Platform } from "obsidian";
import { HOME_PINNED_COMMAND_LIMIT } from "../constants";
import { HomeCommandPickerModal, HomeIconPickerModal } from "../settings/home-command-picker-modals";
import { confirmSidetModal } from "../shared/modal/modal-discard-guard";
import { createSidetModalFooter } from "../shared/modal/sidet-modal-shell";
import { openInlineActionMenu, type InlineActionMenuItem } from "./inline-action-menu";
import type { HomePinnedCommandInfo, WorkspaceController } from "./workspace-controller";

interface HomeCommandMenuOptions {
  app: App;
  anchorEl: HTMLElement;
  info: HomePinnedCommandInfo;
  controller: WorkspaceController;
  canMove: boolean;
  /** 桌面右键的原始事件：有它就在指针处开原生菜单。 */
  event?: MouseEvent;
  onEnterMoveMode: () => void;
}

/**
 * 主页图标菜单（2026-12-01 主页接管设置页「添加 / 移除 / 排序」后新增）。
 * 桌面右键、手机长按打开同一份项目；删除是唯一破坏性动作，单独分段并走确认弹窗。
 */
export function openHomeCommandMenu(options: HomeCommandMenuOptions): void {
  const { app, anchorEl, info, controller, canMove, event, onEnterMoveMode } = options;
  const items: InlineActionMenuItem[] = [
    {
      title: "重命名",
      icon: "pencil",
      onSelect: () => {
        openHomeCommandRenameModal(app, info, controller);
      }
    },
    {
      title: "更改图标",
      icon: "image",
      onSelect: () => {
        new HomeIconPickerModal(app, async (iconId) => {
          await controller.updateHomePinnedCommand(info.commandId, { iconOverride: iconId });
        }).open();
      }
    },
    {
      title: "移动",
      icon: "move",
      disabled: !canMove,
      onSelect: onEnterMoveMode
    },
    {
      title: "删除",
      icon: "trash-2",
      danger: true,
      sectionStart: true,
      onSelect: () => {
        void confirmSidetModal(app, {
          title: "删除主页图标",
          message: `确定从主页删除“${info.label}”吗？`,
          confirmText: "删除",
          cancelText: "取消",
          warning: true
        }).then((confirmed) => {
          if (confirmed) {
            void controller.removeHomePinnedCommand(info.commandId);
          }
        });
      }
    }
  ];

  if (Platform.isMobile || Platform.isPhone) {
    openInlineActionMenu({
      anchorEl,
      items,
      verticalDirection: "down"
    });
    return;
  }

  const menu = new Menu();
  let hasAddedItem = false;
  for (const item of items) {
    if (item.sectionStart && hasAddedItem) {
      menu.addSeparator();
    }
    menu.addItem((menuItem) => {
      menuItem
        .setTitle(item.title)
        .setDisabled(Boolean(item.disabled))
        .onClick(item.onSelect);
      if (item.icon) {
        menuItem.setIcon(item.icon);
      }
      if (item.danger) {
        menuItem.setWarning(true);
      }
    });
    hasAddedItem = true;
  }
  if (event) {
    menu.showAtMouseEvent(event);
    return;
  }
  const rect = anchorEl.getBoundingClientRect();
  menu.showAtPosition({ x: rect.left, y: rect.bottom, overlap: false }, anchorEl.ownerDocument);
}

/** 主页末尾「添加」槽位与菜单「添加」同源：都走这份命令选择器。 */
export function openHomeCommandPicker(controller: WorkspaceController): void {
  const app = controller.getApp();
  if (controller.isHomePinnedCommandsFull()) {
    new Notice(`主页图标最多 ${HOME_PINNED_COMMAND_LIMIT} 个，删除一个后再添加。`, 2600);
    return;
  }
  new HomeCommandPickerModal(
    app,
    new Set(controller.getHomePinnedCommandInfos().map((info) => info.commandId)),
    async (command) => {
      await controller.addHomePinnedCommand(command.id);
    },
    {
      placeholder: "搜索要添加到主页的命令、插件名或 ID",
      emptyStateText: "没有可添加的主页图标"
    }
  ).open();
}

/** 重命名弹窗输入框的固定提示词：不随命令名变化，含义是「留空＝按默认显示」。 */
const HOME_COMMAND_RENAME_PLACEHOLDER = "留空按默认显示";

interface RenameModalOptions {
  initialValue: string;
  /** 输入框占位：固定提示词，不随命令变化。 */
  placeholder: string;
  /** 说明句：当前命令的全称（带来源前缀），让用户知道自己在改哪一条。 */
  commandFullName: string;
  onSubmit: (value: string) => Promise<void>;
}

/**
 * 重命名弹窗说明句用的「命令全称」：带来源前缀的原文。
 *
 * 宿主与第三方命令本身常含前缀（「快速切换: 打开快速切换」「EasySync: 立即同步」），
 * 原样使用；核心插件命令往往只有动作名（「新建笔记」），补成「文件列表: 新建笔记」。
 * 只用于弹窗陈述，不改命令 ID、图标与执行语义。
 */
function resolveCommandFullName(info: HomePinnedCommandInfo): string {
  const { commandName, sourceLabel } = info;
  if (!sourceLabel) {
    return commandName;
  }
  if (commandName.startsWith(`${sourceLabel}:`) || commandName.startsWith(`${sourceLabel}：`)) {
    return commandName;
  }
  return `${sourceLabel}: ${commandName}`;
}

/**
 * 重命名主页图标：只改图标下方的展示名。
 *
 * 说明句写当前命令的全称（含来源），用户一眼看出改的是哪一条命令；
 * 输入框留空保存＝清掉自定义名并恢复命令自带名称（`labelOverride` 置空）。
 */
function openHomeCommandRenameModal(
  app: App,
  info: HomePinnedCommandInfo,
  controller: WorkspaceController
): void {
  window.setTimeout(() => {
    new HomeCommandRenameModal(app, {
      initialValue: info.labelOverride || "",
      placeholder: HOME_COMMAND_RENAME_PLACEHOLDER,
      commandFullName: resolveCommandFullName(info),
      onSubmit: async (value) => {
        const labelOverride = value.trim() === info.defaultLabel ? "" : value.trim();
        await controller.updateHomePinnedCommand(info.commandId, { labelOverride });
      }
    }).open();
  }, 0);
}

class HomeCommandRenameModal extends Modal {
  private inputEl: HTMLInputElement | null = null;
  private saveButtonEl: HTMLButtonElement | null = null;
  private submitting = false;

  constructor(
    app: App,
    private readonly options: RenameModalOptions
  ) {
    super(app);
  }

  override onOpen(): void {
    this.modalEl.addClass("sidet-rename-modal");
    this.titleEl.setText("修改显示名称");
    this.contentEl.empty();

    const bodyEl = this.contentEl.createDiv({ cls: "sidet-rename-modal-body" });
    this.inputEl = bodyEl.createEl("input", {
      cls: "sidet-rename-modal-input",
      type: "text"
    });
    this.inputEl.value = this.options.initialValue;
    this.inputEl.placeholder = this.options.placeholder;
    this.inputEl.setAttr("aria-label", "图标下方显示的名称");

    // 只留命令全称本身：它带来源前缀，用户一眼看出改的是哪一条命令。
    this.contentEl.createEl("p", {
      cls: "setting-item-description",
      text: this.options.commandFullName
    });

    const actionsEl = createSidetModalFooter(this.contentEl);
    new ButtonComponent(actionsEl)
      .setButtonText("取消")
      .setClass("mod-cancel")
      .onClick(() => {
        this.close();
      });

    this.saveButtonEl = new ButtonComponent(actionsEl)
      .setButtonText("保存")
      .setCta()
      .onClick(() => {
        void this.submit();
      })
      .buttonEl;

    this.inputEl.addEventListener("input", () => {
      this.syncSaveButton();
    });
    this.inputEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.close();
        return;
      }
      if (event.key !== "Enter") {
        return;
      }
      event.preventDefault();
      void this.submit();
    });

    this.syncSaveButton();
    window.setTimeout(() => {
      if (!this.inputEl) {
        return;
      }
      this.inputEl.focus();
      this.inputEl.select();
    }, 0);
  }

  override onClose(): void {
    this.contentEl.empty();
    this.inputEl = null;
    this.saveButtonEl = null;
    this.submitting = false;
  }

  private syncSaveButton(): void {
    if (!this.saveButtonEl) {
      return;
    }
    this.saveButtonEl.disabled = this.submitting;
  }

  private async submit(): Promise<void> {
    if (!this.inputEl || this.submitting) {
      return;
    }
    this.submitting = true;
    this.syncSaveButton();
    try {
      await this.options.onSubmit(this.inputEl.value);
      this.close();
    } catch (error) {
      console.error("Sidet：重命名主页图标失败", error);
      new Notice("保存失败，请稍后重试。", 2600);
    } finally {
      this.submitting = false;
      this.syncSaveButton();
    }
  }
}
