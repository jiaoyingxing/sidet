import { App, WorkspaceLeaf } from "obsidian";
import { CHAT_VIEW_TYPE } from "../constants";
import {
  getCommandRegistry,
  getRegistryCommand
} from "../commands/command-registry";
import {
  isLeafInSideDock,
  WorkspaceLeafNavigation
} from "./workspace-leaf-navigation";

const EMPTY_VIEW_TYPE = "empty";

/**
 * 原生新标签入口统一落在 Sidet 主页（2026-11-30 用户拍板：主页替代宿主空白页）。
 *
 * 宿主顶部 `+`、`workspace:new-tab`（文件菜单 / 快捷键 / 手机底部与标签切换器 `+`）
 * 全部汇到同一个主页入口：没有主页就创建，已有主页就聚焦它；是否把光标放进输入框
 * 由设置「新标签自动聚焦输入框」决定（默认关）。
 * 不再放行宿主原生空白页；打开文件时宿主会让当前叶子短暂经过 `empty`，那条豁免保留。
 */
export class WorkspaceNativeNewTabTakeover {
  private readonly patchedCommandRestorers: Array<() => void> = [];
  private readonly suppressedNativeEmptyLeaves = new WeakSet<WorkspaceLeaf>();
  private nativeNewTabRecoveryTask: Promise<void> | null = null;
  private nativeNewTabArbitrationTask: Promise<void> = Promise.resolve();

  constructor(
    private readonly app: App,
    private readonly leafNavigation: WorkspaceLeafNavigation
  ) {}

  install(): () => void {
    this.patchEmptyRootLeafTakeover();

    const candidateIds = [
      "workspace:new-tab",
      "app:new-tab"
    ];
    for (const commandId of candidateIds) {
      this.patchNativeNewTabCommand(commandId);
    }

    return () => {
      this.destroy();
    };
  }

  scheduleRecovery(): void {
    if (this.nativeNewTabRecoveryTask) {
      return;
    }

    let task: Promise<void> | null = null;
    task = Promise.resolve()
      .then(() => Promise.resolve().then(() => this.recoverNativeNewTabLeaf()))
      .catch((error) => {
        console.error("Sidet：新标签兜底挂载失败", error);
      })
      .finally(() => {
        if (this.nativeNewTabRecoveryTask === task) {
          this.nativeNewTabRecoveryTask = null;
        }
      });
    this.nativeNewTabRecoveryTask = task;
  }

  destroy(): void {
    while (this.patchedCommandRestorers.length > 0) {
      const restore = this.patchedCommandRestorers.pop();
      restore?.();
    }
  }

  private queueNativeNewTab(): void {
    this.nativeNewTabArbitrationTask = this.nativeNewTabArbitrationTask
      .then(() => this.leafNavigation.openNewChatTab())
      .then(() => undefined)
      .catch((error) => {
        console.error("Sidet：新标签仲裁失败", error);
      });
  }

  private async recoverNativeNewTabLeaf(): Promise<void> {
    const candidateLeaf = this.getRecoverableEmptyRootLeaf();
    if (!candidateLeaf) {
      return;
    }

    if (this.leafNavigation.getHomepageLeaf()) {
      await this.leafNavigation.openNewChatTab();
      if (this.isRecoverableEmptyRootLeaf(candidateLeaf)) {
        candidateLeaf.detach();
      }
      return;
    }

    await this.leafNavigation.mountFreshChatLeaf(candidateLeaf, {
      activate: true,
      // 这条 pre-paint 恢复链也是宿主新标签入口，必须与 openNewChatTab 听同一个设置。
      focusComposer: this.leafNavigation.shouldFocusComposerOnNewTab()
    });
  }

  private getRecoverableEmptyRootLeaf(): WorkspaceLeaf | null {
    const activeLeaf = this.app.workspace.activeLeaf;
    if (this.isRecoverableEmptyRootLeaf(activeLeaf)) {
      return activeLeaf;
    }

    const mostRecentRootLeaf = this.leafNavigation.getMostRecentRootLeaf();
    if (this.isRecoverableEmptyRootLeaf(mostRecentRootLeaf)) {
      return mostRecentRootLeaf;
    }

    return null;
  }

