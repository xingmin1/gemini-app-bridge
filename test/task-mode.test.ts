import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { sanitizeArtifactFilename, saveDownloadedArtifacts } from "../src/core/artifacts.js";
import { CleanupQueue } from "../src/core/cleanup-queue.js";
import { JobManager, detectDeepResearchPlanText } from "../src/core/job-manager.js";
import { SessionStore } from "../src/core/session-store.js";
import type { GeminiDriver } from "../src/drivers/types.js";
import { ExtensionDriver } from "../src/drivers/extension-driver.js";
import { registerAskTools } from "../src/tools/ask.js";
import type { SessionSnapshot, StreamProbe } from "../src/types.js";

class MockElement {
  children: MockElement[] = [];
  visible = true;
  disabled = false;
  isConnected = true;
  tagName: string;
  className = "";
  private classes = new Set<string>();
  attrs: Record<string, string> = {};
  value = "";
  clickHandler: (() => void) | null = null;
  click = vi.fn(() => {
    this.clickHandler?.();
  });
  focus = vi.fn();
  dispatchEvent = vi.fn(() => true);
  rect = { top: 200, bottom: 236, left: 100, right: 180, width: 80, height: 36 };
  computedStyle: Record<string, string> = { display: "block", visibility: "visible", opacity: "1" };

  constructor(
    readonly selectors: string[],
    private ownText = "",
    attrs: Record<string, string> = {},
    public parentElement?: MockElement,
    tagName = "DIV",
  ) {
    this.tagName = tagName.toUpperCase();
    this.attrs = { ...attrs };
    if (attrs.class) {
      this.setClassName(attrs.class);
    }
    parentElement?.children.push(this);
  }

  setClassName(cls: string) {
    this.className = cls;
    this.classes = new Set(cls.split(/\s+/).filter(Boolean));
  }

  addClass(tok: string) {
    this.classes.add(tok);
    this.className = Array.from(this.classes).join(" ");
  }

  removeClass(tok: string) {
    this.classes.delete(tok);
    this.className = Array.from(this.classes).join(" ");
  }

  classList = {
    contains: (tok: string) => this.classes.has(tok),
    add: (tok: string) => this.addClass(tok),
    remove: (tok: string) => this.removeClass(tok),
  };

  get textContent(): string {
    return [this.ownText, ...this.children.map((c) => c.textContent)].filter(Boolean).join(" ");
  }

  set textContent(val: string) {
    this.ownText = val;
    this.children = [];
  }

  get innerText(): string {
    return this.textContent;
  }

  get innerHTML(): string {
    return `<p>${this.textContent}</p>`;
  }

  get href(): string {
    return this.attrs.href ?? "";
  }

  getAttribute(name: string): string | null {
    if (name === "class") return this.className || null;
    return name in this.attrs ? this.attrs[name] : null;
  }

  setAttribute(name: string, val: string) {
    if (name === "class") this.setClassName(val);
    this.attrs[name] = val;
  }

  removeAttribute(name: string) {
    if (name === "class") this.setClassName("");
    delete this.attrs[name];
  }

  getClientRects() {
    return { length: this.visible ? 1 : 0 };
  }

  getBoundingClientRect() {
    return this.rect;
  }

  matches(selectors: string): boolean {
    return selectors
      .split(",")
      .map((s) => s.trim())
      .some((sel) => this.selectors.includes(sel) || sel.toLowerCase() === this.tagName.toLowerCase());
  }

  remove() {
    this.isConnected = false;
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    }
  }

  cloneNode(deep = false): MockElement {
    const copy = new MockElement([...this.selectors], this.ownText, { ...this.attrs }, undefined, this.tagName);
    copy.visible = this.visible;
    copy.setClassName(this.className);
    if (deep) {
      for (const child of this.children) {
        const childCopy = child.cloneNode(true);
        childCopy.parentElement = copy;
        copy.children.push(childCopy);
      }
    }
    return copy;
  }

  contains(el: MockElement): boolean {
    return el === this || this.children.some((c) => c.contains(el));
  }

  closest(selectors: string): MockElement | null {
    if (this.matches(selectors)) return this;
    return this.parentElement?.closest(selectors) ?? null;
  }

  querySelectorAll(selectors: string): MockElement[] {
    const list = selectors.split(",").map((s) => s.trim()).filter(Boolean);
    const out: MockElement[] = [];
    for (const child of this.children) {
      if (list.some((s) => s === "*" || child.selectors.includes(s) || s.toLowerCase() === child.tagName.toLowerCase())) {
        out.push(child);
      }
      out.push(...child.querySelectorAll(selectors));
    }
    return out;
  }

  querySelector(selectors: string): MockElement | null {
    return this.querySelectorAll(selectors)[0] ?? null;
  }
}

async function createContentHarness(opts: {
  url?: string;
  onRuntimeMessage?: (msg: any, cb: (r: any) => void) => void;
  onDocumentDispatchEvent?: (evt: any) => void;
  foreground?: { hit: () => MockElement | null; focused: boolean };
  execCommand?: (cmd: string, showUi?: boolean, val?: string) => boolean;
  getResourceEntries?: () => Array<{
    name: string;
    responseStatus?: number;
    encodedBodySize?: number;
    duration?: number;
  }>;
} = {}) {
  const body = new MockElement(["body"]);
  const docEl = new MockElement(["html"]);
  const parsed = new URL(opts.url || "https://gemini.google.com/app");
  const location = {
    href: parsed.href,
    origin: parsed.origin,
    pathname: parsed.pathname,
    hostname: parsed.hostname,
  };
  let nowMs = 10_000;
  const sendMessage = vi.fn((msg: any, done: (res?: any) => void) => {
    if (msg?.type === "sw_sleep") {
      nowMs += Number(msg.ms) || 0;
      done({ ok: true });
      return;
    }
    if (opts.onRuntimeMessage) {
      opts.onRuntimeMessage(msg, done);
      return;
    }
    done({ ok: false, error: "unhandled_message" });
  });

  let onMessage!: (msg: unknown, sender: unknown, reply: (res: unknown) => void) => boolean;
  const context = vm.createContext({
    Document: class { get hidden() { return !opts.foreground?.focused; } },
    document: {
      body,
      ...(opts.foreground ? { hasFocus: () => opts.foreground!.focused, elementFromPoint: opts.foreground.hit } : {}),
      documentElement: docEl,
      hidden: true,
      readyState: "complete",
      title: "Google Gemini",
      querySelectorAll: body.querySelectorAll.bind(body),
      querySelector: body.querySelector.bind(body),
      getElementById: (id: string) => body.querySelectorAll("*").find((el) => el.getAttribute("id") === id) ?? null,
      dispatchEvent: vi.fn((evt: any) => {
        opts.onDocumentDispatchEvent?.(evt);
        return true;
      }),
      ...(opts.execCommand ? { execCommand: opts.execCommand } : {}),
      createElement: (tag: string) => new MockElement([tag], "", {}, undefined, tag),
    },
    window: {
      location,
      dispatchEvent: vi.fn(),
      getComputedStyle: (el: MockElement) => el.computedStyle || { display: "block", visibility: "visible", opacity: "1" },
    },
    chrome: { runtime: { sendMessage, onMessage: { addListener: (listener: typeof onMessage) => { onMessage = listener; } } } },
    Date: { now: () => nowMs },
    performance: {
      now: () => nowMs,
      ...(opts.getResourceEntries
        ? {
            getEntriesByType: (type: string) => (type === "resource" ? opts.getResourceEntries!() : []),
            clearResourceTimings: () => {},
          }
        : {}),
    },
    URL,
    TextEncoder,
    atob: (b64: string) => Buffer.from(b64, "base64").toString("binary"),
    btoa: (bin: string) => Buffer.from(bin, "binary").toString("base64"),
    CustomEvent,
    DataTransfer: class {
      private data = new Map<string, string>();
      private list: any[] = [];
      items = { add: (file: any) => this.list.push(file) };
      setData(k: string, v: string) { this.data.set(k, v); }
      getData(k: string) { return this.data.get(k) ?? ""; }
      get files() { return [...this.list]; }
    },
    File: class {
      constructor(readonly parts: unknown[], readonly name: string, readonly opts: { type?: string } = {}) {}
      get type() { return this.opts.type ?? ""; }
    },
    ClipboardEvent: class {
      readonly clipboardData: unknown;
      constructor(readonly type: string, init?: { clipboardData?: unknown }) {
        this.clipboardData = init?.clipboardData;
      }
    },
    Event: class { constructor(readonly type: string) {} },
    KeyboardEvent: class {
      readonly key: string;
      constructor(readonly type: string, init?: { key?: string }) {
        this.key = init?.key ?? "";
      }
    },
    PointerEvent: class { constructor(readonly type: string) {} },
    MouseEvent: class { constructor(readonly type: string) {} },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  });

  const source = await readFile("extension/content.js", "utf8");
  vm.runInContext(source, context);
  return {
    body,
    docEl,
    location,
    sendMessage,
    getTime: () => nowMs,
    advanceTime: (ms: number) => {
      nowMs += ms;
    },
    receive: (msg: unknown) => new Promise<unknown>((resolve) => {
      expect(onMessage(JSON.parse(JSON.stringify(msg)), {}, (res) => resolve(JSON.parse(JSON.stringify(res))))).toBe(true);
    }),
    dispatch: context.window.__geminiMcpContentApi.dispatchAction as (
      msg: Record<string, unknown>,
    ) => Promise<any>,
  };
}

function createBackgroundHarness(
  source: string,
  opts: {
    fetchImpl: (...args: any[]) => Promise<any>;
    existingTabs?: Array<{ id: number; url: string; active?: boolean; status?: string; windowId?: number }>;
    localStorageInit?: Record<string, any>;
    onTabMessage?: (tabId: number, msg: any) => Promise<any>;
  },
) {
  const noListener = { addListener() {} };
  const tabUpdateListeners: Array<(id: number, info: { status?: string }) => void> = [];
  const runtimeMessageListeners: Array<(msg: any, sender: any, sendResponse: (r: any) => void) => boolean | void> = [];
  const localStore: Record<string, any> = {
    token: "0123456789abcdef".repeat(4),
    enabled: false,
    port: 17321,
    authUser: "0",
    accountTier: "pro",
    ...(opts.localStorageInit || {}),
  };
  const sessionStore: Record<string, any> = {};
  const tabsMap = new Map<number, any>();
  for (const t of opts.existingTabs || []) {
    tabsMap.set(t.id, { windowId: 1, status: "complete", active: false, ...t });
  }
  const tabUpdateCalls: Array<{ id: number; patch: Record<string, any> }> = [];
  const tabCreateCalls: Array<Record<string, any>> = [];
  let nextId = 800;

  const context = vm.createContext({
    URL,
    URLSearchParams,
    AbortController,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Blob,
    FormData,
    atob,
    btoa,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: opts.fetchImpl,
    chrome: {
      runtime: {
        onInstalled: noListener,
        onStartup: noListener,
        onMessage: { addListener: (fn: any) => runtimeMessageListeners.push(fn) },
        getURL: (p: string) => `chrome-extension://test-ext/${p}`,
      },
      alarms: { create() {}, onAlarm: noListener },
      storage: {
        local: {
          get: async (keys: string[]) => {
            const out: Record<string, any> = {};
            for (const k of keys) if (k in localStore) out[k] = localStore[k];
            return out;
          },
          set: async (patch: Record<string, any>) => Object.assign(localStore, patch),
        },
        session: {
          get: async (keys: string[]) => {
            const out: Record<string, any> = {};
            for (const k of keys) if (k in sessionStore) out[k] = sessionStore[k];
            return out;
          },
          set: async (patch: Record<string, any>) => Object.assign(sessionStore, patch),
          remove: async (keys: string[]) => {
            for (const k of keys) delete sessionStore[k];
          },
        },
      },
      windows: {
        getAll: async () => [{ id: 1, state: "normal" }],
        update: async (id: number, patch: { focused?: boolean }) => ({ id, ...patch }),
      },
      tabs: {
        onRemoved: noListener,
        onUpdated: { addListener: (fn: any) => tabUpdateListeners.push(fn) },
        create: async (createOpts: any) => {
          tabCreateCalls.push(createOpts);
          const tab = { id: nextId++, url: createOpts.url, active: Boolean(createOpts.active), status: "complete", windowId: 1 };
          tabsMap.set(tab.id, tab);
          return { ...tab };
        },
        remove: async (id: number) => {
          tabsMap.delete(id);
        },
        get: async (id: number) => {
          const t = tabsMap.get(id);
          if (!t) throw new Error("No tab");
          return { ...t };
        },
        query: async (q: any) => {
          const all = Array.from(tabsMap.values());
          if (!q?.url) return all;
          const prefix = String(q.url).replace(/\*$/, "");
          return all.filter((t) => String(t.url || "").startsWith(prefix));
        },
        update: async (id: number, patch: Record<string, any>) => {
          tabUpdateCalls.push({ id, patch });
          const t = tabsMap.get(id);
          if (!t) throw new Error("No tab");
          Object.assign(t, patch);
          t.status = "complete";
          for (const listener of tabUpdateListeners) listener(id, { status: "complete" });
          return { ...t };
        },
        sendMessage: async (tabId: number, msg: any) => {
          if (opts.onTabMessage) return opts.onTabMessage(tabId, msg);
          if (msg?.action === "check_managed_ownership") return { ok: true, result: { owned: true } };
          return { ok: true, result: { ok: true } };
        },
      },
      scripting: {
        executeScript: async () => [{ result: null }],
      },
      action: {
        setBadgeText: async () => {},
        setBadgeBackgroundColor: async () => {},
        setTitle: async () => {},
      },
      WebSocket: class {},
    },
  });

  vm.runInContext(source, context);
  return {
    context,
    tabsMap,
    tabUpdateCalls,
    tabCreateCalls,
    runtimeMessageListeners,
  };
}

// ---------------------------------------------------------------------------
// 1. /app Chat | Task toggle switching (EN + ZH) and fail-closed verification
// ---------------------------------------------------------------------------
it("switches /app Chat | Task pill (EN and ZH) and verifies aria-pressed + selected class", async () => {
  for (const labels of [
    { chat: "Chat", task: "Task" },
    { chat: "对话", task: "任务" },
  ]) {
    const h = await createContentHarness({ url: "https://gemini.google.com/app" });
    new MockElement(['div.ql-editor[contenteditable="true"]'], "", { "data-placeholder": "Ask Gemini" }, h.body, "DIV");
    const toggle = new MockElement(["chat-spark-toggle", "gem-segmented-button-row"], "", {}, h.body, "CHAT-SPARK-TOGGLE");
    const chatWrap = new MockElement(["gem-segmented-button"], "", { class: "gem-segmented-button-selected" }, toggle, "GEM-SEGMENTED-BUTTON");
    const chatBtn = new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button.gem-segmented-button-action", "button"], labels.chat, { "aria-pressed": "true" }, chatWrap, "BUTTON");
    const taskWrap = new MockElement(["gem-segmented-button"], "", {}, toggle, "GEM-SEGMENTED-BUTTON");
    const taskBtn = new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button.gem-segmented-button-action", "button"], labels.task, { "aria-pressed": "false" }, taskWrap, "BUTTON");

    taskBtn.clickHandler = () => {
      chatBtn.setAttribute("aria-pressed", "false");
      chatWrap.removeClass("gem-segmented-button-selected");
      taskBtn.setAttribute("aria-pressed", "true");
      taskWrap.addClass("gem-segmented-button-selected");
    };

    const res = await h.dispatch({ action: "set_chat_mode", mode: "task" });
    expect(res).toMatchObject({ mode: "task", verified: true, matchedLabel: labels.task });
    expect(taskBtn.click).toHaveBeenCalled();

    const session = await h.dispatch({ action: "inspect_session" });
    expect(session.chatMode).toBe("task");
  }
});

it("fails closed with TASK_MODE_UNAVAILABLE / TASK_MODE_SWITCH_FAILED instead of falling back to Chat", async () => {
  // Missing Task pill on /app
  const hMissing = await createContentHarness({ url: "https://gemini.google.com/app" });
  new MockElement(['div.ql-editor[contenteditable="true"]'], "", {}, hMissing.body, "DIV");
  await expect(hMissing.dispatch({ action: "set_chat_mode", mode: "task" })).rejects.toThrow(
    /TASK_MODE_UNAVAILABLE/,
  );

  // Wrong route (/agent)
  const hAgent = await createContentHarness({ url: "https://gemini.google.com/agent" });
  await expect(hAgent.dispatch({ action: "set_chat_mode", mode: "task" })).rejects.toThrow(
    /TASK_MODE_UNAVAILABLE/,
  );

  // Pill exists but click never flips aria-pressed
  const hStuck = await createContentHarness({ url: "https://gemini.google.com/app" });
  const toggle = new MockElement(["chat-spark-toggle"], "", {}, hStuck.body, "CHAT-SPARK-TOGGLE");
  new MockElement(["chat-spark-toggle button", "button"], "Chat", { "aria-pressed": "true" }, toggle, "BUTTON");
  new MockElement(["chat-spark-toggle button", "button"], "Task", { "aria-pressed": "false" }, toggle, "BUTTON");
  await expect(hStuck.dispatch({ action: "set_chat_mode", mode: "task" })).rejects.toThrow(
    /TASK_MODE_SWITCH_FAILED/,
  );
});

// ---------------------------------------------------------------------------
// 2. Lazy <bard-mode-switcher> wake-up on zero-state /app & 4 Carbon trigger match
// ---------------------------------------------------------------------------
it("wakes lazy bard-mode-switcher on zero-state /app, selects 4 Carbon, clears space across CDK & Escape early returns, and clears whitespace residue in submitPrompt", async () => {
  let overlay: MockElement | null = null;
  let neonOpt: MockElement | null = null;
  let carbonOpt: MockElement | null = null;
  const hideOverlayTree = () => {
    if (overlay) overlay.visible = false;
    if (neonOpt) neonOpt.visible = false;
    if (carbonOpt) carbonOpt.visible = false;
  };

  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    onDocumentDispatchEvent: (evt) => {
      if (evt?.key === "Escape") hideOverlayTree();
    },
  });
  const composer = new MockElement(['textarea[aria-label*="prompt" i]'], "", {}, h.body, "TEXTAREA");

  let trigger: MockElement | null = null;
  let selectedCarbon = false;

  composer.dispatchEvent = vi.fn(() => {
    if (composer.value === " " && !trigger) {
      trigger = new MockElement(
        ['[data-test-id="bard-mode-menu-button"]', "button"],
        "Neon",
        { "data-test-id": "bard-mode-menu-button", "aria-label": "Open mode picker, currently Neon" },
        h.body,
        "BUTTON",
      );
      trigger.clickHandler = () => {
        if (overlay && overlay.visible) {
          hideOverlayTree();
          return;
        }
        overlay = new MockElement([".mode-menu-panel"], "", {}, h.body, "DIV");
        neonOpt = new MockElement(['[role="menuitemradio"]'], "", { "aria-checked": selectedCarbon ? "false" : "true" }, overlay, "BUTTON");
        new MockElement([".mode-title"], "Deeper analysis", {}, neonOpt, "SPAN");
        new MockElement([".mode-description"], "4 Neon", {}, neonOpt, "SPAN");

        carbonOpt = new MockElement(['[role="menuitemradio"]'], "", { "aria-checked": selectedCarbon ? "true" : "false" }, overlay, "BUTTON");
        new MockElement([".mode-title"], "Code & complex work", {}, carbonOpt, "SPAN");
        new MockElement([".mode-description"], "4 Carbon", {}, carbonOpt, "SPAN");
        carbonOpt.clickHandler = () => {
          selectedCarbon = true;
          carbonOpt?.setAttribute("aria-checked", "true");
          neonOpt?.setAttribute("aria-checked", "false");
          if (trigger) {
            trigger.textContent = "Carbon";
            trigger.setAttribute("aria-label", "Open mode picker, currently Carbon");
          }
          // Mirror real Angular CDK auto-close: hide overlay AND all child menuitemradio options
          hideOverlayTree();
        };
      };
    }
    return true;
  });

  // 1) select_model hits closeModelOverlay immediate early-return (!isMenuStillOpen()) -> space MUST be cleared
  const res = await h.dispatch({ action: "select_model", model: "Carbon" });
  expect(res).toEqual({ previousModel: "Neon", selectedModel: "Code & complex work" });
  expect(composer.value).toBe("");

  // 2) list_models hits closeModelOverlay Escape early-return -> space MUST be cleared
  trigger?.remove();
  trigger = null;
  const listed = await h.dispatch({ action: "list_models" });
  expect(listed.models.map((m: any) => m.label)).toEqual(["Deeper analysis", "Code & complex work"]);
  expect(composer.value).toBe("");

  // 3) clearComposerSafe clears a stray whitespace-only " " residue before inserting prompt text
  const execCalls: Array<{ cmd: string; val?: string }> = [];
  let ceComposer: MockElement | null = null;
  const hWs = await createContentHarness({
    url: "https://example.invalid/app",
    execCommand: (cmd: string, _ui?: boolean, val?: string) => {
      execCalls.push({ cmd, val });
      if (!ceComposer) return false;
      if (cmd === "delete") {
        ceComposer.textContent = "";
        return true;
      }
      if (cmd === "insertText" && typeof val === "string") {
        ceComposer.textContent = `${ceComposer.textContent}${val}`;
        return true;
      }
      return false;
    },
  });
  ceComposer = new MockElement(['div[role="textbox"][contenteditable="true"]'], " ", {}, hWs.body, "DIV");
  const sendBtn = new MockElement(['button[aria-label*="Send" i]:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, hWs.body, "BUTTON");
  await hWs.dispatch({ action: "submit_prompt", prompt: "Hello Task" });
  expect(execCalls[0]?.cmd).toBe("delete");
  expect(ceComposer.textContent).toBe("Hello Task");
  expect(sendBtn.click).toHaveBeenCalledTimes(1);
});

// ---------------------------------------------------------------------------
// 3. Background /agent -> /app redirect (active:false) & artifact URL allowlist
// ---------------------------------------------------------------------------
it("redirects isolated tab away from /agent back to /app in background (active:false) and enforces artifact fetch allowlist", async () => {
  const source = await readFile("extension/background.js", "utf8");
  const h = createBackgroundHarness(source, {
    localStorageInit: { authUser: "" },
    existingTabs: [{ id: 101, url: "https://gemini.google.com/agent", active: false }],
    fetchImpl: async (url: string) => {
      if (url.includes("googleusercontent.com/report.pdf")) {
        return {
          ok: true,
          status: 200,
          url,
          headers: {
            get: (k: string) =>
              k.toLowerCase() === "content-type"
                ? "application/pdf"
                : k.toLowerCase() === "content-disposition"
                  ? 'attachment; filename="audit-report.pdf"'
                  : null,
          },
          arrayBuffer: async () => new TextEncoder().encode("%PDF-1.7 test").buffer,
        };
      }
      if (url.includes("googleusercontent.com/evil-redirect")) {
        return {
          ok: true,
          status: 200,
          url: "https://evil.example.invalid/steal",
          headers: { get: () => "application/octet-stream" },
          arrayBuffer: async () => new TextEncoder().encode("bad").buffer,
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    onTabMessage: async (_tabId, msg) => {
      if (msg.action === "check_managed_ownership") return { owned: true };
      if (msg.action === "set_chat_mode") return { mode: "task", verified: true };
      return { temporaryActive: false };
    },
  });

  // Bind isolated tab 101 that drifted to /agent
  await vm.runInContext(`activeManagedTabId = 101;`, h.context);
  const res = await vm.runInContext(`dispatchRpcMethod("set_chat_mode", { mode: "task" })`, h.context);
  expect(res).toMatchObject({ mode: "task", verified: true });
  expect(
    h.tabUpdateCalls.some(
      (c) => c.id === 101 && typeof c.patch.url === "string" && c.patch.url.startsWith("https://gemini.google.com/app"),
    ),
  ).toBe(true);
  expect(h.tabUpdateCalls.every((c) => c.patch.active !== true)).toBe(true);
  expect(h.tabCreateCalls.every((c) => c.active !== true)).toBe(true);

  // Artifact fetch allowlist checks
  const okRes = await vm.runInContext(
    `fetchArtifactInServiceWorker("https://lh3.googleusercontent.com/report.pdf")`,
    h.context,
  );
  expect(okRes.ok).toBe(true);
  expect(okRes.filename).toBe("audit-report.pdf");
  expect(okRes.mimeType).toBe("application/pdf");
  expect(Buffer.from(okRes.base64, "base64").toString("utf8")).toBe("%PDF-1.7 test");

  for (const badUrl of [
    "http://127.0.0.1:17321/mcp",
    "file:///etc/passwd",
    "https://evil.example.invalid/report.pdf",
    "http://lh3.googleusercontent.com/insecure.pdf",
  ]) {
    const blocked = await vm.runInContext(
      `fetchArtifactInServiceWorker(${JSON.stringify(badUrl)})`,
      h.context,
    );
    expect(blocked).toEqual({ ok: false, error: "disallowed_artifact_origin" });
  }

  const badRedirect = await vm.runInContext(
    `fetchArtifactInServiceWorker("https://lh3.googleusercontent.com/evil-redirect")`,
    h.context,
  );
  expect(badRedirect).toEqual({ ok: false, error: "disallowed_artifact_redirect" });
});

// ---------------------------------------------------------------------------
// 4. Smart 4 Carbon pass-through when account exposes Carbon under default pro tier
// ---------------------------------------------------------------------------
it("allows 4 Carbon when otAQ7b reports non-disabled Carbon even with default accountTier='pro', while still falling back when Carbon is absent", async () => {
  const source = await readFile("extension/background.js", "utf8");
  const seenCarbonHeaders: string[] = [];

  const hWithCarbon = createBackgroundHarness(source, {
    localStorageInit: { accountTier: "pro", authUser: "0" },
    fetchImpl: async (url: string, init?: { headers?: Record<string, string> }) => {
      if (url.endsWith("/app")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `{"SNlM0e":"xsrf_carbon_ok_123","cfb2h":"boq_gemini-web-uiserver_20261215.05_p0"}`,
        };
      }
      if (url.includes("rpcids=otAQ7b")) {
        const catalog: any[] = new Array(16).fill(null);
        catalog[15] = [
          ["95a4c0abcba24364", "Code & complex work", "4 Carbon"],
          ["e6fa609c3fa255c0", "Deeper analysis", "4 Neon"],
        ];
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(catalog)]])}\n`,
        };
      }
      if (url.includes("StreamGenerate")) {
        seenCarbonHeaders.push(String(init?.headers?.["x-goog-ext-525001261-jspb"] || ""));
        const inner = [null, ["c_carb_1", "r_carb_1"], null, null, [["rc_carb_1", ["CARBON_DIRECT_OK"]]], "95a4c0abcba24364", null, null, "4 Carbon"];
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]])}\n`,
        };
      }
      if (url.includes("rpcids=GzXR5e")) {
        return { ok: true, status: 200, type: "basic", text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", "GzXR5e", null]])}\n` };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const carbonRes = await vm.runInContext(
    `fastGenerate({ prompt: "hi", model: "Carbon", temporary: true, authUser: "0" })`,
    hWithCarbon.context,
  );
  expect(carbonRes.text).toBe("CARBON_DIRECT_OK");
  expect(seenCarbonHeaders[0]).toContain("95a4c0abcba24364");

  // When Carbon is disabled/absent in otAQ7b, Pro still maps Carbon -> Neon
  const seenFallbackHeaders: string[] = [];
  const hNoCarbon = createBackgroundHarness(source, {
    localStorageInit: { accountTier: "pro", authUser: "0" },
    fetchImpl: async (url: string, init?: { headers?: Record<string, string> }) => {
      if (url.endsWith("/app")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `{"SNlM0e":"xsrf_pro_only_123","cfb2h":"boq_gemini-web-uiserver_20261215.05_p0"}`,
        };
      }
      if (url.includes("rpcids=otAQ7b")) {
        const catalog: any[] = new Array(16).fill(null);
        catalog[15] = [["e6fa609c3fa255c0", "Deeper analysis", "4 Neon"]];
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", "otAQ7b", JSON.stringify(catalog)]])}\n`,
        };
      }
      if (url.includes("StreamGenerate")) {
        seenFallbackHeaders.push(String(init?.headers?.["x-goog-ext-525001261-jspb"] || ""));
        const inner = [null, ["c_neon_1", "r_neon_1"], null, null, [["rc_neon_1", ["NEON_FALLBACK_OK"]]], "e6fa609c3fa255c0", null, null, "4 Neon"];
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]])}\n`,
        };
      }
      if (url.includes("rpcids=GzXR5e")) {
        return { ok: true, status: 200, type: "basic", text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", "GzXR5e", null]])}\n` };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const fallbackRes = await vm.runInContext(
    `fastGenerate({ prompt: "hi", model: "Carbon", temporary: true, authUser: "0" })`,
    hNoCarbon.context,
  );
  expect(fallbackRes.text).toBe("NEON_FALLBACK_OK");
  expect(seenFallbackHeaders[0]).toContain("e6fa609c3fa255c0");
});

