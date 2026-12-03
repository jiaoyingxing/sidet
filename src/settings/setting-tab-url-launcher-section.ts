import { App, ButtonComponent, Notice, Setting, SettingGroup, setIcon, setTooltip } from "obsidian";
import { SIDET_OPEN_CHAT_ACTION, SIDET_URL_LAUNCH_ACTION, URL_LAUNCHER_LIMIT } from "../constants";
import { resolveRegisteredCommand, type RegisteredCommandInfo } from "../commands/command-registry";
import type SidetPlugin from "../main";
import type { UrlLauncherSetting } from "../types";
import { confirmSidetModal } from "../shared/modal/modal-discard-guard";
import { HomeCommandPickerModal } from "./home-command-picker-modals";
import { normalizeUrlLaunchers } from "./model";

interface BuiltInUrlLauncher {
  id: "open-chat" | "clipboard-import";
  name: string;
  icon: string;
  clipboard: boolean;
}

const BUILT_IN_URL_LAUNCHERS: readonly BuiltInUrlLauncher[] = [
  {
    id: "open-chat",
    name: "打开新对话",
    icon: "message-circle-plus",
    clipboard: false
  },
  {
    id: "clipboard-import",
    name: "导入剪贴板",
    icon: "clipboard-paste",
    clipboard: true
  }
];

/**
 * 设置页「启动」页的 URL 启动区。
 *
 * 2026-12-01 起主页接管了快捷方式的增删改与排序，设置页只保留 URL 启动：
 * 内置两条只读链接 + 自定义槽位（与主页图标同一份命令选择器）。
 */
export class UrlLauncherSection {
  private urlLauncherSetting: Setting | null = null;
  private urlLauncherAddButton: ButtonComponent | null = null;
  private urlLauncherListEl: HTMLElement | null = null;

  constructor(
    private readonly app: App,
    private readonly plugin: SidetPlugin,
    private readonly requestDisplay: () => void
  ) {}

  render(containerEl: HTMLElement): void {
    const group = new SettingGroup(containerEl).setHeading("URL 启动");
    group.addSetting((setting) => this.configureUrlLauncherRow(setting));
  }

  /** 行配置：display() 组路径与声明式「启动」页 URL 分组 render 回调共用。 */
  configureUrlLauncherRow(setting: Setting): void {
    this.urlLauncherSetting = setting;
    setting
      .setName("URL 启动入口")
      .setDesc(this.getUrlLauncherDescription())
      .setClass("sidet-settings-home-command-setting")
      .addButton((button) => {
        this.urlLauncherAddButton = button;
        button
          .setCta()
          .onClick(() => {
            this.openUrlLauncherCommandPicker();
          });
        this.syncUrlLauncherAddButton();
      });

    const listEl = setting.settingEl.createDiv({ cls: "sidet-settings-home-command-list" });
    this.urlLauncherListEl = listEl;
    this.renderUrlLauncherListContents(listEl);
  }

  /** 页入口 desc（声明式「启动」页 URL 分组 def 读取；页内行挂载后仍由 refresh 保持一致）。 */
  getUrlLauncherDescription(): string {
    return `内置 2 条；已设置 ${this.plugin.settings.urlLaunchers.length} / ${URL_LAUNCHER_LIMIT} 条自定义入口。`;
  }

  private syncUrlLauncherAddButton(): void {
    if (!this.urlLauncherAddButton) {
      return;
    }
    const isFull = this.plugin.settings.urlLaunchers.length >= URL_LAUNCHER_LIMIT;
    this.urlLauncherAddButton
      .setButtonText(isFull ? "已满" : "添加链接")
      .setDisabled(isFull);
  }

  private refreshUrlLauncherSection(): void {
    if (!this.urlLauncherSetting || !this.urlLauncherListEl) {
      this.requestDisplay();
      return;
    }
    this.urlLauncherSetting.descEl.setText(this.getUrlLauncherDescription());
    this.syncUrlLauncherAddButton();
    this.renderUrlLauncherListContents(this.urlLauncherListEl);
  }

