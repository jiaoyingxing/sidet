import type { App } from "obsidian";

/**
 * Obsidian 1.16.2 手机界面会把「收起键盘」按钮画在键盘上方。Sidet 的聊天页
 * 也占着这条位置时，这个宿主按钮会盖到发送键上。这里只在 Sidet 的聊天输入框
 * 取得焦点时处理宿主键盘收起按钮：
 *
 * - 旧手机界面（关闭 Native interface）：隐藏 DOM 浮动 X 容器。
 * - Android Native interface：从宿主原生工具栏数据和最终发给原生层的消息里
 *   去掉 keyboard 按钮，其余原生按钮、正常编辑器工具栏保持原样。
 * - iOS Native interface：键盘收起按钮由系统在键盘弹出时独立绘制，toolbar 载荷、
 *   CSS 和透明 / 禁用字段都删不掉按钮本身；这里保留原生按钮原样（继续用于收起
 *   键盘），只给 composer / 弹窗底栏右侧让出它占用的宽度，避免挡住发送键。
 */

const SIDET_COMPOSER_INPUT_CLASS_NAMES = [
  "sidet-textarea",
  "sidet-composer-modal-textarea"
] as const;
const SIDET_COMPOSER_INPUT_SELECTOR = SIDET_COMPOSER_INPUT_CLASS_NAMES.map(
  (name) => `textarea.${name}`
).join(", ");
export const SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS =
  "sidet-host-keyboard-button-hidden";
export const SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS =
  "sidet-ios-native-keyboard-button-clearance";
export const MOBILE_NATIVE_KEYBOARD_BUTTON_GUARD_BUILD =
  "20261229-ios-native-keyboard-clearance-v2";

interface NativeToolbarPayload {
  keyboard?: unknown;
  [key: string]: unknown;
}

type NativeToolbarGetter = (
  ...args: unknown[]
) => NativeToolbarPayload | null;