// ---------------------------------------------------------------------------
// 5. 154 / Allow approval card safety gate (content.js + JobManager)
// ---------------------------------------------------------------------------
it("detects 154 / remy-confirmation-card-v2 in content.js, never clicks Always allow, and prefers Allow once", async () => {
  const h = await createContentHarness({ url: "https://gemini.google.com/app/task123" });
  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  const card = new MockElement(["remy-confirmation-card-v2"], "Allow Gemini to run shell command in cloud sandbox?", {}, resp, "REMY-CONFIRMATION-CARD-V2");
  const alwaysBtn = new MockElement(["button"], "Always allow", {}, card, "BUTTON");
  const allowOnceBtn = new MockElement(["button"], "Allow once", {}, card, "BUTTON");
  const denyBtn = new MockElement(["button"], "Don't allow", {}, card, "BUTTON");
  allowOnceBtn.clickHandler = () => {
    card.visible = false;
  };

  const state = await h.dispatch({ action: "poll_turn_state" });
  expect(state.session.status).toBe("awaiting_task_approval");
  expect(state.probe.taskApprovalVisible).toBe(true);
  expect(state.probe.taskApprovalPrompt).toContain("run shell command");
  expect(state.probe.taskApprovalButtons).toEqual(["Always allow", "Allow once", "Don't allow"]);
  expect(alwaysBtn.click).not.toHaveBeenCalled();
  expect(allowOnceBtn.click).not.toHaveBeenCalled();

  const acted = await h.dispatch({ action: "handle_task_approval", decision: "allow_once" });
  expect(acted).toEqual({ acted: true, buttonLabel: "Allow once" });
  expect(allowOnceBtn.click).toHaveBeenCalledTimes(1);
  expect(alwaysBtn.click).not.toHaveBeenCalled();
  expect(denyBtn.click).not.toHaveBeenCalled();
});

