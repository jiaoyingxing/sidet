import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-mobile-keyboard-button-"));
const outfile = path.join(tempDir, "guard.mjs");

await build({
  entryPoints: [path.join(rootDir, "src", "workspace", "mobile-native-keyboard-button-guard.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  logLevel: "silent"
});

const guard = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);

function createDocument() {
  const listeners = new Map();
  const bodyClasses = new Set();
  return {
    activeElement: null,
    body: {
      classList: {
        contains(name) {
          return bodyClasses.has(name);
        },
        toggle(name, force) {
          const next = force === undefined ? !bodyClasses.has(name) : Boolean(force);
          if (next) {
            bodyClasses.add(name);
          } else {
            bodyClasses.delete(name);
          }
          return next;
        }
      }
    },
    getElementsByClassName() {
      return [];
    },
    addEventListener(type, listener, capture) {
      const key = `${type}:${capture === true}`;
      const list = listeners.get(key) ?? [];
      list.push(listener);
      listeners.set(key, list);
    },
    removeEventListener(type, listener, capture) {
      const key = `${type}:${capture === true}`;
      const list = listeners.get(key) ?? [];
      listeners.set(key, list.filter((item) => item !== listener));
    },
    emit(type, event = {}) {
      for (const listener of listeners.get(`${type}:true`) ?? []) {
        listener(event);
      }
    }
  };
}

function createInput(selector) {
  return {
    matches(candidate) {
      return candidate === selector;
    }
  };
}

try {
  const chatInput = createInput(
    "textarea.sidet-textarea, textarea.sidet-composer-modal-textarea"
  );
  const otherInput = createInput("input");
  const doc = createDocument();
  const payload = {
    hidden: false,
    keyboard: { id: "toolbar:keyboard", title: "收起键盘" },
    items: [{ id: "toolbar:1" }]
  };
  let getToolbarCalls = 0;
  let getToolbarThis = null;
  function nativeGetToolbar() {
    getToolbarCalls += 1;
    getToolbarThis = this;
    return payload;
  }
  let sendCalls = 0;
  let sendThis = null;
  function nativeSend(message) {
    sendCalls += 1;
    sendThis = this;
    host.sentMessages.push(message);
    return "sent";
  }
  const host = {
    getToolbar: nativeGetToolbar,
    send: nativeSend,
    sentMessages: [],
    requestPost() {
      host.postCalls += 1;
    },
    postCalls: 0
  };
  const dispose = guard.installMobileNativeKeyboardButtonGuard(
    { nativeChrome: host },
    doc
  );

  assert.notEqual(host.getToolbar, nativeGetToolbar, "host getter should be wrapped");
  assert.notEqual(host.send, nativeSend, "host sender should be wrapped");
  assert.equal(
    guard.isSidetComposerInputFocused(doc),
    false,
    "unfocused document must not suppress the host control"
  );
  assert.equal(host.getToolbar(false), payload, "other focus keeps original toolbar");
  assert.equal(getToolbarThis, host, "wrapped getter must call the host method with its receiver");

  const iosMessage = { enabled: true, toolbar: payload, groups: [] };
  host.send(iosMessage);
  assert.equal(sendThis, host, "wrapped sender must call the host method with its receiver");
  assert.equal(host.sentMessages.at(-1), iosMessage, "unfocused iOS message is untouched");
  assert.equal(sendCalls, 1, "host sender is called by the wrapper");

  const focusEvent = { target: chatInput };
  doc.activeElement = chatInput;
  doc.emit("focusin", focusEvent);
  assert.equal(host.postCalls, 2, "install and focus event ask host to repost");
  assert.equal(
    doc.body.classList.contains(guard.SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS),
    true,
    "focused Sidet composer hides the legacy DOM keyboard X group"
  );

  const filtered = host.getToolbar(false);
  assert.equal(filtered.keyboard, null, "focused Sidet composer drops only keyboard button");
  assert.deepEqual(filtered.items, payload.items, "other host toolbar items stay untouched");
  assert.equal(payload.keyboard.id, "toolbar:keyboard", "original payload must not mutate");
  assert.equal(getToolbarCalls, 2, "host getter is still called for each wrapper invocation");

  host.send(iosMessage);
  const sentIos = host.sentMessages.at(-1);
  assert.notEqual(sentIos, iosMessage, "focused sender must not pass through original iOS message");
  assert.equal(sentIos.toolbar.keyboard, null, "iOS toolbar message drops the keyboard X");
  assert.deepEqual(sentIos.toolbar.items, payload.items, "iOS keeps the other toolbar items");
  assert.equal(iosMessage.toolbar.keyboard.id, "toolbar:keyboard", "iOS message input is not mutated");

  const androidMessage = {
    enabled: true,
    bars: {
      editing: {
        keyboard: { id: "toolbar:keyboard" },
        items: [{ id: "toolbar:1" }],
        spreadCount: 7
      },
      header: null
    }
  };
  host.send(androidMessage);
  const sentAndroid = host.sentMessages.at(-1);
  assert.notEqual(sentAndroid, androidMessage, "focused sender clones the Android message");
  assert.equal(sentAndroid.bars.editing.keyboard, null, "Android editing message drops the keyboard X");
  assert.deepEqual(sentAndroid.bars.editing.items, androidMessage.bars.editing.items);
  assert.equal(sentAndroid.bars.header, null, "unrelated Android bar fields stay intact");
  assert.equal(androidMessage.bars.editing.keyboard.id, "toolbar:keyboard", "Android input is not mutated");

  const unrelatedMessage = { theme: { dark: true }, toolbar: { items: [] } };
  host.send(unrelatedMessage);
  assert.equal(
    host.sentMessages.at(-1),
    unrelatedMessage,
    "messages without a keyboard button keep their identity"
  );
  assert.equal(sendCalls, 4, "host sender is still called for each wrapper invocation");

  doc.activeElement = otherInput;
  doc.emit("focusout", { relatedTarget: otherInput });
  doc.emit("focusin", { target: otherInput });
  assert.equal(
    doc.body.classList.contains(guard.SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS),
    false,
    "leaving the Sidet composer restores the legacy DOM keyboard X group"
  );
  assert.equal(host.getToolbar(false), payload, "non-Sidet focus keeps original toolbar");
  host.send(iosMessage);
  assert.equal(
    host.sentMessages.at(-1),
    iosMessage,
    "non-Sidet focus passes the native iOS message through unchanged"
  );

  const callbackCount = host.postCalls;
  dispose();
  assert.equal(host.getToolbar, nativeGetToolbar, "dispose restores the original getter");
  assert.equal(host.send, nativeSend, "dispose restores the original sender");
  assert.equal(
    doc.body.classList.contains(guard.SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS),
    false,
    "dispose clears the legacy DOM keyboard X class"
  );
  assert.ok(host.postCalls > callbackCount, "dispose asks host to repost restored state");
  assert.equal(host.getToolbar(false), payload, "restored getter returns host payload");

  const prototype = { getToolbar: nativeGetToolbar };
  const inheritedHost = Object.create(prototype);
  inheritedHost.requestPost = () => undefined;
  const disposeInherited = guard.installMobileNativeKeyboardButtonGuard(
    { nativeChrome: inheritedHost },
    doc
  );
  assert.equal(
    Object.hasOwn(inheritedHost, "getToolbar"),
    true,
    "guard wraps inherited host method on the instance"
  );
  assert.equal(
    Object.hasOwn(inheritedHost, "send"),
    false,
    "guard does not create a sender when the host has none"
  );
  disposeInherited();
  assert.equal(
    Object.hasOwn(inheritedHost, "getToolbar"),
    false,
    "dispose removes only the instance wrapper, leaving the prototype intact"
  );

  const fallbackDoc = createDocument();
  fallbackDoc.activeElement = createInput("input");
  fallbackDoc.getElementsByClassName = (name) =>
    name === "sidet-textarea"
      ? [
          {
            matches(candidate) {
              return candidate === ":focus";
            }
          }
        ]
      : [];
  assert.equal(
    guard.isSidetComposerInputFocused(fallbackDoc),
    true,
    "focus lookup still finds a Sidet textarea when activeElement is unavailable"
  );

  const legacyDoc = createDocument();
  legacyDoc.body.classList.toggle("is-mobile", true);
  const disposeLegacy = guard.installMobileNativeKeyboardButtonGuard({}, legacyDoc);
  legacyDoc.activeElement = chatInput;
  legacyDoc.emit("focusin", { target: chatInput });
  assert.equal(
    legacyDoc.body.classList.contains(guard.SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS),
    true,
    "mobile legacy toolbar path suppresses the DOM X without nativeChrome"
  );
  legacyDoc.activeElement = otherInput;
  legacyDoc.emit("focusout", { relatedTarget: otherInput });
  assert.equal(
    legacyDoc.body.classList.contains(guard.SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS),
    false,
    "legacy toolbar X returns when leaving a Sidet composer"
  );
  disposeLegacy();

  const iosDoc = createDocument();
  iosDoc.body.classList.toggle("is-mobile", true);
  iosDoc.body.classList.toggle("has-native-chrome", true);
  const iosPayload = {
    hidden: false,
    keyboard: {
      id: "toolbar:keyboard",
      title: "收起键盘",
      symbol: "xmark",
      enabled: true
    },
    items: [{ id: "toolbar:1" }]
  };
  let iosGetToolbarThis = null;
  function iosGetToolbar() {
    iosGetToolbarThis = this;
    return iosPayload;
  }
  const iosSentMessages = [];
  function iosSend(message) {
    iosSentMessages.push(message);
    return "sent";
  }
  const iosHost = {
    getToolbar: iosGetToolbar,
    send: iosSend,
    postCalls: 0,
    requestPost() {
      iosHost.postCalls += 1;
    }
  };
  const disposeIos = guard.installMobileNativeKeyboardButtonGuard(
    { nativeChrome: iosHost },
    iosDoc,
    { isIos: true }
  );
  assert.equal(
    iosHost.getToolbar(),
    iosPayload,
    "unfocused iOS native getter keeps the original toolbar"
  );
  assert.equal(
    iosDoc.body.classList.contains(
      guard.SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS
    ),
    false,
    "unfocused iOS native chrome does not reserve keyboard button space"
  );

  iosDoc.activeElement = chatInput;
  iosDoc.emit("focusin", { target: chatInput });
  assert.equal(
    iosDoc.body.classList.contains(
      guard.SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS
    ),
    true,
    "focused iOS native chrome reserves space for the native keyboard button"
  );
  assert.equal(
    iosDoc.body.classList.contains(guard.SIDET_HOST_KEYBOARD_BUTTON_HIDDEN_CLASS),
    true,
    "focused Sidet composer still marks the legacy DOM path"
  );
  assert.equal(
    iosHost.getToolbar(),
    iosPayload,
    "iOS native getter leaves the host keyboard button payload untouched"
  );
  assert.equal(iosGetToolbarThis, iosHost, "iOS getter keeps its receiver");
  assert.equal(
    guard.getMobileNativeKeyboardButtonGuardDiagnostics()
      ?.iosNativeKeyboardClearance,
    true,
    "guard diagnostics expose the iOS clearance state"
  );
  assert.equal(
    guard.getMobileNativeKeyboardButtonGuardDiagnostics()
      ?.lastToolbarKeyboard,
    "untouched",
    "iOS native payload is not filtered"
  );

  const iosClearanceMessage = { enabled: true, toolbar: iosPayload, groups: [] };
  iosHost.send(iosClearanceMessage);
  assert.equal(
    iosSentMessages.at(-1),
    iosClearanceMessage,
    "focused iOS native send passes the original message through"
  );

  iosDoc.activeElement = otherInput;
  iosDoc.emit("focusout", { relatedTarget: otherInput });
  assert.equal(
    iosDoc.body.classList.contains(
      guard.SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS
    ),
    false,
    "leaving the Sidet composer frees the reserved keyboard button space"
  );
  assert.equal(
    iosHost.getToolbar(),
    iosPayload,
    "iOS native getter remains untouched after blur"
  );
  const restoredIosMessage = { enabled: true, toolbar: iosPayload };
  iosHost.send(restoredIosMessage);
  assert.equal(
    iosSentMessages.at(-1),
    restoredIosMessage,
    "unfocused iOS native send still passes through unchanged"
  );

  iosDoc.activeElement = chatInput;
  iosDoc.emit("focusin", { target: chatInput });
  assert.equal(
    iosDoc.body.classList.contains(
      guard.SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS
    ),
    true,
    "re-focusing restores the iOS native clearance class"
  );
  disposeIos();
  assert.equal(iosHost.getToolbar, iosGetToolbar, "dispose restores iOS getter");
  assert.equal(iosHost.send, iosSend, "dispose restores iOS sender");
  assert.equal(
    iosDoc.body.classList.contains(
      guard.SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS
    ),
    false,
    "dispose clears the iOS native clearance class"
  );
  assert.equal(
    guard.getMobileNativeKeyboardButtonGuardDiagnostics(),
    null,
    "dispose clears guard diagnostics"
  );

  const iosNativeOffDoc = createDocument();
  iosNativeOffDoc.body.classList.toggle("is-mobile", true);
  const offHost = {
    getToolbar() {
      return iosPayload;
    },
    send(message) {
      offHost.sent = message;
    },
    requestPost() {}
  };
  const disposeIosNativeOff = guard.installMobileNativeKeyboardButtonGuard(
    { nativeChrome: offHost },
    iosNativeOffDoc,
    { isIos: true }
  );
  iosNativeOffDoc.activeElement = chatInput;
  iosNativeOffDoc.emit("focusin", { target: chatInput });
  assert.equal(
    iosNativeOffDoc.body.classList.contains(
      guard.SIDET_IOS_NATIVE_KEYBOARD_BUTTON_CLEARANCE_CLASS
    ),
    false,
    "iOS with native interface off does not reserve native button space"
  );
  assert.equal(
    offHost.getToolbar().keyboard,
    null,
    "iOS with native interface off keeps the legacy drop-keyboard fallback"
  );
  disposeIosNativeOff();

  const stylesheet = readFileSync(path.join(rootDir, "styles.css"), "utf8");
  assert.match(
    stylesheet,
    /body\.sidet-host-keyboard-button-hidden\s+\.mobile-toolbar-floating-options\s*\{[^}]*display:\s*none\s*;/,
    "legacy mobile toolbar X container has the hiding rule"
  );
  assert.match(
    stylesheet,
    /body\.has-native-chrome\.sidet-ios-native-keyboard-button-clearance[\s\S]*?\.sidet-composer\s*\{[^}]*padding-right:\s*60px\s*;/,
    "iOS native composer clears the right-side keyboard button band"
  );

  assert.equal(
    guard.installMobileNativeKeyboardButtonGuard({}, createDocument())(),
    undefined,
    "desktop with no native host and no mobile toolbar is a safe no-op"
  );

  console.log("mobile native keyboard button logic test passed");
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