interface NativeChromeMessage {
  toolbar?: NativeToolbarPayload | null;
  bars?: {
    editing?: NativeToolbarPayload | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

type NativeMessageSender = (message: NativeChromeMessage) => unknown;

interface NativeChromeHost {
  getToolbar?: NativeToolbarGetter;
  send?: NativeMessageSender;
  requestPost?: () => unknown;
}

interface AppWithNativeChrome extends App {
  nativeChrome?: NativeChromeHost;
}

export interface MobileNativeKeyboardButtonGuardOptions {
  isIos?: boolean;
}

interface GuardDiagnostics {
  build: string;
  isIos: boolean;
  nativeChromeHost: boolean;
  getToolbarWrapped: boolean;
  sendWrapped: boolean;
  hasNativeChromeClass: boolean;
  composerFocused: boolean;
  iosNativeKeyboardClearance: boolean;
  lastToolbarKeyboard: "untouched" | "dropped";
}

let activeGuardDiagnostics: GuardDiagnostics | null = null;

export function getMobileNativeKeyboardButtonGuardDiagnostics(): Record<
  string,
  unknown
> | null {
  return activeGuardDiagnostics ? { ...activeGuardDiagnostics } : null;
}

function isSidetComposerTarget(target: EventTarget | null): boolean {
  const element = target as Element | null;
  return Boolean(
    element &&
      typeof element.matches === "function" &&
      element.matches(SIDET_COMPOSER_INPUT_SELECTOR)
  );
}

export function isSidetComposerInputFocused(doc: Document): boolean {
  if (isSidetComposerTarget(doc.activeElement)) {
    return true;
  }
  if (typeof doc.getElementsByClassName !== "function") {
    return false;
  }
  try {
    for (const name of SIDET_COMPOSER_INPUT_CLASS_NAMES) {
      for (const input of Array.from(doc.getElementsByClassName(name))) {
        if (typeof input.matches === "function" && input.matches(":focus")) {
          return true;
        }
      }
    }
  } catch {
    // 没有可用的选择器实现时按未聚焦处理，不让宿主焦点事件报错。
  }
  return false;
}

export function stripNativeToolbarKeyboardButton(
  toolbar: NativeToolbarPayload | null
): NativeToolbarPayload | null {
  if (
    !toolbar ||
    toolbar.keyboard === undefined ||
    toolbar.keyboard === null
  ) {
    return toolbar;
  }
  return { ...toolbar, keyboard: null };
}

/**
 * Android 原生层把编辑工具栏放在 `bars.editing`，iOS 放在根 `toolbar`。
 * Android 走过滤路径；iOS Native interface 不走这个函数，保留原生工具栏原样。
 */
export function stripNativeChromeKeyboardButton(
  message: NativeChromeMessage
): NativeChromeMessage {
  let next = message;
  if (message.toolbar) {
    const toolbar = stripNativeToolbarKeyboardButton(message.toolbar);
    if (toolbar !== message.toolbar) {
      next = { ...next, toolbar };
    }
  }
  const editing = message.bars?.editing;
  if (
    editing &&
    editing.keyboard !== undefined &&
    editing.keyboard !== null
  ) {
    next = {
      ...next,
      bars: {
        ...message.bars,
        editing: { ...editing, keyboard: null }
      }
    };
  }
  return next;
}

export function installMobileNativeKeyboardButtonGuard(
  app: App,
  doc: Document,
  options: MobileNativeKeyboardButtonGuardOptions = {}
): () => void {
  const isIos = options.isIos === true;
  const host = (app as AppWithNativeChrome).nativeChrome;
  const hasNativeToolbar = Boolean(
    host && typeof host.getToolbar === "function"
  );
  const hasNativeSender = Boolean(host && typeof host.send === "function");
  const mobileSurface = Boolean(
    doc.body?.classList.contains("is-mobile")
  );
  if (!hasNativeToolbar && !hasNativeSender && !mobileSurface) {
    return () => undefined;
  }

  let sidetComposerFocused = isSidetComposerInputFocused(doc);
  let disposed = false;
  const hasNativeChromeClass = (): boolean =>
    Boolean(doc.body?.classList.contains("has-native-chrome"));
  const shouldSuppressKeyboardButton = (): boolean =>
    !disposed &&
    (sidetComposerFocused || isSidetComposerTarget(doc.activeElement));
  const shouldKeepIosNativeKeyboardButton = (): boolean =>
    isIos && hasNativeChromeClass();
  const shouldDropNativeKeyboardButton = (): boolean =>
    shouldSuppressKeyboardButton() && !shouldKeepIosNativeKeyboardButton();

  const diagnostics: GuardDiagnostics = {
    build: MOBILE_NATIVE_KEYBOARD_BUTTON_GUARD_BUILD,
    isIos,
    nativeChromeHost: Boolean(host),
    getToolbarWrapped: false,
    sendWrapped: false,
    hasNativeChromeClass: hasNativeChromeClass(),
    composerFocused: sidetComposerFocused,
    iosNativeKeyboardClearance: false,
    lastToolbarKeyboard: "untouched"
  };
  activeGuardDiagnostics = diagnostics;

  const syncState = (): void => {
    const suppressed = shouldSuppressKeyboardButton();
    const iosNativeClearance =
      isIos && suppressed && hasNativeChromeClass();
    doc.body?.classList.toggle(
      SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS,
      suppressed
    );
    doc.body?.classList.toggle(
      SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS,
      iosNativeClearance
    );
    diagnostics.hasNativeChromeClass = hasNativeChromeClass();
    diagnostics.composerFocused = suppressed;
    diagnostics.iosNativeKeyboardClearance = iosNativeClearance;
  };

  const originalGetToolbar =
    host && typeof host.getToolbar === "function" ? host.getToolbar : null;
  const originalGetToolbarDescriptor = host
    ? Object.getOwnPropertyDescriptor(host, "getToolbar")
    : undefined;
  const wrappedGetToolbar: NativeToolbarGetter | null = originalGetToolbar
    ? (...args) => {
        const toolbar = originalGetToolbar.apply(host, args);
        if (!shouldDropNativeKeyboardButton()) {
          diagnostics.lastToolbarKeyboard = "untouched";
          return toolbar;
        }
        diagnostics.lastToolbarKeyboard = "dropped";
        return stripNativeToolbarKeyboardButton(toolbar);
      }
    : null;
  if (host && wrappedGetToolbar) {
    host.getToolbar = wrappedGetToolbar;
    diagnostics.getToolbarWrapped = true;
  }

  const originalSend =
    host && typeof host.send === "function" ? host.send : null;
  const originalSendDescriptor = host
    ? Object.getOwnPropertyDescriptor(host, "send")
    : undefined;
  const wrappedSend: NativeMessageSender | null = originalSend
    ? (message) => {
        let outgoing = message;
        if (shouldDropNativeKeyboardButton()) {
          diagnostics.lastToolbarKeyboard = "dropped";
          outgoing = stripNativeChromeKeyboardButton(message);
        } else {
          diagnostics.lastToolbarKeyboard = "untouched";
        }
        return originalSend.call(host, outgoing);
      }
    : null;
  if (host && wrappedSend) {
    host.send = wrappedSend;
    diagnostics.sendWrapped = true;
  }

  const requestPost = (): void => {
    try {
      host?.requestPost?.();
    } catch {
      // 宿主原生桥暂不可用时保持静默，不让焦点切换打断输入。
    }
  };
  const handleFocusIn = (event: FocusEvent): void => {
    sidetComposerFocused = isSidetComposerTarget(event.target);
    syncState();
    requestPost();
  };
  const handleFocusOut = (event: FocusEvent): void => {
    sidetComposerFocused = isSidetComposerTarget(event.relatedTarget);
    syncState();
    requestPost();
  };
  doc.addEventListener("focusin", handleFocusIn, true);
  doc.addEventListener("focusout", handleFocusOut, true);
  syncState();
  requestPost();

  return () => {
    disposed = true;
    doc.removeEventListener("focusin", handleFocusIn, true);
    doc.removeEventListener("focusout", handleFocusOut, true);
    sidetComposerFocused = false;
    doc.body?.classList.toggle(SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS, false);
    doc.body?.classList.toggle(
      SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS,
      false
    );
    if (
      host &&
      wrappedGetToolbar &&
      host.getToolbar === wrappedGetToolbar
    ) {
      if (originalGetToolbarDescriptor) {
        Object.defineProperty(
          host,
          "getToolbar",
          originalGetToolbarDescriptor
        );
      } else {
        delete host.getToolbar;
      }
    }
    if (host && wrappedSend && host.send === wrappedSend) {
      if (originalSendDescriptor) {
        Object.defineProperty(host, "send", originalSendDescriptor);
      } else {
        delete host.send;
      }
    }
    diagnostics.composerFocused = false;
    diagnostics.iosNativeKeyboardClearance = false;
    activeGuardDiagnostics = null;
    requestPost();
  };
}