it("JobManager defaults to report_only on Task approval cards, supports poll approve_task_once, and supports opt-in auto_allow_once", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-task-approval-"));
  try {
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const session: SessionSnapshot = {
      status: "ready",
      url: "https://gemini.google.com/app/task99",
      conversationId: "task99",
      title: "Task Run",
      currentModel: "4 Carbon",
      chatMode: "task",
      connectionMode: "extension",
    };

    let approvalPending = true;
    const handleTaskApproval = vi.fn(async () => {
      approvalPending = false;
      return { acted: true, buttonLabel: "Allow once" };
    });
    const setChatMode = vi.fn(async () => ({ mode: "task" as const, verified: true, matchedLabel: "Task" }));
    const selectModel = vi.fn(async () => ({ previousModel: "Neon", selectedModel: "Code & complex work" }));
    const outDir = path.join(dir, "artifacts");

    let pollCount = 0;
    let fakeClockMs: number | null = null;
    const driver = {
      connectionMode: "extension",
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
      isConnected: () => true,
      ensureReady: async () => {},
      inspectSession: async () => session,
      startNewChat: async () => ({ temporaryActive: false }),
      setChatMode,
      selectModel,
      handleTaskApproval,
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      pollTurnState: async () => {
        pollCount += 1;
        if (fakeClockMs !== null) {
          fakeClockMs += 5_000;
        }
        if (approvalPending) {
          return {
            session: { ...session, status: "awaiting_task_approval" as const },
            probe: {
              userCount: 1,
              responseCount: 1,
              stopVisible: false,
              busyVisible: false,
              actionBarVisible: false,
              researchPlanVisible: false,
              taskApprovalVisible: true,
              taskApprovalPrompt: "Confirm external Google Docs export",
              taskApprovalButtons: ["Allow once", "Don't allow"],
              lastHtmlLength: 10,
              lastHtmlHash: "11111111",
              lastHtmlNonEmpty: true,
              bannerText: null,
              quotaLimited: false,
            } as StreamProbe,
          };
        }
        return {
          session,
          probe: {
            userCount: 1,
            responseCount: 1,
            stopVisible: false,
            busyVisible: false,
            actionBarVisible: true,
            researchPlanVisible: false,
            taskApprovalVisible: false,
            taskGoalStatus: "Task completed",
            lastHtmlLength: 60,
            lastHtmlHash: "22222222",
            lastHtmlNonEmpty: true,
            bannerText: null,
            quotaLimited: false,
            quietElapsedMs: 15_000,
          } as StreamProbe,
        };
      },
      extractRawTurn: async (_idx: number, opts: { extractArtifacts?: boolean }) => ({
        cleanedHtml: "<p>Report ready</p>",
        plainText: "Report ready",
        codeBlocks: [],
        artifacts: opts.extractArtifacts
          ? [
              {
                name: "summary.csv",
                mimeType: "text/csv",
                base64: Buffer.from("a,b\n1,2\n", "utf8").toString("base64"),
                bytes: 8,
                source: "card" as const,
              },
            ]
          : [],
      }),
    } as unknown as GeminiDriver;

    const manager = new JobManager(driver, store);

    // Reject illegal mode="task" + isolation="temporary"
    await expect(
      manager.submitAsk({ prompt: "bad", mode: "task", isolation: "temporary" }),
    ).rejects.toThrow(/Cannot combine mode='task' with isolation='temporary'/);

    // 1) Default report_only pauses without clicking Allow
    const askRes = await manager.submitAsk({
      prompt: "Generate CSV report",
      mode: "task",
      model: "Carbon",
      downloadArtifactsDir: outDir,
      keepInHistory: true,
    });
    expect(askRes.ok).toBe(false);
    expect(askRes.job?.status).toBe("awaiting_task_approval");
    expect(askRes.job?.awaitingTaskApproval).toBe(true);
    expect(askRes.job?.errorCode).toBe("TASK_APPROVAL_REQUIRED");
    expect(askRes.job?.taskApproval?.prompt).toContain("Google Docs export");
    expect(setChatMode).toHaveBeenCalledWith("task");
    expect(selectModel).toHaveBeenCalledWith("Carbon");
    expect(handleTaskApproval).not.toHaveBeenCalled();

    // 2) Resume explicitly via approve_task_once -> completes & saves sandbox artifact
    fakeClockMs = Date.now();
    const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeClockMs!);
    try {
      const done = await manager.pollJob(askRes.job!.jobId, {
        action: "approve_task_once",
        waitMs: 30_000,
      });
      expect(handleTaskApproval).toHaveBeenCalledWith("allow_once");
      expect(done.status).toBe("completed");
      expect(done.response?.savedArtifacts).toHaveLength(1);
      expect(done.response?.savedArtifacts?.[0]?.name).toBe("summary.csv");
      expect(await readFile(done.response!.savedArtifacts![0].path, "utf8")).toBe("a,b\n1,2\n");

      // 3) Opt-in auto_allow_once automatically clicks Allow once and finishes
      approvalPending = true;
      handleTaskApproval.mockClear();
      const autoRes = await manager.submitAsk({
        prompt: "Auto approve once test",
        mode: "task",
        taskApproval: "auto_allow_once",
        keepInHistory: true,
      });
      expect(autoRes.ok).toBe(true);
      expect(autoRes.job?.status).toBe("completed");
      expect(handleTaskApproval).toHaveBeenCalledTimes(1);
      expect(pollCount).toBeGreaterThan(2);
    } finally {
      fakeClockMs = null;
      clockSpy.mockRestore();
      manager.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. Task quiescence (remy-goal-status-footer) & 135s sync -> async handoff
// ---------------------------------------------------------------------------
it("treats active remy-goal-status-footer as busy and hands off long Task runs to async jobId at syncWaitCapMs", async () => {
  const h = await createContentHarness({ url: "https://gemini.google.com/app/task42" });
  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  new MockElement(["message-content"], "Step 1 done...", {}, resp, "MESSAGE-CONTENT");
  const footer = new MockElement(["remy-goal-status-footer"], "Working on sandbox build...", {}, resp, "REMY-GOAL-STATUS-FOOTER");
  new MockElement(["spark-thinking-steps"], "Running python script", {}, resp, "SPARK-THINKING-STEPS");

  const runningProbe = await h.dispatch({ action: "poll_turn_state" });
  expect(runningProbe.probe.busyVisible).toBe(true);
  expect(runningProbe.probe.taskGoalStatus).toContain("Working on sandbox build");
  expect(runningProbe.probe.taskStepCount).toBe(1);

  footer.textContent = "Task completed";
  h.advanceTime(5_000);
  const finishedProbe = await h.dispatch({ action: "poll_turn_state" });
  expect(finishedProbe.probe.busyVisible).toBe(false);
  expect(finishedProbe.probe.taskGoalStatus).toBe("Task completed");

  // Sync -> async handoff in JobManager when syncWaitCapMs is reached
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-task-handoff-"));
  try {
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const session: SessionSnapshot = {
      status: "generating",
      url: "https://gemini.google.com/app/task42",
      conversationId: "task42",
      title: "Long Task",
      currentModel: "4 Carbon",
      chatMode: "task",
      connectionMode: "extension",
    };
    const manager = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => ({ ...session, status: "ready" }),
        startNewChat: async () => ({ temporaryActive: false }),
        setChatMode: async () => ({ mode: "task", verified: true }),
        submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
        pollTurnState: async () => ({
          session,
          probe: {
            userCount: 1,
            responseCount: 1,
            stopVisible: true,
            busyVisible: true,
            actionBarVisible: false,
            researchPlanVisible: false,
            taskGoalStatus: "Executing step 2...",
            lastHtmlLength: 20,
            lastHtmlHash: "abcdef01",
            lastHtmlNonEmpty: true,
            bannerText: null,
            quotaLimited: false,
          } as StreamProbe,
        }),
        extractRawTurn: async () => ({ cleanedHtml: "", plainText: "", codeBlocks: [] }),
      } as unknown as GeminiDriver,
      store,
    );
    try {
      const res = await manager.submitAsk({
        prompt: "Build multi-file archive",
        mode: "task",
        timeoutMs: 600_000,
        syncWaitCapMs: 80,
        keepInHistory: true,
      });
      expect(res.ok).toBe(true);
      expect(res.handedOffToAsync).toBe(true);
      expect(res.job?.status).toBe("running");
      expect(res.job?.jobId).toMatch(/^job_/);
    } finally {
      manager.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Sandbox artifact DOM extraction + saveDownloadedArtifacts path-safety
// ---------------------------------------------------------------------------
it("extracts sandbox download links & canvas artifacts in content.js while ignoring citations, and enforces filename/path safety", async () => {
  const swPayloads: Record<string, { base64: string; mimeType: string; filename?: string }> = {
    "https://lh3.googleusercontent.com/sandbox/out1": {
      base64: Buffer.from("PK\x03\x04zip-bytes", "latin1").toString("base64"),
      mimeType: "application/zip",
      filename: "deliverable.zip",
    },
  };
  const h = await createContentHarness({
    url: "https://gemini.google.com/app/task77",
    onRuntimeMessage: (msg, cb) => {
      if (msg.type === "bridge_fetch_artifact" && swPayloads[msg.url]) {
        const p = swPayloads[msg.url];
        cb({ ok: true, base64: p.base64, mimeType: p.mimeType, filename: p.filename, bytes: 13 });
        return;
      }
      cb({ ok: false, error: "not_found" });
    },
  });

  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  const content = new MockElement(["message-content"], "Here are your files.", {}, resp, "MESSAGE-CONTENT");
  // Downloadable sandbox card link
  const card = new MockElement(["remy-artifact-card"], "", {}, resp, "REMY-ARTIFACT-CARD");
  new MockElement(
    ["a[href]", "a"],
    "Download",
    { href: "https://lh3.googleusercontent.com/sandbox/out1" },
    card,
    "A",
  );
  // Inline data: download link
  new MockElement(
    ["a[href]", "a"],
    "report.md",
    {
      href: `data:text/markdown;base64,${Buffer.from("# Hello\n", "utf8").toString("base64")}`,
      download: "report.md",
    },
    content,
    "A",
  );
  // Citation link (must NOT be extracted as artifact)
  const cite = new MockElement(["source-footnote"], "", {}, resp, "SOURCE-FOOTNOTE");
  new MockElement(
    ["a[href]", "a"],
    "Reference PDF",
    { href: "https://example.invalid/paper.pdf" },
    cite,
    "A",
  );
  // Third-party prose link ending in .py without download attr and outside artifact card (must NOT be extracted or pollute failedArtifacts)
  new MockElement(
    ["a[href]", "a"],
    "script.py",
    { href: "https://github.com/example/repo/blob/main/script.py" },
    content,
    "A",
  );

  const raw = await h.dispatch({
    action: "extract_raw_turn",
    index: 0,
    includeThoughts: false,
    extractImages: false,
    extractArtifacts: true,
  });
  expect(raw.artifacts).toHaveLength(2);
  expect(new Set(raw.artifacts.map((a: any) => a.name))).toEqual(
    new Set(["deliverable.zip", "report.md"]),
  );

  // Filename sanitization & saveDownloadedArtifacts safety checks
  expect(sanitizeArtifactFilename("../../etc/passwd", "text/plain", 1)).toBe("passwd.txt");
  expect(sanitizeArtifactFilename(".env", "text/plain", 2)).toBe("_env.txt");
  expect(sanitizeArtifactFilename("CON.txt", "text/plain", 3)).toBe("_CON.txt");

  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-art-save-"));
  try {
    const outDir = path.join(dir, "out");
    const saved = await saveDownloadedArtifacts(
      [
        {
          name: "../../escape/report.pdf",
          mimeType: "application/pdf",
          base64: Buffer.from("%PDF-1.7", "utf8").toString("base64"),
          source: "card",
        },
        {
          name: "report.pdf",
          mimeType: "application/pdf",
          base64: Buffer.from("%PDF-1.7-second", "utf8").toString("base64"),
          source: "card",
        },
        {
          name: "empty.bin",
          mimeType: "application/octet-stream",
          base64: "",
        },
      ],
      outDir,
      "job_test1",
      { outputRoot: dir },
    );
    expect(saved.saved).toHaveLength(2);
    expect(saved.saved[0].name).toBe("report.pdf");
    expect(saved.saved[1].name).toBe("report-1.pdf");
    expect(path.dirname(saved.saved[0].path)).toBe(outDir);
    expect(saved.failed).toHaveLength(1);
    expect(saved.failed[0].reason).toBe("missing_artifact_bytes");

    // Blocking outputRoot escape
    await expect(
      saveDownloadedArtifacts(
        [{ name: "a.txt", mimeType: "text/plain", base64: Buffer.from("x").toString("base64") }],
        path.join(dir, "..", "outside"),
        "job_test2",
        { outputRoot: dir },
      ),
    ).rejects.toThrow(/escapes configured GEMINI_OUTPUT_ROOT/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. Secondary 1 & 2: Stale deleted sessionKey calls setChatMode("task") &
//    approve_task_once with waitMs > 0 re-arms background autoDriverTimer
// ---------------------------------------------------------------------------
it("re-enters setChatMode('task') after stale CONVERSATION_NOT_FOUND recovery and re-arms autoDriver after approve_task_once with waitMs > 0", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-task-r1-sec-"));
  try {
    const store = new SessionStore(path.join(dir, "sessions.json"));
    await store.upsert({
      sessionKey: "stale-task-session",
      conversationId: "deleted_conv_001",
      url: "https://gemini.google.com/app/deleted_conv_001",
      title: "Deleted Task",
      lastModel: "4 Carbon",
      lastFeature: "default",
      origin: "mcp",
    });

    const session: SessionSnapshot = {
      status: "ready",
      url: "https://gemini.google.com/app/new_task_002",
      conversationId: "new_task_002",
      title: "Recovered Task",
      currentModel: "4 Carbon",
      chatMode: "task",
      connectionMode: "extension",
    };

    let approvalPending = true;
    const setChatMode = vi.fn(async () => ({ mode: "task" as const, verified: true, matchedLabel: "Task" }));
    const startNewChat = vi.fn(async () => ({ temporaryActive: false }));
    const openConversation = vi.fn(async () => {
      throw new Error("CONVERSATION_NOT_FOUND: remote thread deleted");
    });
    const handleTaskApproval = vi.fn(async () => {
      approvalPending = false;
      return { acted: true, buttonLabel: "Allow once" };
    });

    const manager = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => session,
        openConversation,
        startNewChat,
        setChatMode,
        handleTaskApproval,
        submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
        pollTurnState: async () => ({
          session: approvalPending
            ? { ...session, status: "awaiting_task_approval" as const }
            : { ...session, status: "generating" as const },
          probe: {
            userCount: 1,
            responseCount: 1,
            stopVisible: !approvalPending,
            busyVisible: !approvalPending,
            actionBarVisible: false,
            researchPlanVisible: false,
            taskApprovalVisible: approvalPending,
            taskApprovalPrompt: approvalPending ? "Run sandbox command" : null,
            taskApprovalButtons: approvalPending ? ["Allow once", "Don't allow"] : [],
            lastHtmlLength: 10,
            lastHtmlHash: "aaaa1111",
            lastHtmlNonEmpty: true,
            bannerText: null,
            quotaLimited: false,
          } as StreamProbe,
        }),
        extractRawTurn: async () => ({ cleanedHtml: "", plainText: "", codeBlocks: [] }),
      } as unknown as GeminiDriver,
      store,
    );

    try {
      // Secondary 1: stale sessionKey recovers via CONVERSATION_NOT_FOUND -> starts fresh chat AND switches to Task mode
      const askRes = await manager.submitAsk({
        prompt: "Continue task after deleted remote thread",
        mode: "task",
        sessionKey: "stale-task-session",
      });
      expect(openConversation).toHaveBeenCalledWith("deleted_conv_001", expect.anything());
      expect(startNewChat).toHaveBeenCalledWith(expect.objectContaining({ temporary: false, mode: "task" }));
      expect(setChatMode).toHaveBeenCalledWith("task");
      expect(askRes.job?.status).toBe("awaiting_task_approval");

      // Secondary 2: poll with approve_task_once and waitMs > 0 expires while still running -> re-arms autoDriverTimer
      const jobId = askRes.job!.jobId;
      const resumed = await manager.pollJob(jobId, { action: "approve_task_once", waitMs: 30 });
      expect(handleTaskApproval).toHaveBeenCalledWith("allow_once");
      expect(resumed.status).toBe("running");
      const internalJob = (manager as any).jobs.get(jobId);
      expect(internalJob?.autoDriverTimer).toBeDefined();
    } finally {
      manager.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 9. Secondary 3: Combined downloadImagesDir + downloadArtifactsDir transmits
//    generated image base64 once over WS and persists to both directories
// ---------------------------------------------------------------------------
it("avoids duplicating image base64 across images and artifacts over WS while persisting to both downloadImagesDir and downloadArtifactsDir", async () => {
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  ]);
  const pngBase64 = pngBytes.toString("base64");
  const dataUrl = `data:image/png;base64,${pngBase64}`;

  // 1) Extension content.js: extractImages=true + extractArtifacts=true -> image sent ONCE in raw.images, NOT duplicated in raw.artifacts
  const h = await createContentHarness({ url: "https://gemini.google.com/app/imgart" });
  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  const genImgHost = new MockElement(["generated-image"], "", {}, resp, "GENERATED-IMAGE");
  const imgEl: any = new MockElement(["generated-image img", "img"], "", { alt: "Chart", width: "128", height: "128" }, genImgHost, "IMG");
  imgEl.currentSrc = dataUrl;
  imgEl.src = dataUrl;
  imgEl.complete = true;
  imgEl.naturalWidth = 128;
  imgEl.naturalHeight = 128;

  const rawBoth = await h.dispatch({
    action: "extract_raw_turn",
    index: 0,
    includeThoughts: false,
    extractImages: true,
    extractArtifacts: true,
  });
  expect(rawBoth.images).toHaveLength(1);
  expect(rawBoth.images[0].base64).toBe(pngBase64);
  expect(rawBoth.artifacts ?? []).toHaveLength(0);

  // 2) Server JobManager: materializeArtifacts saves to BOTH downloadImagesDir and downloadArtifactsDir from single WS payload
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-img-art-both-"));
  try {
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const imgDir = path.join(dir, "images");
    const artDir = path.join(dir, "artifacts");
    const session: SessionSnapshot = {
      status: "ready",
      url: "https://gemini.google.com/app/imgart",
      conversationId: "imgart",
      title: "Image Artifact Task",
      currentModel: "4 Carbon",
      chatMode: "task",
      connectionMode: "extension",
    };

    let fakeNow = Date.now();
    const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const manager = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50, outputRoot: dir },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => session,
        startNewChat: async () => ({ temporaryActive: false }),
        setChatMode: async () => ({ mode: "task", verified: true }),
        submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
        pollTurnState: async () => {
          fakeNow += 5_000;
          return {
            session,
            probe: {
              userCount: 1,
              responseCount: 1,
              stopVisible: false,
              busyVisible: false,
              actionBarVisible: true,
              researchPlanVisible: false,
              taskGoalStatus: "Task completed",
              lastHtmlLength: 20,
              lastHtmlHash: "1234abcd",
              lastHtmlNonEmpty: true,
              bannerText: null,
              quotaLimited: false,
              quietElapsedMs: 15_000,
            } as StreamProbe,
          };
        },
        extractRawTurn: async () => ({
          cleanedHtml: "<p>Generated chart</p>",
          plainText: "Generated chart",
          codeBlocks: [],
          images: [{ url: "https://lh3.googleusercontent.com/chart.png", mimeType: "image/png", base64: pngBase64 }],
          artifacts: [],
        }),
      } as unknown as GeminiDriver,
      store,
    );

    try {
      const done = await manager.submitAsk({
        prompt: "Render chart",
        mode: "task",
        downloadImagesDir: imgDir,
        downloadArtifactsDir: artDir,
        keepInHistory: true,
      });
      expect(done.ok).toBe(true);
      expect(done.job?.status).toBe("completed");
      expect(done.job?.response?.savedImages).toHaveLength(1);
      expect(done.job?.response?.savedArtifacts).toHaveLength(1);
      expect(path.dirname(done.job!.response!.savedImages![0].path)).toBe(imgDir);
      expect(path.dirname(done.job!.response!.savedArtifacts![0].path)).toBe(artDir);
    } finally {
      clockSpy.mockRestore();
      manager.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 10. Stage 5: Real hNvQHb cloud sandbox file extraction (cand[12]["59"] &
//     resObj[12]["36"]) + deduplication + origin allowlist + disk persistence
// ---------------------------------------------------------------------------
it("extracts cloud sandbox files from hNvQHb cand[12]['59'] and resObj[12]['36'], deduplicates, enforces origin allowlist, and saves to outputDir", async () => {
  const source = await readFile("extension/background.js", "utf8");
  const csvBytes = Buffer.from("key,value\r\na,1\r\nb,2\r\n", "utf8");
  const mdBytes = Buffer.from("# Summary\nTotal rows: 2\n", "utf8");
  const csvUrl =
    "https://contribution.usercontent.google.com/download?c=CgxiYXJkX3N0b3JhZ2U&filename=result.csv&opi=103135050";
  const mdUrl =
    "https://contribution.usercontent.google.com/download?c=CgxiYXJkX3N0b3JhZ2Uy&filename=summary.md&opi=103135050";
  const oldTurnUrl =
    "https://contribution.usercontent.google.com/download?c=CgxvbGRfdHVybg&filename=old.csv&opi=103135050";
  const userUploadUrl =
    "https://contribution.usercontent.google.com/download?c=Cgx1c2VyX3VwbG9hZA&filename=input-brief.md&opi=103135050";
  const evilUrl = "https://evil.example.invalid/steal.csv";

  const makeFileTuple = (name: string, dlUrl: string, mime: string) => [
    `[file-tag: ${name}]`,
    null,
    [
      null,
      3,
      name,
      null,
      null,
      "$opaqueToken",
      null,
      [
        "https://drive.google.com/viewer/thumb?ds=thumb_token",
        dlUrl,
        "https://drive.google.com/viewer/upload?ds=upload_token",
      ],
      null,
      null,
      null,
      mime,
    ],
  ];

  // Turn 0 (older turn): must NOT be extracted when params.index === 1
  const rawTurn0 = [
    ["c_stage5live1234", "r_turn0"],
    null,
    [["Old prompt"]],
    [
      [
        [
          "rc_turn0",
          ["Old reply\n\n[file-tag: old.csv]"],
          null, null, null, null, null, null, null, null, null, null,
          [{ "59": [[makeFileTuple("old.csv", oldTurnUrl, "text/csv")]] }],
        ],
      ],
    ],
  ];

  // Turn 1 (target turn): matches live boq_gemini-web-uiserver_20261215.05_p0 shape
  // Also places userUploadUrl inside reqObj (rawTurn[2]) to verify reqObj is NEVER scanned!
  const rawTurn1Cand12 = [
    {
      "8": [],
      "59": [
        [
          makeFileTuple("result.csv", csvUrl, "text/csv"),
          makeFileTuple("summary.md", mdUrl, "text/markdown"),
        ],
      ],
    },
  ];
  const rawTurn1ResObj: any[] = new Array(13).fill(null);
  rawTurn1ResObj[0] = [
    [
      "rc_turn1",
      ["Generated files.\n\n[file-tag: result.csv]\n[file-tag: summary.md]"],
      null, null, null, null, null, null, null, null, null, null,
      rawTurn1Cand12,
    ],
  ];
  rawTurn1ResObj[4] = [
    [null, [], null, null, null, null, null, null, null, null, null, null, [
      [["Run python", "", "", 1, "Computer", "https://fonts.gstatic.com/s/i/icon.svg"]],
    ]],
  ];
  rawTurn1ResObj[12] = [
    [
      [
        [null, [null, 0, "Generated files."]],
        [
          {
            "36": [
              // Duplicate of result.csv (must be deduplicated) + spoofed origin (must be blocked without fetching)
              makeFileTuple("result.csv", csvUrl, "text/csv"),
              makeFileTuple("evil.csv", evilUrl, "text/csv"),
            ],
          },
        ],
      ],
    ],
  ];
  const rawTurn1 = [
    ["c_stage5live1234", "r_turn1"],
    null,
    [["Create result.csv", [userUploadUrl]]],
    rawTurn1ResObj,
  ];

  const fetchedUrls: string[] = [];
  let hnvqhbCalls = 0;

  const h = createBackgroundHarness(source, {
    localStorageInit: { authUser: "0" },
    existingTabs: [{ id: 301, url: "https://gemini.google.com/app", active: false }],
    fetchImpl: async (url: string) => {
      fetchedUrls.push(url);
      if (url.endsWith("/app")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `{"SNlM0e":"xsrf_stage5_tok","cfb2h":"boq_gemini-web-uiserver_20261215.05_p0"}`,
        };
      }
      if (url.includes("rpcids=hNvQHb")) {
        hnvqhbCalls += 1;
        // hNvQHb returns turns newest-first: [rawTurn1, rawTurn0]
        const body = [[rawTurn1, rawTurn0]];
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", "hNvQHb", JSON.stringify(body)]])}\n`,
        };
      }
      if (url === csvUrl) {
        return {
          ok: true,
          status: 200,
          url,
          headers: {
            get: (k: string) =>
              k.toLowerCase() === "content-type"
                ? "text/csv; charset=utf-8"
                : k.toLowerCase() === "content-disposition"
                  ? 'attachment; filename="result.csv"'
                  : null,
          },
          arrayBuffer: async () => csvBytes.buffer.slice(csvBytes.byteOffset, csvBytes.byteOffset + csvBytes.byteLength),
        };
      }
      if (url === mdUrl) {
        return {
          ok: true,
          status: 200,
          url,
          headers: {
            get: (k: string) =>
              k.toLowerCase() === "content-type"
                ? "text/markdown"
                : k.toLowerCase() === "content-disposition"
                  ? 'attachment; filename="summary.md"'
                  : null,
          },
          arrayBuffer: async () => mdBytes.buffer.slice(mdBytes.byteOffset, mdBytes.byteOffset + mdBytes.byteLength),
        };
      }
      throw new Error(`Forbidden or unexpected fetch URL: ${url}`);
    },
    onTabMessage: async (_tabId, msg) => {
      if (msg.action === "check_managed_ownership") return { owned: true };
      if (msg.action === "extract_raw_turn") {
        // Live Task DOM has NO static <a href> download links, only __conversationId from window.location
        return {
          cleanedHtml: "<p>Generated files.</p>",
          plainText: "Generated files.",
          codeBlocks: [],
          sources: [],
          images: [],
          __conversationId: "stage5live1234",
        };
      }
      return {};
    },
  });

  await vm.runInContext(`activeManagedTabId = 301;`, h.context);
  const extracted = await vm.runInContext(
    `dispatchRpcMethod("extract_raw_turn", { index: 1, includeThoughts: false, extractImages: false, extractArtifacts: true })`,
    h.context,
  );

  expect(hnvqhbCalls).toBe(1);
  expect("__conversationId" in extracted).toBe(false);
  expect(fetchedUrls.filter((u) => u === csvUrl)).toHaveLength(1);
  expect(fetchedUrls.filter((u) => u === mdUrl)).toHaveLength(1);
  expect(fetchedUrls.some((u) => u.includes("old.csv") || u.includes("input-brief.md") || u.includes("evil.example.invalid") || u.includes("drive.google.com/viewer"))).toBe(false);

  expect(extracted.artifacts).toHaveLength(3);
  expect(extracted.artifacts[0]).toMatchObject({
    name: "result.csv",
    mimeType: "text/csv",
    bytes: csvBytes.byteLength,
    source: "sandbox",
  });
  expect(Buffer.from(extracted.artifacts[0].base64, "base64").toString("utf8")).toBe("key,value\r\na,1\r\nb,2\r\n");
  expect(extracted.artifacts[1]).toMatchObject({
    name: "summary.md",
    mimeType: "text/markdown",
    bytes: mdBytes.byteLength,
    source: "sandbox",
  });
  expect(extracted.artifacts[2]).toMatchObject({
    name: "evil.csv",
    url: evilUrl,
    source: "sandbox",
    extractionError: "disallowed_artifact_origin",
  });

  // Verify persistence via saveDownloadedArtifacts
  const outDir = await mkdtemp(path.join(os.tmpdir(), "gemini-stage5-sandbox-out-"));
  try {
    const persisted = await saveDownloadedArtifacts(extracted.artifacts, outDir, "job-stage5", {
      outputRoot: outDir,
    });
    expect(persisted.saved).toHaveLength(2);
    expect(persisted.failed).toHaveLength(1);
    expect(persisted.failed[0]).toMatchObject({ name: "evil.csv", reason: "disallowed_artifact_origin" });
    const savedCsv = await readFile(path.join(outDir, "result.csv"), "utf8");
    const savedMd = await readFile(path.join(outDir, "summary.md"), "utf8");
    expect(savedCsv).toBe("key,value\r\na,1\r\nb,2\r\n");
    expect(savedMd).toBe("# Summary\nTotal rows: 2\n");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }

  // Verify single hNvQHb retry when attempt 0 sees [file-tag: ...] before sandbox URL is persisted
  const delayedUrl =
    "https://contribution.usercontent.google.com/download?c=CgxkZWxheWVkX3NhbmRib3g&filename=delayed.csv&opi=103135050";
  let retryCalls = 0;
  const hRetry = createBackgroundHarness(source, {
    localStorageInit: { authUser: "0" },
    existingTabs: [{ id: 302, url: "https://gemini.google.com/u/0/app/stage5retry99", active: false }],
    fetchImpl: async (url: string) => {
      if (url.endsWith("/app")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `{"SNlM0e":"xsrf_stage5_retry","cfb2h":"boq_gemini-web-uiserver_20261215.05_p0"}`,
        };
      }
      if (url.includes("rpcids=hNvQHb")) {
        retryCalls += 1;
        const turnAttempt0 = [
          ["c_stage5retry99", "r_retry"],
          null,
          [["Make delayed.csv"]],
          [[["rc_retry", ["Done.\n\n[file-tag: delayed.csv]"]]]],
        ];
        const turnAttempt1 = [
          ["c_stage5retry99", "r_retry"],
          null,
          [["Make delayed.csv"]],
          [
            [
              [
                "rc_retry",
                ["Done.\n\n[file-tag: delayed.csv]"],
                null, null, null, null, null, null, null, null, null, null,
                [{ "59": [[makeFileTuple("delayed.csv", delayedUrl, "text/csv")]] }],
              ],
            ],
          ],
        ];
        const body = [[retryCalls === 1 ? turnAttempt0 : turnAttempt1]];
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n100\n${JSON.stringify([["wrb.fr", "hNvQHb", JSON.stringify(body)]])}\n`,
        };
      }
      if (url === delayedUrl) {
        return {
          ok: true,
          status: 200,
          url,
          headers: {
            get: (k: string) =>
              k.toLowerCase() === "content-type" ? "text/csv" : 'attachment; filename="delayed.csv"',
          },
          arrayBuffer: async () => csvBytes.buffer.slice(csvBytes.byteOffset, csvBytes.byteOffset + csvBytes.byteLength),
        };
      }
      throw new Error(`Unexpected retry fetch: ${url}`);
    },
    onTabMessage: async (_tabId, msg) => {
      if (msg.action === "check_managed_ownership") return { owned: true };
      if (msg.action === "extract_raw_turn") {
        return { cleanedHtml: "<p>Done.</p>", plainText: "Done.", codeBlocks: [], sources: [], images: [] };
      }
      return {};
    },
  });
  await vm.runInContext(`activeManagedTabId = 302;`, hRetry.context);
  const retryExtracted = await vm.runInContext(
    `dispatchRpcMethod("extract_raw_turn", { index: 0, includeThoughts: false, extractImages: false, extractArtifacts: true })`,
    hRetry.context,
  );
  expect(retryCalls).toBe(2);
  expect(retryExtracted.artifacts).toHaveLength(1);
  expect(retryExtracted.artifacts[0]).toMatchObject({
    name: "delayed.csv",
    mimeType: "text/csv",
    source: "sandbox",
  });
});

// ---------------------------------------------------------------------------
// 11. Stage 5: Cold-tab non-image upload acquires hidden render lease,
//     awaits CDK overlay dismissal before returning, and cleans up lease
// ---------------------------------------------------------------------------
it("acquires hidden render lease for non-image uploads, awaits Upload & tools overlay dismissal, and releases lease on submit or error", async () => {
  const crossWorldEvents: string[] = [];
  const resources: { name: string }[] = [];
  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resources,
    onDocumentDispatchEvent: (evt) => {
      if (typeof evt?.type === "string" && evt.type.startsWith("__gemini_mcp_")) {
        crossWorldEvents.push(evt.type);
        if (evt.type === "__gemini_mcp_image_begin") {
          h.docEl.setAttribute("data-gemini-image-render", "active");
        } else if (evt.type === "__gemini_mcp_image_end") {
          h.docEl.removeAttribute("data-gemini-image-render");
        }
      }
    },
  });

  h.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const inputArea = new MockElement(["input-area-v2"], "", {}, h.body, "INPUT-AREA-V2");
  const modeRow = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, inputArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, modeRow, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, inputArea, "DIV");

  const menu = new MockElement(["simplified-input-menu"], "", {}, inputArea);
  const toolsBtn = new MockElement(
    ["simplified-input-menu button", 'button[aria-label*="Upload" i]'],
    "Upload & tools",
    { "aria-label": "Upload & tools" },
    menu,
    "BUTTON",
  );

  let overlayBackdrop: MockElement | null = null;
  let popoverMenu: MockElement | null = null;
  let toolsClicks = 0;

  toolsBtn.click.mockImplementation(() => {
    toolsClicks += 1;
    if (toolsClicks === 1) {
      overlayBackdrop = new MockElement([".cdk-overlay-backdrop.cdk-overlay-backdrop-showing"], "", {}, h.body, "DIV");
      const popover = new MockElement(["gem-popover"], "", {}, h.body, "GEM-POPOVER");
      popoverMenu = new MockElement(["gem-popover menu", "menu"], "Upload files", {}, popover, "MENU");
      const uploader = new MockElement(["uploader"], "", {}, inputArea, "UPLOADER");
      const fileInput = new MockElement(
        ['uploader > input[type="file"]', 'input[type="file"]'],
        "",
        { accept: ".md,.txt,.pdf" },
        uploader,
        "INPUT",
      );
      fileInput.dispatchEvent.mockImplementation((evt: any) => {
        if (evt?.type === "change") {
          const preview = new MockElement(["uploader-file-preview"], "input-brief.md", {}, inputArea);
          const spinner = new MockElement(
            ["uploader-file-preview mat-progress-spinner", "uploader-file-preview .loading-spinner"],
            "",
            {},
            preview,
          );
          spinner.visible = false;
          let checks = 0;
          const origQsa = h.body.querySelectorAll.bind(h.body);
          h.body.querySelectorAll = (sel: string) => {
            if (sel.includes("loading-spinner") && ++checks >= 2 && spinner.isConnected) {
              spinner.remove();
              resources.push({ name: "https://push.clients6.google.com/upload/?upload_id=render_test" });
            }
            return origQsa(sel);
          };
        }
        return true;
      });
    } else {
      // Second click closes Upload & tools popover & CDK backdrop
      popoverMenu?.remove();
      overlayBackdrop?.remove();
    }
  });

  const uploadRes = await h.dispatch({
    action: "upload_files",
    __claimManagedTab: true,
    files: [
      {
        name: "input-brief.md",
        mimeType: "text/markdown",
        base64: Buffer.from("brief content").toString("base64"),
      },
    ],
  });

  expect(uploadRes).toEqual({ uploaded: 1 });
  expect(crossWorldEvents).toContain("__gemini_mcp_image_begin");
  expect(crossWorldEvents).toContain("__gemini_mcp_image_refresh");
  expect(crossWorldEvents).not.toContain("__gemini_mcp_image_end");
  // Overlay backdrop and popover menu MUST already be dismissed BEFORE upload_files resolves!
  expect(h.body.querySelector(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing")).toBeNull();
  expect(h.body.querySelector("gem-popover menu")).toBeNull();

  // Verify failed non-image upload immediately releases the render lease
  const badH = await createContentHarness({
    url: "https://gemini.google.com/app",
    onDocumentDispatchEvent: (evt) => {
      if (typeof evt?.type === "string" && evt.type.startsWith("__gemini_mcp_")) {
        crossWorldEvents.push(`fail:${evt.type}`);
      }
    },
  });
  const failArea = new MockElement(["input-area-v2"], "", {}, badH.body, "INPUT-AREA-V2");
  const failModeRow = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, failArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, failModeRow, "BUTTON");

  await expect(
    badH.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [{ name: "missing-input.md", mimeType: "text/markdown", base64: "YQ==" }],
    }),
  ).rejects.toThrow(/file input|drop target/i);
  expect(crossWorldEvents).toContain("fail:__gemini_mcp_image_begin");
  expect(crossWorldEvents).toContain("fail:__gemini_mcp_image_end");
});

// ---------------------------------------------------------------------------
// 12. Stage 5: submitPrompt stabilizes replaced/transitional gem-icon-button
//     and submits once without stale clicks or double submission
// ---------------------------------------------------------------------------
it("waits for transitional send-button replacement to stabilize on cold background tab and submits exactly once", async () => {
  const crossWorldEvents: string[] = [];
  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    onDocumentDispatchEvent: (evt) => {
      if (typeof evt?.type === "string" && evt.type.startsWith("__gemini_mcp_")) {
        crossWorldEvents.push(evt.type);
        if (evt.type === "__gemini_mcp_image_begin") {
          h.docEl.setAttribute("data-gemini-image-render", "active");
        } else if (evt.type === "__gemini_mcp_image_end") {
          h.docEl.removeAttribute("data-gemini-image-render");
        }
      }
    },
  });

  const inputArea = new MockElement(["input-area-v2"], "", {}, h.body, "INPUT-AREA-V2");
  const modeRow = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, inputArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, modeRow, "BUTTON");
  const rich = new MockElement(["rich-textarea"], "", {}, inputArea, "RICH-TEXTAREA");
  const composer = new MockElement(
    ['rich-textarea div.ql-editor[contenteditable="true"]'],
    "",
    {},
    rich,
    "DIV",
  );
  composer.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "paste") {
      composer.textContent = evt.clipboardData?.getData("text/plain") || "";
      return false;
    }
    return true;
  });

  // Initial transitional send host WITHOUT .submit class
  const staleHost = new MockElement(["gem-icon-button", "gem-icon-button.send-button"], "", { class: "send-button" }, inputArea, "GEM-ICON-BUTTON");
  const staleBtn = new MockElement(
    ['gem-icon-button.send-button:not(.stop) button:not([disabled]):not([aria-disabled="true"])', "button"],
    "Send",
    { "aria-label": "Send message" },
    staleHost,
    "BUTTON",
  );

  // Fresh replacement host WITH .submit class mounted after first settle tick
  const liveHost = new MockElement(["gem-icon-button", "gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, undefined, "GEM-ICON-BUTTON");
  const liveBtn = new MockElement(
    ['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"],
    "Send",
    { "aria-label": "Send message" },
    liveHost,
    "BUTTON",
  );
  liveBtn.click.mockImplementation(() => {
    composer.textContent = "";
    new MockElement(["user-query"], "Cold tab task prompt", {}, h.body, "USER-QUERY");
  });

  let replaced = false;
  h.sendMessage.mockImplementation((msg: any, done: (res?: any) => void) => {
    if (msg?.type === "sw_sleep") {
      h.advanceTime(Number(msg.ms) || 0);
      // Swap out stale send button on the 400ms settle wait right after prompt injection
      if (!replaced && Number(msg.ms) === 400 && composer.textContent.includes("Cold tab task prompt")) {
        replaced = true;
        staleHost.remove();
        liveHost.parentElement = inputArea;
        inputArea.children.push(liveHost);
      }
      done({ ok: true });
      return;
    }
    done({ ok: true });
  });

  const res = await h.dispatch({
    action: "submit_prompt",
    __claimManagedTab: true,
    mode: "task",
    prompt: "Cold tab task prompt",
  });

  expect(res).toMatchObject({ prevUserCount: 0, prevResponseCount: 0 });
  expect(staleBtn.click).not.toHaveBeenCalled();
  expect(liveBtn.click).toHaveBeenCalledTimes(1);
  expect(crossWorldEvents).toContain("__gemini_mcp_image_begin");
  expect(crossWorldEvents).toContain("__gemini_mcp_image_refresh");
  expect(crossWorldEvents).toContain("__gemini_mcp_image_end");
});

// ---------------------------------------------------------------------------
// 13. Stage 8: Strict Scotty upload_id completion wait (no premature
//     .gem-attachment-icon short-circuit on slow cold uploads)
// ---------------------------------------------------------------------------
it("waits for Scotty upload_id completion rather than short-circuiting on .gem-attachment-icon when MAIN hook is active", async () => {
  const resources: Array<{ name: string }> = [];
  let scottyCompletedAtUpload = false;

  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resources,
  });
  h.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");

  const inputArea = new MockElement(["input-area-v2"], "", {}, h.body, "INPUT-AREA-V2");
  const modeRow = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, inputArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, modeRow, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, inputArea, "DIV");

  h.docEl.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "__gemini_mcp_upload_files") {
      const mode = h.docEl.getAttribute("data-gemini-mcp-upload-mode");
      h.docEl.removeAttribute("data-gemini-mcp-upload-mode");
      if (mode === "input") {
        h.docEl.setAttribute("data-gemini-mcp-upload-ok", "input");
        // Mount preview + .gem-attachment-icon immediately while Scotty upload is still in flight
        const preview = new MockElement(["uploader-file-preview"], "input-brief.md", {}, inputArea);
        new MockElement(["uploader-file-preview .gem-attachment-icon", ".gem-attachment-icon"], "", {}, preview);
      }
    }
    return true;
  });

  let totalSleptMs = 0;
  h.sendMessage.mockImplementation((msg: any, done: (res?: any) => void) => {
    if (msg?.type === "sw_sleep") {
      const ms = Number(msg.ms) || 0;
      totalSleptMs += ms;
      h.advanceTime(ms);
      // Simulate slow Scotty Phase 1 + Phase 2 finishing after 2500ms
      if (totalSleptMs >= 2500 && !scottyCompletedAtUpload) {
        scottyCompletedAtUpload = true;
        resources.push({ name: "https://push.clients6.google.com/upload/?upload_id=mock_s8_1" });
      }
      done({ ok: true });
      return;
    }
    done({ ok: true });
  });

  const res = await h.dispatch({
    action: "upload_files",
    __claimManagedTab: true,
    files: [
      {
        name: "input-brief.md",
        mimeType: "text/markdown",
        base64: Buffer.from("telemetry").toString("base64"),
      },
    ],
  });

  expect(res).toEqual({ uploaded: 1 });
  expect(scottyCompletedAtUpload).toBe(true);
  expect(totalSleptMs).toBeGreaterThanOrEqual(2500);
});

// ---------------------------------------------------------------------------
// 14. Stage 8: Zero-submission Quill Enter fallback when sendBtn.click is
//     swallowed AND strict suppression when StreamGenerate already fired
// ---------------------------------------------------------------------------
it("invokes __gemini_mcp_press_enter once when click is swallowed with zero StreamGenerate, and suppresses it if StreamGenerate already started", async () => {
  // (a) Zero submission after click -> __gemini_mcp_press_enter recovers without a second button.click
  const resourcesA: Array<{ name: string }> = [];
  const eventsA: string[] = [];
  const hA = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resourcesA,
    onDocumentDispatchEvent: (evt) => {
      if (typeof evt?.type === "string" && evt.type.startsWith("__gemini_mcp_")) {
        eventsA.push(evt.type);
        if (evt.type === "__gemini_mcp_press_enter") {
          composerA.textContent = "";
          new MockElement(["user-query"], "Cold task prompt", {}, hA.body, "USER-QUERY");
        }
      }
    },
  });
  hA.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const areaA = new MockElement(["input-area-v2"], "", {}, hA.body, "INPUT-AREA-V2");
  const modeA = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, areaA);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, modeA, "BUTTON");
  const richA = new MockElement(["rich-textarea"], "", {}, areaA, "RICH-TEXTAREA");
  const composerA = new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, richA, "DIV");
  composerA.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "paste") {
      composerA.textContent = evt.clipboardData?.getData("text/plain") || "";
      return false;
    }
    return true;
  });
  const hostA = new MockElement(["gem-icon-button", "gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, areaA, "GEM-ICON-BUTTON");
  const btnA = new MockElement(['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, hostA, "BUTTON");
  // btnA.click does NOTHING (simulates background-tab swallowed click)

  const resA = await hA.dispatch({
    action: "submit_prompt",
    __claimManagedTab: true,
    prompt: "Cold task prompt",
  });
  expect(resA).toMatchObject({ prevUserCount: 0, prevResponseCount: 0 });
  expect(btnA.click).toHaveBeenCalledTimes(1);
  expect(eventsA.filter((e) => e === "__gemini_mcp_press_enter")).toHaveLength(1);

  // (b) StreamGenerate ALREADY fired on click -> MUST NOT dispatch __gemini_mcp_press_enter (zero duplicate risk)
  const resourcesB: Array<{ name: string }> = [];
  const eventsB: string[] = [];
  const hB = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resourcesB,
    onDocumentDispatchEvent: (evt) => {
      if (typeof evt?.type === "string" && evt.type.startsWith("__gemini_mcp_")) {
        eventsB.push(evt.type);
      }
    },
  });
  hB.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const areaB = new MockElement(["input-area-v2"], "", {}, hB.body, "INPUT-AREA-V2");
  const modeB = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, areaB);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, modeB, "BUTTON");
  const richB = new MockElement(["rich-textarea"], "", {}, areaB, "RICH-TEXTAREA");
  const composerB = new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, richB, "DIV");
  composerB.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "paste") {
      composerB.textContent = evt.clipboardData?.getData("text/plain") || "";
      return false;
    }
    return true;
  });
  const hostB = new MockElement(["gem-icon-button", "gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, areaB, "GEM-ICON-BUTTON");
  const btnB = new MockElement(['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, hostB, "BUTTON");
  btnB.click.mockImplementation(() => {
    resourcesB.push({ name: "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate" });
  });

  await expect(
    hB.dispatch({
      action: "submit_prompt",
      __claimManagedTab: true,
      prompt: "Already started request",
    }),
  ).rejects.toThrow(/did not submit/i);
  expect(btnB.click).toHaveBeenCalledTimes(1);
  expect(eventsB.filter((e) => e === "__gemini_mcp_press_enter")).toHaveLength(0);
});

// ---------------------------------------------------------------------------
// 15. Stage 8: JobManager single clean-tab recovery on confirmed zero-submit
//     cold failure, and strict refusal on uncertain timeout or active turn
// ---------------------------------------------------------------------------
it("completes a confirmed Task once and never replays RPC timeouts or legacy stream=0", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-stage8-recovery-"));
  const uploadPath = path.join(dir, "brief.md");
  await writeFile(uploadPath, "hello brief", "utf8");
  try {
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const readySession: SessionSnapshot = {
      status: "ready",
      url: "https://gemini.google.com/app",
      conversationId: null,
      title: null,
      currentModel: "4 Carbon",
      chatMode: "task",
      connectionMode: "extension",
    };
    const doneSession: SessionSnapshot = {
      ...readySession,
      url: "https://gemini.google.com/app/recovered88",
      conversationId: "recovered88",
    };

    // (a) Confirmed Task -> one upload and one submit.
    let submitCalls = 0;
    let startNewCalls = 0;
    let setTaskCalls = 0;
    let uploadCalls = 0;
    let fakeNow = Date.now();
    const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    const manager = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50, outputRoot: dir },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => (submitCalls > 0 ? doneSession : readySession),
        startNewChat: async () => {
          startNewCalls += 1;
          return { temporaryActive: false };
        },
        setChatMode: async () => {
          setTaskCalls += 1;
          return { mode: "task", verified: true };
        },
        selectModel: async () => ({ previousModel: "Hydrogen", selectedModel: "4 Carbon" }),
        uploadFiles: async () => {
          uploadCalls += 1;
          return {};
        },
        probeStream: async () =>
          ({
            userCount: 0,
            responseCount: 0,
            stopVisible: false,
            busyVisible: false,
            actionBarVisible: false,
            researchPlanVisible: false,
            lastHtmlLength: 0,
            lastHtmlHash: "",
            lastHtmlNonEmpty: false,
            bannerText: null,
            quotaLimited: false,
          }) as StreamProbe,
        submitPrompt: async () => {
          submitCalls += 1;
          return { prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 };
        },
        pollTurnState: async () => {
          fakeNow += 5_000;
          return {
            session: doneSession,
            probe: {
              userCount: 1,
              responseCount: 1,
              stopVisible: false,
              busyVisible: false,
              actionBarVisible: true,
              researchPlanVisible: false,
              taskGoalStatus: "Task completed",
              lastHtmlLength: 24,
              lastHtmlHash: "abcd1234",
              lastHtmlNonEmpty: true,
              bannerText: null,
              quotaLimited: false,
              quietElapsedMs: 15_000,
            } as StreamProbe,
          };
        },
        extractRawTurn: async () => ({
          cleanedHtml: "<p>Recovered cleanly</p>",
          plainText: "Recovered cleanly",
          codeBlocks: [],
          images: [],
        }),
      } as unknown as GeminiDriver,
      store,
    );

    try {
      const res = await manager.submitAsk({
        prompt: "Analyze brief",
        mode: "task",
        model: "Carbon",
        files: [uploadPath],
        keepInHistory: true,
      });
      expect(res.ok).toBe(true);
      expect(res.job?.status).toBe("completed");
      expect(submitCalls).toBe(1);
      expect(startNewCalls).toBe(1);
      expect(setTaskCalls).toBe(1);
      expect(uploadCalls).toBe(1);
    } finally {
      clockSpy.mockRestore();
      manager.dispose();
    }

    // (b) An RPC timeout or a legacy zero timing entry provides no safe basis to retry.
    for (const scenario of ["rpc_timeout", "legacy_stream_0"] as const) {
      let calls = 0;
      const mgr = new JobManager(
        {
          connectionMode: "extension",
          config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50, outputRoot: dir },
          isConnected: () => true,
          ensureReady: async () => {},
          inspectSession: async () => readySession,
          startNewChat: async () => ({ temporaryActive: false }),
          setChatMode: async () => ({ mode: "task", verified: true }),
          uploadFiles: async () => ({}),
          probeStream: async () =>
            ({
              userCount: 0,
              responseCount: 0,
              stopVisible: false,
              busyVisible: false,
              actionBarVisible: false,
              researchPlanVisible: false,
              lastHtmlLength: 0,
              lastHtmlHash: "",
              lastHtmlNonEmpty: false,
              bannerText: null,
              quotaLimited: false,
            }) as StreamProbe,
          submitPrompt: async () => {
            calls += 1;
            throw new Error(
              scenario === "rpc_timeout"
                ? 'Extension RPC "submit_prompt" timed out after 30000ms.'
                : "Gemini composer did not submit the prompt in the background tab. No automatic replay. render=active [stream=0, enter=1, hook=1, dispatched=1]",
            );
          },
        } as unknown as GeminiDriver,
        new SessionStore(path.join(dir, `sessions-${scenario}.json`)),
      );
      try {
        await expect(
          mgr.submitAsk({
            prompt: "Do not duplicate",
            mode: "task",
            files: [uploadPath],
            keepInHistory: true,
          }),
        ).rejects.toThrow();
        expect(calls).toBe(1);
      } finally {
        mgr.dispose();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 16. 7200s timeout cap, 45m/30m defaults, 300s poll waitMs, and strict timeout
//     preservation invariant (never delete remote conversation on timed_out)
// ---------------------------------------------------------------------------
it("enforces 7200s timeout cap, 45m deep_research / 30m task defaults, 300s poll waitMs, and strictly preserves remote conversations on timed_out", async () => {
  // (a) MCP Zod schemas in src/tools/ask.ts
  const schemas: Record<string, Record<string, z.ZodTypeAny>> = {};
  const fakeServer = {
    registerTool: (name: string, meta: { inputSchema: Record<string, z.ZodTypeAny> }) => {
      schemas[name] = meta.inputSchema;
    },
  };
  registerAskTools(
    fakeServer as never,
    { config: {} } as unknown as GeminiDriver,
    {} as unknown as JobManager,
    {} as unknown as SessionStore,
  );
  const askSchema = z.object(schemas.gemini_ask);
  const pollSchema = z.object(schemas.gemini_poll);

  expect(askSchema.safeParse({ prompt: "long dr", feature: "deep_research", timeoutMs: 7_200_000 }).success).toBe(true);
  expect(askSchema.safeParse({ prompt: "too long", timeoutMs: 7_200_001 }).success).toBe(false);
  expect(pollSchema.safeParse({ jobId: "job_1", waitMs: 300_000 }).success).toBe(true);
  expect(pollSchema.safeParse({ jobId: "job_1", waitMs: 300_001 }).success).toBe(false);

  // (b) extension/background.js timeout clamp allows 7_200_000 and defaults deep_research to 2_700_000
  const bgSource = await readFile("extension/background.js", "utf8");
  expect(bgSource).toContain('feature === "deep_research" ? 2_700_000');
  expect(bgSource).toContain("Math.min(7_200_000,");

  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-timeout-preserve-"));
  try {
    // (c) Verify default deadlines: deep_research = 2_700_000ms (45m), task = 1_800_000ms (30m)
    const deletedBatches: string[][] = [];
    const stopCalls = vi.fn(async () => ({ stopped: true }));
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const queue = new CleanupQueue(path.join(dir, "cleanup.json"));

    let activeDomCid = "dom_timeout_cid";
    const domDriver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      ensureReady: async () => {},
      inspectSession: async () => ({
        status: "ready" as const,
        url: `https://gemini.google.com/app/${activeDomCid}`,
        conversationId: activeDomCid,
        title: "Long Running",
        currentModel: "4 Neon",
        temporaryActive: false,
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: false }),
      setChatMode: async () => ({ mode: "task" as const, verified: true }),
      setFeature: async () => ({}),
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      stopGeneration: stopCalls,
      probeStream: async () =>
        ({
          userCount: 1,
          responseCount: 1,
          stopVisible: false,
          busyVisible: false,
          actionBarVisible: false,
          researchPlanVisible: false,
          lastHtmlLength: 40,
          lastHtmlHash: "busy01",
          lastHtmlNonEmpty: true,
          bannerText: null,
          quotaLimited: false,
        }) as StreamProbe,
      pollTurnState: async () => ({
        session: {
          status: "generating" as const,
          url: `https://gemini.google.com/app/${activeDomCid}`,
          conversationId: activeDomCid,
          title: "Long Running",
          currentModel: "4 Neon",
          temporaryActive: false,
          connectionMode: "extension" as const,
        },
        probe: {
          userCount: 1,
          responseCount: 1,
          stopVisible: true,
          busyVisible: true,
          actionBarVisible: false,
          researchPlanVisible: false,
          lastHtmlLength: 40,
          lastHtmlHash: "busy01",
          lastHtmlNonEmpty: true,
          bannerText: null,
          quotaLimited: false,
        } as StreamProbe,
      }),
      extractRawTurn: async () => ({ cleanedHtml: "<p>partial...</p>", plainText: "partial...", codeBlocks: [] }),
      deleteConversations: vi.fn(async (ids: string[]) => {
        deletedBatches.push([...ids]);
        return { deleted: ids, failed: [] };
      }),
    } as unknown as GeminiDriver;

    const jm = new JobManager(domDriver, store, queue);
    try {
      const drAsync = await jm.submitAsk({ prompt: "DR default deadline", feature: "deep_research", wait: false });
      expect(drAsync.ok).toBe(true);
      const drInternal = (jm as unknown as { jobs: Map<string, { startedAt: number; cloudDeadline?: number }> }).jobs.get(drAsync.job!.jobId)!;
      expect((drInternal.cloudDeadline ?? 0) - drInternal.startedAt).toBeGreaterThanOrEqual(2_695_000);
      expect((drInternal.cloudDeadline ?? 0) - drInternal.startedAt).toBeLessThanOrEqual(2_705_000);
      // Cleanly cancel the async test job before next case
      await jm.stopJob(drAsync.job!.jobId);
      deletedBatches.length = 0;

      const taskAsync = await jm.submitAsk({ prompt: "Task default deadline", mode: "task", wait: false });
      expect(taskAsync.ok).toBe(true);
      const taskInternal = (jm as unknown as { jobs: Map<string, { startedAt: number; cloudDeadline?: number }> }).jobs.get(taskAsync.job!.jobId)!;
      expect((taskInternal.cloudDeadline ?? 0) - taskInternal.startedAt).toBeGreaterThanOrEqual(1_795_000);
      expect((taskInternal.cloudDeadline ?? 0) - taskInternal.startedAt).toBeLessThanOrEqual(1_805_000);
      await jm.stopJob(taskAsync.job!.jobId);
      deletedBatches.length = 0;
      stopCalls.mockClear();

      // (d) DOM timeout MUST preserve remote conversation & never call deleteConversations or stopGeneration
      activeDomCid = "dom_timeout_cid";
      const domTimedOut = await jm.submitAsk({
        prompt: "Long task that hits deadline",
        mode: "task",
        timeoutMs: 120,
        syncWaitCapMs: 500,
        wait: true,
      });
      expect(domTimedOut.ok).toBe(false);
      expect(domTimedOut.job?.status).toBe("timed_out");
      expect(domTimedOut.job?.session.conversationId).toBe("dom_timeout_cid");
      expect(domTimedOut.job?.cleanup).toEqual({ policy: "keep", remoteDeleted: false });
      expect(domTimedOut.job?.error).toContain("gemini-bridge read dom_timeout_cid");
      expect(deletedBatches).toEqual([]);
      expect(stopCalls).not.toHaveBeenCalled();

      // (e) Detached cloud Deep Research poller timeout MUST preserve remote conversation
      const drCloudDeleted: string[][] = [];
      const drCloudDriver = {
        ...domDriver,
        confirmResearchPlan: async () => ({ confirmed: true }),
        fastGetConversation: async () => ({
          conversationId: "dr_cloud_timeout_cid",
          url: "https://gemini.google.com/app/dr_cloud_timeout_cid",
          title: "Cloud DR",
          inProgress: true,
          turns: [
            { index: 0, userText: "q", assistantMarkdown: "Here is a plan", assistantPlainText: "Here is a plan" },
            {
              index: 1,
              userText: "Start research",
              assistantMarkdown: "Great, I'm on it. You can leave this chat in the meantime.",
              assistantPlainText: "Great, I'm on it.",
              artifacts: [{ artifactId: "im_pending_1", kind: "deep_research", title: "Report", text: "" }],
            },
          ],
        }),
        deleteConversations: vi.fn(async (ids: string[]) => {
          drCloudDeleted.push([...ids]);
          return { deleted: ids, failed: [] };
        }),
      } as unknown as GeminiDriver;
      const jmDr = new JobManager(drCloudDriver, new SessionStore(path.join(dir, "s-dr.json")), new CleanupQueue(path.join(dir, "q-dr.json")));
      try {
        const fakeJob = {
          jobId: "job_cloud_dr_t",
          status: "running",
          transport: "fast_rpc",
          cleanup: { policy: "auto_delete", remoteDeleted: false },
          disposable: true,
          remoteConversationId: "dr_cloud_timeout_cid",
          lastClientActivityAt: Date.now(),
          feature: "deep_research",
          isolation: "session",
          temporaryActive: false,
          prevUserCount: 0,
          prevResponseCount: 0,
          prevLastResponseHtmlLength: 0,
          turnIndex: 1,
          startedAt: Date.now() - 1000,
          submittedAt: Date.now() - 1000,
          updatedAt: Date.now(),
          cloudDeadline: Date.now() - 10, // already expired
          includeThoughts: false,
          includeSources: true,
          researchPlanAction: "auto_confirm",
          overwriteSaveFile: false,
          includeImagesInline: false,
          maxResponseChars: 12000,
          session: {
            status: "generating",
            url: "https://gemini.google.com/app/dr_cloud_timeout_cid",
            conversationId: "dr_cloud_timeout_cid",
            title: "Cloud DR",
            currentModel: "4 Neon",
            connectionMode: "extension",
          },
          stopController: new AbortController(),
          stopPromise: null,
          pollTail: Promise.resolve(),
          submitted: true,
          activeWaiters: 0,
          consecutiveErrors: 0,
          lastObservedHash: "",
          lastObservedLength: 0,
          stableSince: null,
          startedStreaming: true,
          lastBanner: null,
          bannerSince: null,
        };
        await (jmDr as unknown as { runDetachedDeepResearchCloudPoller: (j: unknown, cid: string) => Promise<void> }).runDetachedDeepResearchCloudPoller(fakeJob, "dr_cloud_timeout_cid");
        expect(fakeJob.status).toBe("timed_out");
        expect(fakeJob.cleanup).toEqual({ policy: "keep", remoteDeleted: false });
        expect(fakeJob.session.conversationId).toBe("dr_cloud_timeout_cid");
        expect((fakeJob as { error?: string }).error).toContain("gemini-bridge read dr_cloud_timeout_cid");
        expect(drCloudDeleted).toEqual([]);
      } finally {
        jmDr.dispose();
      }

      // (f) fast_rpc partial timeout MUST preserve remote conversation & clear inflight_crash_guard
      const fastPartialDeleted: string[][] = [];
      const fastQueue = new CleanupQueue(path.join(dir, "q-fast.json"));
      const fastDriver = {
        connectionMode: "extension" as const,
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
        isConnected: () => true,
        fastGenerate: vi.fn(async (p: { onProgress?: (e: { stage: string; cid?: string }) => void }) => {
          p.onProgress?.({ stage: "streaming", cid: "fast_partial_cid" });
          return {
            text: "Partial streamed content before deadline",
            reportedModel: "4 Neon",
            conversationId: null,
            remoteConversationId: "fast_partial_cid",
            temporaryActive: true,
            partial: true,
            partialTimeoutReason: "FAST_TIMEOUT: StreamGenerate exceeded timeoutMs (120000ms).",
            url: "https://gemini.google.com/app/fast_partial_cid",
          };
        }),
        deleteConversations: vi.fn(async (ids: string[]) => {
          fastPartialDeleted.push([...ids]);
          return { deleted: ids, failed: [] };
        }),
      } as unknown as GeminiDriver;
      const jmFast = new JobManager(fastDriver, new SessionStore(path.join(dir, "s-fast.json")), fastQueue);
      try {
        const partialRes = await jmFast.submitAsk({ prompt: "partial timeout preserve", wait: true });
        expect(partialRes.ok).toBe(true);
        expect(partialRes.job?.status).toBe("timed_out");
        expect(partialRes.job?.session.conversationId).toBe("fast_partial_cid");
        expect(partialRes.job?.cleanup).toEqual({ policy: "keep", remoteDeleted: false });
        expect(partialRes.job?.error).toContain("gemini-bridge read fast_partial_cid");
        expect(fastPartialDeleted).toEqual([]);
        expect(await fastQueue.list()).toEqual([]);
      } finally {
        jmFast.dispose();
      }
    } finally {
      jm.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 17. True Deep Research (no silent downgrade to default) + --research-plan CLI
// ---------------------------------------------------------------------------
it("keeps --feature deep_research intact without downgrading to default, maps --research-plan CLI flags, and hydrates detached cloud DR report", async () => {
  // (a) CLI argument parsing & resolveCallToolOptions
  const cliMod = await import(pathToFileURL(path.resolve("bin/gemini-bridge.mjs")).href);
  const { buildAskArgs, buildPollArgs, resolveCallToolOptions } = cliMod;

  const drPause = buildAskArgs([
    "--feature",
    "deep_research",
    "--research-plan",
    "pause",
    "--timeout-ms",
    "7200000",
    "--sources",
    "Compare Rust async runtimes",
  ]);
  expect(drPause.args).toMatchObject({
    prompt: "Compare Rust async runtimes",
    feature: "deep_research",
    researchPlanAction: "pause",
    timeoutMs: 7_200_000,
    includeSources: true,
  });
  expect(drPause.args.isolation).toBeUndefined();

  const drAuto = buildAskArgs(["--feature", "deep_research", "--research-plan", "auto_confirm", "Topic"]);
  expect(drAuto.args.researchPlanAction).toBe("auto_confirm");

  expect(() => buildAskArgs(["--feature", "deep_research", "--research-plan", "invalid", "Topic"])).toThrow(/Invalid --research-plan/i);
  expect(() => buildAskArgs(["--timeout-ms", "7200001", "Topic"])).toThrow();

  const pollParsed = buildPollArgs(["job_dr_1", "--wait-ms", "300000", "--action", "confirm_research_plan"]);
  expect(pollParsed.args).toEqual({
    jobId: "job_dr_1",
    waitMs: 300_000,
    action: "confirm_research_plan",
  });
  expect(() => buildPollArgs(["job_dr_1", "--wait-ms", "300001"])).toThrow();

  expect(resolveCallToolOptions("gemini_ask", { feature: "deep_research" })).toEqual({
    timeout: 2_730_000,
    resetTimeoutOnProgress: true,
  });
  expect(resolveCallToolOptions("gemini_ask", { mode: "task" })).toEqual({
    timeout: 1_830_000,
    resetTimeoutOnProgress: true,
  });
  expect(resolveCallToolOptions("gemini_ask", { timeoutMs: 7_200_000 })).toEqual({
    timeout: 7_230_000,
    resetTimeoutOnProgress: true,
  });
  expect(resolveCallToolOptions("gemini_poll", { waitMs: 300_000 })).toEqual({
    timeout: 330_000,
    resetTimeoutOnProgress: true,
  });

  // (b) JobManager runs true Deep Research (never downgrading to fastGenerate default)
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-true-dr-"));
  try {
    const fastGenerate = vi.fn(async () => {
      throw new Error("fastGenerate MUST NOT be called for deep_research");
    });
    const setFeature = vi.fn(async () => ({}));
    const confirmResearchPlan = vi.fn(async () => {
      planConfirmed = true;
      return { confirmed: true };
    });
    const closeManagedTab = vi.fn(async () => {});
    let planConfirmed = false;
    let hnvCalls = 0;
    const fullDrReport =
      "# Tokio vs smol in 2026\n\n" +
      "Comprehensive analysis of Tokio work-stealing executor, mio reactor, smol async-io, io_uring backends, and ecosystem benchmarks. ".repeat(12);

    const driver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      fastGenerate,
      ensureReady: async () => {},
      inspectSession: async () => ({
        status: "ready" as const,
        url: "https://gemini.google.com/app/dr_live_1",
        conversationId: "dr_live_1",
        title: "DR",
        currentModel: "4 Hydrogen",
        temporaryActive: false,
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: false }),
      setFeature,
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      confirmResearchPlan,
      closeManagedTab,
      pollTurnState: async () => ({
        session: {
          status: planConfirmed ? ("generating" as const) : ("awaiting_research_plan" as const),
          url: "https://gemini.google.com/app/dr_live_1",
          conversationId: "dr_live_1",
          title: "DR",
          currentModel: "4 Hydrogen",
          temporaryActive: false,
          connectionMode: "extension" as const,
        },
        probe: {
          userCount: planConfirmed ? 2 : 1,
          responseCount: planConfirmed ? 2 : 1,
          stopVisible: planConfirmed,
          busyVisible: planConfirmed,
          actionBarVisible: false,
          researchPlanVisible: !planConfirmed,
          lastHtmlLength: 500,
          lastHtmlHash: planConfirmed ? "t2hash" : "t1plan",
          lastHtmlNonEmpty: true,
          bannerText: null,
          quotaLimited: false,
        } as StreamProbe,
      }),
      extractRawTurn: async () => ({
        cleanedHtml: "<p>Research plan steps</p>",
        plainText: "Research plan steps",
        codeBlocks: [],
      }),
      fastGetConversation: async () => {
        hnvCalls += 1;
        if (hnvCalls <= 1) {
          // Turn 2 just started on Google cloud -> triggers cloud detach
          return {
            conversationId: "dr_live_1",
            url: "https://gemini.google.com/app/dr_live_1",
            title: "Tokio vs smol",
            inProgress: false,
            turns: [
              { index: 0, userText: "Compare", assistantMarkdown: "Here is a plan.", assistantPlainText: "Here is a plan." },
              {
                index: 1,
                userText: "Start research",
                assistantMarkdown: "Great, I'm on it. You can leave this chat in the meantime.",
                assistantPlainText: "Great, I'm on it.",
                artifacts: [{ artifactId: "im_dr_1", kind: "deep_research", title: "Tokio vs smol", text: "" }],
              },
            ],
          };
        }
        return {
          conversationId: "dr_live_1",
          url: "https://gemini.google.com/app/dr_live_1",
          title: "Tokio vs smol",
          inProgress: false,
          turns: [
            { index: 0, userText: "Compare", assistantMarkdown: "Here is a plan.", assistantPlainText: "Here is a plan." },
            {
              index: 1,
              userText: "Start research",
              assistantMarkdown: fullDrReport,
              assistantPlainText: fullDrReport,
              sources: [{ title: "Corrode Async Rust", url: "https://corrode.dev/blog/async/", domain: "corrode.dev" }],
              artifacts: [
                {
                  artifactId: "im_dr_1",
                  kind: "deep_research",
                  title: "Tokio vs smol",
                  text: fullDrReport,
                  sources: [{ title: "Corrode Async Rust", url: "https://corrode.dev/blog/async/", domain: "corrode.dev" }],
                },
              ],
            },
          ],
        };
      },
      deleteConversations: vi.fn(async (ids: string[]) => ({ deleted: ids, failed: [] })),
    } as unknown as GeminiDriver;

    const jm = new JobManager(driver, new SessionStore(path.join(dir, "sessions.json")));
    try {
      // Case 1: researchPlanAction="pause" stops at awaiting_research_plan
      const paused = await jm.submitAsk({
        prompt: "Compare Tokio vs smol",
        feature: "deep_research",
        researchPlanAction: "pause",
        includeSources: true,
        wait: true,
      });
      expect(paused.ok).toBe(true);
      expect(paused.job?.feature).toBe("deep_research");
      expect(paused.job?.status).toBe("awaiting_research_plan");
      expect(fastGenerate).not.toHaveBeenCalled();
      expect(setFeature).toHaveBeenCalledWith("deep_research");
      expect(confirmResearchPlan).not.toHaveBeenCalled();

      // Confirm via pollJob(action="confirm_research_plan") -> detaches to cloud & hydrates full report
      const resumed = await jm.pollJob(paused.job!.jobId, {
        action: "confirm_research_plan",
        waitMs: 5_000,
      });
      expect(confirmResearchPlan).toHaveBeenCalledTimes(1);
      expect(resumed.status).toBe("completed");
      expect(resumed.feature).toBe("deep_research");
      expect(resumed.response?.markdown).toContain("Tokio vs smol in 2026");
      expect(resumed.response?.sources?.[0]?.url).toBe("https://corrode.dev/blog/async/");
      expect(fastGenerate).not.toHaveBeenCalled();
    } finally {
      jm.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 18. Live Task/DR active widgets & opening transition preamble anti-truncation
// ---------------------------------------------------------------------------
it("keeps busy=true on live Task thinking-dots, remy-plan-pill, and DR gem-processing-card, and never prematurely completes on opening transition preambles", async () => {
  // (a) content.js live 20261215 DOM signals in backgrounded tab with stopButton absent
  const h = await createContentHarness({ url: "https://gemini.google.com/app/task_live_206" });
  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  new MockElement(["message-content"], "正在全面检索三大阵营具身智能企业……请稍候，调研完成后将为您呈现完整的全景对比。", {}, resp, "MESSAGE-CONTENT");
  const steps = new MockElement(["spark-thinking-steps"], "Thinking it through…", {}, resp, "SPARK-THINKING-STEPS");
  const dots = new MockElement(["thinking-dots-animation"], "", {}, steps, "THINKING-DOTS-ANIMATION");

  // Even after >1500ms in background with stopButton absent, thinking-dots-animation MUST keep busyVisible=true
  h.advanceTime(3_000);
  const withDots = await h.dispatch({ action: "poll_turn_state" });
  expect(withDots.probe.stopVisible).toBe(false);
  expect(withDots.probe.busyVisible).toBe(true);
  expect(withDots.session.status).toBe("generating");

  // Remove thinking-dots-animation, add top-bar remy-plan-pill = "Getting started"
  dots.remove();
  const topBar = new MockElement(["top-bar-actions"], "", {}, h.body, "TOP-BAR-ACTIONS");
  const pill = new MockElement(["button", "button.remy-plan-pill", ".remy-plan-pill"], "Getting started", {}, topBar, "BUTTON");
  h.advanceTime(3_000);
  const withPillRunning = await h.dispatch({ action: "poll_turn_state" });
  expect(withPillRunning.probe.busyVisible).toBe(true);
  expect(withPillRunning.probe.taskGoalStatus).toBe("Getting started");

  // Pill transitions to "Complete" -> busyVisible becomes false
  pill.textContent = "Complete";
  h.advanceTime(3_000);
  const withPillDone = await h.dispatch({ action: "poll_turn_state" });
  expect(withPillDone.probe.busyVisible).toBe(false);
  expect(withPillDone.probe.taskGoalStatus).toBe("Complete");

  // (b) Deep Research Turn 2: gem-processing-card.processing stays busy & Turn 1 Start research is ignored
  const hDr = await createContentHarness({ url: "https://gemini.google.com/app/dr_live_206" });
  const turn1 = new MockElement(["model-response"], "", {}, hDr.body, "MODEL-RESPONSE");
  const planWidget = new MockElement(["deep-research-confirmation-widget"], "", {}, turn1, "DEEP-RESEARCH-CONFIRMATION-WIDGET");
  new MockElement(["button", 'button[aria-label*="Start research" i]'], "Start research", { "aria-label": "Start research" }, planWidget, "BUTTON");

  const turn2 = new MockElement(["model-response"], "", {}, hDr.body, "MODEL-RESPONSE");
  new MockElement(["message-content"], "Great, I'm on it. You can leave this chat in the meantime.", {}, turn2, "MESSAGE-CONTENT");
  const chip = new MockElement(["immersive-entry-chip"], "", {}, turn2, "IMMERSIVE-ENTRY-CHIP");
  const procCard = new MockElement(
    ["gem-processing-card", "gem-processing-card.processing", "gem-processing-card.gem-shimmer-active"],
    "Researching 15 websites...",
    {},
    chip,
    "GEM-PROCESSING-CARD",
  );
  procCard.setClassName("gem-shimmer-active selected processing ng-star-inserted");

  hDr.advanceTime(3_000);
  const drMid = await hDr.dispatch({ action: "poll_turn_state" });
  expect(drMid.probe.researchPlanVisible).toBe(false);
  expect(drMid.probe.busyVisible).toBe(true);
  expect(drMid.session.status).toBe("generating");

  // (c) JobManager Task mode: 146-char opening transition preamble -> hNvQHb inProgress=true -> waits for full report
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-kickoff-guard-"));
  try {
    const kickoffText =
      "正在全面检索三大阵营具身智能企业（阵营 A 头部机器人本体厂、阵营 B 互联网大厂具身实验室、阵营 C 新锐大模型创业公司）的最新融资、岗位与技术路线……请稍候，调研完成后将为您呈现完整的全景对比与 Top 3 深度定标方案。";
    const finalReport =
      "## 具身智能目标企业与岗位深度调研报告\n\n" +
      "完整全景对比分析与 Top 3 深度定标方案，包含融资轮次、核心技术栈与招聘岗位详情。".repeat(25);
    let hnvChecks = 0;
    const deleted: string[][] = [];
    const baseNow = Date.now();
    let virtualNow = baseNow;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => {
      virtualNow += 2_000;
      return virtualNow;
    });

    const driver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
      isConnected: () => true,
      ensureReady: async () => {},
      inspectSession: async () => ({
        status: "ready" as const,
        url: "https://gemini.google.com/app/task_kickoff_1",
        conversationId: "task_kickoff_1",
        title: "Embodied AI",
        currentModel: "4 Carbon",
        chatMode: "task" as const,
        temporaryActive: false,
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: false }),
      setChatMode: async () => ({ mode: "task" as const, verified: true }),
      selectModel: async () => ({}),
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      pollTurnState: async () => ({
        session: {
          status: "ready" as const,
          url: "https://gemini.google.com/app/task_kickoff_1",
          conversationId: "task_kickoff_1",
          title: "Embodied AI",
          currentModel: "4 Carbon",
          chatMode: "task" as const,
          temporaryActive: false,
          connectionMode: "extension" as const,
        },
        probe: {
          userCount: 1,
          responseCount: 1,
          stopVisible: false,
          busyVisible: false,
          actionBarVisible: true,
          researchPlanVisible: false,
          taskStepCount: 1,
          lastHtmlLength: hnvChecks >= 3 ? finalReport.length : kickoffText.length,
          lastHtmlHash: hnvChecks >= 3 ? "final99" : "kickoff1",
          lastHtmlNonEmpty: true,
          bannerText: null,
          quotaLimited: false,
          quietElapsedMs: 15_000,
        } as StreamProbe,
      }),
      extractRawTurn: async () => {
        const text = hnvChecks >= 3 ? finalReport : kickoffText;
        return { cleanedHtml: `<p>${text}</p>`, plainText: text, codeBlocks: [] };
      },
      fastGetConversation: async () => {
        hnvChecks += 1;
        if (hnvChecks <= 2) {
          return {
            conversationId: "task_kickoff_1",
            url: "https://gemini.google.com/app/task_kickoff_1",
            title: "Embodied AI",
            inProgress: true,
            turns: [{ index: 0, userText: "调研", assistantMarkdown: kickoffText, assistantPlainText: kickoffText }],
          };
        }
        return {
          conversationId: "task_kickoff_1",
          url: "https://gemini.google.com/app/task_kickoff_1",
          title: "Embodied AI",
          inProgress: false,
          turns: [{ index: 0, userText: "调研", assistantMarkdown: finalReport, assistantPlainText: finalReport }],
        };
      },
      deleteConversations: vi.fn(async (ids: string[]) => {
        deleted.push([...ids]);
        return { deleted: ids, failed: [] };
      }),
    } as unknown as GeminiDriver;

    const jm = new JobManager(driver, new SessionStore(path.join(dir, "sessions.json")));
    try {
      const done = await jm.submitAsk({
        prompt: "具身智能深度调研",
        mode: "task",
        model: "Carbon",
        timeoutMs: 600_000,
        syncWaitCapMs: 600_000,
        wait: true,
      });
      expect(done.ok).toBe(true);
      expect(done.job?.status).toBe("completed");
      expect(hnvChecks).toBeGreaterThanOrEqual(3);
      expect(done.job?.response?.markdown).toContain("具身智能目标企业与岗位深度调研报告");
      expect(done.job?.response?.markdown.length).toBeGreaterThan(500);
    } finally {
      nowSpy.mockRestore();
      jm.dispose();
    }

    // (d) If Task ONLY ever outputs the kickoff preamble past the grace window -> MUST preserve remote chat (never auto-delete)
    const deletedPreserved: string[][] = [];
    let vNow2 = Date.now();
    const nowSpy2 = vi.spyOn(Date, "now").mockImplementation(() => {
      vNow2 += 5_000;
      return vNow2;
    });
    const stuckDriver = {
      ...driver,
      pollTurnState: async () => ({
        session: {
          status: "ready" as const,
          url: "https://gemini.google.com/app/task_kickoff_stuck",
          conversationId: "task_kickoff_stuck",
          title: "Embodied AI",
          currentModel: "4 Carbon",
          chatMode: "task" as const,
          temporaryActive: false,
          connectionMode: "extension" as const,
        },
        probe: {
          userCount: 1,
          responseCount: 1,
          stopVisible: false,
          busyVisible: false,
          actionBarVisible: true,
          researchPlanVisible: false,
          taskStepCount: 1,
          lastHtmlLength: kickoffText.length,
          lastHtmlHash: "kickoff_only",
          lastHtmlNonEmpty: true,
          bannerText: null,
          quotaLimited: false,
          quietElapsedMs: 15_000,
        } as StreamProbe,
      }),
      extractRawTurn: async () => ({ cleanedHtml: `<p>${kickoffText}</p>`, plainText: kickoffText, codeBlocks: [] }),
      fastGetConversation: async () => ({
        conversationId: "task_kickoff_stuck",
        url: "https://gemini.google.com/app/task_kickoff_stuck",
        title: "Embodied AI",
        inProgress: false,
        turns: [{ index: 0, userText: "调研", assistantMarkdown: kickoffText, assistantPlainText: kickoffText }],
      }),
      deleteConversations: vi.fn(async (ids: string[]) => {
        deletedPreserved.push([...ids]);
        return { deleted: ids, failed: [] };
      }),
    } as unknown as GeminiDriver;
    const jmStuck = new JobManager(stuckDriver, new SessionStore(path.join(dir, "sessions-stuck.json")));
    try {
      const resStuck = await jmStuck.submitAsk({
        prompt: "具身智能深度调研",
        mode: "task",
        model: "Carbon",
        timeoutMs: 600_000,
        syncWaitCapMs: 600_000,
        wait: true,
      });
      expect(resStuck.ok).toBe(true);
      expect(resStuck.job?.suspiciousShortReply).toBe(true);
      expect(resStuck.job?.cleanup).toEqual({ policy: "keep", remoteDeleted: false });
      expect(resStuck.job?.session.conversationId).toBe("task_kickoff_stuck");
      expect(resStuck.job?.response?.uiBanner).toContain("gemini-bridge read task_kickoff_stuck");
      expect(deletedPreserved).toEqual([]);
    } finally {
      nowSpy2.mockRestore();
      jmStuck.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 19. [Rework BLOCKING 1] reclaimLeaseIfSettledOrStale past cloudDeadline
//     MUST transition to timed_out and strictly preserve remote conversation
// ---------------------------------------------------------------------------
it("reclaimLeaseIfSettledOrStale past cloudDeadline marks timed_out, keeps remote conversation, and never calls deleteConversations or stopGeneration", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-reclaim-lease-"));
  try {
    const deletedBatches: string[][] = [];
    const stopCalls = vi.fn(async () => ({ stopped: true }));
    const closeCalls = vi.fn(async () => {});
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const queue = new CleanupQueue(path.join(dir, "cleanup.json"));

    const driver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      ensureReady: async () => {},
      inspectSession: async () => ({
        status: "generating" as const,
        url: "https://gemini.google.com/app/lease_expired_cid",
        conversationId: "lease_expired_cid",
        title: "Unpolled Canvas Task",
        currentModel: "4 Neon",
        temporaryActive: false,
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: false }),
      setFeature: async () => ({}),
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      stopGeneration: stopCalls,
      closeManagedTab: closeCalls,
      deleteConversations: vi.fn(async (ids: string[]) => {
        deletedBatches.push([...ids]);
        return { deleted: ids, failed: [] };
      }),
    } as unknown as GeminiDriver;

    const jm = new JobManager(driver, store, queue);
    try {
      // Submit a disposable --no-wait DOM job (canvas -> no autoDriverTimer)
      const submitted = await jm.submitAsk({
        prompt: "Long canvas draft",
        feature: "canvas",
        wait: false,
      });
      expect(submitted.ok).toBe(true);
      const jobId = submitted.job!.jobId;

      // Simulate time advancing past both STALE_JOB_LEASE_TTL_MS and cloudDeadline without client polling
      const internalJob = (
        jm as unknown as {
          jobs: Map<
            string,
            {
              status: string;
              disposable: boolean;
              lastClientActivityAt: number;
              cloudDeadline?: number;
              remoteConversationId?: string | null;
              cleanup: { policy: string; remoteDeleted: boolean };
              session: { conversationId: string | null };
              error?: string;
            }
          >;
          activeDomJobIds: Set<string>;
          reclaimLeaseIfSettledOrStale: () => Promise<void>;
        }
      ).jobs.get(jobId)!;

      expect(internalJob.disposable).toBe(true);
      internalJob.remoteConversationId = null;
      internalJob.session.conversationId = null;
      internalJob.lastClientActivityAt = Date.now() - 20 * 60_000;
      internalJob.cloudDeadline = Date.now() - 1_000;

      await (jm as unknown as { reclaimLeaseIfSettledOrStale: () => Promise<void> }).reclaimLeaseIfSettledOrStale();

      expect(internalJob.status).toBe("timed_out");
      expect(internalJob.disposable).toBe(false);
      expect(internalJob.cleanup).toEqual({ policy: "keep", remoteDeleted: false });
      expect(internalJob.session.conversationId).toBe("lease_expired_cid");
      expect(internalJob.error).toContain("gemini-bridge read lease_expired_cid");
      expect(deletedBatches).toEqual([]);
      expect(stopCalls).not.toHaveBeenCalled();
      expect((jm as unknown as { activeDomJobIds: Set<string> }).activeDomJobIds.has(jobId)).toBe(false);
      expect(await queue.list()).toEqual([]);
    } finally {
      jm.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 20. [Rework BLOCKING 2] remy-plan-pill & classless gem-processing-card
//     anti-deadlock regression tests (content.js VM + JobManager)
// ---------------------------------------------------------------------------
it("prevents busyVisible deadlocks on remy-plan-pill terminal/error/static labels and completed gem-processing-card titles containing Analyzing", async () => {
  const h = await createContentHarness({ url: "https://gemini.google.com/app/task_pill_206" });
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", { contenteditable: "true" }, h.body, "DIV");
  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  new MockElement(["message-content"], "Final report body.", {}, resp, "MESSAGE-CONTENT");
  const topBar = new MockElement(["top-bar-actions"], "", {}, h.body, "TOP-BAR-ACTIONS");
  const pill = new MockElement(["button", "button.remy-plan-pill", ".remy-plan-pill"], "", {}, topBar, "BUTTON");

  const nonBusyLabels = [
    "Task failed",
    "Stopped by user",
    "Step 3 complete",
    "Step 5/5 completed",
    "View plan",
    "Waiting for approval",
    "任务失败",
    "步骤 3 完成",
    "5/5",
  ];
  for (const label of nonBusyLabels) {
    pill.textContent = label;
    h.advanceTime(2_000);
    const state = await h.dispatch({ action: "poll_turn_state" });
    expect(state.probe.busyVisible, `expected non-busy for pill="${label}"`).toBe(false);
    expect(state.session.status, `expected ready for pill="${label}"`).toBe("ready");
  }

  const busyLabels = [
    "Getting started",
    "Step 2/5 working",
    "Step 2 of 5",
    "2/5",
    "正在执行",
  ];
  for (const label of busyLabels) {
    pill.textContent = label;
    h.advanceTime(2_000);
    const state = await h.dispatch({ action: "poll_turn_state" });
    expect(state.probe.busyVisible, `expected busy for pill="${label}"`).toBe(true);
    expect(state.session.status, `expected generating for pill="${label}"`).toBe("generating");
  }

  // Clear pill to terminal and test classless gem-processing-card title vs active progress phrasing
  pill.textContent = "Complete";
  const card = new MockElement(["gem-processing-card"], "Analyzing 2026 Rust Async Runtimes", {}, resp, "GEM-PROCESSING-CARD");
  card.setClassName("completed ng-star-inserted");
  h.advanceTime(2_000);
  const completedTitleState = await h.dispatch({ action: "poll_turn_state" });
  expect(completedTitleState.probe.busyVisible).toBe(false);
  expect(completedTitleState.session.status).toBe("ready");

  card.textContent = "Analyzing Embodied AI Companies";
  h.advanceTime(2_000);
  const completedTitleState2 = await h.dispatch({ action: "poll_turn_state" });
  expect(completedTitleState2.probe.busyVisible).toBe(false);

  // Explicit active progress phrases without .processing class still keep busyVisible=true
  for (const activeTxt of ["Starting research...", "Researching 15 websites...", "Analyzing 15 sources..."]) {
    card.textContent = activeTxt;
    h.advanceTime(2_000);
    const activeState = await h.dispatch({ action: "poll_turn_state" });
    expect(activeState.probe.busyVisible, `expected busy for card="${activeTxt}"`).toBe(true);
  }

  // JobManager isomorphic isTaskGoalStatusActive must NOT stall on "Step 3 complete" / "Task failed" / "View plan"
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-goal-nonbusy-"));
  try {
    let vNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => {
      vNow += 5_000;
      return vNow;
    });
    const driver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
      isConnected: () => true,
      ensureReady: async () => {},
      inspectSession: async () => ({
        status: "ready" as const,
        url: "https://gemini.google.com/app/task_nonbusy_jm",
        conversationId: "task_nonbusy_jm",
        title: "Non-busy Goal",
        currentModel: "4 Neon",
        chatMode: "task" as const,
        temporaryActive: false,
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: false }),
      setChatMode: async () => ({ mode: "task" as const, verified: true }),
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      pollTurnState: async () => ({
        session: {
          status: "ready" as const,
          url: "https://gemini.google.com/app/task_nonbusy_jm",
          conversationId: "task_nonbusy_jm",
          title: "Non-busy Goal",
          currentModel: "4 Neon",
          chatMode: "task" as const,
          temporaryActive: false,
          connectionMode: "extension" as const,
        },
        probe: {
          userCount: 1,
          responseCount: 1,
          stopVisible: false,
          busyVisible: false,
          actionBarVisible: true,
          researchPlanVisible: false,
          taskGoalStatus: "Step 3 complete",
          lastHtmlLength: 240,
          lastHtmlHash: "done_step3",
          lastHtmlNonEmpty: true,
          bannerText: null,
          quotaLimited: false,
          quietElapsedMs: 15_000,
        } as StreamProbe,
      }),
      extractRawTurn: async () => ({
        cleanedHtml: "<p>Completed step 3 summary report.</p>",
        plainText: "Completed step 3 summary report.",
        codeBlocks: [],
      }),
      deleteConversations: vi.fn(async (ids: string[]) => ({ deleted: ids, failed: [] })),
    } as unknown as GeminiDriver;

    const jm = new JobManager(driver, new SessionStore(path.join(dir, "s.json")));
    try {
      const done = await jm.submitAsk({ prompt: "Step 3 task", mode: "task", wait: true });
      expect(done.ok).toBe(true);
      expect(done.job?.status).toBe("completed");
      expect(done.job?.response?.markdown).toContain("Completed step 3 summary report.");
    } finally {
      nowSpy.mockRestore();
      jm.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 21. [Rework MEDIUM 3] Extension RPC timeout preserves p.cid without replay,
//     and background.js skips deleteOne on thrown FAST_TIMEOUT & WS partial drop
// ---------------------------------------------------------------------------
it("preserves remote cid without DOM replay on Extension RPC fast_generate timeout and guards background.js deleteOne", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-rpc-timeout-"));
  try {
    for (const rpcErrMsg of [
      'Extension RPC "fast_generate" timed out after 180000ms.',
      'Extension RPC "fast_generate" timed out after 135000ms idle.',
    ]) {
      const deletedBatches: string[][] = [];
      const submitPromptSpy = vi.fn(async () => ({
        prevUserCount: 0,
        prevResponseCount: 0,
        prevLastResponseHtmlLength: 0,
      }));
      const queue = new CleanupQueue(path.join(dir, `q-${Math.random().toString(36).slice(2)}.json`));
      const driver = {
        connectionMode: "extension" as const,
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
        isConnected: () => true,
        fastGenerate: vi.fn(async (p: { onProgress?: (e: { stage: string; cid?: string }) => void }) => {
          p.onProgress?.({ stage: "streaming", cid: "rpc_to_cid" });
          throw new Error(rpcErrMsg);
        }),
        submitPrompt: submitPromptSpy,
        deleteConversations: vi.fn(async (ids: string[]) => {
          deletedBatches.push([...ids]);
          return { deleted: ids, failed: [] };
        }),
      } as unknown as GeminiDriver;

      const jm = new JobManager(driver, new SessionStore(path.join(dir, `s-${Math.random().toString(36).slice(2)}.json`)), queue);
      try {
        const res = await jm.submitAsk({ prompt: "RPC timeout test", wait: true });
        expect(res.ok).toBe(false);
        expect(res.job?.status).toBe("timed_out");
        expect(res.job?.session.conversationId).toBe("rpc_to_cid");
        expect(res.job?.cleanup).toEqual({ policy: "keep", remoteDeleted: false });
        expect(res.job?.error).toContain("gemini-bridge read rpc_to_cid");
        expect(deletedBatches).toEqual([]);
        expect(submitPromptSpy).not.toHaveBeenCalled();
        expect(await queue.list()).toEqual([]);
      } finally {
        jm.dispose();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // background.js VM: thrown FAST_TIMEOUT (empty text before abort) with temporary=true, deferTemporaryDelete=false
  // MUST NOT invoke GzXR5e deleteOne and MUST surface MCP_ORPHAN_CID
  const bgSource = await readFile("extension/background.js", "utf8");
  const deleteUrls: string[] = [];
  const bgHarness = createBackgroundHarness(bgSource, {
    fetchImpl: async (url: string, init?: { body?: string }) => {
      if (url.includes("/app") && !url.includes("StreamGenerate") && !url.includes("batchexecute")) {
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `{"SNlM0e":"xsrf_tok_to","cfb2h":"boq_gemini-web-uiserver_20261215.09_p0"}`,
        };
      }
      if (url.includes("rpcids=GzXR5e")) {
        deleteUrls.push(`${url}:${init?.body || ""}`);
        return {
          ok: true,
          status: 200,
          type: "basic",
          text: async () => `)]}'\n40\n${JSON.stringify([["wrb.fr", "GzXR5e", null, null, null, [], "generic"]])}\n`,
        };
      }
      if (url.includes("StreamGenerate")) {
        let sent = false;
        const frame = `)]}'\n99\n${JSON.stringify([["wrb.fr", null, JSON.stringify([null, ["c_thrown_to_1", "r_1"], null, null, [["rc_1", [""]]]])]])}\n`;
        return {
          ok: true,
          status: 200,
          type: "basic",
          body: {
            getReader: () => ({
              read: async () => {
                if (!sent) {
                  sent = true;
                  return { done: false, value: new TextEncoder().encode(frame) };
                }
                const err = new Error("The operation was aborted.");
                err.name = "AbortError";
                throw err;
              },
              cancel: async () => {},
            }),
          },
        };
      }
      return { ok: false, status: 404, type: "basic", text: async () => "" };
    },
  });

  await expect(
    vm.runInContext(
      `handleRpcMethod("fast_generate", { prompt: "thrown timeout", temporary: true, deferTemporaryDelete: false, timeoutMs: 10000 });`,
      bgHarness.context,
    ),
  ).rejects.toThrow(/FAST_TIMEOUT:.*\[MCP_ORPHAN_CID:thrown_to_1\]/);
  expect(deleteUrls).toEqual([]);

  // WS disconnect fallback MUST skip fastDeleteConversations when result.partial === true
  expect(bgSource).toMatch(/!result\.partial\s*&&\s*\n\s*result\.remoteConversationId/);
});

// ---------------------------------------------------------------------------
// 22. [Rework Hardening] <gem-button data-test-id="confirm-button"> inner
//     <button> unwrapping & t0.gstatic.com/faviconV2 filtering across extractors
// ---------------------------------------------------------------------------
it("unwraps inner <button> inside <gem-button data-test-id='confirm-button'> and filters t0.gstatic.com/faviconV2 across all source extractors", async () => {
  // (a) <gem-button data-test-id="confirm-button"> inner <button> unwrap in content.js
  const h = await createContentHarness({ url: "https://gemini.google.com/app/dr_unwrap_206" });
  const turn1 = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  const widget = new MockElement(["deep-research-confirmation-widget"], "", {}, turn1, "DEEP-RESEARCH-CONFIRMATION-WIDGET");
  const gemBtn = new MockElement(
    ['deep-research-confirmation-widget [data-test-id="confirm-button"]', '[data-test-id="confirm-button"]'],
    "",
    { "data-test-id": "confirm-button" },
    widget,
    "GEM-BUTTON",
  );
  const innerBtn = new MockElement(
    ["button"],
    "Start research",
    { "aria-label": "Start research" },
    gemBtn,
    "BUTTON",
  );
  innerBtn.clickHandler = () => {
    widget.remove();
  };

  const beforeConfirm = await h.dispatch({ action: "poll_turn_state" });
  expect(beforeConfirm.probe.researchPlanVisible).toBe(true);

  const confirmRes = await h.dispatch({ action: "confirm_research_plan" });
  expect(confirmRes.confirmed).toBe(true);
  expect(innerBtn.click).toHaveBeenCalledTimes(1);
  expect(gemBtn.click).not.toHaveBeenCalled();

  // Disabled inner <button> inside <gem-button> must NOT be treated as clickable
  const widget2 = new MockElement(["deep-research-confirmation-widget"], "", {}, turn1, "DEEP-RESEARCH-CONFIRMATION-WIDGET");
  const gemBtn2 = new MockElement(
    ['deep-research-confirmation-widget [data-test-id="confirm-button"]', '[data-test-id="confirm-button"]'],
    "",
    { "data-test-id": "confirm-button" },
    widget2,
    "GEM-BUTTON",
  );
  const disabledInner = new MockElement(["button"], "Start research", { "aria-label": "Start research" }, gemBtn2, "BUTTON");
  disabledInner.disabled = true;
  const disabledState = await h.dispatch({ action: "poll_turn_state" });
  expect(disabledState.probe.researchPlanVisible).toBe(false);

  // (b) t0.gstatic.com/faviconV2 filtering in extension/background.js extractors
  const bgSource = await readFile("extension/background.js", "utf8");
  const bg = createBackgroundHarness(bgSource, {
    fetchImpl: async () => ({ ok: false, status: 404, type: "basic", text: async () => "" }),
  });

  const bgFilterResult = vm.runInContext(
    `(() => {
      const favicon = "https://t0.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&url=https://example.com";
      const valid = "https://example.com/embodied-ai-report";

      const deepOut = [];
      extractUrlsFromDeepNested([[favicon, "Favicon"], [valid, "Embodied AI Report"]], deepOut, new Set());

      const cand = [];
      cand[12] = [
        {
          "44": [
            [
              ["[cite: 1, 2]"],
              [
                [null, null, null, [[null, favicon, "Favicon"]]],
                [null, null, null, [[null, valid, "Embodied AI Report"]]],
              ],
            ],
          ],
        },
      ];
      const richOut = extractRichSourcesFromCandidate(cand);

      const mdOut = extractMarkdownLinksAsSources(
        "[Fav](" + favicon + ") and [Report](" + valid + ")",
        [],
      );
      return { deepOut, richOut, mdOut };
    })()`,
    bg.context,
  ) as {
    deepOut: Array<{ url: string }>;
    richOut: Array<{ url: string }>;
    mdOut: Array<{ url: string }>;
  };

  expect(bgFilterResult.deepOut.map((s) => s.url)).toEqual(["https://example.com/embodied-ai-report"]);
  expect(bgFilterResult.richOut.map((s) => s.url)).toEqual(["https://example.com/embodied-ai-report"]);
  expect(bgFilterResult.mdOut.map((s) => s.url)).toEqual(["https://example.com/embodied-ai-report"]);

  // (c) t0.gstatic.com/faviconV2 filtering in extension/content.js extractSources (via extract_raw_turn)
  const hSrc = await createContentHarness({ url: "https://gemini.google.com/app/src_filter_206" });
  const resp = new MockElement(["model-response"], "", {}, hSrc.body, "MODEL-RESPONSE");
  new MockElement(["message-content"], "Report text with citations.", {}, resp, "MESSAGE-CONTENT");
  const carousel = new MockElement(["sources-carousel"], "", {}, resp, "SOURCES-CAROUSEL");
  new MockElement(
    ["a", "a[href]"],
    "Favicon",
    { href: "https://t0.gstatic.com/faviconV2?client=SOCIAL&url=https://docs.rs/tokio" },
    carousel,
    "A",
  );
  new MockElement(
    ["a", "a[href]"],
    "Tokio Docs",
    { href: "https://docs.rs/tokio" },
    carousel,
    "A",
  );

  const extracted = await hSrc.dispatch({
    action: "extract_raw_turn",
    index: 0,
    includeThoughts: false,
    extractImages: false,
  });
  expect((extracted.sources || []).map((s: { url: string }) => s.url)).toEqual(["https://docs.rs/tokio"]);
});

// ---------------------------------------------------------------------------
// 23. Stage B1: Fractional multi-step Task progress ("1/5 steps", "1/6 steps",
//     "Step 2 of 6" vs "6/6 steps", "Completed") + inspectSession().taskGoalStatus
// ---------------------------------------------------------------------------
it("keeps fractional multi-step Task capsules active until completion and exposes taskGoalStatus in inspectSession()", async () => {
  // (a) content.js VM: remy-goal-status-footer, button.remy-plan-pill, and inspect_session
  const h = await createContentHarness({ url: "https://gemini.google.com/app/task_steps_219" });
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", { contenteditable: "true" }, h.body, "DIV");
  const resp = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
  new MockElement(["message-content"], "Launching parallel subagents...", {}, resp, "MESSAGE-CONTENT");
  new MockElement(["spark-thinking-steps"], "Subagent 1", {}, resp, "SPARK-THINKING-STEPS");
  new MockElement(["spark-thinking-steps"], "Subagent 2", {}, resp, "SPARK-THINKING-STEPS");
  const footer = new MockElement(["remy-goal-status-footer"], "", {}, resp, "REMY-GOAL-STATUS-FOOTER");

  for (const activeLabel of ["1/5 steps", "1/6 steps", "Step 2 of 6", "1 of 6 steps", "第 2/6 步"]) {
    footer.textContent = activeLabel;
    h.advanceTime(2_000);
    const poll = await h.dispatch({ action: "poll_turn_state" });
    expect(poll.probe.busyVisible, `expected busy for footer="${activeLabel}"`).toBe(true);
    expect(poll.probe.taskGoalStatus).toBe(activeLabel);
    expect(poll.session.status).toBe("generating");
    expect(poll.session.taskGoalStatus).toBe(activeLabel);
    expect(poll.session.taskStepCount).toBe(2);

    const inspected = await h.dispatch({ action: "inspect_session" });
    expect(inspected.status).toBe("generating");
    expect(inspected.taskGoalStatus).toBe(activeLabel);
    expect(inspected.taskStepCount).toBe(2);
  }

  for (const doneLabel of ["6/6 steps", "Step 6 of 6", "Completed", "5/5"]) {
    footer.textContent = doneLabel;
    h.advanceTime(2_000);
    const poll = await h.dispatch({ action: "poll_turn_state" });
    expect(poll.probe.busyVisible, `expected non-busy for footer="${doneLabel}"`).toBe(false);
    expect(poll.session.status).toBe("ready");
    expect(poll.session.taskGoalStatus).toBe(doneLabel);

    const inspected = await h.dispatch({ action: "inspect_session" });
    expect(inspected.status).toBe("ready");
    expect(inspected.taskGoalStatus).toBe(doneLabel);
  }

  // Coexistence: authoritative terminal footerStatus MUST override stale fractional planPillStatus ("1/6 steps")
  const topBar = new MockElement(["top-bar-actions"], "", {}, h.body, "TOP-BAR-ACTIONS");
  const pill = new MockElement(["button", "button.remy-plan-pill", ".remy-plan-pill"], "1/6 steps", {}, topBar, "BUTTON");

  for (const terminalFooter of ["Failed", "Completed", "Stopped", "Error", "6/6 steps"]) {
    footer.textContent = terminalFooter;
    pill.textContent = "1/6 steps";
    h.advanceTime(2_000);
    const coexistPoll = await h.dispatch({ action: "poll_turn_state" });
    expect(coexistPoll.probe.taskGoalStatus).toBe(terminalFooter);
    expect(coexistPoll.probe.busyVisible, `stale pill must NOT re-arm busy when footer="${terminalFooter}"`).toBe(false);
    expect(coexistPoll.session.status).toBe("ready");
    expect(coexistPoll.session.taskGoalStatus).toBe(terminalFooter);
  }

  // When footer is empty/removed, fall back to top-bar button.remy-plan-pill
  footer.textContent = "   ";
  pill.textContent = "1/6 steps";
  h.advanceTime(2_000);
  const emptyFooterFallback = await h.dispatch({ action: "inspect_session" });
  expect(emptyFooterFallback.status).toBe("generating");
  expect(emptyFooterFallback.taskGoalStatus).toBe("1/6 steps");

  footer.remove();
  h.advanceTime(2_000);
  const pillActive = await h.dispatch({ action: "inspect_session" });
  expect(pillActive.status).toBe("generating");
  expect(pillActive.taskGoalStatus).toBe("1/6 steps");

  pill.textContent = "6/6 steps";
  h.advanceTime(2_000);
  const pillDone = await h.dispatch({ action: "inspect_session" });
  expect(pillDone.status).toBe("ready");
  expect(pillDone.taskGoalStatus).toBe("6/6 steps");

  // (b) JobManager: must NOT finish early or close managed tab across >12s quiet gaps during "1/5 steps" / "1/6 steps" / "Step 2 of 6"
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-frac-steps-"));
  try {
    let vNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => vNow);
    const goalSequence = ["1/5 steps", "1/6 steps", "Step 2 of 6", "1/6 steps", "6/6 steps", "6/6 steps"];
    let pollIdx = 0;
    const closeTabSpy = vi.fn(async () => {});

    const driver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
      isConnected: () => true,
      ensureReady: async () => {},
      closeManagedTab: closeTabSpy,
      inspectSession: async () => ({
        status: "ready" as const,
        url: "https://gemini.google.com/app/task_subagents_219",
        conversationId: "task_subagents_219",
        title: "Parallel Subagents",
        currentModel: "4 Carbon",
        chatMode: "task" as const,
        temporaryActive: false,
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: false }),
      setChatMode: async () => ({ mode: "task" as const, verified: true }),
      submitPrompt: async () => ({ prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 }),
      pollTurnState: async () => {
        vNow += 4_500;
        const goal = goalSequence[Math.min(pollIdx++, goalSequence.length - 1)]!;
        const finished = goal === "6/6 steps" || goal === "Completed";
        return {
          session: {
            status: finished ? ("ready" as const) : ("generating" as const),
            url: "https://gemini.google.com/app/task_subagents_219",
            conversationId: "task_subagents_219",
            title: "Parallel Subagents",
            currentModel: "4 Carbon",
            chatMode: "task" as const,
            taskGoalStatus: goal,
            temporaryActive: false,
            connectionMode: "extension" as const,
          },
          probe: {
            userCount: 1,
            responseCount: 1,
            stopVisible: false,
            busyVisible: false,
            actionBarVisible: finished,
            researchPlanVisible: false,
            taskGoalStatus: goal,
            lastHtmlLength: finished ? 640 : 40,
            lastHtmlHash: finished ? "hash_done_6_6" : "hash_preamble_1_6",
            lastHtmlNonEmpty: true,
            bannerText: null,
            quotaLimited: false,
            quietElapsedMs: 25_000,
          } as StreamProbe,
        };
      },
      extractRawTurn: async () => ({
        cleanedHtml: "<p>All 6 subagent steps synthesized.</p>",
        plainText: "All 6 subagent steps synthesized.",
        codeBlocks: [],
      }),
      deleteConversations: vi.fn(async (ids: string[]) => ({ deleted: ids, failed: [] })),
    } as unknown as GeminiDriver;

    const jm = new JobManager(driver, new SessionStore(path.join(dir, "s.json")));
    try {
      const done = await jm.submitAsk({
        prompt: "Run 6 subagents",
        mode: "task",
        wait: true,
        syncWaitCapMs: 600_000,
      });
      expect(done.ok).toBe(true);
      expect(done.job?.status).toBe("completed");
      expect(pollIdx).toBeGreaterThanOrEqual(6);
      expect(done.job?.response?.markdown).toContain("All 6 subagent steps synthesized.");
      expect(closeTabSpy).not.toHaveBeenCalled();

      // Verify "Completed" terminal label also completes without stalling
      pollIdx = 0;
      goalSequence.splice(0, goalSequence.length, "1/6 steps", "Completed", "Completed", "Completed");
      const doneCompleted = await jm.submitAsk({
        prompt: "Verify Completed label",
        mode: "task",
        wait: true,
        syncWaitCapMs: 600_000,
      });
      expect(doneCompleted.ok).toBe(true);
      expect(doneCompleted.job?.status).toBe("completed");
    } finally {
      nowSpy.mockRestore();
      jm.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 24. Item 264: Chinese DR "拟定的方案" plan-card fallback & "开始研究" confirm
// ---------------------------------------------------------------------------
it("detects Chinese '拟定的方案' Deep Research plans from hNvQHb and confirms with '开始研究' when DOM button is missing", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-dr-zh-plan-"));
  try {
    for (const planText of [
      "这是我针对该主题拟定的方案。如果你需要进行修改，请告诉我。",
      "这是我拟定的方案。如果你需要进行改动，请在我开始研究前告诉我。",
    ]) {
      const submittedPrompts: string[] = [];
      let vNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => {
        vNow += 4_000;
        return vNow;
      });
      const driver = {
        connectionMode: "extension" as const,
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => ({
          status: "ready" as const,
          url: "https://gemini.google.com/app/dr_zh_plan_264",
          conversationId: "dr_zh_plan_264",
          title: "ZH DR",
          currentModel: "4 Carbon",
          temporaryActive: false,
          connectionMode: "extension" as const,
        }),
        startNewChat: async () => ({ temporaryActive: false }),
        setFeature: async () => ({}),
        selectModel: async () => ({}),
        submitPrompt: async (p: string) => {
          submittedPrompts.push(p);
          return { prevUserCount: submittedPrompts.length - 1, prevResponseCount: 0, prevLastResponseHtmlLength: 0 };
        },
        confirmResearchPlan: async () => ({ confirmed: false }),
        pollTurnState: async () => ({
          session: {
            status: "ready" as const,
            url: "https://gemini.google.com/app/dr_zh_plan_264",
            conversationId: "dr_zh_plan_264",
            title: "ZH DR",
            currentModel: "4 Carbon",
            temporaryActive: false,
            connectionMode: "extension" as const,
          },
          probe: {
            userCount: 1,
            responseCount: 1,
            stopVisible: false,
            busyVisible: false,
            actionBarVisible: false,
            researchPlanVisible: false,
            lastHtmlLength: planText.length,
            lastHtmlHash: "zh_plan_hash",
            lastHtmlNonEmpty: true,
            bannerText: null,
            quotaLimited: false,
            quietElapsedMs: 1_000,
          } as StreamProbe,
        }),
        fastGetConversation: async () => ({
          conversationId: "dr_zh_plan_264",
          url: "https://gemini.google.com/app/dr_zh_plan_264",
          title: "ZH DR",
          inProgress: false,
          turns: [
            {
              index: 0,
              userText: "深度调研",
              assistantMarkdown: planText,
              assistantPlainText: planText,
            },
          ],
        }),
        deleteConversations: vi.fn(async (ids: string[]) => ({ deleted: ids, failed: [] })),
      } as unknown as GeminiDriver;

      const jmPause = new JobManager(driver, new SessionStore(path.join(dir, "s-pause.json")));
      try {
        const paused = await jmPause.submitAsk({
          prompt: "深度调研",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: true,
          syncWaitCapMs: 30_000,
        });
        expect(paused.ok).toBe(true);
        expect(paused.job?.status).toBe("awaiting_research_plan");
        expect(paused.job?.response?.markdown).toContain("拟定的方案");
        expect(submittedPrompts).toHaveLength(1);
      } finally {
        jmPause.dispose();
      }

      submittedPrompts.length = 0;
      const jmAuto = new JobManager(driver, new SessionStore(path.join(dir, "s-auto.json")));
      try {
        const autoRes = await jmAuto.submitAsk({
          prompt: "深度调研",
          feature: "deep_research",
          researchPlanAction: "auto_confirm",
          wait: true,
          syncWaitCapMs: 1_000,
        });
        expect(autoRes.ok).toBe(true);
        expect(submittedPrompts).toContain("开始研究");
      } finally {
        nowSpy.mockRestore();
        jmAuto.dispose();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 25. Item 264: Background submit detached-button Enter fallback, non-Mac
//     Ctrl+Enter modifiers, diagnostics, and sessionKey Turn-0 recovery guard
// ---------------------------------------------------------------------------
it("fires Enter fallback when send button detaches with zero StreamGenerate, sends Ctrl+Enter without Meta on Linux, and guards JobManager recovery", async () => {
  // (a) page-awake.js sends ctrlKey=true, metaKey=false on non-Mac multiline Enter
  const keyEvents: Array<{ type: string; ctrlKey?: boolean; metaKey?: boolean }> = [];
  const awakeListeners = new Map<string, () => void>();
  const enterBinding: Record<string, unknown> = {
    ctrlKey: false,
    metaKey: false,
    handler: function fakeEnter() { return "this.enter.emit()"; },
  };
  const mockComposer = {
    innerText: "第一行\n第二行",
    __quill: {
      insertText: () => {},
      getText: () => "第一行\n第二行\n",
      getLength: () => 8,
      setSelection: vi.fn(),
      keyboard: { bindings: { 13: [enterBinding] } },
    },
    closest: () => null,
    parentElement: null,
    dispatchEvent: (ev: { type: string; ctrlKey?: boolean; metaKey?: boolean }) => {
      keyEvents.push(ev);
      return true;
    },
  };
  const awakeCtx = vm.createContext({
    navigator: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 X11 Linux x86_64" },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener: (name: string, fn: () => void) => awakeListeners.set(name, fn),
    document: {
      hidden: true,
      documentElement: { getAttribute: () => null, setAttribute: () => {}, removeAttribute: () => {} },
      querySelector: () => mockComposer,
      addEventListener: () => {},
    },
    performance: { now: () => 100 },
    KeyboardEvent: class {
      readonly ctrlKey: boolean;
      readonly metaKey: boolean;
      constructor(readonly type: string, init?: { ctrlKey?: boolean; metaKey?: boolean }) {
        this.ctrlKey = Boolean(init?.ctrlKey);
        this.metaKey = Boolean(init?.metaKey);
      }
    },
    MessageChannel,
    setTimeout,
    clearTimeout,
  });
  awakeCtx.window = awakeCtx;
  vm.runInContext(await readFile("extension/page-awake.js", "utf8"), awakeCtx);
  awakeListeners.get("__gemini_mcp_press_enter")?.();
  expect(keyEvents).toHaveLength(1);
  expect(keyEvents[0]).toMatchObject({ type: "keydown", ctrlKey: true, metaKey: false });

  // (b) Detached sendBtn after click with zero StreamGenerate MUST still fire __gemini_mcp_press_enter
  const resources: Array<{ name: string }> = [];
  const events: string[] = [];
  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resources,
    onDocumentDispatchEvent: (evt) => {
      if (typeof evt?.type === "string" && evt.type.startsWith("__gemini_mcp_")) {
        events.push(evt.type);
        if (evt.type === "__gemini_mcp_press_enter") {
          composer.textContent = "";
          new MockElement(["user-query"], "Multiline ZH prompt", {}, h.body, "USER-QUERY");
        }
      }
    },
  });
  h.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const area = new MockElement(["input-area-v2"], "", {}, h.body, "INPUT-AREA-V2");
  const modeRow = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, area);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, modeRow, "BUTTON");
  const rich = new MockElement(["rich-textarea"], "", {}, area, "RICH-TEXTAREA");
  const composer = new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, rich, "DIV");
  composer.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "paste") {
      composer.textContent = evt.clipboardData?.getData("text/plain") || "";
      return false;
    }
    return true;
  });
  const oldHost = new MockElement(["gem-icon-button", "gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, area, "GEM-ICON-BUTTON");
  const oldBtn = new MockElement(['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, oldHost, "BUTTON");
  oldBtn.click.mockImplementation(() => {
    // Angular replaces button node without submitting
    oldHost.remove();
    const newHost = new MockElement(["gem-icon-button", "gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, area, "GEM-ICON-BUTTON");
    new MockElement(['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, newHost, "BUTTON");
  });

  const submitRes = await h.dispatch({
    action: "submit_prompt",
    __claimManagedTab: true,
    prompt: "Multiline\nZH prompt",
  });
  expect(submitRes).toMatchObject({ prevUserCount: 0, prevResponseCount: 0 });
  expect(events.filter((e) => e === "__gemini_mcp_press_enter")).toHaveLength(1);

  // (c) When still failing, error message includes zero-secret diagnostics (stream=0/1, btn=..., hook=...)
  const hFail = await createContentHarness({ url: "https://gemini.google.com/app", getResourceEntries: () => resources });
  hFail.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const fArea = new MockElement(["input-area-v2"], "", {}, hFail.body, "INPUT-AREA-V2");
  const fMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, fArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, fMode, "BUTTON");
  const fComposer = new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, fArea, "DIV");
  fComposer.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "paste") {
      fComposer.textContent = evt.clipboardData?.getData("text/plain") || "";
      return false;
    }
    return true;
  });
  const fHost = new MockElement(["gem-icon-button", "gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, fArea, "GEM-ICON-BUTTON");
  new MockElement(['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, fHost, "BUTTON");
  let failMsg = "";
  try {
    await hFail.dispatch({ action: "submit_prompt", __claimManagedTab: true, prompt: "SECRET_SHOULD_NOT_APPEAR" });
  } catch (err) {
    failMsg = err instanceof Error ? err.message : String(err);
  }
  expect(failMsg).toMatch(/stream=0.*enter=1.*hook=1.*btn=conn:submit.*dispatched=1/);
  expect(failMsg).not.toContain("SECRET_SHOULD_NOT_APPEAR");

  // (d) JobManager allows clean-tab recovery on brand-new sessionKey Turn 0 with stream=0,
  //     and strictly blocks replay when stream=1 is reported in the error string.
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-sk-recover-"));
  try {
    const readySession: SessionSnapshot = {
      status: "ready",
      url: "https://gemini.google.com/app",
      conversationId: null,
      title: null,
      currentModel: "4 Carbon",
      connectionMode: "extension",
    };
    const emptyProbe = {
      userCount: 0,
      responseCount: 0,
      stopVisible: false,
      busyVisible: false,
      actionBarVisible: false,
      researchPlanVisible: false,
      lastHtmlLength: 0,
      lastHtmlHash: "",
      lastHtmlNonEmpty: false,
      bannerText: null,
      quotaLimited: false,
    } as StreamProbe;

    let stream1Calls = 0;
    const jmBlock = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => readySession,
        startNewChat: async () => ({ temporaryActive: false }),
        setFeature: async () => ({}),
        probeStream: async () => emptyProbe,
        submitPrompt: async () => {
          stream1Calls += 1;
          throw new Error("Gemini composer did not submit the prompt in the background tab. No automatic replay. render=active [stream=1, enter=0]");
        },
      } as unknown as GeminiDriver,
      new SessionStore(path.join(dir, "s-block.json")),
    );
    try {
      await expect(
        jmBlock.submitAsk({ prompt: "DR3 test", feature: "deep_research", sessionKey: "dr3-fresh-block", wait: true }),
      ).rejects.toThrow(/stream=1/);
      expect(stream1Calls).toBe(1);
    } finally {
      jmBlock.dispose();
    }

    // Legacy content.js error without stream= MUST fail closed (no automatic replay during skew window)
    let legacyCalls = 0;
    const jmLegacy = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => readySession,
        startNewChat: async () => ({ temporaryActive: false }),
        setFeature: async () => ({}),
        probeStream: async () => emptyProbe,
        submitPrompt: async () => {
          legacyCalls += 1;
          throw new Error("Gemini composer did not submit the prompt in the background tab. No automatic replay. render=active");
        },
      } as unknown as GeminiDriver,
      new SessionStore(path.join(dir, "s-legacy.json")),
    );
    try {
      await expect(
        jmLegacy.submitAsk({ prompt: "DR3 legacy test", feature: "deep_research", sessionKey: "dr3-fresh-legacy", wait: true }),
      ).rejects.toThrow(/did not submit/);
      expect(legacyCalls).toBe(1);
    } finally {
      jmLegacy.dispose();
    }

    let recoverCalls = 0;
    let fakeNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => {
      fakeNow += 4_000;
      return fakeNow;
    });
    const jmRecover = new JobManager(
      {
        connectionMode: "extension",
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 50 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => ({
          ...readySession,
          ...(recoverCalls >= 2 ? { conversationId: "dr3_ok", url: "https://gemini.google.com/app/dr3_ok" } : {}),
        }),
        startNewChat: async () => ({ temporaryActive: false }),
        setFeature: async () => ({}),
        probeStream: async () => emptyProbe,
        submitPrompt: async () => {
          recoverCalls += 1;
          if (recoverCalls === 1) {
            throw new Error("Gemini composer did not submit the prompt in the background tab. No automatic replay. render=active [stream=0, enter=1]");
          }
          return { prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 };
        },
        pollTurnState: async () => ({
          session: { ...readySession, conversationId: "dr3_ok", url: "https://gemini.google.com/app/dr3_ok" },
          probe: { ...emptyProbe, userCount: 1, responseCount: 1, actionBarVisible: true, lastHtmlLength: 100, lastHtmlHash: "ok", lastHtmlNonEmpty: true, quietElapsedMs: 15_000 },
        }),
        extractRawTurn: async () => ({ cleanedHtml: "<p>DR3 complete</p>", plainText: "DR3 complete", codeBlocks: [] }),
      } as unknown as GeminiDriver,
      new SessionStore(path.join(dir, "s-recover.json")),
    );
    try {
      const recovered = await jmRecover.submitAsk({
        prompt: "DR3 test",
        feature: "deep_research",
        sessionKey: "dr3-fresh-recover",
        wait: true,
      });
      expect(recovered.ok).toBe(true);
      expect(recoverCalls).toBe(2);
    } finally {
      nowSpy.mockRestore();
      jmRecover.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 26. Item 264: .zip upload preview detection (container/chip/shadowDOM),
//     duplicate Scotty suppression, and extended timeout diagnostics
// ---------------------------------------------------------------------------
it("detects .zip uploads via container/custom-chip/open-Shadow-DOM previews, stops duplicate Scotty uploads, and includes diagnostics on miss", async () => {
  // (a) Non-standard custom chip tag carrying exact .zip filename inside input-area-v2
  const chipResources: { name: string }[] = [];
  const hChip = await createContentHarness({
    url: "https://gemini.google.com/app", getResourceEntries: () => chipResources,
  });
  hChip.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const area = new MockElement(["input-area-v2"], "", {}, hChip.body, "INPUT-AREA-V2");
  const mode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, area);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, mode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, area, "DIV");
  const uploader = new MockElement(["uploader"], "", {}, area, "UPLOADER");
  const input = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".zip,.md" }, uploader, "INPUT");
  input.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "change") {
      new MockElement(["xap-renamed-chip"], "rum_ctx_memory.zip", { "aria-label": "rum_ctx_memory.zip" }, uploader, "XAP-RENAMED-CHIP");
      chipResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_0" });
    }
    return true;
  });
  await expect(
    hChip.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [{ name: "rum_ctx_memory.zip", mimeType: "application/zip", base64: "UEsDBA==" }],
    }),
  ).resolves.toEqual({ uploaded: 1 });

  // (b) Open shadowRoot preview + extended button[aria-label*="移除附件"]
  const shadowResources: { name: string }[] = [];
  const hShadow = await createContentHarness({
    url: "https://gemini.google.com/app", getResourceEntries: () => shadowResources,
  });
  hShadow.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const sArea = new MockElement(["input-area-v2"], "", {}, hShadow.body, "INPUT-AREA-V2");
  const sMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, sArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, sMode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, sArea, "DIV");
  const sHost = new MockElement(["uploader-shell"], "", {}, sArea, "UPLOADER-SHELL") as MockElement & { shadowRoot?: MockElement };
  const sRoot = new MockElement(["shadow-root"], "", {}, undefined, "DIV");
  sHost.shadowRoot = sRoot;
  const sInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".zip" }, sArea, "INPUT");
  sInput.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "change") {
      new MockElement(['button[aria-label*="移除附件"]', "button"], "rum_ctx_memory.zip", { "aria-label": "移除附件 rum_ctx_memory.zip" }, sRoot, "BUTTON");
      shadowResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_0" });
    }
    return true;
  });
  await expect(
    hShadow.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [{ name: "rum_ctx_memory.zip", mimeType: "application/zip", base64: "UEsDBA==" }],
    }),
  ).resolves.toEqual({ uploaded: 1 });

  // (c) Duplicate Scotty upload suppression: once scottyDelta > 0, never replay on fallback inputs/drop targets
  const resources: Array<{ name: string }> = [];
  let uploadDispatches = 0;
  const hNoDup = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resources,
  });
  hNoDup.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const dArea = new MockElement(["input-area-v2"], "", {}, hNoDup.body, "INPUT-AREA-V2");
  const dMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, dArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, dMode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, dArea, "DIV");
  new MockElement(["gem-mystery-chip"], "", {}, dArea, "GEM-MYSTERY-CHIP");
  hNoDup.docEl.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "__gemini_mcp_upload_files") {
      const m = hNoDup.docEl.getAttribute("data-gemini-mcp-upload-mode");
      hNoDup.docEl.removeAttribute("data-gemini-mcp-upload-mode");
      if (m === "input" || m === "drop") {
        uploadDispatches += 1;
        hNoDup.docEl.setAttribute("data-gemini-mcp-upload-ok", m);
        resources.push({ name: "https://push.clients6.google.com/upload/?upload_id=dup_guard_1" });
      }
    }
    return true;
  });
  await expect(
    hNoDup.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [{ name: "rum_ctx_memory.zip", mimeType: "application/zip", base64: "UEsDBA==" }],
    }),
  ).rejects.toThrow(/scotty=1.*nameInArea=0.*shadow=0.*areaTags=.*gem-mystery-chip/);
  expect(uploadDispatches).toBe(1);

  // (d) Negative guards against upload-error false positives:
  //     (d-1) Inline .error-message-banner (no role="alert") mentioning .zip filename inside input-area-v2
  //     (d-2) Unclassed element mentioning Chinese upload-error text + .zip filename
  //     (d-3) Real preview chip accompanied by a new non-image upload-error banner
  for (const errCase of ["inline_banner", "error_text_chip", "preview_plus_banner"] as const) {
    const hErr = await createContentHarness({ url: "https://gemini.google.com/app" });
    const eArea = new MockElement(["input-area-v2"], "", {}, hErr.body, "INPUT-AREA-V2");
    const eMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, eArea);
    new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, eMode, "BUTTON");
    new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, eArea, "DIV");
    const eInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".zip" }, eArea, "INPUT");
    eInput.dispatchEvent.mockImplementation((evt: any) => {
      if (evt?.type === "change") {
        if (errCase === "inline_banner") {
          new MockElement([".error-message-banner"], "Failed to upload rum_ctx_memory.zip", { class: "error-message-banner" }, eArea, "DIV");
        } else if (errCase === "error_text_chip") {
          new MockElement(["xap-inline-notice"], "无法上传 rum_ctx_memory.zip", {}, eArea, "XAP-INLINE-NOTICE");
        } else {
          new MockElement(["uploader-file-preview"], "rum_ctx_memory.zip", { "aria-label": "rum_ctx_memory.zip" }, eArea, "UPLOADER-FILE-PREVIEW");
          new MockElement([".error-message-banner"], "Unsupported file format", { class: "error-message-banner" }, hErr.body, "DIV");
        }
      }
      return true;
    });
    await expect(
      hErr.dispatch({
        action: "upload_files",
        __claimManagedTab: true,
        files: [{ name: "rum_ctx_memory.zip", mimeType: "application/zip", base64: "UEsDBA==" }],
      }),
      `expected error case "${errCase}" to fail closed`,
    ).rejects.toThrow(/Timed out waiting for uploaded file preview/);
  }
});