  private renderUrlLauncherListContents(listEl: HTMLElement): void {
    const launchers = this.plugin.settings.urlLaunchers;
    listEl.empty();

    const rowsEl = listEl.createDiv({ cls: "sidet-settings-home-command-rows" });
    for (const launcher of BUILT_IN_URL_LAUNCHERS) {
      this.renderBuiltInUrlLauncherRow(rowsEl, launcher);
    }
    for (const launcher of launchers) {
      this.renderUrlLauncherRow(rowsEl, launcher);
    }
  }

  private renderBuiltInUrlLauncherRow(
    parent: HTMLElement,
    launcher: BuiltInUrlLauncher
  ): void {
    const href = this.buildBuiltInUrlLauncherHref(launcher);
    const rowEl = parent.createDiv({
      cls: "sidet-settings-home-command-row sidet-settings-home-url-row is-builtin"
    });
    rowEl.dataset.builtinLauncherId = launcher.id;

    const identityEl = rowEl.createDiv({ cls: "sidet-settings-home-command-identity" });
    const iconEl = identityEl.createDiv({ cls: "sidet-settings-home-command-icon" });
    setIcon(iconEl, launcher.icon);

    const textEl = identityEl.createDiv({ cls: "sidet-settings-home-command-text" });
    textEl.createDiv({
      cls: "sidet-settings-home-command-name",
      text: launcher.name
    });
    textEl.createDiv({
      cls: "sidet-settings-home-command-meta",
      text: `默认链接 · ${href}`
    });

    const actionsEl = rowEl.createDiv({ cls: "sidet-settings-home-command-actions" });
    this.createLightIconButton(actionsEl, "link", "复制链接", () => {
      void this.copyTextToClipboard(href);
    });
  }

  private renderUrlLauncherRow(parent: HTMLElement, launcher: UrlLauncherSetting): void {
    const commandInfo = this.resolveCommandOption(launcher.commandId);
    const iconId = commandInfo?.icon || "command";
    const rowEl = parent.createDiv({
      cls: `sidet-settings-home-command-row sidet-settings-home-url-row${commandInfo ? "" : " is-missing"}`
    });
    rowEl.dataset.commandId = launcher.commandId;
    rowEl.dataset.slot = String(launcher.slot);

    const identityEl = rowEl.createDiv({ cls: "sidet-settings-home-command-identity" });
    const iconEl = identityEl.createDiv({ cls: "sidet-settings-home-command-icon" });
    setIcon(iconEl, iconId);

    const textEl = identityEl.createDiv({ cls: "sidet-settings-home-command-text" });
    textEl.createDiv({
      cls: "sidet-settings-home-command-name",
      text: commandInfo?.name ?? launcher.commandId
    });
    textEl.createDiv({
      cls: `sidet-settings-home-command-meta${commandInfo ? "" : " is-missing"}`,
      text: commandInfo
        ? this.buildUrlLauncherHref(launcher.slot)
        : `命令不可用 · ${this.buildUrlLauncherHref(launcher.slot)}`
    });

    const actionsEl = rowEl.createDiv({ cls: "sidet-settings-home-command-actions" });
    this.createLightIconButton(actionsEl, "link", "复制链接", () => {
      void this.copyTextToClipboard(this.buildUrlLauncherHref(launcher.slot));
    });
    this.createLightIconButton(actionsEl, "trash-2", "移除", () => {
      this.openRemoveUrlLauncherConfirm(launcher);
    }, "is-danger");
  }