  private isRecoverableEmptyRootLeaf(leaf: WorkspaceLeaf | null): leaf is WorkspaceLeaf {
    if (!leaf) {
      return false;
    }
    return this.shouldInterceptEmptyRootLeaf(leaf, leaf.getViewState());
  }

  private patchEmptyRootLeafTakeover(): void {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- 刻意提取原型方法用于包装与恢复，调用时显式 .call(this) 传入 leaf
    const originalSetViewState = WorkspaceLeaf.prototype.setViewState;
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- 原型补丁需要同时保留动态 this（leaf）并捕获插件实例
    const takeover = this;

    const patchedSetViewState: WorkspaceLeaf["setViewState"] = function(
      this: WorkspaceLeaf,
      viewState,
      eState
    ) {
      const intercepted = takeover.interceptEmptyRootLeafSetViewState(this, viewState);
      if (intercepted) {
        return intercepted;
      }
      return originalSetViewState.call(this, viewState, eState);
    };

    WorkspaceLeaf.prototype.setViewState = patchedSetViewState;
    this.patchedCommandRestorers.push(() => {
      if (WorkspaceLeaf.prototype.setViewState === patchedSetViewState) {
        WorkspaceLeaf.prototype.setViewState = originalSetViewState;
      }
    });
  }

  private interceptEmptyRootLeafSetViewState(
    leaf: WorkspaceLeaf,
    viewState: ReturnType<WorkspaceLeaf["getViewState"]>
  ): Promise<void> | null {
    if (!this.shouldInterceptEmptyRootLeaf(leaf, viewState)) {
      return null;
    }

    // 已有唯一主页：这个空叶只会变成第二个主页。不放行挂载，交给恢复链聚焦已有主页
    // 并移除它；没有主页时才让这个空叶就地成为主页。
    if (this.leafNavigation.getHomepageLeaf()) {
      return null;
    }

    return this.leafNavigation.mountFreshChatLeaf(leaf, {
      activate: true,
      // 宿主 `+` 先造 empty leaf 时的就地挂载同样听新标签聚焦设置。
      focusComposer: this.leafNavigation.shouldFocusComposerOnNewTab()
    });
  }

  private shouldInterceptEmptyRootLeaf(
    leaf: WorkspaceLeaf,
    viewState: ReturnType<WorkspaceLeaf["getViewState"]>
  ): boolean {
    if (viewState.type !== EMPTY_VIEW_TYPE) {
      this.suppressedNativeEmptyLeaves.delete(leaf);
      return false;
    }
    if (this.suppressedNativeEmptyLeaves.has(leaf)) {
      return false;
    }
    if (leaf.getViewState().type === CHAT_VIEW_TYPE) {
      // Opening a file may temporarily navigate the current Sidet leaf through
      // `empty`; do not let the new-tab fallback steal that file-open flow.
      this.suppressedNativeEmptyLeaves.add(leaf);
      return false;
    }
    if (isLeafInSideDock(leaf) || leaf.getContainer() !== this.app.workspace.rootSplit) {
      return false;
    }

    const state = viewState.state;
    return !state || Object.keys(state).length === 0;
  }

  private patchNativeNewTabCommand(commandId: string): void {
    const registry = getCommandRegistry(this.app);
    const command = getRegistryCommand(registry, commandId);
    if (!command) {
      return;
    }

    const originalCallback = command.callback;
    const originalCheckCallback = command.checkCallback;
    command.callback = () => {
      this.queueNativeNewTab();
    };
    command.checkCallback = (checking: boolean) => {
      if (checking) {
        return true;
      }
      this.queueNativeNewTab();
      return true;
    };

    this.patchedCommandRestorers.push(() => {
      command.callback = originalCallback;
      command.checkCallback = originalCheckCallback;
    });
  }
}