// ---------------------------------------------------------------------------
// 27. Item 283 Fix A: retain handed-off fast_rpc jobs on disconnect/error
// ---------------------------------------------------------------------------
it("retains fast_rpc job handle with original error and structured warn after soft_handoff on disconnect or non-timeout failure", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-item283-handoff-"));
  const stderrLines: string[] = [];
  const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown, ...args: unknown[]) => {
    stderrLines.push(String(chunk));
    const cb = args.find((a) => typeof a === "function") as (() => void) | undefined;
    cb?.();
    return true;
  }) as typeof process.stderr.write);
  try {
    // (a) soft_handoff -> Chrome extension disconnected before RPC completed.
    let rejectDisc!: (e: Error) => void;
    const discDriver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      fastGenerate: vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            rejectDisc = reject;
          }),
      ),
    } as unknown as GeminiDriver;
    const jmDisc = new JobManager(discDriver, new SessionStore(path.join(dir, "s-disc.json")), new CleanupQueue(path.join(dir, "q-disc.json")));
    try {
      const handed = await jmDisc.submitAsk({
        prompt: "long thinking disconnect",
        timeoutMs: 60_000,
        syncWaitCapMs: 20,
      });
      expect(handed.ok).toBe(true);
      expect(handed.handedOffToAsync).toBe(true);
      const jobId = handed.job!.jobId;

      rejectDisc(new Error("Chrome extension disconnected before RPC completed."));
      await new Promise((r) => setTimeout(r, 20));

      const polled = await jmDisc.pollJob(jobId, { waitMs: 0 });
      expect(polled.status).toBe("timed_out");
      expect(polled.error).toContain("Chrome extension disconnected before RPC completed.");
      expect(stderrLines.some((l) => l.includes(jobId) && l.includes("FAST_DISCONNECTED") && l.includes("elapsedMs"))).toBe(true);
    } finally {
      jmDisc.dispose();
    }

    // (b) soft_handoff -> FAST_PROTOCOL_MISMATCH: ...
    stderrLines.length = 0;
    let rejectProto!: (e: Error) => void;
    const protoDriver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      fastGenerate: vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            rejectProto = reject;
          }),
      ),
    } as unknown as GeminiDriver;
    const jmProto = new JobManager(protoDriver, new SessionStore(path.join(dir, "s-proto.json")), new CleanupQueue(path.join(dir, "q-proto.json")));
    try {
      const handed = await jmProto.submitAsk({
        prompt: "long thinking protocol mismatch",
        timeoutMs: 60_000,
        syncWaitCapMs: 20,
      });
      expect(handed.ok).toBe(true);
      expect(handed.handedOffToAsync).toBe(true);
      const jobId = handed.job!.jobId;

      rejectProto(new Error("FAST_PROTOCOL_MISMATCH: unexpected envelope shape"));
      await new Promise((r) => setTimeout(r, 20));

      const polled = await jmProto.pollJob(jobId, { waitMs: 0 });
      expect(polled.status).toBe("failed");
      expect(polled.error).toContain("FAST_PROTOCOL_MISMATCH: unexpected envelope shape");
      const warnLine = stderrLines.find((l) => l.includes(jobId) && l.includes("FAST_PROTOCOL_MISMATCH"));
      expect(warnLine).toBeTruthy();
      expect(warnLine).toContain('"elapsedMs":');
      expect(warnLine).toContain('"fallbackReason":"FAST_PROTOCOL_MISMATCH"');
      expect(warnLine).toContain('"msg":"FAST_PROTOCOL_MISMATCH: unexpected envelope shape"');
    } finally {
      jmProto.dispose();
    }

    // (c) Sync (not handed off) disconnect & replaced connection classify as timed_out without DOM fallback
    for (const msg of [
      "Chrome extension disconnected before RPC completed.",
      "Replaced stale extension client connection.",
    ]) {
      const submitPrompt = vi.fn(async () => {
        throw new Error("DOM fallback MUST NOT run on extension disconnect");
      });
      const syncDriver = {
        connectionMode: "extension" as const,
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
        isConnected: () => true,
        submitPrompt,
        fastGenerate: vi.fn(async () => {
          throw new Error(msg);
        }),
      } as unknown as GeminiDriver;
      const jmSync = new JobManager(syncDriver, new SessionStore(path.join(dir, `s-sync-${msg.length}.json`)), new CleanupQueue(path.join(dir, `q-sync-${msg.length}.json`)));
      try {
        const res = await jmSync.submitAsk({
          prompt: "sync disconnect",
          timeoutMs: 60_000,
          syncWaitCapMs: 5_000,
        });
        expect(res.ok).toBe(false);
        expect(res.job?.status).toBe("timed_out");
        expect(res.job?.error).toContain(msg);
        expect(submitPrompt).not.toHaveBeenCalled();
      } finally {
        jmSync.dispose();
      }
    }

    // (d) P1-1 regression: soft_handoff fires during await finalizeJobCleanup in FAST_NO_IMAGES_FALLBACK
    stderrLines.length = 0;
    let resolveCleanup!: () => void;
    const cleanupStarted = new Promise<void>((resolve) => {
      resolveCleanup = resolve;
    });
    let finishCleanup!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      finishCleanup = resolve;
    });
    const noImgDriver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      fastGenerate: vi.fn(async () => ({
        text: "No image returned",
        reportedModel: "4 Neon",
        conversationId: null,
        remoteConversationId: "fast_noimg_cid",
        temporaryActive: true,
        images: [],
        url: "https://gemini.google.com/app/fast_noimg_cid",
      })),
      deleteConversations: vi.fn(async (ids: string[]) => {
        resolveCleanup();
        await cleanupGate;
        return { deleted: ids, failed: [] };
      }),
    } as unknown as GeminiDriver;
    const jmNoImg = new JobManager(noImgDriver, new SessionStore(path.join(dir, "s-noimg.json")), new CleanupQueue(path.join(dir, "q-noimg.json")));
    try {
      const askPromise = jmNoImg.submitAsk({
        prompt: "image expected but none",
        downloadImagesDir: path.join(dir, "imgs"),
        timeoutMs: 60_000,
        syncWaitCapMs: 25,
      });
      await cleanupStarted;
      const handed = await askPromise;
      expect(handed.ok).toBe(true);
      expect(handed.handedOffToAsync).toBe(true);
      const jobId = handed.job!.jobId;

      finishCleanup();
      await new Promise((r) => setTimeout(r, 20));

      const polled = await jmNoImg.pollJob(jobId, { waitMs: 0 });
      expect(polled.status).toBe("failed");
      expect(polled.error).toBe("FAST_NO_IMAGES_FALLBACK");
      expect(stderrLines.some((l) => l.includes(jobId) && l.includes("FAST_NO_IMAGES_FALLBACK"))).toBe(true);
    } finally {
      jmNoImg.dispose();
    }

    // (e) P1-2 regression: sync catch deletes jobId in the same tick capTimer resolves soft_handoff
    let rejectRace!: (e: Error) => void;
    let capturedCapCb: (() => void) | null = null;
    const realSetTimeout = globalThis.setTimeout;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 27 && !capturedCapCb) {
        capturedCapCb = () => fn(...rest);
        return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
      }
      return realSetTimeout(fn, ms, ...rest);
    }) as typeof setTimeout);
    const submitPromptRace = vi.fn(async () => {
      throw new Error("DOM_FALLBACK_REACHED");
    });
    const raceDriver = {
      connectionMode: "extension" as const,
      config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
      isConnected: () => true,
      ensureReady: async () => {},
      inspectSession: async () => ({
        status: "ready" as const,
        url: "https://gemini.google.com/app",
        conversationId: null,
        title: null,
        currentModel: "4 Neon",
        connectionMode: "extension" as const,
      }),
      startNewChat: async () => ({ temporaryActive: true }),
      submitPrompt: submitPromptRace,
      fastGenerate: vi.fn(
        () =>
          new Promise<never>((_, reject) => {
            rejectRace = reject;
          }),
      ),
    } as unknown as GeminiDriver;
    const jmRace = new JobManager(raceDriver, new SessionStore(path.join(dir, "s-race.json")), new CleanupQueue(path.join(dir, "q-race.json")));
    try {
      const racePromise = jmRace.submitAsk({
        prompt: "same tick race",
        timeoutMs: 60_000,
        syncWaitCapMs: 27,
      });
      await new Promise((r) => realSetTimeout(r, 0));
      expect(capturedCapCb).toBeTruthy();
      rejectRace(new Error("FAST_PROTOCOL_MISMATCH: same tick delete"));
      capturedCapCb!();
      await expect(racePromise).rejects.toThrow(/DOM_FALLBACK_REACHED/);
      expect(submitPromptRace).toHaveBeenCalledTimes(1);
    } finally {
      timeoutSpy.mockRestore();
      jmRace.dispose();
    }
  } finally {
    writeSpy.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 28. Item 283 Fix B1: multi-attachment preview dedup & middle-ellipsis chips
// ---------------------------------------------------------------------------
it("counts multiple gem-attachment/close items inside one uploader-file-preview, matches middle-ellipsis extensionless chips, and rejects error banners", async () => {
  // (a) Exact task-297 replica: single <uploader-file-preview> wrapping 2 <gem-attachment> + 2 close <stem> buttons
  const multiResources: { name: string }[] = [];
  const hMulti = await createContentHarness({
    url: "https://gemini.google.com/app", getResourceEntries: () => multiResources,
  });
  hMulti.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const mArea = new MockElement(["input-area-v2"], "", {}, hMulti.body, "INPUT-AREA-V2");
  const mMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, mArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, mMode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, mArea, "DIV");
  const mUploader = new MockElement(["uploader"], "", {}, mArea, "UPLOADER");
  const mInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".txt,.md" }, mUploader, "INPUT");
  mInput.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "change") {
      const preview = new MockElement(["uploader-file-preview"], "", {}, mUploader, "UPLOADER-FILE-PREVIEW");
      multiResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_0" });
      multiResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_1" });
      const a1 = new MockElement(["gem-attachment"], "TXTtarget_ch08_r3-md", {}, preview, "GEM-ATTACHMENT");
      new MockElement(['button[aria-label^="close " i]', 'uploader-file-preview button[aria-label^="close " i]', "button"], "", { "aria-label": "close target_ch08_r3-md" }, a1, "BUTTON");
      const a2 = new MockElement(["gem-attachment"], "TXTctx_ch08-md", {}, preview, "GEM-ATTACHMENT");
      new MockElement(['button[aria-label^="close " i]', 'uploader-file-preview button[aria-label^="close " i]', "button"], "", { "aria-label": "close ctx_ch08-md" }, a2, "BUTTON");
    }
    return true;
  });
  await expect(
    hMulti.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [
        { name: "target_ch08_r3-md.txt", mimeType: "text/plain", base64: "dGFyZ2V0" },
        { name: "ctx_ch08-md.txt", mimeType: "text/plain", base64: "Y3R4" },
      ],
    }),
  ).resolves.toEqual({ uploaded: 2 });

  // (b) Exact b6b8da42 replica: long .txt filename stripped of extension & middle-ellipsized (ASCII ... and Unicode …) in light DOM & open ShadowRoot
  for (const mode of ["ascii_light", "unicode_shadow"] as const) {
    const ellipsisResources: { name: string }[] = [];
    const hEll = await createContentHarness({
      url: "https://gemini.google.com/app", getResourceEntries: () => ellipsisResources,
    });
    hEll.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
    const eArea = new MockElement(["input-area-v2"], "", {}, hEll.body, "INPUT-AREA-V2");
    const eMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, eArea);
    new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, eMode, "BUTTON");
    new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, eArea, "DIV");
    let targetParent = new MockElement(["uploader"], "", {}, eArea, "UPLOADER");
    if (mode === "unicode_shadow") {
      const shHost = new MockElement(["uploader-shell"], "", {}, targetParent, "UPLOADER-SHELL") as MockElement & { shadowRoot?: MockElement };
      const shRoot = new MockElement(["shadow-root"], "", {}, undefined, "DIV");
      shHost.shadowRoot = shRoot;
      targetParent = shRoot;
    }
    const eInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".txt" }, eArea, "INPUT");
    eInput.dispatchEvent.mockImplementation((evt: any) => {
      if (evt?.type === "change") {
        const chipText = mode === "ascii_light" ? "owner_peda...0261217-md" : "TXTowner_peda…0261217-md";
        new MockElement(["xap-renamed-chip"], chipText, { "aria-label": chipText }, targetParent, "XAP-RENAMED-CHIP");
        ellipsisResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_0" });
      }
      return true;
    });
    await expect(
      hEll.dispatch({
        action: "upload_files",
        __claimManagedTab: true,
        files: [{ name: "owner_pedagogy_matrix_20261217-md.txt", mimeType: "text/plain", base64: "b3duZXI=" }],
      }),
      `expected ellipsis match mode "${mode}" to pass`,
    ).resolves.toEqual({ uploaded: 1 });
  }

  // (c) Negative cases: error banners / alerts mentioning filename stem (or child span inside unclassed error wrapper) MUST fail closed
  for (const negCase of ["role_alert_stem", "wrapped_error_span", "error_banner_ellipsis"] as const) {
    const hNeg = await createContentHarness({ url: "https://gemini.google.com/app" });
    const nArea = new MockElement(["input-area-v2"], "", {}, hNeg.body, "INPUT-AREA-V2");
    const nMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, nArea);
    new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, nMode, "BUTTON");
    new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, nArea, "DIV");
    const nInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".txt" }, nArea, "INPUT");
    nInput.dispatchEvent.mockImplementation((evt: any) => {
      if (evt?.type === "change") {
        if (negCase === "role_alert_stem") {
          new MockElement(['[role="alert"]'], "owner_peda...0261217-md", { role: "alert" }, nArea, "DIV");
        } else if (negCase === "wrapped_error_span") {
          const wrap = new MockElement(["xap-inline-notice"], "Failed to upload", {}, nArea, "XAP-INLINE-NOTICE");
          new MockElement(["span"], "owner_peda...0261217-md", {}, wrap, "SPAN");
        } else {
          const banner = new MockElement([".error-message-banner"], "Upload failed", { class: "error-message-banner" }, hNeg.body, "DIV");
          new MockElement(["span"], "owner_peda...0261217-md", {}, banner, "SPAN");
        }
      }
      return true;
    });
    await expect(
      hNeg.dispatch({
        action: "upload_files",
        __claimManagedTab: true,
        files: [{ name: "owner_pedagogy_matrix_20261217-md.txt", mimeType: "text/plain", base64: "b3duZXI=" }],
      }),
      `expected negative case "${negCase}" to fail closed`,
    ).rejects.toThrow(/Timed out waiting for uploaded file preview/);
  }

  // (d) initialPreviewCount > 0: 1 pre-existing attachment + 2 new .txt attachments inside one uploader-file-preview
  const hInitResources: { name: string }[] = [];
  const hInit = await createContentHarness({
    url: "https://gemini.google.com/app", getResourceEntries: () => hInitResources,
  });
  const iArea = new MockElement(["input-area-v2"], "", {}, hInit.body, "INPUT-AREA-V2");
  const iMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, iArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, iMode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, iArea, "DIV");
  const iUploader = new MockElement(["uploader"], "", {}, iArea, "UPLOADER");
  const iPreview = new MockElement(["uploader-file-preview"], "", {}, iUploader, "UPLOADER-FILE-PREVIEW");
  const prevAtt = new MockElement(["gem-attachment"], "TXTprev_doc-md", {}, iPreview, "GEM-ATTACHMENT");
  new MockElement(['button[aria-label^="close " i]', 'uploader-file-preview button[aria-label^="close " i]', "button"], "", { "aria-label": "close prev_doc-md" }, prevAtt, "BUTTON");
  const iInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".txt,.md" }, iUploader, "INPUT");
  iInput.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "change") {
      hInitResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_0" });
      hInitResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_1" });
      const a1 = new MockElement(["gem-attachment"], "TXTtarget_ch08_r3-md", {}, iPreview, "GEM-ATTACHMENT");
      new MockElement(['button[aria-label^="close " i]', 'uploader-file-preview button[aria-label^="close " i]', "button"], "", { "aria-label": "close target_ch08_r3-md" }, a1, "BUTTON");
      const a2 = new MockElement(["gem-attachment"], "TXTctx_ch08-md", {}, iPreview, "GEM-ATTACHMENT");
      new MockElement(['button[aria-label^="close " i]', 'uploader-file-preview button[aria-label^="close " i]', "button"], "", { "aria-label": "close ctx_ch08-md" }, a2, "BUTTON");
    }
    return true;
  });
  await expect(
    hInit.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [
        { name: "target_ch08_r3-md.txt", mimeType: "text/plain", base64: "dGFyZ2V0" },
        { name: "ctx_ch08-md.txt", mimeType: "text/plain", base64: "Y3R4" },
      ],
    }),
  ).resolves.toEqual({ uploaded: 2 });

  // (e) Valid chip coexisting with an empty/hidden [role="alert"] inside input-area-v2 still passes
  const hCoexistResources: { name: string }[] = [];
  const hCoexist = await createContentHarness({
    url: "https://gemini.google.com/app", getResourceEntries: () => hCoexistResources,
  });
  const cArea = new MockElement(["input-area-v2"], "", {}, hCoexist.body, "INPUT-AREA-V2");
  const cMode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, cArea);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, cMode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, cArea, "DIV");
  const emptyAlert = new MockElement(['[role="alert"]'], "", { role: "alert" }, cArea, "DIV");
  emptyAlert.visible = false;
  const cUploader = new MockElement(["uploader"], "", {}, cArea, "UPLOADER");
  const cInput = new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".txt" }, cUploader, "INPUT");
  cInput.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "change") {
      hCoexistResources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic_0" });
      new MockElement(["xap-renamed-chip"], "target_ch08_r3-md", { "aria-label": "target_ch08_r3-md" }, cUploader, "XAP-RENAMED-CHIP");
    }
    return true;
  });
  await expect(
    hCoexist.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [{ name: "target_ch08_r3-md.txt", mimeType: "text/plain", base64: "dGFyZ2V0" }],
    }),
  ).resolves.toEqual({ uploaded: 1 });
});