  private createLightIconButton(
    parent: HTMLElement,
    icon: string,
    label: string,
    onClick: () => void,
    extraClass = ""
  ): HTMLButtonElement {
    const button = parent.createEl("button", {
      cls: `clickable-icon sidet-settings-home-command-action${extraClass ? ` ${extraClass}` : ""}`,
      attr: {
        type: "button",
        "aria-label": label
      }
    });
    setIcon(button, icon);
    setTooltip(button, label);
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  private openUrlLauncherCommandPicker(): void {
    if (this.plugin.settings.urlLaunchers.length >= URL_LAUNCHER_LIMIT) {
      new Notice(`URL 启动入口最多只能设置 ${URL_LAUNCHER_LIMIT} 条。`, 2600);
      return;
    }

    new HomeCommandPickerModal(
      this.app,
      new Set(this.plugin.settings.urlLaunchers.map((item) => item.commandId)),
      async (command) => {
        await this.addUrlLauncher(command.id);
      },
      {
        placeholder: "搜索要绑定到 URL 的命令、插件名或 ID",
        emptyStateText: "没有可添加的 URL 启动命令",
        // URL 启动仍要用「新建标签页」打开主页，这一处不隐藏。
        excludeSelfReferentialCommands: false
      }
    ).open();
  }

  private async setUrlLaunchers(
    launchers: UrlLauncherSetting[],
    options: { refreshSection?: boolean } = {}
  ): Promise<void> {
    this.plugin.settings.urlLaunchers = normalizeUrlLaunchers(launchers);
    await this.plugin.savePluginSettings();
    if (options.refreshSection) {
      this.refreshUrlLauncherSection();
      return;
    }
    this.requestDisplay();
  }

  private resolveCommandOption(commandId: string): RegisteredCommandInfo | null {
    return resolveRegisteredCommand(this.app, commandId);
  }

  private getNextAvailableUrlLauncherSlot(): number | null {
    const usedSlots = new Set(this.plugin.settings.urlLaunchers.map((item) => item.slot));
    for (let slot = 1; slot <= URL_LAUNCHER_LIMIT; slot += 1) {
      if (!usedSlots.has(slot)) {
        return slot;
      }
    }
    return null;
  }

  private buildUrlLauncherHref(slot: number): string {
    const params = new URLSearchParams();
    params.set("vault", this.app.vault.getName());
    params.set("slot", String(slot));
    return `obsidian://${SIDET_URL_LAUNCH_ACTION}?${params.toString()}`;
  }

  private buildBuiltInUrlLauncherHref(launcher: BuiltInUrlLauncher): string {
    const params = new URLSearchParams();
    params.set("vault", this.app.vault.getName());
    if (launcher.clipboard) {
      params.set("clipboard", "1");
    }
    return `obsidian://${SIDET_OPEN_CHAT_ACTION}?${params.toString()}`;
  }

  private async copyTextToClipboard(text: string): Promise<void> {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        new Notice("已复制", 1200);
        return;
      }
    } catch (error) {
      console.warn("Sidet：设置页复制失败，尝试降级。", error);
    }

    const textareaEl = createEl("textarea");
    textareaEl.value = text;
    textareaEl.setAttribute("readonly", "true");
    textareaEl.setCssProps({
      position: "fixed",
      left: "-9999px",
      top: "0",
      opacity: "0"
    });
    document.body.appendChild(textareaEl);
    textareaEl.select();
    const copied = document.execCommand("copy");
    textareaEl.remove();

    if (!copied) {
      new Notice("复制失败", 1800);
      return;
    }
    new Notice("已复制", 1200);
  }

  private async addUrlLauncher(commandId: string): Promise<void> {
    if (this.plugin.settings.urlLaunchers.some((item) => item.commandId === commandId)) {
      new Notice("这个命令已经绑定到 URL 启动入口。", 2600);
      return;
    }
    if (this.plugin.settings.urlLaunchers.length >= URL_LAUNCHER_LIMIT) {
      new Notice("URL 启动入口最多只能设置 8 条。", 2600);
      return;
    }
    const slot = this.getNextAvailableUrlLauncherSlot();
    if (!slot) {
      new Notice("没有可用的 URL 启动槽位。", 2600);
      return;
    }

    await this.setUrlLaunchers(
      [
        ...this.plugin.settings.urlLaunchers,
        {
          slot,
          commandId
        }
      ],
      { refreshSection: true }
    );
  }

  private async removeUrlLauncher(slot: number): Promise<void> {
    await this.setUrlLaunchers(
      this.plugin.settings.urlLaunchers.filter((item) => item.slot !== slot),
      { refreshSection: true }
    );
  }

  private openRemoveUrlLauncherConfirm(launcher: UrlLauncherSetting): void {
    const commandInfo = this.resolveCommandOption(launcher.commandId);
    const commandName = commandInfo?.name ?? launcher.commandId;
    void confirmSidetModal(this.app, {
      title: "删除 URL 启动入口",
      message: `确定删除“${commandName}”的 URL 启动入口吗？`,
      description: "删除后这条固定链接会失效，但不会影响主页上的同名命令。",
      confirmText: "删除",
      cancelText: "取消",
      warning: true
    }).then((confirmed) => {
      if (confirmed) {
        void this.removeUrlLauncher(launcher.slot);
      }
    });
  }
}
