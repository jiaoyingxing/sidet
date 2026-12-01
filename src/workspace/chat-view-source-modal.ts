import { ButtonComponent, Modal, TFile, type App } from "obsidian";
import { createSidetModalFooter } from "../shared/modal/sidet-modal-shell";
import type { MessageSource } from "../types";

export interface AnswerSourceTarget {
  source: MessageSource;
  index: number;
}

interface ChatViewSourceModalOptions {
  app: App;
  copyText: (text: string) => Promise<void>;
}

/**
 * 来源详情使用宿主 Modal，不再自绘浮层或底部抽屉。
 *
 * 只保留宿主弹窗里真正有用的内容：标题、来源序号与站点、摘要、打开原文。
 * 已读全文 / 仅摘要不再做成徽章；摘要型来源在 footer 末尾统一说明未逐页核对。
 * 笔记来源（kind = "note"）显示库内路径，动作是打开笔记与复制路径。
 */
export class ChatViewSourceModal extends Modal {
  constructor(
    private readonly options: ChatViewSourceModalOptions,
    private readonly target: AnswerSourceTarget
  ) {
    super(options.app);
  }

  override onOpen(): void {
    const { source, index } = this.target;
    const isNote = source.kind === "note";
    this.titleEl.setText(source.title || (isNote ? source.path : source.url) || "来源");

    const metaParts = [`来源 ${index}`];
    if (isNote && source.path) {
      metaParts.push(source.path);
    } else if (source.host) {
      metaParts.push(source.host);
    }
    this.contentEl.createDiv({
      cls: "sidet-source-modal-meta",
      text: metaParts.join(" · ")
    });

    if (source.note?.trim()) {
      this.contentEl.createEl("p", {
        cls: "sidet-source-modal-snippet",
        text: source.note.trim()
      });
    }

    const footerEl = createSidetModalFooter(this.contentEl);
    if (source.url) {
      const url = source.url;
      new ButtonComponent(footerEl)
        .setButtonText("打开原文")
        .setCta()
        .onClick(() => {
          window.open(url, "_blank", "noopener,noreferrer");
          this.close();
        });

      new ButtonComponent(footerEl)
        .setButtonText("复制链接")
        .setClass("mod-cancel")
        .onClick(() => {
          void this.options.copyText(url);
        });
    } else if (isNote && source.path) {
      const path = source.path;
      new ButtonComponent(footerEl)
        .setButtonText("打开笔记")
        .setCta()
        .onClick(() => {
          this.openNote(path);
          this.close();
        });

      new ButtonComponent(footerEl)
        .setButtonText("复制路径")
        .setClass("mod-cancel")
        .onClick(() => {
          void this.options.copyText(path);
        });
    } else {
      new ButtonComponent(footerEl)
        .setButtonText("关闭")
        .onClick(() => this.close());
    }
  }

  private openNote(path: string): void {
    const file = this.options.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      void this.options.app.workspace.getLeaf("tab").openFile(file);
    }
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