// ---------------------------------------------------------------------------
// 29. Item 283 Fix B2: extended fail-closed timeout diagnostics
// ---------------------------------------------------------------------------
it("reports filtered prioritized areaTags (>12 + shadowDOM), scotty resource stats, input summary, and document stemHits on upload timeout without relaxing fail-closed gate", async () => {
  const resources = [
    {
      name: "https://push.clients6.google.com/upload/?upload_id=SECRET_MUST_NOT_LEAK",
      responseStatus: 200,
      encodedBodySize: 128,
      duration: 342.4,
    },
  ];
  const hDiag = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resources,
  });
  hDiag.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const area = new MockElement(["input-area-v2"], "", {}, hDiag.body, "INPUT-AREA-V2");
  const mode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, area);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, mode, "BUTTON");
  new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, area, "DIV");
  // Noise tags that MUST be filtered out
  new MockElement(["back-to-bottom-fab"], "", {}, area, "BACK-TO-BOTTOM-FAB");
  new MockElement(["condensed-tos-disclaimer"], "", {}, area, "CONDENSED-TOS-DISCLAIMER");
  new MockElement(["gem-icon"], "", {}, area, "GEM-ICON");
  new MockElement(["mat-icon"], "", {}, area, "MAT-ICON");
  new MockElement(["div"], "", {}, area, "DIV");
  // More than 12 custom tags before a priority upload tag + shadowRoot tag
  for (let i = 0; i < 14; i++) {
    new MockElement([`shell-widget-${i}`], "", {}, area, `SHELL-WIDGET-${i}`);
  }
  new MockElement(["toolbox-drawer"], "", {}, area, "TOOLBOX-DRAWER");
  const shHost = new MockElement(["mystery-shadow-host"], "", {}, area, "MYSTERY-SHADOW-HOST") as MockElement & { shadowRoot?: MockElement };
  const shRoot = new MockElement(["shadow-root"], "", {}, undefined, "DIV");
  shHost.shadowRoot = shRoot;
  new MockElement(["shadow-file-chip-v9"], "", {}, shRoot, "SHADOW-FILE-CHIP-V9");
  // Multiple file inputs
  const u1 = new MockElement(["uploader"], "", {}, area, "UPLOADER");
  new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: "image/*" }, u1, "INPUT");
  const u2 = new MockElement(["uploader"], "", {}, area, "UPLOADER");
  new MockElement(['uploader > input[type="file"]', 'input[type="file"]'], "", { accept: ".zip,.pdf" }, u2, "INPUT");
  // Hidden stem hit outside composer scope (diagnostic only, MUST NOT pass confirmation)
  const ghost = new MockElement(["ghost-debug-chip"], "rum_ctx_memory", { class: "hidden-chip" }, hDiag.body, "GHOST-DEBUG-CHIP");
  ghost.visible = false;

  hDiag.docEl.dispatchEvent.mockImplementation((evt: any) => {
    if (evt?.type === "__gemini_mcp_upload_files") {
      const m = hDiag.docEl.getAttribute("data-gemini-mcp-upload-mode");
      hDiag.docEl.removeAttribute("data-gemini-mcp-upload-mode");
      if (m === "input") {
        hDiag.docEl.setAttribute("data-gemini-mcp-upload-ok", "input");
      }
    }
    return true;
  });

  let caught = "";
  try {
    await hDiag.dispatch({
      action: "upload_files",
      __claimManagedTab: true,
      files: [{ name: "rum_ctx_memory.zip", mimeType: "application/zip", base64: "UEsDBA==" }],
    });
  } catch (err) {
    caught = err instanceof Error ? err.message : String(err);
  }
  expect(caught).toContain("Timed out waiting for uploaded file preview(s):");
  expect(caught).not.toContain("SECRET_MUST_NOT_LEAK");
  // Noise tags excluded, priority shadow tag captured first, >12 tags retained (shell-widget-13 present)
  const tagsMatch = caught.match(/areaTags=([^,\]]+(?:,[^,\]]+)*), scottyInfo=/);
  expect(tagsMatch).toBeTruthy();
  const tags = tagsMatch![1].split(",");
  expect(tags).not.toContain("back-to-bottom-fab");
  expect(tags).not.toContain("condensed-tos-disclaimer");
  expect(tags).not.toContain("gem-icon");
  expect(tags).not.toContain("mat-icon");
  expect(tags).not.toContain("div");
  expect(tags).toContain("shadow-file-chip-v9");
  expect(tags).toContain("shell-widget-13");
  expect(tags.length).toBeGreaterThan(12);
  expect(tags.indexOf("shadow-file-chip-v9")).toBeLessThan(tags.indexOf("shell-widget-0"));
  // Scotty resource details
  expect(caught).toContain("scottyInfo=push.clients6.google.com:s=200:b=128:ms=342:id=1");
  // Input selection & summary
  expect(caught).toContain("pickedInput=1");
  expect(caught).toContain("inputInfo=0:accept=image/*:parent=uploader:menu=0;1*:accept=.zip,.pdf:parent=uploader:menu=0");
  // Document-wide stem hit summary (diagnostic only)
  expect(caught).toContain("stemHits=ghost-debug-chip.hidden-chip:vis=0");
});

// ---------------------------------------------------------------------------
// 27. Item 322: DR1/DR2/DR3 plan regexes & kickoff confirm_research_plan fallback
// ---------------------------------------------------------------------------
it("matches DR1/DR2/DR3 and legacy EN/ZH Deep Research plan phrasings, rejects normal replies, and supports safe kickoff confirm_research_plan", async () => {
  const positivesEn = [
    "Here's the plan I've put together. Let me know if you need any changes before I start researching.",
    "HERE'S THE PLAN I'VE PUT TOGETHER. LET ME KNOW IF YOU NEED ANY CHANGES BEFORE I START RESEARCHING.",
    "Here’s the plan I’ve put together.",
    "Here is the plan I have put together. Let me know if you need any changes.",
    "Here's the plan I've put together. Ready to start?",
    "Here is the plan I have put together. Deep research can take up to 30 minutes once started. Let me know if you need any changes.",
    "Let me know if you need any changes before I start researching.",
    "I have put together a plan. Let me know if you need any changes.",
    "Let me know if you need any changes to this plan.",
    "I've put together a research plan. If you need to update it in any way, let me know.",
    "I've put together a research plan. Ready to start?",
    "Here's my plan to tackle that topic. Let me know if you need to make changes.",
    "Here is the research plan.",
    "This is my plan to tackle it.",
    "Let me know if you need to update it.",
    "Let me know if you'd like to make changes.",
  ];
  for (const sample of positivesEn) {
    expect(detectDeepResearchPlanText(sample), sample).toEqual({ matched: true, isZh: false });
  }

  const positivesZh = [
    "这是我针对该主题拟定的方案。如果你需要进行修改，请告诉我。",
    "这是我拟定的方案。如果你需要进行改动，请在我开始研究前告诉我。",
    "这是我的研究计划，请确认后开始。",
    "这是为您准备的研究方案。",
    "已完成初步大纲，这是我拟定的研究计划。",
    "这是我拟定的研究计划，确认后开始。完成后会通知您。",
  ];
  for (const sample of positivesZh) {
    expect(detectDeepResearchPlanText(sample), sample).toEqual({ matched: true, isZh: true });
  }

  const negatives = [
    "",
    "I'm on it. Deep research can take up to an hour, so I'll let you know when your research is done. In the meantime, you can leave this chat.",
    "I've completed your research report. Let me know if you need any changes.",
    "已完成您的研究，如需修改请告诉我。",
    "I put together a quick meal plan for the week: Monday pasta, Tuesday tacos.",
    "I put together a quick meal plan — let me know what you think!",
    "Before I start researching, could you clarify which country and time period you care about?",
    "Before I start researching your question, do you want consumer or enterprise products?",
    "What kind of plan do you want? Let me know if you need any changes to the scope.",
    "I drafted a workout plan for you. Let me know if you need any changes.",
    "Here is a quick travel plan for Tokyo. Need any changes?",
    "Let me know if you need any changes to this migration plan.",
    "I've put together a plan. Could you clarify whether you want Q1 2025 or Q1 2026?",
    "Should I make changes to the scope?",
    "What is a research plan?",
    "Here's the summary. Let me know if you need any changes.",
    "Let me know if you need any changes to this SQL query.",
    "Rust's Tokio uses a work-stealing multi-threaded executor with mio for I/O polling.",
    `This is a completed report discussing how a research plan evolves. ${"x".repeat(310)}`,
  ];
  for (const sample of negatives) {
    expect(detectDeepResearchPlanText(sample).matched, sample).toBe(false);
  }

  const dr1Plan =
    "Here's the plan I've put together. Let me know if you need any changes before I start researching.";
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-dr-item322-"));
  try {
    const makeDriver = (opts: {
      turns: Array<{ index: number; userText: string; assistantMarkdown: string; assistantPlainText: string }>;
      stopVisible?: boolean;
      researchPlanVisible?: boolean;
      submittedPrompts: string[];
      confirmCalls: number[];
    }) =>
      ({
        connectionMode: "extension" as const,
        config: { appUrl: "https://gemini.google.com/app", quiescenceMs: 40 },
        isConnected: () => true,
        ensureReady: async () => {},
        inspectSession: async () => ({
          status: "ready" as const,
          url: "https://gemini.google.com/app/dr_item322",
          conversationId: "dr_item322",
          title: "DR 322",
          currentModel: "4 Carbon",
          temporaryActive: false,
          connectionMode: "extension" as const,
        }),
        startNewChat: async () => ({ temporaryActive: false }),
        setFeature: async () => ({}),
        selectModel: async () => ({}),
        submitPrompt: async (p: string) => {
          opts.submittedPrompts.push(p);
          return {
            prevUserCount: opts.submittedPrompts.length - 1,
            prevResponseCount: 0,
            prevLastResponseHtmlLength: 0,
          };
        },
        extractRawTurn: async () => ({
          cleanedHtml: `<p>${dr1Plan}</p>`,
          plainText: dr1Plan,
          codeBlocks: [],
        }),
        confirmResearchPlan: async () => {
          opts.confirmCalls.push(Date.now());
          return { confirmed: false };
        },
        pollTurnState: async () => ({
          session: {
            status: "ready" as const,
            url: "https://gemini.google.com/app/dr_item322",
            conversationId: "dr_item322",
            title: "DR 322",
            currentModel: "4 Carbon",
            temporaryActive: false,
            connectionMode: "extension" as const,
          },
          probe: {
            userCount: Math.max(1, opts.turns.length),
            responseCount: Math.max(1, opts.turns.length),
            stopVisible: Boolean(opts.stopVisible),
            busyVisible: Boolean(opts.stopVisible),
            actionBarVisible: false,
            researchPlanVisible: Boolean(opts.researchPlanVisible),
            lastHtmlLength: dr1Plan.length,
            lastHtmlHash: "dr322_hash",
            lastHtmlNonEmpty: true,
            bannerText: null,
            quotaLimited: false,
            quietElapsedMs: 1_000,
          } as StreamProbe,
        }),
        fastGetConversation: async () => ({
          conversationId: "dr_item322",
          url: "https://gemini.google.com/app/dr_item322",
          title: "DR 322",
          inProgress: false,
          turns: opts.turns,
        }),
        closeManagedTab: async () => {},
        deleteConversations: vi.fn(async (ids: string[]) => ({ deleted: ids, failed: [] })),
      }) as unknown as GeminiDriver;

    // (a) DR1 pause + confirm_research_plan
    {
      let vNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (vNow += 4_000));
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [{ index: 0, userText: "Compare", assistantMarkdown: dr1Plan, assistantPlainText: dr1Plan }],
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-pause.json")));
      try {
        const paused = await jm.submitAsk({
          prompt: "Compare",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: true,
          syncWaitCapMs: 30_000,
        });
        expect(paused.ok).toBe(true);
        expect(paused.job?.status).toBe("awaiting_research_plan");
        expect(paused.job?.response?.markdown).toContain("put together");
        expect(submittedPrompts).toHaveLength(1);

        const resumed = await jm.pollJob(paused.job!.jobId, {
          action: "confirm_research_plan",
          waitMs: 0,
        });
        expect(submittedPrompts).toEqual(["Compare", "Start research"]);
        expect(resumed.phase).not.toBe("kickoff");
      } finally {
        nowSpy.mockRestore();
        jm.dispose();
      }
    }

    // (b) DR1 auto_confirm
    {
      let vNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (vNow += 4_000));
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [{ index: 0, userText: "Compare", assistantMarkdown: dr1Plan, assistantPlainText: dr1Plan }],
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-auto.json")));
      try {
        const autoRes = await jm.submitAsk({
          prompt: "Compare",
          feature: "deep_research",
          researchPlanAction: "auto_confirm",
          wait: true,
          syncWaitCapMs: 1_000,
        });
        expect(autoRes.ok).toBe(true);
        expect(submittedPrompts).toContain("Start research");
      } finally {
        nowSpy.mockRestore();
        jm.dispose();
      }
    }

    const waitForPromptCount = async (submittedPrompts: string[], target: number) => {
      const limit = Date.now() + 1_000;
      while (submittedPrompts.length < target && Date.now() < limit) {
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(submittedPrompts.length).toBeGreaterThanOrEqual(target);
    };

    // (c) Kickoff fallback: confirm_research_plan while status=running & phase=kickoff
    // Subcase c1: hNvQHb has DR1 Turn 0 and DOM button missing -> submits Start research
    {
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [{ index: 0, userText: "Compare", assistantMarkdown: dr1Plan, assistantPlainText: dr1Plan }],
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-kickoff-hnv.json")));
      try {
        const asyncJob = await jm.submitAsk({
          prompt: "Compare",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: false,
        });
        expect(asyncJob.job?.status).toBe("running");
        expect(asyncJob.job?.phase).toBe("kickoff");
        await waitForPromptCount(submittedPrompts, 1);
        const r1 = await jm.pollJob(asyncJob.job!.jobId, { action: "confirm_research_plan", waitMs: 0 });
        expect(submittedPrompts).toEqual(["Compare", "Start research"]);
        expect(r1.status).toBe("running");
        expect(r1.phase).toBe("generating");
      } finally {
        jm.dispose();
      }
    }

    // Subcase c2: DOM researchPlanVisible=true stays lagging after fallback submit -> must stay running & never re-click confirmResearchPlan
    {
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [],
        researchPlanVisible: true,
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-kickoff-btn.json")));
      try {
        const asyncJob = await jm.submitAsk({
          prompt: "Compare",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: false,
        });
        await waitForPromptCount(submittedPrompts, 1);
        const r1 = await jm.pollJob(asyncJob.job!.jobId, { action: "confirm_research_plan", waitMs: 0 });
        expect(submittedPrompts).toEqual(["Compare", "Start research"]);
        expect(r1.status).toBe("running");
        expect(r1.phase).not.toBe("awaiting_research_plan");
        expect(confirmCalls).toHaveLength(1);

        const r2 = await jm.pollJob(asyncJob.job!.jobId, { action: "confirm_research_plan", waitMs: 0 });
        expect(r2.status).toBe("running");
        expect(r2.phase).not.toBe("awaiting_research_plan");
        expect(submittedPrompts).toEqual(["Compare", "Start research"]);
        expect(confirmCalls).toHaveLength(1);

        const r3 = await jm.pollJob(asyncJob.job!.jobId, { action: "poll", waitMs: 0 });
        expect(r3.status).toBe("running");
        expect(r3.phase).not.toBe("awaiting_research_plan");
      } finally {
        jm.dispose();
      }
    }

    // Subcase c3: Turn 0 still streaming (stopVisible=true) -> must NOT prematurely submit Start research
    {
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [{ index: 0, userText: "Compare", assistantMarkdown: dr1Plan, assistantPlainText: dr1Plan }],
        stopVisible: true,
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-kickoff-busy.json")));
      try {
        const asyncJob = await jm.submitAsk({
          prompt: "Compare",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: false,
        });
        await waitForPromptCount(submittedPrompts, 1);
        const r = await jm.pollJob(asyncJob.job!.jobId, { action: "confirm_research_plan", waitMs: 0 });
        expect(submittedPrompts).toEqual(["Compare"]);
        expect(r.phase).toBe("kickoff");
      } finally {
        jm.dispose();
      }
    }

    // Subcase c4: hNvQHb already has turns >= 2 -> must NOT double-submit Start research
    {
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [
          { index: 0, userText: "Compare", assistantMarkdown: dr1Plan, assistantPlainText: dr1Plan },
          { index: 1, userText: "Start research", assistantMarkdown: "I'm on it.", assistantPlainText: "I'm on it." },
        ],
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-kickoff-t2.json")));
      try {
        const asyncJob = await jm.submitAsk({
          prompt: "Compare",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: false,
        });
        await waitForPromptCount(submittedPrompts, 1);
        const r = await jm.pollJob(asyncJob.job!.jobId, { action: "confirm_research_plan", waitMs: 0 });
        expect(submittedPrompts).toEqual(["Compare"]);
        expect(r.status).toBe("running");
        expect(r.phase).not.toBe("kickoff");
      } finally {
        jm.dispose();
      }
    }

    // Subcase c5 (M-1): kickoff + researchPlanVisible=true + Chinese Turn 0 -> submits 开始研究
    {
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const zhPlan = "这是我拟定的方案。请确认后开始研究。";
      const driver = makeDriver({
        turns: [{ index: 0, userText: "问", assistantMarkdown: zhPlan, assistantPlainText: zhPlan }],
        researchPlanVisible: true,
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-kickoff-zh-btn.json")));
      try {
        const asyncJob = await jm.submitAsk({
          prompt: "问",
          feature: "deep_research",
          researchPlanAction: "pause",
          wait: false,
        });
        await waitForPromptCount(submittedPrompts, 1);
        const r = await jm.pollJob(asyncJob.job!.jobId, { action: "confirm_research_plan", waitMs: 0 });
        expect(submittedPrompts).toEqual(["问", "开始研究"]);
        expect(r.status).toBe("running");
        expect(r.phase).not.toBe("awaiting_research_plan");
      } finally {
        jm.dispose();
      }
    }

    // Subcase d (I-1 e2e): auto_confirm must NOT fire Start research on a clarifying question
    {
      let vNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (vNow += 4_000));
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const clarify = "Before I start researching, could you clarify whether you want Q1 2025 or Q1 2026 data?";
      const driver = makeDriver({
        turns: [{ index: 0, userText: "Q", assistantMarkdown: clarify, assistantPlainText: clarify }],
        submittedPrompts,
        confirmCalls,
      });
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-clarify.json")));
      try {
        await jm.submitAsk({
          prompt: "Q",
          feature: "deep_research",
          researchPlanAction: "auto_confirm",
          wait: true,
          syncWaitCapMs: 1_000,
        });
        expect(submittedPrompts).toEqual(["Q"]);
      } finally {
        nowSpy.mockRestore();
        jm.dispose();
      }
    }

    // Subcase e (M-3): gateSnapshot from submitPrompt inside pollJobTick server-plan transitions to gated
    {
      let vNow = Date.now();
      const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => (vNow += 4_000));
      const submittedPrompts: string[] = [];
      const confirmCalls: number[] = [];
      const driver = makeDriver({
        turns: [{ index: 0, userText: "Q", assistantMarkdown: dr1Plan, assistantPlainText: dr1Plan }],
        submittedPrompts,
        confirmCalls,
      });
      (driver as any).submitPrompt = async (p: string) => {
        submittedPrompts.push(p);
        if (p === "Start research") {
          return {
            prevUserCount: 1,
            prevResponseCount: 1,
            prevLastResponseHtmlLength: 0,
            gateSnapshot: {
              status: "needs_human_verification",
              url: "https://gemini.google.com/app/dr_item322",
              conversationId: "dr_item322",
              title: "DR 322",
              currentModel: "4 Carbon",
              temporaryActive: false,
              connectionMode: "extension",
            },
          };
        }
        return { prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 };
      };
      const jm = new JobManager(driver, new SessionStore(path.join(dir, "s-gate-tick.json")));
      try {
        const res = await jm.submitAsk({
          prompt: "Q",
          feature: "deep_research",
          researchPlanAction: "auto_confirm",
          wait: true,
          syncWaitCapMs: 5_000,
        });
        expect(submittedPrompts).toEqual(["Q", "Start research"]);
        expect(res.job?.status).toBe("gated");
      } finally {
        nowSpy.mockRestore();
        jm.dispose();
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("wakes lazy bard-mode-switcher on zero-state /app, selects Helium on a selected Task without submitting", async () => {
  let overlay: MockElement | null = null;
  let neonOpt: MockElement | null = null;
  let heliumOpt: MockElement | null = null;
  const hideOverlayTree = () => {
    if (overlay) overlay.visible = false;
    if (neonOpt) neonOpt.visible = false;
    if (heliumOpt) heliumOpt.visible = false;
  };

  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    onDocumentDispatchEvent: (evt) => {
      if (evt?.key === "Escape") hideOverlayTree();
    },
  });
  new MockElement(["chat-spark-toggle button", "button"], "Task", {"aria-pressed":"true"}, h.body, "BUTTON");
  new MockElement(["chat-spark-toggle button", "button"], "Chat", {"aria-pressed":"false"}, h.body, "BUTTON");
  const composer = new MockElement(['textarea[aria-label*="prompt" i]'], "", {}, h.body, "TEXTAREA");

  let trigger: MockElement | null = null;
  let selectedHelium = false;

  composer.dispatchEvent = vi.fn(() => {
    if (composer.value === " " && !trigger) {
      trigger = new MockElement(
        ['[data-test-id="bard-mode-menu-button"]', "button"],
        "Neon",
        { "data-test-id": "bard-mode-menu-button", "aria-label": "Open mode picker, currently Neon" },
        h.body,
        "BUTTON",
      );
      trigger.clickHandler = () => {
        if (overlay && overlay.visible) {
          hideOverlayTree();
          return;
        }
        overlay = new MockElement([".mode-menu-panel"], "", {}, h.body, "DIV");
        neonOpt = new MockElement(['[role="menuitemradio"]'], "", { "aria-checked": selectedHelium ? "false" : "true" }, overlay, "BUTTON");
        new MockElement(["[data-test-id='model-name']"], "Deeper analysis", {}, neonOpt, "SPAN");
        new MockElement([".mode-description"], "4 Neon", {}, neonOpt, "SPAN");

        heliumOpt = new MockElement(['[role="menuitemradio"]'], "", { "aria-checked": selectedHelium ? "true" : "false" }, overlay, "BUTTON");
        new MockElement(["[data-test-id='model-name']"], "Helium", {}, heliumOpt, "SPAN");
        new MockElement([".mode-description"], "4 Helium", {}, heliumOpt, "SPAN");
        heliumOpt.clickHandler = () => {
          selectedHelium = true;
          heliumOpt?.setAttribute("aria-checked", "true");
          neonOpt?.setAttribute("aria-checked", "false");
          if (trigger) {
            trigger.textContent = "Helium";
            trigger.setAttribute("aria-label", "Open mode picker, currently Helium");
          }
          // Mirror real Angular CDK auto-close: hide overlay AND all child menuitemradio options
          hideOverlayTree();
        };
      };
    }
    return true;
  });

  expect(await h.dispatch({action:"set_chat_mode",mode:"task"})).toMatchObject({mode:"task",verified:true});
  const result=await h.dispatch({action:"select_model",model:"Helium"});
  expect(result.selectedModel).toBe("Helium");
  expect(selectedHelium).toBe(true);
  expect(composer.value).toBe("");
  expect((await h.dispatch({action:"inspect_session"})).chatMode).toBe("task");
});
it("a selected Task with no model button throws the logged error before opening any menu", async () => {
  const h=await createContentHarness({url:"https://gemini.google.com/app"});
  const editor=new MockElement(['textarea[aria-label*="prompt" i]'],"",{},h.body,"TEXTAREA");
  new MockElement(["chat-spark-toggle button", "button"], "Task", {"aria-pressed":"true"}, h.body, "BUTTON");
  new MockElement(["chat-spark-toggle button", "button"], "Chat", {"aria-pressed":"false"}, h.body, "BUTTON");
  expect(await h.dispatch({action:"set_chat_mode",mode:"task"})).toMatchObject({mode:"task",verified:true});
  await expect(h.dispatch({action:"select_model",model:"Helium"})).rejects.toThrow(
    "Model switcher button was not found on the current Gemini page."
  );
  expect(editor.value).toBe("");
});

it.each([
  { scenario: "slow upload completes, and an attempted send with timing is followed by a late DOM turn",
    uploadAt: 19_500, fails: false, uploadError: null, streamEntries: 1, responseStatus: 201 },
  { scenario: "an attempted send without a stream timing is kept under one ID with an opaque upload",
    uploadAt: 2_500, fails: false, uploadError: null, streamEntries: 0, responseStatus: 0 },
  { scenario: "preview and icon without observed completion never sends",
    uploadAt: Infinity, fails: false, uploadError: "UPLOAD_NOT_READY", streamEntries: 0 },
  { scenario: "visible HTTP 413 without an error banner never sends",
    uploadAt: 2_500, fails: false, uploadError: "UPLOAD_NOT_READY", streamEntries: 0, responseStatus: 413 },
  { scenario: "visible upload failure after preview never sends",
    uploadAt: 2_500, fails: true, uploadError: "UPLOAD_FAILED", streamEntries: 0 },
  { scenario: "the expressly foreground Task selects its own tab and reports the observed send",
    uploadAt: 2_500, fails: false, uploadError: null, streamEntries: 1, responseStatus: 200, foreground: "clear" },
  { scenario: "the foreground Task never targets an unrelated element covering Send",
    uploadAt: 2_500, fails: false, uploadError: null, streamEntries: 0, responseStatus: 200, foreground: "covered" },
])("handles Task across upload, content, background and driver: $scenario", async ({ uploadAt, fails, uploadError, streamEntries, responseStatus, foreground }) => {
  const events: string[] = [];
  const resources: { name: string; responseStatus?: number }[] = [];
  let fileDispatches = 0;
  let uploadStarted = 0;
  let observedUpload = false;
  let hit: MockElement | null = null;
  const h = await createContentHarness({
    url: "https://gemini.google.com/app",
    getResourceEntries: () => resources,
    ...(foreground ? { foreground: { hit: () => hit, focused: true } } : {}),
    onDocumentDispatchEvent: (evt) => events.push(evt.type),
  });
  h.docEl.setAttribute("data-gemini-mcp-hook-ready", "1");
  const area = new MockElement(["input-area-v2"], "", {}, h.body, "INPUT-AREA-V2");
  const mode = new MockElement(["chat-spark-toggle", "gem-segmented-button"], "", {}, area);
  new MockElement(["chat-spark-toggle button", "gem-segmented-button button", "button"], "Task", { "aria-pressed": "true" }, mode, "BUTTON");
  const composer = new MockElement(['rich-textarea div.ql-editor[contenteditable="true"]'], "", {}, area, "DIV");
  composer.dispatchEvent.mockImplementation((evt: any) => {
    if (evt.type !== "paste") return true;
    composer.textContent = evt.clipboardData.getData("text/plain");
    return false;
  });
  const host = new MockElement(["gem-icon-button.send-button", "gem-icon-button.send-button.submit"], "", { class: "send-button submit" }, area, "GEM-ICON-BUTTON");
  const button = new MockElement(['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])', "button"], "Send", { "aria-label": "Send message" }, host, "BUTTON");
  h.docEl.dispatchEvent.mockImplementation((evt: any) => {
    if (evt.type === "__gemini_mcp_upload_files") {
      const mode = h.docEl.getAttribute("data-gemini-mcp-upload-mode");
      h.docEl.removeAttribute("data-gemini-mcp-upload-mode");
      if (mode === "input") {
        fileDispatches += 1;
        uploadStarted = h.getTime();
        h.docEl.setAttribute("data-gemini-mcp-upload-ok", "input");
        const preview = new MockElement(["uploader-file-preview"], "brief.zip", {}, area);
        new MockElement(["uploader-file-preview .gem-attachment-icon", ".gem-attachment-icon"], "", {}, preview);
      }
    }
    return true;
  });
  h.sendMessage.mockImplementation((msg: any, done: (r: any) => void) => {
    if (msg.type === "sw_sleep") {
      h.advanceTime(Number(msg.ms) || 0);
      if (uploadStarted && !observedUpload && h.getTime() - uploadStarted >= uploadAt) {
        observedUpload = true;
        resources.push({ name: "https://push.clients6.google.com/upload/?upload_id=synthetic", responseStatus });
        if (fails) new MockElement(['[role="alert"]'], "Upload failed", {}, area);
      }
    }
    done({ ok: true });
  });
  hit = foreground === "covered" ? area : button;
  button.clickHandler = () => {
    if (streamEntries) resources.push({ name: "https://gemini.google.com/example/StreamGenerate" });
  };
  const prompts: unknown[] = [];
  const bg = createBackgroundHarness(await readFile("extension/background.js", "utf8"), {
    fetchImpl: async () => { throw new Error("Unexpected external request"); },
    onTabMessage: async (_tab, msg) => {
      if (msg.action === "submit_prompt") prompts.push(msg.mode);
      return h.receive(msg);
    },
  });
  const dir = await mkdtemp(path.join(os.tmpdir(), "gemini-unconfirmed-"));
  const upload = path.join(dir, "brief.zip");
  await writeFile(upload, "Synthetic attachment");
  const cfg = { appUrl: "https://gemini.google.com/app", quiescenceMs: 50, outputRoot: dir };
  const extension = new ExtensionDriver(cfg as any, {} as any, {
    isClientConnected: () => true,
    callRpc: async (method: string, params: object) => JSON.parse(JSON.stringify(
      await bg.context.handleRpcMethod(method, JSON.parse(JSON.stringify(params))),
    )),
  } as any);
  const ready: SessionSnapshot = {
    status: "ready", url: cfg.appUrl, conversationId: null, title: null,
    currentModel: "Helium", chatMode: "task", connectionMode: "extension",
  };
  const started = vi.fn(async () => ({ temporaryActive: false }));
  const uploaded = vi.fn(extension.uploadFiles.bind(extension));
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const manager = new JobManager({
    connectionMode: "extension",
    config: cfg,
    isConnected: () => true,
    ensureReady: foreground ? extension.ensureReady.bind(extension) : async () => {},
    supportsTabSlots: () => Boolean(foreground),
    runInTabSlot: extension.runInTabSlot.bind(extension),
    inspectSession: async () => ready,
    startNewChat: started,
    setChatMode: async () => ({ mode: "task", verified: true }),
    selectModel: async () => ({ selectedModel: "Helium" }),
    uploadFiles: uploaded,
    submitPrompt: extension.submitPrompt.bind(extension),
    pollTurnState: extension.pollTurnState.bind(extension),
    extractRawTurn: async () => ({ cleanedHtml: "<p>Late reply</p>", plainText: "Late reply", codeBlocks: [] }),
  } as unknown as GeminiDriver, new SessionStore(path.join(dir, "sessions.json")));
  try {
    const ask = manager.submitAsk({ prompt: "Synthetic Task", mode: "task", model: "Helium", files: [upload], keepInHistory: true,
      ...(foreground ? { foregroundTask: true, newChat: true } : {}) });
    if (foreground === "covered") {
      await expect(ask).rejects.toThrow("FOREGROUND_TASK_SEND_TARGET");
      expect(bg.tabCreateCalls).toMatchObject([{ active: true }]);
      expect(fileDispatches).toBe(1);
      expect(button.click).not.toHaveBeenCalled();
      expect(events).not.toContain("__gemini_mcp_press_enter");
      return;
    }
    if (uploadError) {
      await expect(ask).rejects.toThrow(uploadError);
      expect(fileDispatches).toBe(1);
      expect(uploaded).toHaveBeenCalledTimes(1);
      expect(prompts).toEqual([]);
      expect(button.click).not.toHaveBeenCalled();
      expect(events).not.toContain("__gemini_mcp_press_enter");
      return;
    }
    const asked = await ask;
    expect(observedUpload).toBe(true);
    expect(fileDispatches).toBe(1);
    expect(asked).toMatchObject({ ok: true, handedOffToAsync: true, note: expect.stringContaining("SUBMISSION_UNCONFIRMED"), job: { status: "running" } });
    expect(asked.note).toContain(`[dispatch=click, streamTimingDelta=${streamEntries}]`);
    if (foreground) {
      expect(bg.tabCreateCalls).toMatchObject([{ active: true }]);
      expect(asked.note).toContain("[foreground=visible card=yes hit=button requestTiming=seen user=no reply=no stop=no pageError=no]");
      await bg.context.handleRpcMethod("close_managed_tab", { tabSlot: asked.job!.jobId });
      expect(bg.tabsMap.size).toBe(1);
    }
    const id = asked.job!.jobId;
    expect(await manager.pollJob(id, { waitMs: 0 })).toMatchObject({ jobId: id, status: "running" });
    new MockElement(["user-query"], "Synthetic Task", {}, h.body, "USER-QUERY");
    h.location.href += "/late_synthetic";
    expect(await manager.pollJob(id, { waitMs: 0 })).toMatchObject({
      jobId: id, status: "running", conversationId: "late_synthetic", turnIndex: null,
    });
    const response = new MockElement(["model-response"], "", {}, h.body, "MODEL-RESPONSE");
    new MockElement(["message-content"], "Late reply", {}, response, "MESSAGE-CONTENT");
    new MockElement(["message-actions"], "", {}, response, "MESSAGE-ACTIONS");
    expect(await manager.pollJob(id, { waitMs: 0 })).toMatchObject({ jobId: id, status: "running", turnIndex: 0 });
    now += 7_000;
    expect(await manager.pollJob(id, { waitMs: 0 })).toMatchObject({ jobId: id, status: "completed", response: { markdown: "Late reply" } });
    expect(started).toHaveBeenCalledTimes(1);
    expect(uploaded).toHaveBeenCalledTimes(1);
    expect(prompts).toEqual(["task"]);
    expect(button.click).toHaveBeenCalledTimes(1);
    expect(events).not.toContain("__gemini_mcp_press_enter");
  } finally {
    clock.mockRestore();
    manager.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
