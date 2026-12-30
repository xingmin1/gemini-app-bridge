// Gemini App MCP Bridge — Content Script DOM Engine
// Vanilla ES2022, zero dependencies, runs inside https://gemini.google.com/*
// Also exposes `window.__geminiMcpContentApi` for automated Playwright verification.

(() => {
  if (window.__geminiMcpContentInitialized) return;
  window.__geminiMcpContentInitialized = true;

  const SELECTORS = {
    humanVerification: [
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      'iframe[title*="recaptcha" i]',
      "#captcha-form",
      'form[action*="/sorry/"]',
      '[data-test-id="human-verification"]',
    ],
    signInTriggers: [
      'a[href*="accounts.google.com/ServiceLogin"]',
      'a[href*="accounts.google.com/v3/signin"]',
      'a[data-action="sign in" i]',
      'button[aria-label*="Sign in" i]',
      'a[aria-label*="Sign in" i]',
    ],
    authenticatedAccount: [
      'a[aria-label*="Google Account" i]',
      'a[aria-label*="Google 账号" i]',
      'button[aria-label*="Google Account" i]',
      "img.gb_O",
      '[data-test-id="account-button"]',
    ],
    composer: [
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label*="prompt" i]',
    ],
    sendButton: [
      'gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])',
      'gem-icon-button.send-button:not(.stop) button:not([disabled]):not([aria-disabled="true"])',
      'button.send-button:not([disabled]):not([aria-disabled="true"])',
      'button[aria-label*="Send message" i]:not([disabled]):not([aria-disabled="true"])',
      'button[aria-label*="Send" i]:not([disabled]):not([aria-disabled="true"])',
      'button[aria-label*="Submit" i]:not([disabled]):not([aria-disabled="true"])',
      'button[aria-label*="发送" i]:not([disabled]):not([aria-disabled="true"])',
      '.send-button-container button:not(.speech_dictation_mic_button):not([disabled]):not([aria-disabled="true"])',
    ],
    stopButton: [
      "gem-icon-button.send-button.stop button",
      'button[aria-label*="Stop generating" i]',
      'button[aria-label*="Stop response" i]',
      'input-area-v2 button[aria-label*="Stop" i]',
      'input-container button[aria-label*="Stop" i]',
      'button[aria-label*="Stop" i]:has([data-mat-icon-name="stop"])',
      "button.stop-button",
      '.send-button-container button:has([data-mat-icon-name="stop"])',
      'button[aria-label*="停止" i]',
    ],
    userQuery: ["user-query", '[data-test-id="user-query"]', ".user-query-container"],
    modelResponse: ["model-response", '[data-test-id="model-response"]', ".model-response-container"],
    responseContent: [
      "deep-research-report .markdown",
      "deep-research-report",
      "message-content .markdown",
      "message-content",
      ".model-response-text",
      ".response-content",
    ],
    responseThoughts: [
      "model-thoughts",
      "thinking-process",
      ".thoughts-container",
      '[data-test-id="model-thoughts"]',
    ],
    responseActions: [
      "message-actions",
      'button[aria-label*="Copy" i]',
      'button[aria-label*="复制" i]',
      '[data-test-id="copy-button"]',
    ],
    responseBusy: [
      "mat-progress-bar",
      '[aria-busy="true"]',
      ".response-pending",
      ".thinking-indicator",
      "deep-research-progress",
      "gem-processing-card.processing",
      "gem-processing-card.gem-shimmer-active",
      "thinking-overlay",
      "spark-thinking-steps thinking-dots-animation",
      "thinking-dots-animation",
      "spark-thinking-steps mat-progress-bar",
      "spark-thinking-steps mat-progress-spinner",
      "remy-goal-status-footer mat-progress-bar",
      "remy-goal-status-footer mat-progress-spinner",
      '[data-test-id="generating-indicator"]',
    ],
    chatModeControls: [
      "chat-spark-toggle button",
      "gem-segmented-button button",
      "button.gem-segmented-button-action",
      "gem-segmented-button-row button",
    ],
    taskApprovalContainers: [
      "spark-waiting-for-user-banner",
      "remy-confirmation-card-v2",
      "gem-banner.remy-confirmation-card-v2",
      "tool-call-confirmation",
      "tool-approval-card",
      '[data-test-id*="tool-approval"]',
      '[data-test-id*="permission-request"]',
      '[role="alertdialog"]',
    ],
    researchPlanButton: [
      '[data-test-id="start-research-button"]',
      '[data-test-id*="confirm-plan" i]',
      'button[aria-label*="Start research" i]',
      'button[aria-label*="开始研究" i]',
    ],
    canvasPanel: [
      "immersive-panel:not(deep-research-immersive-panel)",
      "canvas-panel",
      "code-immersive-panel",
      '[data-test-id="canvas-panel"]',
    ],
    errorBanner: [
      ".mat-mdc-snack-bar-label",
      '[role="alert"]',
      '[data-test-id="error-banner"]',
      ".error-message-banner",
    ],
    modelSwitcherTrigger: [
      '[data-test-id="bard-mode-menu-button"]',
      "bard-mode-switcher button",
      "input-area-v2 button.input-area-switch",
      'button[aria-label*="mode picker" i]',
      'button[aria-label*="模式选择器" i]',
      'input-area-v2 button[aria-label*="currently " i]',
      'input-area-v2 button[aria-haspopup="menu"][aria-label*="mode" i]',
      'input-area-v2 button[aria-haspopup="menu"][aria-label*="model" i]',
      'button[aria-haspopup="menu"][aria-label*="Switch model" i]',
    ],
    modelMenuOverlay: [
      ".cdk-overlay-container .mode-menu-panel",
      ".mode-menu-panel",
      'gem-popover:has([data-test-id^="bard-mode-option-"])',
      'gem-popover:has([role="menuitemradio"])',
      '.cdk-overlay-container [role="menu"]',
      '.cdk-overlay-container [role="listbox"]',
      '.popover-menu [role="menu"]',
      ".cdk-overlay-container .mat-mdc-menu-panel",
      ".mat-mdc-menu-panel",
    ],
    modelMenuItem: [
      '[data-test-id^="bard-mode-option-"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      "button.bard-mode-list-button",
      'gem-menu-item[role="menuitemradio"]',
      '.mode-menu-panel [role="menuitem"]',
      '[role="menuitem"]:has([data-test-id="model-name"], .mode-title, .model-title)',
    ],
    sidebarToggle: [
      '[data-test-id="side-nav-menu-button"]',
      "chat-app-side-nav-menu-button button",
      'button[aria-label*="Main menu" i]',
      'button[aria-label*="主菜单" i]',
      'button[aria-label*="Menu" i]',
    ],
    newChatButton: [
      '[data-test-id="new-chat-button"]',
      'button[aria-label*="New chat" i]',
      'a[aria-label*="New chat" i]',
      'button[aria-label*="发起新对话" i]',
      'button[aria-label*="新对话" i]',
    ],
    tempChatButton: [
      '[data-test-id="temp-chat-button"]',
      'button[aria-label*="Temporary chat" i]',
      'button[aria-label*="临时对话" i]',
      'bard-sidenav button:has([data-mat-icon-name*="incognito" i])',
    ],
    tempChatBanner: [
      ".chat-history.temporary-chat",
      '[data-test-id*="temp-chat-banner" i]',
      '[data-test-id="temporary-chat-indicator"]',
      ".temp-chat-header",
    ],
    toolsDrawerButton: [
      'button[aria-label*="Upload & tools" i]',
      'button[aria-label*="上传和工具" i]',
      "simplified-input-menu button",
      '[data-test-id="toolbox-button"]',
      'button[aria-label*="Tools" i]',
      'button[aria-label*="工具" i]',
    ],
    conversationItem: [
      'conversations-list [data-test-id="conversation"]',
      'gem-nav-list-item[data-test-id="conversation"]',
      'gem-nav-list-item[data-conversation-id]',
      'bard-sidenav [data-test-id="conversation"]',
      'conversations-list a[href*="/app/"]',
      'bard-sidenav a[href*="/app/"]',
      '[data-test-id="conversation-item"]',
    ],
    conversationTitle: [".conversation-title", '[data-test-id="conversation-title"]', "h1.conversation-title"],
    uploadTrigger: [
      'button[aria-label*="Upload & tools" i]',
      'button[aria-label*="上传和工具" i]',
      "simplified-input-menu button",
      'button[aria-label*="Open upload file menu" i]',
      'button[aria-label*="Add files" i]',
      'button[aria-label*="Upload files" i]',
      'button[aria-label*="上传" i]',
      'button[aria-label*="添加文件" i]',
      'uploader button',
      'xap-deferred-uploader button',
      'input-area-v2 button:has([data-mat-icon-name="add"])',
      'input-area-v2 button:has([data-mat-icon-name="add_2"])',
    ],
    uploadLocalMenuItem: [
      '[data-test-id="local-images-files-uploader-button"]',
      '[data-test-id*="local-images-files" i]',
      '[data-test-id*="file-uploader" i]',
      'button[aria-label*="Upload files" i]',
      'button[aria-label*="上传文件" i]',
    ],
    uploadFileInput: [
      'input[data-gemini-mcp-captured-input="1"]',
      'uploader > input[type="file"]',
      'input-container input[type="file"]',
      'uploader input[type="file"]',
      'xap-deferred-uploader input[type="file"]',
      '#composer-area input[type="file"]',
      'form input[type="file"]',
      'input[type="file"]',
    ],
    uploadPreview: [
      "uploader-file-preview",
      ".attachment-preview-wrapper > *",
      ".file-preview",
      "file-preview-chip",
      "gem-attachment-chip",
      "attachment-chip",
      "file-attachment-chip",
      "file-chip",
      "spark-file-chip",
      "remy-file-preview",
      '[data-test-id="file-preview"]',
      '[data-test-id*="file-preview" i]',
      '[data-test-id*="attachment-preview" i]',
      '[data-test-id*="uploaded-file" i]',
      "cancel-upload-button",
      'uploader-file-preview button[aria-label^="close " i]',
      '.file-preview-container button[aria-label^="close " i]',
      'button[data-test-id="cancel-button"][aria-label*="Remove" i]',
      'button[aria-label*="Remove file" i]',
      'button[aria-label*="Remove attachment" i]',
      '[role="button"][aria-label*="Remove attachment" i]',
      'button[aria-label*="移除文件" i]',
      'button[aria-label*="移除附件"]',
      '[role="button"][aria-label*="移除附件"]',
      'button[aria-label*="Cancel upload" i]',
      'button[aria-label*="取消上传"]',
      'button[aria-label*="Delete attachment" i]',
      'button[aria-label*="删除附件"]',
      'button[aria-label*="Delete file" i]',
      'button[aria-label*="删除文件"]',
      'xap-deferred-uploader [aria-label*="Remove" i]',
      'uploader [aria-label*="Remove" i]',
      'input-area-v2 [aria-label*="Remove file" i]',
      'input-area-v2 [aria-label*="移除" i]',
      'input-container [aria-label*="Remove file" i]',
      'input-container [aria-label*="移除" i]',
    ],
    uploadSpinner: [
      "uploader-file-preview mat-progress-spinner",
      "uploader-file-preview .loading-spinner",
      "uploader-file-preview [role='progressbar']",
      "uploader-file-preview [aria-busy='true']",
      "uploader-file-preview-container mat-progress-spinner",
      ".file-preview-container mat-progress-spinner",
      ".file-preview-container .loading-spinner",
      '[data-test-id="upload-spinner"]',
    ],
  };

  const MIC_OR_STOP_RE =
    /\b(stop|microphone|voice|dictate|live|audio|speech)\b|停止|麦克风|语音|实时/i;
  const QUOTA_RE =
    /reached your limit|usage limit|quota|rate limit|too many requests|upgrade to continue|try again later|已达.*上限|额度已用完|配额/i;
  const VERIFICATION_URL_RE =
    /google\.com\/sorry|\/challenge\/|\/recaptcha\/|accounts\.google\.com\/v3\/signin\/challenge/i;
  const LOGIN_HOST_RE = /^(accounts|workspace)\.google\.com$/i;

  const FEATURE_PATTERNS = {
    deep_research: /deep\s*research|深度研究/i,
    create_image: /\b(create\s*images?|imagen|image\s*generation)\b|生成图片|图片/i,
    canvas: /\bcanvas\b|画布/i,
  };
  const ACTIVE_FEATURE_CONTROLS = [
    '[data-test-id="deselect-drawer-item-gem-button"] button',
    'button[data-test-id="deselect-drawer-item-gem-button"]',
    'button[aria-label^="Deselect " i]',
    'button[aria-label^="取消选择" i]',
    'toolbox-drawer button[aria-pressed="true"]',
    ".selected-tool-chip button",
    '[data-test-id="selected-tool-chip"] button',
    '[data-test-id="deselect-drawer-item-gem-button"]',
  ];
  const FEATURE_MENU_OVERLAYS =
    'gem-popover, .cdk-overlay-container [role="menu"], .cdk-overlay-container .mat-mdc-menu-panel, .popover-menu';
  const FEATURE_MENU_ITEMS =
    'gem-menu-item, [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], button';

  // --- Scoped MutationObserver for Chrome Background-Tab Throttling Immunity ---
  let lastDomMutationPerfMs = performance.now();
  let observerInstalled = false;

  function ensureMutationObserver() {
    const root = document.body || document.documentElement;
    if (observerInstalled || !root) return;
    observerInstalled = true;
    lastDomMutationPerfMs = performance.now();
    const observer = new MutationObserver((records) => {
      const hasRelevantMutation =
        !Array.isArray(records) ||
        records.length === 0 ||
        records.some((r) => {
          const target = r?.target;
          const el = target && target.nodeType === 1 ? target : target?.parentElement;
          return !(typeof el?.closest === "function" && el.closest("bard-sidenav, input-area-v2, gem-popover"));
        });
      if (hasRelevantMutation) {
        lastDomMutationPerfMs = performance.now();
      }
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "aria-busy",
        "aria-disabled",
        "disabled",
        "class",
        "aria-checked",
        "aria-expanded",
        "aria-pressed",
        "aria-selected",
      ],
    });
  }

  function isVisible(el) {
    if (!el || !el.isConnected || el.getClientRects().length === 0) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function queryFirstVisible(selectors, root = document, accept = () => true) {
    for (const sel of selectors) {
      try {
        const list = root.querySelectorAll(sel);
        for (const el of list) {
          if (isVisible(el) && accept(el)) return el;
        }
      } catch {
        // ignore unsupported pseudo-selectors like :has if any
      }
    }
    return null;
  }

  function hasAnyVisible(selectors, root = document) {
    return queryFirstVisible(selectors, root) !== null;
  }

  function readTurnElements(selectors) {
    const selector = selectors.join(", ");
    return Array.from(document.querySelectorAll(selector))
      .filter((el) => !el.parentElement?.closest(selector));
  }

  function isBackgrounded() {
    try {
      return Boolean(document.hidden || typeof document.hasFocus !== "function" || !document.hasFocus());
    } catch {
      return true;
    }
  }

  let lastAnimNudgePerfMs = -1000;

  function finishHiddenDomAnimations(force = false) {
    if (!isBackgrounded() || typeof document.getAnimations !== "function") return;
    const now = performance.now();
    if (!force && now - lastAnimNudgePerfMs < 200) return;
    lastAnimNudgePerfMs = now;
    try {
      for (const anim of document.getAnimations()) {
        if (!anim || anim.playState === "finished" || anim.playState === "idle") continue;
        const timing =
          anim.effect && typeof anim.effect.getComputedTiming === "function"
            ? anim.effect.getComputedTiming()
            : null;
        if (!timing) continue;
        const iterations = timing.iterations;
        const duration = Number(timing.duration);
        if (
          iterations !== Infinity &&
          Number.isFinite(iterations) &&
          Number.isFinite(duration) &&
          duration >= 0 &&
          duration <= 5000
        ) {
          try {
            anim.finish();
          } catch {
            // ignore non-finishable animations
          }
        }
      }
      if (!hasAnyVisible(SELECTORS.stopButton) && typeof AnimationEvent !== "undefined") {
        document.querySelectorAll("model-response .animating").forEach((el) => {
          el.dispatchEvent(new AnimationEvent("animationend", { bubbles: true }));
        });
      }
    } catch {
      // ignore transient animation errors
    }
  }

  function dispatchCrossWorldEvent(name) {
    if (typeof CustomEvent === "undefined") return;
    if (typeof document !== "undefined" && typeof document.dispatchEvent === "function") {
      document.dispatchEvent(new CustomEvent(name));
      return;
    }
    if (typeof window?.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(name));
    }
  }

  function nudgeHiddenTimeline(forceAnim = false) {
    if (!isBackgrounded()) return;
    finishHiddenDomAnimations(forceAnim);
    dispatchCrossWorldEvent("__gemini_mcp_tick");
  }

  function unthrottledSleep(ms) {
    if (
      isBackgrounded() &&
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      typeof chrome.runtime.sendMessage === "function"
    ) {
      return new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage({ type: "sw_sleep", ms }, () => {
            void chrome.runtime?.lastError;
            resolve();
          });
        } catch {
          setTimeout(resolve, ms);
        }
      });
    }
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * MutationObserver + Service-Worker-unthrottled UI wait so hidden/occluded
   * background tabs react in milliseconds even after 5+ minutes of occlusion.
   */
  async function waitForUi(read, timeoutMs) {
    nudgeHiddenTimeline();
    const immediate = read();
    if (immediate) return immediate;
    if (timeoutMs <= 0) return null;

    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      let settled = false;
      let obs = null;

      const finish = (val) => {
        if (settled) return;
        settled = true;
        if (obs) obs.disconnect();
        resolve(val);
      };

      let checkQueued = false;
      const check = (allowNudge = false) => {
        if (settled) return;
        if (allowNudge) nudgeHiddenTimeline();
        try {
          const val = read();
          if (val) finish(val);
        } catch {
          // ignore transient DOM read errors
        }
      };

      const onMutation = () => {
        if (settled || checkQueued) return;
        checkQueued = true;
        Promise.resolve().then(() => {
          checkQueued = false;
          // Never nudge animations from MutationObserver (prevents animation-finish -> mutation storm)
          check(false);
        });
      };

      const root = document.body || document.documentElement;
      if (root && typeof MutationObserver !== "undefined") {
        obs = new MutationObserver(onMutation);
        obs.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            "aria-busy",
            "aria-disabled",
            "disabled",
            "class",
            "aria-checked",
            "aria-expanded",
            "aria-pressed",
            "aria-selected",
          ],
        });
      }

      void (async () => {
        while (!settled && Date.now() < deadline) {
          const remaining = deadline - Date.now();
          await unthrottledSleep(Math.min(120, Math.max(20, remaining)));
          check(true);
        }
        if (!settled) {
          let finalVal = null;
          try {
            finalVal = read();
          } catch {
            finalVal = null;
          }
          finish(finalVal || null);
        }
      })();
    });
  }

  function hasSignInTextTrigger() {
    if (hasAnyVisible(SELECTORS.signInTriggers)) return true;
    const buttons = document.querySelectorAll("a, button");
    for (const el of buttons) {
      // Check text BEFORE isVisible() so we never force getComputedStyle/getBoundingClientRect on hundreds of links!
      const t = (el.textContent || "").trim();
      if (!/^(Sign in|登录)$/i.test(t)) continue;
      if (isVisible(el)) return true;
    }
    return false;
  }

  function extractConversationIdFromUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const appMatch = parsed.pathname.match(/(?:\/u\/\d+)?\/app\/([a-zA-Z0-9_-]{3,})/);
      if (appMatch) return appMatch[1];
      const gemMatch = parsed.pathname.match(/(?:\/u\/\d+)?\/gem\/[^/]+\/([a-zA-Z0-9_-]{3,})/);
      if (gemMatch) return gemMatch[1];
      return null;
    } catch {
      return null;
    }
  }

  function cleanTitle(raw) {
    const cleaned = (raw || "")
      .replace(/\s*[-–|]\s*Google Gemini$/i, "")
      .replace(/^Google Gemini$/i, "")
      .replace(/^Gemini$/i, "")
      .trim();
    return cleaned || null;
  }

  function normalizeText(s) {
    return (s || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .replace(/\u00a0/g, " ")
      .trim();
  }

  function findVisibleBannerText() {
    for (const sel of SELECTORS.errorBanner) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (isVisible(el)) {
          const text = (el.textContent || "").replace(/\s+/g, " ").trim();
          if (text) return text;
        }
      }
    }
    return null;
  }

  function findResearchPlanButton(last) {
    if (last === undefined) {
      last = readTurnElements(SELECTORS.modelResponse).at(-1) || null;
    }
    // Once Turn 2 has mounted an immersive/processing research card on the latest turn,
    // never match an older Turn 1 confirmation widget still present in scrollback.
    if (
      last &&
      typeof last.querySelector === "function" &&
      last.querySelector("immersive-entry-chip, gem-processing-card, deep-research-immersive-entry-point") &&
      !last.querySelector("deep-research-confirmation-widget")
    ) {
      return null;
    }
    const modelRespSel = SELECTORS.modelResponse.join(", ");
    const belongsToOlderTurn = (el) => {
      if (!last || typeof el?.closest !== "function") return false;
      const hostTurn = el.closest(modelRespSel);
      return Boolean(hostTurn && hostTurn !== last);
    };
    const unwrapConfirmControl = (el) => {
      if (!el) return null;
      if ((el.tagName || "").toUpperCase() !== "BUTTON" && typeof el.querySelector === "function") {
        const inner = el.querySelector("button");
        if (inner) {
          return isVisible(inner) && !inner.disabled && inner.getAttribute("aria-disabled") !== "true"
            ? inner
            : null;
        }
      }
      return el;
    };
    const scopes = [];
    if (last) {
      scopes.push(last);
      if (last.parentElement && typeof last.parentElement.querySelectorAll === "function") {
        scopes.push(last.parentElement);
      }
    }
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      scopes.push(document);
    }
    const widgetSelectors = [
      ...SELECTORS.researchPlanButton,
      'deep-research-confirmation-widget [data-test-id="confirm-button"] button',
      'deep-research-confirmation-widget [data-test-id="confirm-button"]',
      'deep-research-confirmation-widget button[data-test-id*="confirm" i]',
    ];
    for (const scope of scopes) {
      const direct = queryFirstVisible(widgetSelectors, scope, (el) => {
        if (belongsToOlderTurn(el)) return false;
        const target = unwrapConfirmControl(el);
        return Boolean(target && !target.disabled && target.getAttribute("aria-disabled") !== "true");
      });
      if (direct) {
        return unwrapConfirmControl(direct);
      }
      const btnQuery =
        scope === document
          ? "deep-research-confirmation-widget button, model-response button, response-container button"
          : "button, deep-research-confirmation-widget button";
      const buttons = scope.querySelectorAll(btnQuery);
      for (const btn of buttons) {
        if (belongsToOlderTurn(btn)) continue;
        if (!isVisible(btn) || btn.disabled || btn.getAttribute("aria-disabled") === "true") continue;
        const label = [
          btn.getAttribute?.("aria-label") || "",
          btn.innerText || "",
          btn.textContent || "",
        ]
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (
          label.length <= 64 &&
          /(?:\bstart\s+research\b|\bconfirm\s+plan\b|开始研究|开始深度研究|确认研究计划|确认方案)/i.test(label)
        ) {
          return btn;
        }
      }
    }
    return null;
  }

  function isTempChatActive() {
    if (hasAnyVisible(SELECTORS.tempChatBanner)) return true;
    const btn = queryFirstVisible(SELECTORS.tempChatButton);
    if (!btn) return false;
    return (
      btn.getAttribute("aria-label")?.trim().toLowerCase() === "turn off temporary chat" ||
      btn.getAttribute("aria-pressed") === "true" ||
      btn.classList.contains("selected") ||
      btn.classList.contains("active")
    );
  }

  function getLastResponseTextLength(last) {
    if (!last) return 0;
    for (const sel of SELECTORS.responseContent) {
      const found = last.querySelector(sel);
      if (found) {
        return (found.textContent || "").trim().length;
      }
    }
    return (last.textContent || "").trim().length;
  }

  const TASK_APPROVAL_ALLOW_ONCE_RE =
    /^(?:allow\s*once|allow\s*this\s*time|仅允许一次|只允许一次|允许一次)$/i;
  const TASK_APPROVAL_ALWAYS_ALLOW_RE =
    /^(?:always\s*allow|allow\s*always|始终允许|总是允许|永久允许)$/i;
  const TASK_APPROVAL_ALLOW_RE =
    /^(?:allow|approve|run\s*tool|run\s*command|confirm\s*execution|proceed|允许|批准|允许运行|确认运行|允许访问|授予权限)$/i;
  const TASK_APPROVAL_DENY_RE =
    /^(?:don['’]?t\s*allow|do\s*not\s*allow|deny|decline|reject|cancel|不允许|拒绝|取消)$/i;
  const TASK_APPROVAL_TAKEOVER_RE =
    /^(?:take\s*(?:over|control)(?:\s*task)?|view\s*live|接管(?:任务)?)$/i;
  const TASK_APPROVAL_EXCLUDED_CLOSEST =
    ".remy-plan-pill, .follow-up-button, input-area-v2, input-container, user-query, message-actions, bard-sidenav";

  function normalizeControlLabel(el) {
    if (!el) return "";
    let raw = "";
    if (typeof el.cloneNode === "function") {
      const clone = el.cloneNode(true);
      if (typeof clone.querySelectorAll === "function") {
        clone.querySelectorAll("mat-icon, svg, .mat-icon, .google-symbols").forEach((n) => n.remove());
      }
      raw = clone.innerText || clone.textContent || "";
    } else {
      raw = el.innerText || el.textContent || "";
    }
    const text = String(raw || "").replace(/\s+/g, " ").trim();
    if (text) return text;
    return String(el.getAttribute?.("aria-label") || "").replace(/\s+/g, " ").trim();
  }

  function classifyApprovalButton(el) {
    const label = normalizeControlLabel(el);
    const cleaned = label.replace(/[.!?:。！？：]+$/u, "").trim();
    if (!cleaned || cleaned.length > 48) return null;
    if (TASK_APPROVAL_ALLOW_ONCE_RE.test(cleaned)) return { el, label: cleaned, kind: "allow_once" };
    if (TASK_APPROVAL_ALWAYS_ALLOW_RE.test(cleaned)) return { el, label: cleaned, kind: "always_allow" };
    if (TASK_APPROVAL_DENY_RE.test(cleaned)) return { el, label: cleaned, kind: "deny" };
    if (TASK_APPROVAL_ALLOW_RE.test(cleaned)) return { el, label: cleaned, kind: "allow" };
    if (TASK_APPROVAL_TAKEOVER_RE.test(cleaned)) return { el, label: cleaned, kind: "takeover" };
    return null;
  }

  function isButtonEnabledAndVisible(btn) {
    if (!btn || !isVisible(btn)) return false;
    if (btn.disabled || btn.getAttribute?.("aria-disabled") === "true") return false;
    if (typeof btn.closest === "function" && btn.closest('[disabled], [aria-disabled="true"], [hidden], [aria-hidden="true"]')) {
      return false;
    }
    return true;
  }

  function extractCardPromptText(container) {
    if (!container) return "";
    if (typeof container.cloneNode === "function") {
      const clone = container.cloneNode(true);
      if (typeof clone.querySelectorAll === "function") {
        clone.querySelectorAll("button, [role='button'], mat-icon, svg").forEach((n) => n.remove());
      }
      return String(clone.innerText || clone.textContent || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 600);
    }
    return String(container.innerText || container.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 600);
  }

  function findTaskApprovalCard(last) {
    const scopes = [];
    if (last && typeof last.querySelectorAll === "function") scopes.push(last);
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      scopes.push(document);
    }

    // 1. Explicit Gemini Spark / Remy waiting banners and confirmation cards
    for (const scope of scopes) {
      for (const sel of SELECTORS.taskApprovalContainers) {
        let nodes = [];
        try {
          nodes = Array.from(scope.querySelectorAll(sel));
        } catch {
          nodes = [];
        }
        for (const node of nodes) {
          if (!isVisible(node)) continue;
          if (typeof node.closest === "function" && node.closest(TASK_APPROVAL_EXCLUDED_CLOSEST)) continue;
          const isWaitingBanner =
            (node.tagName || "").toLowerCase() === "spark-waiting-for-user-banner" ||
            (typeof node.matches === "function" && node.matches("spark-waiting-for-user-banner"));
          const rawBtns =
            typeof node.querySelectorAll === "function"
              ? Array.from(node.querySelectorAll('button, [role="button"]')).filter(isButtonEnabledAndVisible)
              : [];
          const classified = rawBtns.map(classifyApprovalButton).filter(Boolean);
          const promptText = extractCardPromptText(node);
          if (isWaitingBanner && (promptText.length > 0 || classified.length > 0)) {
            return {
              container: node,
              prompt: promptText || "Gemini Task is waiting for user confirmation.",
              buttons: classified,
            };
          }
          const hasDecisionBtn = classified.some(
            (b) => b.kind === "allow_once" || b.kind === "always_allow" || b.kind === "allow" || b.kind === "deny",
          );
          if (hasDecisionBtn && rawBtns.length >= 1) {
            return {
              container: node,
              prompt: promptText || "Gemini Task requested external action confirmation.",
              buttons: classified,
            };
          }
        }
      }
    }

    // 2. React/Neon data-testid confirmation primary+secondary button pair
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      const reactPrimary = Array.from(
        document.querySelectorAll('button[data-testid="confirmation-primary-button-0"]'),
      ).filter(isButtonEnabledAndVisible);
      for (const btn of reactPrimary) {
        const container =
          (typeof btn.closest === "function" &&
            btn.closest('[data-test-id="model-response"], model-response, [role="dialog"], mat-card')) ||
          btn.parentElement ||
          document.body;
        const buttons =
          container && typeof container.querySelectorAll === "function"
            ? Array.from(
                container.querySelectorAll(
                  'button[data-testid="confirmation-primary-button-0"], button[data-testid^="confirmation-secondary-button-"]',
                ),
              )
                .filter(isButtonEnabledAndVisible)
                .map((b) => classifyApprovalButton(b) || { el: b, label: normalizeControlLabel(b), kind: "other" })
            : [];
        if (buttons.length >= 2) {
          return {
            container,
            prompt: extractCardPromptText(container) || "Gemini Task requested confirmation.",
            buttons,
          };
        }
      }
    }

    // 3. Fallback: co-located Allow + Deny button pair inside latest response (avoids prose false positives)
    if (last && typeof last.querySelectorAll === "function") {
      const byParent = new Map();
      for (const btn of last.querySelectorAll('button, [role="button"]')) {
        if (!isButtonEnabledAndVisible(btn)) continue;
        if (typeof btn.closest === "function" && btn.closest(TASK_APPROVAL_EXCLUDED_CLOSEST)) continue;
        const info = classifyApprovalButton(btn);
        if (!info || info.kind === "takeover") continue;
        const group =
          (typeof btn.closest === "function" &&
            btn.closest(".button-group, .button-row, .card-actions, [role='group'], mat-card-actions")) ||
          btn.parentElement;
        if (!group) continue;
        const list = byParent.get(group) || [];
        list.push(info);
        byParent.set(group, list);
      }
      for (const [group, list] of byParent.entries()) {
        const hasAllow = list.some(
          (b) => b.kind === "allow_once" || b.kind === "always_allow" || b.kind === "allow",
        );
        const hasDeny = list.some((b) => b.kind === "deny");
        if (hasAllow && hasDeny) {
          const cardRoot = group.parentElement || group;
          return {
            container: cardRoot,
            prompt: extractCardPromptText(cardRoot) || "Gemini Task requested permission.",
            buttons: list,
          };
        }
      }
    }

    return null;
  }

  function readTaskProgressMeta(last) {
    if (!last || typeof last.querySelector !== "function") {
      return { goalStatus: null, stepCount: 0, taskActiveBusy: false };
    }
    const footer = last.querySelector("remy-goal-status-footer");
    const footerStatus = footer
      ? String(footer.innerText || footer.textContent || "").replace(/\s+/g, " ").trim() || null
      : null;
    const planPill =
      typeof document !== "undefined" && typeof document.querySelector === "function"
        ? queryFirstVisible([
            "top-bar-actions button.remy-plan-pill",
            ".remy-plan-pill-container button.remy-plan-pill",
            "button.remy-plan-pill",
          ])
        : null;
    const planPillStatus = planPill
      ? String(planPill.innerText || planPill.textContent || "").replace(/\s+/g, " ").trim() || null
      : null;
    const goalStatus = footerStatus || planPillStatus || null;
    const stepCount =
      typeof last.querySelectorAll === "function"
        ? last.querySelectorAll("spark-thinking-steps").length
        : 0;
    const goalNonWorkingRe =
      /(?:\b(?:complete|completed|done|finished|ready|succeeded|success|fail|failed|failure|error|errored|stop|stopped|cancel|cancelled|canceled|abort|aborted|interrupted|timed\s*out|timeout|paused|pause|waiting(?:\s+for\b)?|needs?\s+(?:input|approval|confirmation|attention|review)|awaiting(?:\s+(?:approval|input|confirmation))?|action\s+required)\b|已完成|任务完成|任务已完成|全部完成|(?:^|[\s\d步项阶段任务])完成(?:\s*$|[。.])|失败|出错|错误|已停止|已取消|已中止|已暂停|等待输入|等待确认|等待批准|等待审批|需要输入|需要确认|需要批准)/i;
    const goalFractionRe =
      /^(?:step\s*|第\s*)?(\d+)(?:\s*\/\s*|\s+of\s+)(\d+)(?:\s*(?:steps?|tasks?|stages?|items?|phases?|个?步骤|步|项|阶段))?$/i;
    const goalWorkingRe =
      /(?:\b(?:getting\s+started|working|running|executing|in\s+progress|searching|thinking|analyzing|building|creating|planning|researching|writing|generating|loading|preparing|processing|fetching|reading|checking|verifying|compiling|summarizing|finalizing|finishing|completing|step\s+\d+)\b|正在|准备中|进行中|运行中|执行中|处理中|检索中|调研中|分析中|思考中|生成中|搜索中|研究中|开始执行|开始研究|第\s*\d+\s*步)/i;
    const isTaskGoalWorking = (raw) => {
      const txt = String(raw || "").replace(/\s+/g, " ").trim();
      if (!txt) return false;
      if (goalNonWorkingRe.test(txt)) return false;
      const frac = txt.match(goalFractionRe);
      if (frac) {
        const cur = Number.parseInt(frac[1], 10);
        const total = Number.parseInt(frac[2], 10);
        return total > 0 && cur < total;
      }
      return goalWorkingRe.test(txt);
    };
    // Authoritative turn-level footer takes precedence over stale top-bar pill when present.
    const footerIndicatesWorking = Boolean(
      footerStatus ? isTaskGoalWorking(footerStatus) : isTaskGoalWorking(planPillStatus),
    );
    const hasTaskSpinner = hasAnyVisible(
      [
        "thinking-overlay",
        "spark-thinking-steps thinking-dots-animation",
        "thinking-dots-animation",
        "spark-thinking-steps mat-progress-bar",
        "spark-thinking-steps mat-progress-spinner",
        'spark-thinking-steps [aria-busy="true"]',
        "remy-goal-status-footer mat-progress-bar",
        "remy-goal-status-footer mat-progress-spinner",
        'remy-goal-status-footer [role="progressbar"]',
        "gem-processing-card.processing",
        "gem-processing-card.gem-shimmer-active",
      ],
      last,
    );
    const processingCardActiveTextRe =
      /(?:(?:^|\s)(?:starting\s+research|researching\s+\d+\s+\w+|(?:researching|searching|reading)\s+(?:\d+\s+)?(?:websites?|sources?|pages?|results?)|(?:generating|creating|writing)\s+(?:your\s+|the\s+)?report)(?:\s*(?:\.\.\.|…))?|(?:^|\s)analyzing(?:\s*(?:\.\.\.|…)|\s+(?:results|sources|data|websites|findings|\d+\s+(?:websites?|sources?|results?)))(?:\s*(?:\.\.\.|…))?(?:$|\s)|开始研究|正在研究|正在检索|正在分析|正在生成报告)/i;
    const processingCardDoneRe =
      /(?:\b(?:complete|completed|done|failed|error|stopped|cancelled|canceled)\b|已完成|失败|已停止|已取消)/i;
    let hasActiveProcessingCardText = false;
    if (typeof last.querySelectorAll === "function") {
      for (const card of last.querySelectorAll("gem-processing-card")) {
        if (!isVisible(card)) continue;
        const cls = String(card.className || "");
        const txt = String(card.innerText || card.textContent || "").replace(/\s+/g, " ").trim();
        if (
          /\b(?:processing|gem-shimmer-active)\b/.test(cls) ||
          (processingCardActiveTextRe.test(txt) && !processingCardDoneRe.test(txt))
        ) {
          hasActiveProcessingCardText = true;
          break;
        }
      }
    }
    return {
      goalStatus,
      stepCount,
      taskActiveBusy: footerIndicatesWorking || hasTaskSpinner || hasActiveProcessingCardText,
    };
  }

  function getLastResponseBusy(last, stopVisible, taskMeta = null) {
    if (!last) return false;
    if (taskMeta?.taskActiveBusy) return true;
    if (
      hasAnyVisible(
        [
          "deep-research-progress",
          "gem-processing-card.processing",
          "gem-processing-card.gem-shimmer-active",
          "spark-thinking-steps thinking-dots-animation",
          "thinking-dots-animation",
          "mat-progress-bar",
          "thinking-overlay",
          '[data-test-id="generating-indicator"]',
        ],
        last,
      )
    ) {
      return true;
    }
    const textLen = getLastResponseTextLength(last);
    const quietMs = performance.now() - lastDomMutationPerfMs;
    // In hidden/occluded background windows, Blink pauses CSS token fade-in (.first-token.animating),
    // which keeps message-content[aria-busy="true"] set even after Stop disappears and text is static.
    if (isBackgrounded() && !stopVisible && textLen > 0 && quietMs >= 1500) {
      return false;
    }
    if (hasAnyVisible(SELECTORS.responseBusy, last)) return true;
    if (textLen === 0 && hasAnyVisible(["chat-loading-animation"], last)) {
      return true;
    }
    return false;
  }

  function inspectSession(streamState) {
    const url = window.location.href;
    const conversationId = extractConversationIdFromUrl(url);
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      host = "";
    }

    if (VERIFICATION_URL_RE.test(url) || hasAnyVisible(SELECTORS.humanVerification)) {
      return {
        status: "needs_human_verification",
        url,
        conversationId,
        title: null,
        currentModel: null,
        actionRequired:
          "Human verification (CAPTCHA / 2FA) detected in Gemini tab. Complete it manually, then call gemini_wait_for_ready.",
      };
    }

    const composerVisible = hasAnyVisible(SELECTORS.composer);
    const accountVisible = hasAnyVisible(SELECTORS.authenticatedAccount);
    const signInVisible =
      LOGIN_HOST_RE.test(host) || (!accountVisible && !composerVisible && hasSignInTextTrigger());

    if (LOGIN_HOST_RE.test(host) || (signInVisible && !accountVisible)) {
      return {
        status: "needs_login",
        url,
        conversationId,
        title: null,
        currentModel: null,
        actionRequired:
          "Please sign in to your Google account in the Gemini tab, then call gemini_wait_for_ready.",
      };
    }

    const modelTrigger = findModelSwitcherTrigger();
    const currentModel = modelTrigger ? (modelTrigger.textContent || "").replace(/\s+/g, " ").trim() || null : null;
    const titleEl = queryFirstVisible(SELECTORS.conversationTitle);
    const title = titleEl
      ? (titleEl.textContent || "").replace(/\s+/g, " ").trim() || null
      : cleanTitle(document.title);

    const s = streamState || readStreamState();
    const {
      researchPlanVisible,
      taskApprovalVisible,
      taskApprovalPrompt,
      stopVisible,
      busyVisible,
      bannerText: banner,
    } = s;

    let status;
    let actionRequired;
    if (taskApprovalVisible) {
      status = "awaiting_task_approval";
      actionRequired = `TASK_APPROVAL_REQUIRED: ${taskApprovalPrompt || "Gemini Task requires external action approval."}`;
    } else if (researchPlanVisible) {
      status = "awaiting_research_plan";
      actionRequired =
        "Gemini Deep Research proposed a research plan. Call gemini_poll with action='confirm_research_plan' to start.";
    } else if (stopVisible || busyVisible) {
      status = "generating";
    } else if (banner && QUOTA_RE.test(banner)) {
      status = "quota_limited";
      actionRequired = `Gemini reported a quota or rate limit: "${banner}". Consider switching to a lighter model (e.g. Fast).`;
    } else if (composerVisible) {
      status = "ready";
    } else {
      status = "error";
      actionRequired = "Gemini composer was not found on the current page.";
    }

    const detectedMode = getActiveChatMode();
    return {
      status,
      url,
      conversationId,
      title,
      currentModel,
      ...(detectedMode ? { chatMode: detectedMode } : {}),
      ...(s.taskGoalStatus ? { taskGoalStatus: s.taskGoalStatus } : {}),
      ...(s.taskStepCount > 0 ? { taskStepCount: s.taskStepCount } : {}),
      temporaryActive: isTempChatActive(),
      ...(actionRequired ? { actionRequired } : {}),
    };
  }

  function readStreamState() {
    const responses = readTurnElements(SELECTORS.modelResponse);
    const last = responses[responses.length - 1] || null;
    const stopVisible = hasAnyVisible(SELECTORS.stopButton);
    const taskMeta = readTaskProgressMeta(last);
    const approval = findTaskApprovalCard(last);
    return {
      last,
      responseCount: responses.length,
      stopVisible,
      busyVisible: getLastResponseBusy(last, stopVisible, taskMeta),
      researchPlanVisible: findResearchPlanButton(last) !== null,
      ...(approval
        ? {
            taskApprovalVisible: true,
            taskApprovalPrompt: approval.prompt,
            taskApprovalButtons: approval.buttons.map((b) => b.label),
          }
        : {}),
      ...(taskMeta.goalStatus ? { taskGoalStatus: taskMeta.goalStatus } : {}),
      ...(taskMeta.stepCount > 0 ? { taskStepCount: taskMeta.stepCount } : {}),
      bannerText: findVisibleBannerText(),
    };
  }

  function probeStream(streamState = readStreamState()) {
    const { last, bannerText, ...state } = streamState;
    let lastHtml = "";
    let hasImmersiveArtifact = false;
    if (last) {
      let contentEl = last;
      for (const sel of SELECTORS.responseContent) {
        const found = last.querySelector(sel);
        if (found) {
          contentEl = found;
          break;
        }
      }
      lastHtml = contentEl.innerHTML;
      if (!lastHtml.trim() && typeof last.querySelector === "function") {
        const drNode = last.querySelector(
          "immersive-entry-chip, deep-research-immersive-entry-point, deep-research-entry-chip",
        );
        if (drNode) {
          hasImmersiveArtifact = true;
          lastHtml = drNode.innerHTML || drNode.textContent || "immersive";
        }
      }
    }
    if (!lastHtml.trim() && findImmersiveReportPanel()) {
      hasImmersiveArtifact = true;
      lastHtml = "immersive_panel";
    }

    // FNV-1a over the UTF-16 code units of the HTML string.
    let hash = 0x811c9dc5;
    for (let index = 0; index < lastHtml.length; index++) {
      hash = Math.imul(hash ^ lastHtml.charCodeAt(index), 0x01000193);
    }
    return {
      ...state,
      userCount: readTurnElements(SELECTORS.userQuery).length,
      actionBarVisible: last ? hasAnyVisible(SELECTORS.responseActions, last) : false,
      lastHtmlLength: lastHtml.length,
      lastHtmlHash: (hash >>> 0).toString(16).padStart(8, "0"),
      lastHtmlNonEmpty: hasImmersiveArtifact || lastHtml.trim().length > 0,
      bannerText,
      quotaLimited: Boolean(bannerText && QUOTA_RE.test(bannerText)),
      quietElapsedMs: Math.max(0, Math.round(performance.now() - lastDomMutationPerfMs)),
    };
  }

  function unwrapGoogleRedirect(rawHref) {
    try {
      const parsed = new URL(rawHref, window.location.href);
      if (
        (parsed.hostname === "www.google.com" || parsed.hostname === "google.com") &&
        parsed.pathname === "/url"
      ) {
        const q = parsed.searchParams.get("q") || parsed.searchParams.get("url");
        if (q && /^https?:\/\//i.test(q)) return q;
      }
      return parsed.toString();
    } catch {
      return rawHref;
    }
  }

  function extractSources(root, extraRoot = null) {
    const seen = new Set();
    const sources = [];
    const pushAnchor = (a) => {
      const href = unwrapGoogleRedirect(a.getAttribute("href") || "");
      if (!/^https?:\/\//i.test(href)) return;
      let domain = "";
      try {
        domain = new URL(href).hostname;
      } catch {
        return;
      }
      if (
        domain === "gemini.google.com" ||
        domain === "support.google.com" ||
        domain === "accounts.google.com" ||
        domain === "myaccount.google.com" ||
        /(?:^|\.)(?:googleusercontent\.com|gstatic\.com)$/i.test(domain)
      ) {
        return;
      }
      if (seen.has(href)) return;
      seen.add(href);
      const title =
        (a.getAttribute("aria-label") || a.getAttribute("title") || a.textContent || "")
          .replace(/\s+/g, " ")
          .trim() || domain;
      sources.push({ title, url: href, domain });
    };

    const roots = extraRoot ? [root, extraRoot] : [root];
    for (const r of roots) {
      if (!r || typeof r.querySelectorAll !== "function") continue;
      const sourceContainers = r.querySelectorAll(
        "sources-carousel, source-footnote, .citation-container, grounding-sources, deep-research-sources, [data-test-id='sources-list']",
      );
      for (const container of sourceContainers) {
        container.querySelectorAll("a[href]").forEach(pushAnchor);
      }
    }
    if (extraRoot && typeof extraRoot.querySelectorAll === "function") {
      extraRoot.querySelectorAll("a[href]").forEach(pushAnchor);
    }
    return sources;
  }

  function extractCanvasFromDocument() {
    const panel = queryFirstVisible(SELECTORS.canvasPanel);
    if (!panel) return undefined;
    const titleEl = panel.querySelector("h1, h2, .canvas-title, [data-test-id='canvas-title']");
    const codeEl = panel.querySelector("pre code, code-editor, .cm-content");
    const contentEl = codeEl || panel.querySelector(".markdown, .canvas-content") || panel;
    const content = (contentEl.textContent || "").trim();
    if (!content) return undefined;
    let language;
    if (codeEl) {
      const cls = codeEl.getAttribute("class") || "";
      const m = cls.match(/language-([a-zA-Z0-9_+#.-]+)/);
      if (m) language = m[1].toLowerCase();
    }
    return {
      title: (titleEl?.textContent || "").replace(/\s+/g, " ").trim() || "Canvas",
      content,
      ...(language ? { language } : {}),
    };
  }

  const MAX_TOTAL_IMAGE_BASE64_CHARS = 10 * 1024 * 1024; // Keep well below 16 MiB WS bridge cap

  async function extractImagesFromResponse(root) {
    const imgs = Array.from(
      root.querySelectorAll("generated-image img, single-image img, message-content img, img[data-test-id='generated-image']"),
    );
    const results = [];
    const seen = new Set();
    let totalBase64Chars = 0;

    function pushImageWithBudget(entry) {
      if (entry.base64) {
        if (totalBase64Chars + entry.base64.length > MAX_TOTAL_IMAGE_BASE64_CHARS) {
          results.push({
            url: entry.url,
            alt: entry.alt,
            width: entry.width,
            height: entry.height,
            extractionError: "exceeds_bridge_payload_limit",
          });
          return;
        }
        totalBase64Chars += entry.base64.length;
      }
      results.push(entry);
    }

    for (const img of imgs) {
      const src = img.currentSrc || img.src || "";
      if (!src || seen.has(src)) continue;
      const isExplicitGenerated = Boolean(
        img.closest("generated-image, single-image") ||
          img.getAttribute("data-test-id") === "generated-image",
      );
      const attrW = Number.parseInt(img.getAttribute("width") || "0", 10) || 0;
      const attrH = Number.parseInt(img.getAttribute("height") || "0", 10) || 0;
      const width = img.naturalWidth || img.width || attrW;
      const height = img.naturalHeight || img.height || attrH;
      if (!isExplicitGenerated && (width < 64 || height < 64)) continue;
      seen.add(src);

      const alt = (img.getAttribute("alt") || "").trim() || undefined;
      if (
        !src.startsWith("data:image/") &&
        (img.complete === false || (img.naturalWidth === 0 && attrW === 0))
      ) {
        results.push({
          url: src,
          alt,
          width,
          height,
          extractionError: "image_not_loaded",
        });
        continue;
      }

      // Strategy 1: data: URL already inline
      if (src.startsWith("data:image/")) {
        const commaIdx = src.indexOf(",");
        const mimeMatch = src.slice(0, commaIdx).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64$/);
        if (mimeMatch && commaIdx > 0) {
          pushImageWithBudget({
            url: src.slice(0, 64),
            alt,
            width,
            height,
            mimeType: mimeMatch[1],
            base64: src.slice(commaIdx + 1),
          });
          continue;
        }
      }

      // Strategy 2: same-origin or blob: fetch
      let extracted = false;
      try {
        const parsed = new URL(src, window.location.href);
        if (parsed.protocol === "blob:" || parsed.origin === window.location.origin) {
          const resp = await fetch(src);
          if (resp.ok) {
            const blob = await resp.blob();
            if (blob.size > Math.floor(MAX_TOTAL_IMAGE_BASE64_CHARS * 0.75)) {
              results.push({
                url: src,
                alt,
                width,
                height,
                extractionError: "exceeds_bridge_payload_limit",
              });
              continue;
            }
            const dataUrl = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(new Error("FileReader failed"));
              reader.readAsDataURL(blob);
            });
            const commaIdx = dataUrl.indexOf(",");
            pushImageWithBudget({
              url: src,
              alt,
              width,
              height,
              mimeType: blob.type || "image/png",
              base64: dataUrl.slice(commaIdx + 1),
            });
            extracted = true;
          }
        }
      } catch {
        // fall through to canvas
      }
      if (extracted) continue;

      // Strategy 3: Canvas drawImage (works when CORS allows or image is untainted)
      try {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL("image/png");
          const commaIdx = dataUrl.indexOf(",");
          pushImageWithBudget({
            url: src,
            alt,
            width,
            height,
            mimeType: "image/png",
            base64: dataUrl.slice(commaIdx + 1),
          });
          extracted = true;
        }
      } catch {
        // Cross-origin tainted canvas
      }

      // Strategy 4: Service Worker authenticated fetch using existing manifest host_permissions
      if (
        !extracted &&
        typeof chrome !== "undefined" &&
        chrome.runtime &&
        typeof chrome.runtime.sendMessage === "function"
      ) {
        try {
          const swRes = await new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: "bridge_fetch_artifact", url: src }, (r) => {
              if (chrome.runtime?.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message });
              } else {
                resolve(r || { ok: false, error: "empty_sw_response" });
              }
            });
          });
          if (swRes?.ok && swRes.base64) {
            pushImageWithBudget({
              url: src,
              alt,
              width,
              height,
              mimeType: swRes.mimeType || "image/png",
              base64: swRes.base64,
            });
            extracted = true;
          }
        } catch {
          // fall through to cors_restricted
        }
      }

      if (!extracted) {
        results.push({
          url: src,
          alt,
          width,
          height,
          extractionError: "cors_restricted",
        });
      }
    }

    return results;
  }

  function findImmersiveReportPanel() {
    if (typeof document.querySelector !== "function") return null;
    const panelSelectors = [
      "deep-research-immersive-panel",
      "immersive-panel",
      "immersive-editor",
      "extended-response-panel",
      "[data-test-id*='immersive-panel' i]",
      "[data-test-id*='deep-research-panel' i]",
    ];
    for (const sel of panelSelectors) {
      const candidates = typeof document.querySelectorAll === "function"
        ? Array.from(document.querySelectorAll(sel))
        : [document.querySelector(sel)].filter(Boolean);
      for (const p of candidates) {
        if (typeof p.closest === "function" && p.closest("infinite-scroller, bard-sidenav, side-navigation-content")) {
          continue;
        }
        if ((p.textContent || "").trim().length > 80) return p;
        if (p.shadowRoot && (p.shadowRoot.textContent || "").trim().length > 80) {
          return p.shadowRoot.querySelector(".markdown, .immersive-panel-content, article, div") || p;
        }
      }
    }
    if (document.querySelector(".immersives-mode, .immersives-open") && typeof document.querySelectorAll === "function") {
      const outsideBlocks = Array.from(
        document.querySelectorAll(".markdown, .ProseMirror, .ql-editor, .immersive-panel-content, article"),
      ).filter(
        (el) =>
          !(typeof el.closest === "function" &&
            el.closest("infinite-scroller, bard-sidenav, side-navigation-content, input-area-v2, #composer-area")) &&
          (el.textContent || "").trim().length > 120,
      );
      if (outsideBlocks.length > 0) {
        outsideBlocks.sort((a, b) => (b.textContent || "").trim().length - (a.textContent || "").trim().length);
        return outsideBlocks[0];
      }
      for (const el of document.querySelectorAll("*")) {
        if (
          el.shadowRoot &&
          !(typeof el.closest === "function" && el.closest("infinite-scroller, bard-sidenav")) &&
          (el.shadowRoot.textContent || "").trim().length > 120
        ) {
          const inner = el.shadowRoot.querySelector(".markdown, .ProseMirror, article, div");
          if (inner && (inner.textContent || "").trim().length > 120) return inner;
        }
      }
      for (const frame of document.querySelectorAll("iframe")) {
        if (typeof frame.closest === "function" && frame.closest("infinite-scroller, bard-sidenav")) continue;
        const src = frame.getAttribute("src") || "";
        if (/recaptcha|hcaptcha|accounts\.google/i.test(src)) continue;
        try {
          const docBody = frame.contentDocument?.body;
          if (docBody && (docBody.textContent || "").trim().length > 120) return docBody;
        } catch {
          // Cross-origin iframe
        }
      }
    }
    return null;
  }

  const MAX_TOTAL_ARTIFACT_BASE64_CHARS = 10 * 1024 * 1024;
  const ARTIFACT_FILE_EXT_RE =
    /\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|zip|tar|gz|txt|md|tex|json|xml|html?|py|js|mjs|ts|tsx|sh|png|jpe?g|webp|gif|svg|mp3|wav|mp4)(?:\?|#|$)/i;
  const ARTIFACT_HOST_RE =
    /(?:^|\.)(?:googleusercontent\.com|usercontent\.google\.com|content-push\.googleapis\.com)$/i;
  const ARTIFACT_EXCLUDED_CLOSEST =
    "source-footnote, sources-carousel, .citation-container, grounding-sources, deep-research-sources, bard-sidenav, user-query";

  async function fetchArtifactPayload(url) {
    if (!url) return { extractionError: "empty_url" };
    if (url.startsWith("data:")) {
      const comma = url.indexOf(",");
      if (comma < 0) return { extractionError: "malformed_data_url" };
      const meta = url.slice(5, comma);
      const mimeType = meta.split(";")[0].trim().toLowerCase() || "application/octet-stream";
      if (/;base64/i.test(meta)) {
        return { base64: url.slice(comma + 1), mimeType, source: "data_url" };
      }
      try {
        const decoded = decodeURIComponent(url.slice(comma + 1));
        return { base64: btoa(unescape(encodeURIComponent(decoded))), mimeType, source: "data_url" };
      } catch {
        return { extractionError: "data_url_decode_failed" };
      }
    }

    // Strategy 1: blob: or same-origin fetch inside page context
    try {
      const parsed = new URL(url, window.location.href);
      if (parsed.protocol === "blob:" || parsed.origin === window.location.origin) {
        const resp = await fetch(parsed.href, { credentials: "include" });
        if (resp.ok) {
          const blob = await resp.blob();
          if (blob.size > Math.floor(MAX_TOTAL_ARTIFACT_BASE64_CHARS * 0.75)) {
            return { extractionError: "exceeds_bridge_payload_limit" };
          }
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error("FileReader failed"));
            reader.readAsDataURL(blob);
          });
          const comma = dataUrl.indexOf(",");
          return {
            base64: dataUrl.slice(comma + 1),
            mimeType: blob.type || "application/octet-stream",
            bytes: blob.size,
            source: parsed.protocol === "blob:" ? "blob" : "link",
          };
        }
      }
    } catch {
      // fall through to service worker fetch
    }

    // Strategy 2: Service Worker authenticated fetch using manifest host_permissions
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
      try {
        const swRes = await new Promise((resolve) => {
          chrome.runtime.sendMessage({ type: "bridge_fetch_artifact", url }, (r) => {
            if (chrome.runtime?.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
            } else {
              resolve(r || { ok: false, error: "empty_sw_response" });
            }
          });
        });
        if (swRes?.ok && swRes.base64) {
          return {
            base64: swRes.base64,
            mimeType: swRes.mimeType || "application/octet-stream",
            bytes: swRes.bytes,
            filename: swRes.filename || undefined,
            source: "card",
          };
        }
        return { extractionError: swRes?.error || "sw_fetch_failed" };
      } catch (err) {
        return { extractionError: err instanceof Error ? err.message : String(err) };
      }
    }

    return { extractionError: "artifact_fetch_unavailable" };
  }

  function guessArtifactName(url, hintName, fallbackIdx) {
    const cleanHint = String(hintName || "").replace(/\s+/g, " ").trim();
    if (cleanHint && cleanHint.length <= 120 && !/^download$/i.test(cleanHint) && !/^下载$/.test(cleanHint)) {
      return cleanHint;
    }
    try {
      const parsed = new URL(url, window.location.href);
      const seg = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "");
      if (seg && seg.length <= 120 && seg.includes(".")) return seg;
      const fnParam = parsed.searchParams.get("filename") || parsed.searchParams.get("name");
      if (fnParam) return fnParam;
    } catch {
      // ignore
    }
    return `gemini-artifact-${fallbackIdx}`;
  }

  async function extractArtifactsFromResponse(root, extraRoot, canvas, extractedImages) {
    const candidates = [];
    const seenUrls = new Set();
    const roots = extraRoot ? [root, extraRoot] : [root];

    const addCandidate = (url, nameHint, source) => {
      if (!url || seenUrls.has(url)) return;
      if (/^javascript:|^mailto:|^#/i.test(url)) return;
      seenUrls.add(url);
      candidates.push({ url, nameHint, source });
    };

    for (const r of roots) {
      if (!r || typeof r.querySelectorAll !== "function") continue;

      // 1) Explicit download links & artifact/file cards inside response
      for (const a of r.querySelectorAll("a[href]")) {
        if (typeof a.closest === "function" && a.closest(ARTIFACT_EXCLUDED_CLOSEST)) continue;
        const rawHref = a.getAttribute("href") || a.href || "";
        if (!rawHref) continue;
        let resolvedHref = rawHref;
        try {
          resolvedHref = new URL(rawHref, window.location.href).href;
        } catch {
          continue;
        }
        const dlAttr = a.getAttribute("download");
        const inArtifactCard = Boolean(
          typeof a.closest === "function" &&
            a.closest(
              '[data-test-id*="artifact" i], [data-test-id*="file" i], [data-test-id*="download" i], artifact-card, file-attachment, remy-artifact-card, spark-file-card, download-card, .file-card, .artifact-card',
            ),
        );
        let parsedUrl = null;
        try {
          parsedUrl = new URL(resolvedHref);
        } catch {
          parsedUrl = null;
        }
        const isGoogleArtifactHost = Boolean(
          parsedUrl &&
            (parsedUrl.protocol === "blob:" ||
              parsedUrl.protocol === "data:" ||
              ARTIFACT_HOST_RE.test(parsedUrl.hostname) ||
              (parsedUrl.hostname === "gemini.google.com" && /download|artifact|file|export/i.test(parsedUrl.pathname))),
        );
        const isSameOriginFile = Boolean(
          parsedUrl &&
            parsedUrl.hostname === "gemini.google.com" &&
            ARTIFACT_FILE_EXT_RE.test(resolvedHref),
        );
        const looksLikeFile =
          dlAttr !== null ||
          inArtifactCard ||
          isGoogleArtifactHost ||
          isSameOriginFile;
        if (!looksLikeFile) continue;

        const hint =
          (dlAttr && dlAttr.trim()) ||
          a.getAttribute("aria-label") ||
          a.getAttribute("title") ||
          (a.textContent || "").trim();
        addCandidate(resolvedHref, hint, inArtifactCard ? "card" : "link");
      }

      // 2) Buttons or cards exposing explicit download URL data attributes
      for (const el of r.querySelectorAll("[data-download-url], [data-file-url], [data-artifact-url]")) {
        if (typeof el.closest === "function" && el.closest(ARTIFACT_EXCLUDED_CLOSEST)) continue;
        const u =
          el.getAttribute("data-download-url") ||
          el.getAttribute("data-file-url") ||
          el.getAttribute("data-artifact-url") ||
          "";
        const hint =
          el.getAttribute("data-filename") ||
          el.getAttribute("aria-label") ||
          (el.textContent || "").trim();
        if (u) {
          try {
            addCandidate(new URL(u, window.location.href).href, hint, "card");
          } catch {
            // ignore
          }
        }
      }
    }

    const artifacts = [];
    let totalBase64Chars = 0;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const fetched = await fetchArtifactPayload(c.url);
      const name = guessArtifactName(c.url, fetched.filename || c.nameHint, artifacts.length + 1);
      if (!fetched.base64) {
        artifacts.push({
          name,
          url: c.url,
          source: c.source,
          extractionError: fetched.extractionError || "fetch_failed",
        });
        continue;
      }
      if (totalBase64Chars + fetched.base64.length > MAX_TOTAL_ARTIFACT_BASE64_CHARS) {
        artifacts.push({
          name,
          url: c.url,
          source: c.source,
          extractionError: "exceeds_bridge_payload_limit",
        });
        continue;
      }
      totalBase64Chars += fetched.base64.length;
      artifacts.push({
        name,
        url: c.url,
        mimeType: fetched.mimeType || "application/octet-stream",
        base64: fetched.base64,
        ...(typeof fetched.bytes === "number" ? { bytes: fetched.bytes } : {}),
        source: fetched.source || c.source,
      });
    }

    // 3) Include captured generated images when artifacts extraction is requested
    if (Array.isArray(extractedImages)) {
      for (let i = 0; i < extractedImages.length; i++) {
        const img = extractedImages[i];
        if (!img?.base64 || seenUrls.has(img.url)) continue;
        if (totalBase64Chars + img.base64.length > MAX_TOTAL_ARTIFACT_BASE64_CHARS) continue;
        totalBase64Chars += img.base64.length;
        const ext = img.mimeType === "image/jpeg" ? "jpg" : img.mimeType === "image/webp" ? "webp" : "png";
        artifacts.push({
          name: `generated-image-${i + 1}.${ext}`,
          url: img.url,
          mimeType: img.mimeType || "image/png",
          base64: img.base64,
          source: "image",
        });
      }
    }

    // 4) Include Canvas artifact as a downloadable file when present and no other file matched its title
    if (canvas && canvas.content && canvas.content.trim()) {
      const langExtMap = {
        python: ".py", py: ".py", typescript: ".ts", ts: ".ts", javascript: ".js", js: ".js",
        html: ".html", css: ".css", json: ".json", sql: ".sql", bash: ".sh", sh: ".sh",
        markdown: ".md", md: ".md", latex: ".tex", tex: ".tex", csv: ".csv", yaml: ".yaml",
      };
      const ext = (canvas.language && langExtMap[canvas.language.toLowerCase()]) || ".md";
      const baseTitle = (canvas.title || "canvas").replace(/[^a-zA-Z0-9._\u4e00-\u9fa5 -]/g, "_").trim() || "canvas";
      const fileName = baseTitle.includes(".") ? baseTitle : `${baseTitle}${ext}`;
      const bytes = new TextEncoder().encode(canvas.content);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin);
      if (totalBase64Chars + b64.length <= MAX_TOTAL_ARTIFACT_BASE64_CHARS) {
        totalBase64Chars += b64.length;
        artifacts.push({
          name: fileName,
          mimeType: ext === ".md" ? "text/markdown" : "text/plain",
          base64: b64,
          bytes: bytes.length,
          source: "canvas",
        });
      }
    }

    return artifacts;
  }

  async function extractRawTurn(responseIndex, includeThoughts, extractImages, extractArtifacts = false) {
    const nodes = readTurnElements(SELECTORS.modelResponse);
    const root = nodes[responseIndex];
    if (!root) {
      return {
        cleanedHtml: "",
        plainText: "",
        codeBlocks: [],
        sources: [],
        images: [],
      };
    }

    const drEntrySelector =
      "immersive-entry-chip, deep-research-immersive-entry-point, deep-research-entry-chip";
    const isDrCompletionText = /completed your research|已完成.*研究/i.test(root.textContent || "");
    const hasDrContext =
      isDrCompletionText ||
      nodes.some(
        (n) =>
          typeof n.querySelector === "function" &&
          n.querySelector(`${drEntrySelector}, deep-research-confirmation-widget`),
      ) ||
      Boolean(
        typeof document.querySelector === "function" &&
          document.querySelector(".immersives-mode, .immersives-open"),
      );
    if (responseIndex === nodes.length - 1 && hasDrContext && !root.querySelector?.(drEntrySelector)) {
      await waitForUi(
        () => Boolean(root.querySelector?.(drEntrySelector) || findImmersiveReportPanel()),
        4000,
      );
    }
    const drTurns = nodes.filter(
      (n) => typeof n.querySelector === "function" && n.querySelector(drEntrySelector),
    );
    const hasDrEntry =
      typeof root.querySelector === "function" && Boolean(root.querySelector(drEntrySelector));
    const isLatestDrTurn =
      (hasDrEntry && drTurns[drTurns.length - 1] === root) ||
      (responseIndex === nodes.length - 1 && (isDrCompletionText || (hasDrContext && Boolean(findImmersiveReportPanel()))));

    let drPanel = null;
    if (isLatestDrTurn && typeof document.querySelector === "function") {
      drPanel = findImmersiveReportPanel();
      if (!drPanel) {
        const drOpenSelectors = [
          'deep-research-immersive-entry-point [data-test-id="open-button"]',
          '[data-test-id="open-button"]',
          "immersive-entry-chip gem-processing-card .container",
          "immersive-entry-chip gem-processing-card",
          "immersive-entry-chip button",
          'immersive-entry-chip [role="button"]',
          "immersive-entry-chip [jslog]",
          "immersive-entry-chip .container",
          "immersive-entry-chip div",
          "deep-research-immersive-entry-point button",
          "deep-research-entry-chip button",
        ];
        let openBtn = null;
        for (const sel of drOpenSelectors) {
          const candidate = root.querySelector(sel);
          if (candidate && !candidate.disabled) {
            openBtn = candidate;
            break;
          }
        }
        const processingCard =
          openBtn?.tagName === "GEM-PROCESSING-CARD"
            ? openBtn
            : typeof openBtn?.closest === "function"
              ? openBtn.closest("gem-processing-card")
              : null;
        const alreadySelected = Boolean(processingCard?.classList?.contains?.("selected"));
        if (!alreadySelected && openBtn) {
          openBtn.click();
          nudgeHiddenTimeline();
        }
        drPanel = await waitForUi(findImmersiveReportPanel, 4500);
        if (!drPanel && alreadySelected && openBtn) {
          openBtn.click();
          nudgeHiddenTimeline();
          drPanel = await waitForUi(findImmersiveReportPanel, 3500);
        }
      }
    }

    // Expand collapsed Gemini 4 model-thoughts before cloning when includeThoughts is requested
    const expandedThoughtBtns = [];
    if (includeThoughts && typeof root.querySelectorAll === "function") {
      const thoughtBtns = root.querySelectorAll(
        'model-thoughts button[data-test-id="thoughts-header-button"], model-thoughts button[aria-expanded="false"], [data-test-id="model-thoughts"] button[aria-expanded="false"]',
      );
      for (const btn of thoughtBtns) {
        if (!isVisible(btn)) continue;
        const ariaExpanded = btn.getAttribute("aria-expanded");
        const label = `${btn.getAttribute("aria-label") || ""} ${btn.textContent || ""}`;
        const thoughtHost =
          typeof btn.closest === "function"
            ? btn.closest("model-thoughts, [data-test-id='model-thoughts']")
            : null;
        const hostText = (thoughtHost?.textContent || "").replace(/\s+/g, " ").trim();
        const isCollapsed =
          ariaExpanded === "false" ||
          /show\s*thinking|显示思路|展开思路/i.test(label) ||
          hostText.length <= label.replace(/\s+/g, " ").trim().length + 4;
        if (isCollapsed) {
          btn.click();
          nudgeHiddenTimeline();
          expandedThoughtBtns.push(btn);
        }
      }
      if (expandedThoughtBtns.length > 0) {
        await waitForUi(() =>
          expandedThoughtBtns.every((btn) => {
            const thoughtHost =
              typeof btn.closest === "function"
                ? btn.closest("model-thoughts, [data-test-id='model-thoughts']")
                : null;
            const hostText = (thoughtHost?.textContent || "").replace(/\s+/g, " ").trim();
            const btnLabel = (btn.textContent || "").replace(/\s+/g, " ").trim();
            return (
              btn.getAttribute("aria-expanded") === "true" ||
              /hide\s*thinking|隐藏思路|收起思路/i.test(btn.getAttribute("aria-label") || "") ||
              hostText.length > btnLabel.length + 20
            );
          }),
        1500);
      }
    }

    const sources = extractSources(root, drPanel);
    const images = extractImages || extractArtifacts ? await extractImagesFromResponse(root) : [];
    const canvas =
      responseIndex === nodes.length - 1 && !hasDrEntry ? extractCanvasFromDocument() : undefined;
    const artifactExtraRoot = drPanel || (extractArtifacts ? findImmersiveReportPanel() : null);
    const artifacts = extractArtifacts
      ? await extractArtifactsFromResponse(
          root,
          artifactExtraRoot,
          canvas,
          extractImages ? [] : images,
        )
      : [];

    const clone = root.cloneNode(true);
    if (expandedThoughtBtns.length > 0) {
      for (const btn of expandedThoughtBtns) {
        if (isVisible(btn)) btn.click();
      }
      nudgeHiddenTimeline();
    }

    let thoughts;
    const thoughtPieces = [];
    for (const sel of SELECTORS.responseThoughts) {
      clone.querySelectorAll(sel).forEach((el) => {
        if (includeThoughts) {
          const thoughtClone = el.cloneNode(true);
          thoughtClone
            .querySelectorAll('button, mat-icon, [data-test-id="thoughts-header-button"], .thoughts-header')
            .forEach((n) => n.remove());
          const t = (thoughtClone.textContent || "").trim();
          if (t) thoughtPieces.push(t);
        }
        el.remove();
      });
    }
    if (includeThoughts && thoughtPieces.length > 0) {
      thoughts = thoughtPieces.join("\n\n");
    }

    let contentRoot = clone;
    if (drPanel && (drPanel.textContent || "").trim().length > 0) {
      const panelClone = drPanel.cloneNode(true);
      const mdCandidates = Array.from(
        panelClone.querySelectorAll(
          ".markdown, .ProseMirror, .ql-editor, message-content, .immersive-panel-content, article",
        ),
      );
      mdCandidates.sort(
        (a, b) => (b.textContent || "").trim().length - (a.textContent || "").trim().length,
      );
      contentRoot = mdCandidates[0] || panelClone;
    } else {
      for (const sel of SELECTORS.responseContent) {
        const found = clone.querySelector(sel);
        if (found) {
          contentRoot = found;
          break;
        }
      }
    }

    const stripSelectors = [
      "message-actions",
      "toolbar",
      "immersive-panel-header",
      "immersive-entry-chip",
      "deep-research-immersive-entry-point",
      "deep-research-entry-chip",
      "button",
      "mat-icon",
      ".code-block-decoration button",
      ".citation-container",
      "source-footnote",
      "sources-carousel",
      "grounding-sources",
      "deep-research-sources",
      ".response-footer",
      ".tts-button",
    ];
    for (const sel of stripSelectors) {
      contentRoot.querySelectorAll(sel).forEach((el) => {
        if (!el.closest("pre")) el.remove();
      });
    }

    const codeBlocks = [];
    const customBlocks = Array.from(
      contentRoot.querySelectorAll("code-block, .code-block"),
    ).filter((el) => !el.parentElement?.closest("code-block, .code-block"));
    for (const block of customBlocks) {
      const langEl =
        block.querySelector(".code-block-decoration span") ||
        block.querySelector("[data-test-id='code-language']") ||
        block.querySelector(".language-label");
      const codeEl = block.querySelector("pre code") || block.querySelector("pre");
      if (!codeEl) continue;

      let language = (langEl?.textContent || "").trim().toLowerCase();
      if (!language) {
        const cls = codeEl.getAttribute("class") || "";
        const m = cls.match(/language-([a-zA-Z0-9_+#.-]+)/);
        if (m) language = m[1].toLowerCase();
      }
      const code = (codeEl.textContent || "").replace(/\r\n/g, "\n").replace(/\n$/, "");
      codeBlocks.push({ language, code });

      const pre = document.createElement("pre");
      const codeTag = document.createElement("code");
      if (language) codeTag.className = `language-${language}`;
      codeTag.textContent = code;
      pre.appendChild(codeTag);
      block.replaceWith(pre);
    }

    if (customBlocks.length === 0) {
      contentRoot.querySelectorAll("pre code").forEach((codeEl) => {
        const cls = codeEl.getAttribute("class") || "";
        const m = cls.match(/language-([a-zA-Z0-9_+#.-]+)/);
        const language = m ? m[1].toLowerCase() : "";
        const code = (codeEl.textContent || "").replace(/\r\n/g, "\n").replace(/\n$/, "");
        codeBlocks.push({ language, code });
      });
    }

    const plainText = (contentRoot.innerText || contentRoot.textContent || "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    return {
      cleanedHtml: contentRoot.innerHTML,
      plainText,
      ...(thoughts ? { thoughts } : {}),
      codeBlocks,
      sources,
      ...(canvas ? { canvas } : {}),
      images: extractImages ? images : [],
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(extractArtifacts && extractConversationIdFromUrl(window.location.href)
        ? { __conversationId: extractConversationIdFromUrl(window.location.href) }
        : {}),
    };
  }

  function readUserQueryText(el) {
    const contentNode = el.querySelector("user-query-content, .query-text");
    if (contentNode) {
      const clone = contentNode.cloneNode(true);
      clone.querySelectorAll(".cdk-visually-hidden").forEach((n) => n.remove());
      const text = (clone.innerText || clone.textContent || "").trim();
      if (text) return text;
    }
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".cdk-visually-hidden").forEach((n) => n.remove());
    return (clone.innerText || clone.textContent || "").trim();
  }

  async function extractRawConversation(lastNTurns, includeThoughts) {
    const users = readTurnElements(SELECTORS.userQuery).map(readUserQueryText);
    const respCount = readTurnElements(SELECTORS.modelResponse).length;
    const total = Math.max(users.length, respCount);
    const startIdx = Math.max(0, total - lastNTurns);
    const turns = [];

    for (let i = startIdx; i < total; i++) {
      const raw =
        i < respCount
          ? await extractRawTurn(i, includeThoughts, false)
          : { cleanedHtml: "", plainText: "", codeBlocks: [], sources: [], images: [] };
      turns.push({
        index: i,
        userText: users[i] || "",
        raw,
      });
    }
    return turns;
  }

  function isSidebarVisiblyOpen() {
    return hasAnyVisible([
      ...SELECTORS.conversationItem,
      ...SELECTORS.tempChatButton,
      ".mat-drawer-backdrop.mat-drawer-shown",
    ]);
  }

  function extractSidebarConversationInfo(el, baseOrigin) {
    const anchor = el.tagName === "A" ? el : el.querySelector("a[href]");
    let rawHref = anchor?.getAttribute("href") || el.getAttribute("data-conversation-id") || "";
    if (!rawHref && typeof el.querySelector === "function") {
      const childWithAttr = el.querySelector("[data-conversation-id]");
      if (childWithAttr) rawHref = childWithAttr.getAttribute("data-conversation-id") || "";
    }
    if (!rawHref) {
      const jslogs = [el.getAttribute("jslog") || ""];
      if (typeof el.querySelectorAll === "function") {
        el.querySelectorAll("[jslog]").forEach((n) => jslogs.push(n.getAttribute("jslog") || ""));
      }
      for (const jl of jslogs) {
        const m = jl.match(/\["c_([a-zA-Z0-9_-]{3,})"/);
        if (m) {
          rawHref = m[1];
          break;
        }
      }
    }
    let id = "";
    let resolvedUrl = "";
    if (rawHref.startsWith("http://") || rawHref.startsWith("https://")) {
      resolvedUrl = rawHref;
      id = extractConversationIdFromUrl(rawHref) || rawHref;
    } else if (rawHref.startsWith("/")) {
      resolvedUrl = `${baseOrigin}${rawHref}`;
      id = extractConversationIdFromUrl(resolvedUrl) || rawHref;
    } else if (rawHref) {
      id = rawHref.replace(/^c_/, "");
      const pathname = window.location.pathname || "";
      const authPrefixMatch = pathname.match(/^\/u\/\d+/);
      const prefix = authPrefixMatch ? authPrefixMatch[0] : "";
      resolvedUrl = `${baseOrigin}${prefix}/app/${id}`;
    }
    return id ? { id, url: resolvedUrl } : null;
  }

  function ensureSidebarOpen() {
    const items = document.querySelectorAll(SELECTORS.conversationItem.join(", "));
    for (const el of items) {
      if (isVisible(el)) return { open: true, toggled: false };
    }
    const toggle = queryFirstVisible(SELECTORS.sidebarToggle);
    if (toggle) {
      toggle.click();
      nudgeHiddenTimeline();
      return { open: true, toggled: true };
    }
    return { open: false, toggled: false };
  }

  function isOnAppPage() {
    try {
      const pathname = new URL(window.location.href).pathname || "";
      return /^(?:\/u\/\d+)?\/app(?:\/|$)/i.test(pathname);
    } catch {
      return true;
    }
  }

  async function startNewChat({ temporary, appUrl, permitNavigation, afterNavigation }) {
    const hasFreshComposer = () =>
      isOnAppPage() &&
      !extractConversationIdFromUrl(window.location.href) &&
      !document.querySelector([...SELECTORS.userQuery, ...SELECTORS.modelResponse].join(", ")) &&
      hasAnyVisible(SELECTORS.composer);
    const findTempButton = () => queryFirstVisible(SELECTORS.tempChatButton);
    let toggledSidebar = false;
    const openSidebar = () => {
      if (toggledSidebar) return true;
      const { open, toggled } = ensureSidebarOpen();
      toggledSidebar = toggled;
      return open;
    };

    try {
      const reuseFreshComposer = temporary && hasFreshComposer() && !isTempChatActive();
      if (!afterNavigation && !reuseFreshComposer) {
        const findNewChat = () => queryFirstVisible(SELECTORS.newChatButton);
        let newChatBtn = findNewChat();
        if (!newChatBtn && openSidebar()) {
          newChatBtn = await waitForUi(findNewChat, 2000);
        }
        if (newChatBtn) {
          newChatBtn.click();
          nudgeHiddenTimeline();
        } else if (!temporary && !isTempChatActive() && appUrl && !permitNavigation) {
          window.location.href = appUrl;
          return { temporaryActive: false };
        }
      }

      if (!temporary && isTempChatActive() &&
        !await waitForUi(() => !isTempChatActive(), 120)) {
        if (!findTempButton()) openSidebar();
        const tempBtn = await waitForUi(() => !isTempChatActive() || findTempButton(), 2000);
        if (tempBtn && tempBtn !== true) {
          tempBtn.click();
          nudgeHiddenTimeline();
        }
      }

      if (!await waitForUi(() => hasFreshComposer() && (temporary || !isTempChatActive()), 2500)) {
        if (permitNavigation && !afterNavigation) {
          return { freshChatNavigationRequired: true };
        }
        throw new Error("Gemini did not confirm a fresh chat.");
      }

      // If reusing /app when a prior aborted upload left stale preview chips or dirty <uploader> state,
      // request a clean reload when navigation is permitted so UploaderComponent resets cleanly.
      if (typeof document.querySelectorAll === "function") {
        const hasStalePreview = Boolean(
          document.querySelector("uploader-file-preview, .attachment-preview-wrapper > *, [data-test-id='file-preview']"),
        );
        if (hasStalePreview && permitNavigation && !afterNavigation) {
          return { freshChatNavigationRequired: true };
        }
        const staleRemoveBtns = document.querySelectorAll(
          'uploader-file-preview button[aria-label^="close " i], .file-preview-container button[aria-label^="close " i], button[aria-label*="Remove file" i]',
        );
        staleRemoveBtns.forEach((btn) => {
          if (typeof btn.click === "function") btn.click();
        });
      }

      if (!temporary) return { temporaryActive: false };

      if (!isTempChatActive() && !findTempButton()) openSidebar();
      const tempBtn = await waitForUi(() => isTempChatActive() || findTempButton(), 4000);
      if (!tempBtn) {
        throw new Error(
          "TEMP_CHAT_UNAVAILABLE: Temporary Chat button was not found on this Gemini App account/UI. Retry with isolation='session' if you want a tracked isolated session instead.",
        );
      }
      if (tempBtn !== true) {
        tempBtn.click();
        nudgeHiddenTimeline();
        await waitForUi(() => hasAnyVisible(SELECTORS.tempChatBanner), 2500);
        if (window.location?.hostname === "gemini.google.com") {
          await unthrottledSleep(750);
        }
      }
      if (!await waitForUi(() => isTempChatActive() && hasFreshComposer(), 5000)) {
        throw new Error(
          "TEMP_CHAT_UNAVAILABLE: Clicked Temporary Chat button, but Temporary Chat mode did not activate.",
        );
      }
      return { temporaryActive: true };
    } finally {
      if ((toggledSidebar && isSidebarVisiblyOpen()) || hasAnyVisible([".mat-drawer-backdrop.mat-drawer-shown"])) {
        queryFirstVisible(SELECTORS.sidebarToggle)?.click();
        nudgeHiddenTimeline();
      }
    }
  }

  async function listConversations(limit, query) {
    const { toggled } = ensureSidebarOpen();
    try {
      await waitForUi(() => queryFirstVisible(SELECTORS.conversationItem), 1500);
      const currentId = extractConversationIdFromUrl(window.location.href);
      const baseOrigin = window.location.origin || new URL(window.location.href).origin;
      const elements = Array.from(document.querySelectorAll(SELECTORS.conversationItem.join(", ")));
      const seen = new Set();
      const results = [];

      for (const el of elements) {
        if (!isVisible(el)) continue;
        const info = extractSidebarConversationInfo(el, baseOrigin);
        if (!info || seen.has(info.id)) continue;
        seen.add(info.id);

        const titleNode =
          typeof el.querySelector === "function"
            ? el.querySelector(".conversation-title, [data-test-id='conversation-title']")
            : null;
        const title =
          ((titleNode || el).textContent || "").replace(/\s+/g, " ").trim() || "(Untitled)";
        const pinned =
          el.getAttribute("data-pinned") === "true" ||
          Boolean(
            typeof el.querySelector === "function" &&
              el.querySelector('[data-mat-icon-name="push_pin"], [aria-label*="Pinned" i]'),
          );
        const active =
          (currentId !== null && info.id === currentId) ||
          el.getAttribute("aria-current") === "page" ||
          el.classList.contains("selected") ||
          el.classList.contains("active");

        results.push({ id: info.id, title, url: info.url, pinned, active });
      }

      const filter = (query || "").trim().toLowerCase();
      const filtered = filter
        ? results.filter(
            (item) =>
              item.title.toLowerCase().includes(filter) || item.id.toLowerCase().includes(filter),
          )
        : results;
      return filtered.slice(0, limit);
    } finally {
      if ((toggled && isSidebarVisiblyOpen()) || hasAnyVisible([".mat-drawer-backdrop.mat-drawer-shown"])) {
        queryFirstVisible(SELECTORS.sidebarToggle)?.click();
        nudgeHiddenTimeline();
      }
    }
  }

  async function clickConversationLink(targetId) {
    if (!targetId) return { navigated: false };
    const normalizedTarget = String(targetId).replace(/^c_/, "");
    const { toggled } = ensureSidebarOpen();
    try {
      await waitForUi(() => queryFirstVisible(SELECTORS.conversationItem), 1500);
      const baseOrigin = window.location.origin || new URL(window.location.href).origin;
      const elements = Array.from(document.querySelectorAll(SELECTORS.conversationItem.join(", ")));
      for (const el of elements) {
        if (!isVisible(el)) continue;
        const info = extractSidebarConversationInfo(el, baseOrigin);
        if (!info || info.id !== normalizedTarget) continue;
        const clickable =
          typeof el.matches === "function" && el.matches('a, button, [role="button"]')
            ? el
            : (typeof el.querySelector === "function" &&
                el.querySelector('a, button, [role="button"]')) ||
              el;
        clickable.click();
        nudgeHiddenTimeline();
        const navigated = Boolean(
          await waitForUi(
            () =>
              extractConversationIdFromUrl(window.location.href) === normalizedTarget &&
              hasAnyVisible([...SELECTORS.userQuery, ...SELECTORS.modelResponse, ...SELECTORS.composer]),
            4000,
          ),
        );
        return { navigated };
      }
      return { navigated: false };
    } finally {
      if ((toggled && isSidebarVisiblyOpen()) || hasAnyVisible([".mat-drawer-backdrop.mat-drawer-shown"])) {
        queryFirstVisible(SELECTORS.sidebarToggle)?.click();
        nudgeHiddenTimeline();
      }
    }
  }

  function readIndexedModelOptions(overlay) {
    const items = Array.from(overlay.querySelectorAll(SELECTORS.modelMenuItem.join(", ")));
    const options = [];
    items.forEach((el, domIndex) => {
      if (!isVisible(el)) return;
      const lines = (el.textContent || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) return;

      const titleEl =
        el.querySelector("[data-test-id='model-name']") ||
        el.querySelector(".mode-title, .model-title, strong, h3");
      const descEl =
        el.querySelector("[data-test-id='model-description']") ||
        el.querySelector(".mode-description, .model-description, small");

      const label = (titleEl?.textContent || lines[0]).replace(/\s+/g, " ").trim();
      const description =
        descEl?.textContent?.replace(/\s+/g, " ").trim() ||
        (lines.length > 1 ? lines.slice(1).join(" ") : undefined);

      const selected =
        el.getAttribute("aria-checked") === "true" ||
        el.getAttribute("aria-selected") === "true" ||
        el.classList.contains("is-selected") ||
        el.classList.contains("selected") ||
        Boolean(el.querySelector('[data-mat-icon-name="check"], [data-test-id="selected-icon"]'));

      const disabled =
        el.getAttribute("aria-disabled") === "true" ||
        el.disabled === true ||
        el.classList.contains("disabled");

      options.push({ domIndex, el, label, ...(description ? { description } : {}), selected, disabled });
    });
    return options;
  }

  function findModelSwitcherTrigger() {
    return queryFirstVisible(SELECTORS.modelSwitcherTrigger, document, (el) =>
      !(typeof el.closest === "function" &&
        el.closest("bard-sidenav, conversations-list, side-navigation-content")),
    );
  }

  const CHAT_MODE_EXCLUDED_CLOSEST =
    'bard-sidenav, side-navigation-content, nav, [role="navigation"], user-query, model-response, message-content, .follow-up-button, .remy-plan-pill';
  const CHAT_MODE_BADGE_SUFFIX_RE =
    /(?:\s*(?:\(|（)?(?:new|beta|preview|alpha|新|实验|测试|模式|mode)(?:\)|）)?)+$/iu;
  const CHAT_MODE_CHAT_LABELS = new Set(["chat", "chats", "对话", "聊天"]);
  const CHAT_MODE_TASK_LABELS = new Set(["task", "tasks", "work", "任务", "工作"]);
  const MODE_ACTIVE_CLASS_RE = /(?:^|[-_])(selected|checked|active|pressed|current)(?:$|[-_])/i;

  function classifyChatModeControl(el) {
    const label = normalizeControlLabel(el);
    if (!label || label.length > 28) return null;
    const lowered = label.toLowerCase();
    if (/\b(?:new chat|temporary chat)\b|新对话|临时对话/i.test(lowered)) return null;
    const stripped = lowered.replace(CHAT_MODE_BADGE_SUFFIX_RE, "").trim();
    if (!stripped) return null;
    if (CHAT_MODE_TASK_LABELS.has(stripped)) return { mode: "task", label };
    if (CHAT_MODE_CHAT_LABELS.has(stripped)) return { mode: "chat", label };
    return null;
  }

  function findChatModeControls() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") {
      return { chat: null, task: null, observed: [] };
    }
    const composer = queryFirstVisible(SELECTORS.composer);
    const composerRect =
      composer && typeof composer.getBoundingClientRect === "function"
        ? composer.getBoundingClientRect()
        : null;
    const seen = new Set();
    const chatList = [];
    const taskList = [];
    const observed = [];

    const scan = (selector, priority) => {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch {
        nodes = [];
      }
      for (const el of nodes) {
        if (seen.has(el) || !isVisible(el)) continue;
        seen.add(el);
        if (typeof el.closest === "function" && el.closest(CHAT_MODE_EXCLUDED_CLOSEST)) continue;
        if (el.disabled || el.getAttribute?.("aria-disabled") === "true") continue;
        const classified = classifyChatModeControl(el);
        if (!classified) continue;
        const rect =
          typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : { top: 0, width: 40, height: 30 };
        const nearComposer =
          !composerRect ||
          (rect.top >= composerRect.top - 60 && rect.top <= composerRect.bottom + 260);
        const segmented =
          priority === 0 ||
          Boolean(
            typeof el.closest === "function" &&
              el.closest("chat-spark-toggle, gem-segmented-button-row, gem-segmented-button, mat-button-toggle-group"),
          );
        const entry = {
          el,
          label: classified.label,
          score: (segmented ? 10 : 0) + (nearComposer ? 5 : 0) - priority,
        };
        if (observed.length < 10) observed.push(`${classified.mode}:${classified.label}`);
        if (classified.mode === "chat") chatList.push(entry);
        else taskList.push(entry);
      }
    };

    scan(SELECTORS.chatModeControls.join(", "), 0);
    scan('button, [role="tab"], [role="radio"], [role="button"], mat-button-toggle button', 1);

    chatList.sort((a, b) => b.score - a.score);
    taskList.sort((a, b) => b.score - a.score);
    return {
      chat: chatList[0] || null,
      task: taskList[0] || null,
      observed,
    };
  }

  function hasActiveClassToken(node) {
    if (!node) return false;
    const cls = typeof node.className === "string" ? node.className : "";
    if (!cls) return false;
    return cls.split(/\s+/).some((tok) => tok && MODE_ACTIVE_CLASS_RE.test(tok));
  }

  function isModeButtonActive(targetBtn, siblingBtn) {
    if (!targetBtn) return false;
    const wrapper =
      typeof targetBtn.closest === "function"
        ? targetBtn.closest("gem-segmented-button, mat-button-toggle, [role='tab'], [role='radio']")
        : null;
    const sibWrapper =
      siblingBtn && typeof siblingBtn.closest === "function"
        ? siblingBtn.closest("gem-segmented-button, mat-button-toggle, [role='tab'], [role='radio']")
        : null;

    for (const attr of ["aria-pressed", "aria-selected", "aria-checked", "data-selected", "data-active"]) {
      const val = targetBtn.getAttribute?.(attr) ?? wrapper?.getAttribute?.(attr);
      const sibVal = siblingBtn?.getAttribute?.(attr) ?? sibWrapper?.getAttribute?.(attr);
      if (val === "true") return true;
      if (val === "false" && sibVal === "true") return false;
    }

    if (hasActiveClassToken(targetBtn) || hasActiveClassToken(wrapper) || hasActiveClassToken(targetBtn.parentElement)) {
      return true;
    }
    if (
      siblingBtn &&
      (hasActiveClassToken(siblingBtn) || hasActiveClassToken(sibWrapper) || hasActiveClassToken(siblingBtn.parentElement))
    ) {
      return false;
    }

    if (siblingBtn && typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      const targetBg = String(window.getComputedStyle(targetBtn).backgroundColor || "").replace(/\s+/g, "").toLowerCase();
      const sibBg = String(window.getComputedStyle(siblingBtn).backgroundColor || "").replace(/\s+/g, "").toLowerCase();
      const isTrans = (bg) => !bg || bg === "transparent" || bg === "rgba(0,0,0,0)" || bg === "rgba(0,0,0,0.0)";
      if (!isTrans(targetBg) && isTrans(sibBg)) return true;
      if (isTrans(targetBg) && !isTrans(sibBg)) return false;
    }
    return false;
  }

  function getActiveChatMode() {
    const { chat, task } = findChatModeControls();
    if (!chat && !task) return null;
    if (task && isModeButtonActive(task.el, chat?.el || null)) return "task";
    if (chat && isModeButtonActive(chat.el, task?.el || null)) return "chat";
    const composer = queryFirstVisible(SELECTORS.composer);
    const ph = String(composer?.getAttribute?.("data-placeholder") || composer?.getAttribute?.("aria-label") || "");
    if (/describe a task|描述.*任务/i.test(ph)) return "task";
    return null;
  }

  function dispatchPointerClick(el) {
    if (!el) return;
    try {
      if (typeof PointerEvent === "function" && typeof MouseEvent === "function") {
        const box = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : { left: 0, top: 0, width: 10, height: 10 };
        const init = {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: box.left + box.width / 2,
          clientY: box.top + box.height / 2,
          button: 0,
        };
        el.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "mouse", isPrimary: true, buttons: 1 }));
        el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
        el.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerType: "mouse", isPrimary: true, buttons: 0 }));
        el.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));
      }
    } catch {
      // fall through to native click
    }
    if (typeof el.click === "function") el.click();
  }

  async function setChatMode(requestedMode) {
    const targetMode = String(requestedMode || "").trim().toLowerCase();
    if (targetMode !== "chat" && targetMode !== "task") {
      throw new Error(`Unsupported chat mode "${requestedMode}". Expected "chat" or "task".`);
    }
    if (!isOnAppPage()) {
      throw new Error(
        `TASK_MODE_UNAVAILABLE: Current Gemini page ("${window.location.href}") is not an /app page. Refusing to silently fall back to Chat mode.`,
      );
    }

    const found = await waitForUi(() => {
      const controls = findChatModeControls();
      const target = targetMode === "task" ? controls.task : controls.chat;
      return target ? controls : null;
    }, 5000);

    const targetEntry = found ? (targetMode === "task" ? found.task : found.chat) : null;
    const siblingEntry = found ? (targetMode === "task" ? found.chat : found.task) : null;

    if (!targetEntry) {
      const currentControls = findChatModeControls();
      throw new Error(
        `TASK_MODE_UNAVAILABLE: Could not find "${targetMode}" toggle pill on /app (url=${window.location.href}, observed=${JSON.stringify(currentControls.observed)}). Refusing to silently fall back to Chat mode.`,
      );
    }

    const confirmActive = () => {
      const live = findChatModeControls();
      const curTarget = targetMode === "task" ? live.task : live.chat;
      const curSibling = targetMode === "task" ? live.chat : live.task;
      if (!curTarget) return false;
      const targetActive = isModeButtonActive(curTarget.el, curSibling?.el || null);
      const siblingActive = curSibling ? isModeButtonActive(curSibling.el, curTarget.el) : false;
      return targetActive && !siblingActive;
    };

    if (confirmActive()) {
      return {
        mode: targetMode,
        verified: true,
        alreadyActive: true,
        matchedLabel: targetEntry.label,
      };
    }

    dispatchPointerClick(targetEntry.el);
    nudgeHiddenTimeline();
    let verified = Boolean(await waitForUi(confirmActive, 2500));
    if (!verified) {
      const retryControls = findChatModeControls();
      const retryTarget = targetMode === "task" ? retryControls.task : retryControls.chat;
      if (retryTarget && typeof retryTarget.el.click === "function") {
        retryTarget.el.click();
        nudgeHiddenTimeline();
        verified = Boolean(await waitForUi(confirmActive, 2000));
      }
    }

    if (!verified) {
      const activeMode = getActiveChatMode();
      throw new Error(
        `TASK_MODE_SWITCH_FAILED: Clicked "${targetEntry.label}" but "${targetMode}" mode was not confirmed active (activeMode=${activeMode || "unknown"}). Refusing to silently fall back to Chat mode.`,
      );
    }

    await unthrottledSleep(350);
    return {
      mode: targetMode,
      verified: true,
      matchedLabel: targetEntry.label,
    };
  }

  async function handleTaskApproval(decision) {
    const action = decision === "deny" ? "deny" : "allow_once";
    const last = readTurnElements(SELECTORS.modelResponse).at(-1) || null;
    const card = findTaskApprovalCard(last);
    if (!card || !Array.isArray(card.buttons) || card.buttons.length === 0) {
      return { acted: false };
    }
    let chosen = null;
    if (action === "deny") {
      chosen = card.buttons.find((b) => b.kind === "deny") || null;
    } else {
      // Strictly prefer "Allow once" -> plain "Allow/Approve"; NEVER auto-click "Always allow".
      chosen =
        card.buttons.find((b) => b.kind === "allow_once") ||
        card.buttons.find((b) => b.kind === "allow") ||
        null;
    }
    if (!chosen || !isButtonEnabledAndVisible(chosen.el)) {
      return { acted: false };
    }
    lastDomMutationPerfMs = performance.now();
    dispatchPointerClick(chosen.el);
    nudgeHiddenTimeline();
    await waitForUi(
      () => !isButtonEnabledAndVisible(chosen.el) || findTaskApprovalCard() === null,
      2000,
    );
    return { acted: true, buttonLabel: chosen.label };
  }

  async function wakeLazyModelPickerIfEmpty() {
    const composer = queryFirstVisible(SELECTORS.composer);
    if (!composer) return false;
    const isTextInput = composer.tagName === "TEXTAREA" || composer.tagName === "INPUT";
    const existing = normalizeText(
      isTextInput ? composer.value : composer.innerText || composer.textContent,
    );
    if (existing.length > 0) return false;

    const docRoot = document.documentElement;
    if (docRoot && typeof docRoot.setAttribute === "function" && typeof CustomEvent !== "undefined") {
      docRoot.setAttribute("data-gemini-mcp-prompt", " ");
      dispatchCrossWorldEvent("__gemini_mcp_inject_prompt");
      await nextUnthrottledTick();
      nudgeHiddenTimeline();
      if (docRoot.getAttribute("data-gemini-mcp-prompt-ok")) {
        docRoot.removeAttribute("data-gemini-mcp-prompt-ok");
        return true;
      }
      docRoot.removeAttribute("data-gemini-mcp-prompt");
    }
    if (isTextInput) {
      composer.focus?.();
      composer.value = " ";
      composer.dispatchEvent?.(new Event("input", { bubbles: true }));
      return true;
    }
    try {
      placeSelectionInEditor(composer, false);
      if (typeof document.execCommand === "function" && document.execCommand("insertText", false, " ")) {
        return true;
      }
    } catch {
      // ignore
    }
    if (typeof DataTransfer !== "undefined" && typeof ClipboardEvent !== "undefined") {
      const dt = new DataTransfer();
      dt.setData("text/plain", " ");
      composer.dispatchEvent?.(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
      return true;
    }
    return false;
  }

  async function clearLazyModelPickerWakeSpace() {
    const composer = queryFirstVisible(SELECTORS.composer);
    if (!composer) return;
    const isTextInput = composer.tagName === "TEXTAREA" || composer.tagName === "INPUT";
    const text = normalizeText(
      isTextInput ? composer.value : composer.innerText || composer.textContent,
    );
    if (text.length > 0) return;
    dispatchCrossWorldEvent("__gemini_mcp_clear_composer");
    await nextUnthrottledTick();
    if (isTextInput) {
      composer.value = "";
      composer.dispatchEvent?.(new Event("input", { bubbles: true }));
      return;
    }
    try {
      placeSelectionInEditor(composer, true);
      if (typeof document.execCommand === "function") {
        document.execCommand("delete", false);
      }
    } catch {
      // ignore
    }
  }

  async function openModelOverlay() {
    const hasEmptyComposer = Boolean(queryFirstVisible(SELECTORS.composer));
    let wokeComposerForPicker = false;
    let trigger = await waitForUi(findModelSwitcherTrigger, hasEmptyComposer ? 1500 : 22000);
    if (!trigger && hasEmptyComposer) {
      // Gemini Web boq_gemini-web-uiserver_20261215 lazily mounts <bard-mode-switcher>
      // on zero-state /app only after composer receives input. Wake it cleanly with a space.
      wokeComposerForPicker = await wakeLazyModelPickerIfEmpty();
      if (wokeComposerForPicker) {
        trigger = await waitForUi(findModelSwitcherTrigger, 4500);
      }
    }
    if (!trigger) {
      trigger = await waitForUi(findModelSwitcherTrigger, hasEmptyComposer ? 4000 : 0);
    }
    if (!trigger) {
      if (wokeComposerForPicker) await clearLazyModelPickerWakeSpace();
      throw new Error("Model switcher button was not found on the current Gemini page.");
    }
    const hasModelOptions = (menu) => Boolean(menu && readIndexedModelOptions(menu).length > 0);
    const readControlledMenu = () => {
      const id = trigger.getAttribute("aria-controls");
      const menu = id && document.getElementById(id);
      return hasModelOptions(menu) ? menu : null;
    };
    const readMenu = () => {
      const controlled = readControlledMenu();
      if (controlled) return controlled;
      for (const sel of SELECTORS.modelMenuOverlay) {
        for (const el of document.querySelectorAll(sel)) {
          if (hasModelOptions(el)) return el;
        }
      }
      return null;
    };
    const openMenu = readControlledMenu() ||
      (trigger.getAttribute("aria-expanded") === "true" || trigger.classList.contains("pressed")
        ? readMenu()
        : null);
    if (openMenu) return { trigger, overlay: openMenu, wokeComposerForPicker };
    trigger.click();
    nudgeHiddenTimeline();
    let overlay = await waitForUi(readMenu, 2000);
    if (!overlay) {
      trigger = findModelSwitcherTrigger() || trigger;
      trigger.click();
      nudgeHiddenTimeline();
      overlay = await waitForUi(readMenu, 2500);
    }
    if (overlay) return { trigger, overlay, wokeComposerForPicker };
    if (wokeComposerForPicker) await clearLazyModelPickerWakeSpace();
    throw new Error("Model switcher menu overlay did not open.");
  }

  function closeOverlayEscape() {
    const backdrop =
      typeof document.querySelector === "function"
        ? document.querySelector(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing")
        : null;
    if (backdrop && typeof backdrop.click === "function") {
      backdrop.click();
    }
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.body?.dispatchEvent?.(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  async function closeModelOverlay(trigger, overlay, wokeComposerForPicker = false) {
    const isMenuStillOpen = () =>
      Boolean(
        (overlay && (isVisible(overlay) || readIndexedModelOptions(overlay).length > 0)) ||
          (typeof document.querySelector === "function" &&
            document.querySelector(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing")),
      );
    try {
      if (!isMenuStillOpen()) return;
      closeOverlayEscape();
      nudgeHiddenTimeline();
      if (await waitForUi(() => !isMenuStillOpen(), 600)) return;
      if (
        trigger &&
        (trigger.getAttribute("aria-expanded") === "true" ||
          trigger.classList.contains("pressed") ||
          isMenuStillOpen())
      ) {
        trigger.click();
        nudgeHiddenTimeline();
        await waitForUi(() => !isMenuStillOpen(), 800);
      }
      if (isMenuStillOpen()) {
        closeOverlayEscape();
        nudgeHiddenTimeline();
        await waitForUi(() => !isMenuStillOpen(), 500);
      }
    } finally {
      if (wokeComposerForPicker) {
        await clearLazyModelPickerWakeSpace();
      }
    }
  }

  async function listModels() {
    const { trigger, overlay, wokeComposerForPicker } = await openModelOverlay();
    try {
      const triggerLabel = (trigger.textContent || "").replace(/\s+/g, " ").trim();
      const indexed = readIndexedModelOptions(overlay);
      const models = indexed.map(({ label, description, selected, disabled }) => ({
        label,
        ...(description ? { description } : {}),
        selected,
        disabled,
      }));
      const selectedFromMenu = models.find((m) => m.selected)?.label || null;
      return { currentModel: selectedFromMenu || triggerLabel || null, models };
    } finally {
      await closeModelOverlay(trigger, overlay, wokeComposerForPicker);
    }
  }

  const MODEL_ALIASES = {
    carbon: ["carbon", "4 carbon", "code & complex work", "代码和复杂工作"],
    "gemini-4-carbon": ["carbon", "4 carbon", "code & complex work", "代码和复杂工作"],
    "4-carbon": ["carbon", "4 carbon", "code & complex work", "代码和复杂工作"],
    "4 carbon": ["carbon", "4 carbon", "code & complex work", "代码和复杂工作"],
    "gemini-4-argon": ["carbon", "argon", "code & complex work", "代码和复杂工作"],
    "4-argon": ["carbon", "argon", "code & complex work", "代码和复杂工作"],
    "4 argon": ["carbon", "argon", "code & complex work", "代码和复杂工作"],
    argon: ["carbon", "argon", "code & complex work", "代码和复杂工作"],
    neon: ["neon", "4 neon", "deeper analysis", "更深入的分析"],
    "gemini-4-neon": ["neon", "4 neon", "deeper analysis", "更深入的分析"],
    "4-neon": ["neon", "4 neon", "deeper analysis", "更深入的分析"],
    "4 neon": ["neon", "4 neon", "deeper analysis", "更深入的分析"],
    "gemini-3.1-pro": ["neon", "deeper analysis", "pro"],
    "3.1-pro": ["neon", "deeper analysis", "pro"],
    hydrogen: ["hydrogen", "4 hydrogen", "everyday help", "日常帮助"],
    "gemini-4-hydrogen": ["hydrogen", "4 hydrogen", "everyday help", "日常帮助"],
    "4-hydrogen": ["hydrogen", "4 hydrogen", "everyday help", "日常帮助"],
    "4 hydrogen": ["hydrogen", "4 hydrogen", "everyday help", "日常帮助"],
    "gemini-3.6-flash": ["hydrogen", "everyday help", "fast"],
    auto: ["auto", "自动", "adapts to your needs"],
    "gemini-auto": ["auto", "自动", "adapts to your needs"],
  };

  function resolveModelQueryCandidates(requestedModel) {
    const raw = (requestedModel || "").trim().toLowerCase();
    if (!raw) return [];
    const stripped = raw.replace(/-(?:thinking(?:-(?:high|medium|low))?|high|medium|low|xhigh)$/i, "");
    const aliasTerms = MODEL_ALIASES[raw] || MODEL_ALIASES[stripped] || [];
    return Array.from(new Set([raw, ...(stripped !== raw ? [stripped] : []), ...aliasTerms]));
  }

  async function selectModel(requestedModel) {
    const query = (requestedModel || "").trim().toLowerCase();
    if (!query) throw new Error("Model name must be non-empty.");
    const queryCandidates = resolveModelQueryCandidates(requestedModel);
    const { trigger, overlay, wokeComposerForPicker } = await openModelOverlay();
    const previousModel = (trigger.textContent || "").replace(/\s+/g, " ").trim() || null;
    const options = readIndexedModelOptions(overlay);

    const exact = options.filter((o) => o.label.toLowerCase() === query);
    const directPartial =
      exact.length > 0
        ? exact
        : options.filter(
            (o) =>
              o.label.toLowerCase().includes(query) ||
              (o.description && o.description.toLowerCase().includes(query)),
          );
    const matches =
      directPartial.length > 0
        ? directPartial
        : options.filter((o) => {
            const hay = `${o.label} ${o.description || ""}`.toLowerCase();
            return queryCandidates.some((c) => hay.includes(c));
          });

    if (matches.length === 0) {
      await closeModelOverlay(trigger, overlay, wokeComposerForPicker);
      throw new Error(
        `Model "${requestedModel}" not found. Available models: ${options.map((o) => o.label).join(", ") || "(none)"}`,
      );
    }
    if (matches.length > 1) {
      await closeModelOverlay(trigger, overlay, wokeComposerForPicker);
      throw new Error(
        `Model "${requestedModel}" matched multiple options (${matches.map((m) => m.label).join(", ")}).`,
      );
    }

    const match = matches[0];
    if (match.disabled) {
      await closeModelOverlay(trigger, overlay, wokeComposerForPicker);
      throw new Error(`Model "${match.label}" is currently disabled/unavailable in Gemini App.`);
    }
    if (match.selected) {
      match.el.click();
      nudgeHiddenTimeline();
      await waitForUi(() => !isVisible(overlay) && readIndexedModelOptions(overlay).length === 0, 500);
      await closeModelOverlay(trigger, overlay, wokeComposerForPicker);
      return { previousModel, selectedModel: match.label };
    }

    match.el.click();
    nudgeHiddenTimeline();

    const expectedLower = match.label.toLowerCase();
    const expectedDescLower = (match.description || "").toLowerCase();
    const expectedTargets = Array.from(
      new Set([expectedLower, ...(expectedDescLower ? [expectedDescLower] : []), ...queryCandidates].filter((t) => t.length >= 2)),
    );
    const triggerMatchesSelection = () => {
      const liveTrigger = findModelSwitcherTrigger() || trigger;
      const rawText = (liveTrigger.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
      const strippedText = rawText.replace(/^gemini\s*/, "").trim();
      const ariaLabel = (liveTrigger.getAttribute("aria-label") || "").toLowerCase();
      const ariaCurrent = ariaLabel.includes("currently ")
        ? ariaLabel.split("currently ").pop()?.trim() || ""
        : "";
      for (const candidate of [rawText, strippedText, ariaCurrent]) {
        if (candidate.length < 2) continue;
        for (const target of expectedTargets) {
          if (candidate === target || candidate.includes(target) || target.includes(candidate)) {
            return true;
          }
        }
      }
      return false;
    };

    let confirmed = Boolean(await waitForUi(triggerMatchesSelection, 2500));
    if (!confirmed) {
      const { trigger: verifyTrigger, overlay: verifyOverlay, wokeComposerForPicker: verifyWoke } = await openModelOverlay();
      try {
        confirmed = readIndexedModelOptions(verifyOverlay).some(
          (opt) => opt.label.toLowerCase() === expectedLower && opt.selected,
        );
      } finally {
        await closeModelOverlay(verifyTrigger, verifyOverlay, verifyWoke);
      }
    }
    if (!confirmed) {
      if (wokeComposerForPicker) await clearLazyModelPickerWakeSpace();
      throw new Error(`Clicked model "${match.label}", but Gemini App did not confirm the selection.`);
    }
    // Wait briefly for Angular CDK to auto-close the menu after item click so we never click trigger twice and re-open it!
    await waitForUi(() => !isVisible(overlay) && readIndexedModelOptions(overlay).length === 0, 500);
    await closeModelOverlay(trigger, overlay, wokeComposerForPicker);
    return { previousModel, selectedModel: match.label };
  }

  function readActiveFeatureControls() {
    const controls = [];
    for (const selector of ACTIVE_FEATURE_CONTROLS) {
      for (const el of document.querySelectorAll(selector)) {
        if (isVisible(el) && !controls.some((control) => el.contains(control))) {
          controls.push(el);
        }
      }
    }
    return controls;
  }

  function featureControlLabel(el) {
    return normalizeText((el.getAttribute("aria-label") || "") + " " + (el.textContent || ""));
  }

  function readVisibleFeatureMenuItems() {
    const seen = new Set();
    const items = [];
    for (const overlay of document.querySelectorAll(FEATURE_MENU_OVERLAYS)) {
      for (const item of overlay.querySelectorAll(FEATURE_MENU_ITEMS)) {
        if (!seen.has(item) && isVisible(item)) {
          seen.add(item);
          items.push(item);
        }
      }
    }
    return items;
  }

  async function setFeature(feature) {
    const activeControls = readActiveFeatureControls();
    const isDefault = !feature || feature === "default";
    const pattern = FEATURE_PATTERNS[feature];
    if (!isDefault && !pattern) {
      throw new Error(`Unsupported feature "${feature}".`);
    }
    const matchesFeature = (el) => pattern.test(featureControlLabel(el));
    if (!isDefault && activeControls.some(matchesFeature)) {
      return { feature, activated: true };
    }
    for (const control of activeControls) {
      if (isVisible(control)) {
        control.click();
        nudgeHiddenTimeline();
      }
    }
    if (isDefault) return { feature: "default", activated: true };
    if (activeControls.length > 0) await unthrottledSleep(120);

    const directBtns = Array.from(
      document.querySelectorAll("toolbox-drawer button, [data-test-id='feature-chip'], button[data-feature], #composer-area button"),
    );
    const direct = directBtns.find((btn) =>
      isVisible(btn) && !activeControls.includes(btn) && matchesFeature(btn),
    );
    if (direct) {
      if (direct.getAttribute("aria-pressed") !== "true") {
        direct.click();
        nudgeHiddenTimeline();
        await unthrottledSleep(120);
      }
      return { feature, activated: true };
    }

    const toolsBtn = queryFirstVisible(SELECTORS.toolsDrawerButton);
    if (toolsBtn) {
      toolsBtn.click();
      nudgeHiddenTimeline();
      const match = await waitForUi(() => {
        const items = readVisibleFeatureMenuItems();
        const featureItem = items.find(matchesFeature);
        if (featureItem) return { item: featureItem, submenu: false };
        const more = items.find((el) => /\bmore\s*tools\b|更多工具/i.test(featureControlLabel(el)));
        return more ? { item: more, submenu: true } : null;
      }, 2500);
      let item = match?.item;
      if (match?.submenu) {
        match.item.click();
        nudgeHiddenTimeline();
        item = await waitForUi(() => readVisibleFeatureMenuItems().find(matchesFeature), 2500);
      }
      if (item) {
        item.click();
        nudgeHiddenTimeline();
        await unthrottledSleep(150);
        return { feature, activated: true };
      }
    }

    closeOverlayEscape();
    throw new Error(
      `Feature "${feature}" control was not found on the current Gemini page.`,
    );
  }

  function base64ToUint8Array(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function isToolsMenuOpen() {
    const candidates = document.querySelectorAll(
      'gem-popover menu, gem-popover gem-menu-item, gem-popover [role="menuitem"], gem-popover [role="menuitemcheckbox"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemcheckbox"]',
    );
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (
        el.getAttribute("role") === "menuitemradio" ||
        (typeof el.querySelector === "function" &&
          el.querySelector('[role="menuitemradio"], [data-test-id^="bard-mode-option-"]'))
      ) {
        continue;
      }
      return true;
    }
    return false;
  }

  async function uploadFiles(preparedFiles, observationSince) {
    const browserUpload = typeof observationSince === "number";
    if (!Array.isArray(preparedFiles) || preparedFiles.length === 0) return { uploaded: 0 };

    const isLiveGeminiHost = window.location?.hostname === "gemini.google.com";
    const fileBytes = browserUpload ? [] : preparedFiles.map((f) => ({
      name: f.name,
      mimeType: f.mimeType || "application/octet-stream",
      bytes: base64ToUint8Array(f.base64),
    }));
    const makeDataTransfer = () => {
      const dt = new DataTransfer();
      for (const f of fileBytes) {
        dt.items.add(new File([f.bytes], f.name, { type: f.mimeType }));
      }
      return dt;
    };

    const imageBatch = preparedFiles.every(f => f.mimeType?.toLowerCase().startsWith("image/"));
    if (isLiveGeminiHost && document.readyState) {
      dispatchCrossWorldEvent("__gemini_mcp_image_begin");
      await waitForUi(
        () =>
          document.readyState === "complete" &&
          Boolean(findModelSwitcherTrigger() || findChatModeControls().task || findChatModeControls().chat),
        7000,
      );
      await unthrottledSleep(imageBatch ? 900 : 350);
    }
    const expectedNames = preparedFiles.map((f) => f.name.toLowerCase());
    const PREVIEW_SHADOW_SKIP_RE = /^(SCRIPT|STYLE|MODEL-RESPONSE|USER-QUERY|BARD-SIDENAV|CONVERSATIONS-LIST)$/i;
    const taskFileBatch = isLiveGeminiHost && !imageBatch && getActiveChatMode() === "task";
    const COMPOSER_SCOPE_SEL = "uploader, xap-deferred-uploader, simplified-input-menu, input-area-v2, input-container, #composer-area";
    const EXCLUDED_CHIP_ANCESTOR_SEL = 'rich-textarea, [contenteditable="true"], textarea, user-query, model-response, bard-sidenav, conversations-list, [role="alert"], .error-message-banner, .error-banner, mat-error, [data-test-id*="error" i], .mat-mdc-snack-bar-label, [data-test-id="error-banner"], script, style, button.send-button, chat-spark-toggle, bard-mode-switcher';
    const UPLOAD_ERROR_TEXT_RE = /(?:failed\s+to\s+upload|upload\s+failed|could\s*n['’]?t\s+upload|unable\s+to\s+upload|cannot\s+upload|can['’]?t\s+upload|unsupported\s+(?:file|format)|file\s+(?:is\s+)?too\s+large|上传失败|无法上传|不能上传|不支持的文件|不支持的格式|文件过大)/i;
    const NON_IMAGE_ATTACHMENT_SEL = "gem-attachment";
    const NON_IMAGE_REMOVE_BTN_SEL = 'button[aria-label^="close " i], uploader-file-preview button[aria-label^="close " i], .file-preview-container button[aria-label^="close " i], button[aria-label*="Remove file" i], button[aria-label*="Remove attachment" i], [role="button"][aria-label*="Remove attachment" i], button[aria-label*="移除文件" i], button[aria-label*="移除附件"], [role="button"][aria-label*="移除附件"], button[aria-label*="Cancel upload" i], button[aria-label*="取消上传"], button[aria-label*="Delete attachment" i], button[aria-label*="删除附件"], button[aria-label*="Delete file" i], button[aria-label*="删除文件"]';
    const NON_IMAGE_REMOVE_SCOPE_SEL = "uploader-file-preview, uploader-file-preview-container, .file-preview-container, file-preview-container, .file-preview, gem-attachment, uploader, xap-deferred-uploader";
    const GENERIC_CLOSE_LABEL_RE = /^close\s+(?:menu|dialog|modal|drawer|sidebar|sidenav|sheet|panel|banner|toast|tooltip|popup|search|nav|navigation|settings|window|tab|popover|overlay)\b/i;
    const AREA_NOISE_TAGS = new Set(["back-to-bottom-fab", "condensed-tos-disclaimer", "gem-icon", "mat-icon", "div"]);
    const PRIORITY_AREA_TAG_RE = /upload|preview|attach|file|chip/i;
    const LEADING_FILE_BADGE_RE = /^(?:txt|pdf|csv|zip|docx?|xlsx?|pptx?|md|json|xml|html|rtf|png|jpe?g|webp|gif)/i;
    let lastShadowHostCount = 0;
    let selectedFileInputIndex = -1;

    const matchesExpectedFilename = (textLower, expectedLower) => {
      if (!textLower || !expectedLower) return false;
      if (textLower.includes(expectedLower)) return true;
      const stem = expectedLower.replace(/\.[^.]+$/, "");
      if (stem.length >= 2 && textLower.includes(stem)) return true;
      if (expectedLower.length > 20 && textLower.includes(expectedLower.slice(0, 16))) return true;
      if (expectedLower.length > 20 && /(?:\.{3}|…)/.test(textLower)) {
        const tokens = textLower.split(/[\s|,;:'"()\[\]{}]+/).filter(Boolean);
        for (const tok of tokens) {
          if (!/(?:\.{3}|…)/.test(tok)) continue;
          const parts = tok.split(/(?:\.{3}|…)/);
          if (parts.length !== 2) continue;
          const rawPrefix = parts[0];
          const suffix = parts[1];
          if (rawPrefix.length < 4 || suffix.length < 4) continue;
          const strippedPrefix = rawPrefix.replace(LEADING_FILE_BADGE_RE, "");
          const prefixes = strippedPrefix.length >= 6 && strippedPrefix !== rawPrefix
            ? [rawPrefix, strippedPrefix]
            : [rawPrefix];
          for (const prefix of prefixes) {
            if (
              (stem.length >= prefix.length + suffix.length &&
                stem.startsWith(prefix) &&
                stem.endsWith(suffix)) ||
              (expectedLower.length >= prefix.length + suffix.length &&
                expectedLower.startsWith(prefix) &&
                expectedLower.endsWith(suffix))
            ) {
              return true;
            }
          }
        }
      }
      return false;
    };

    const queryAllInOpenShadows = (root, selector, maxDepth = 6) => {
      const results = [];
      const visited = new Set();
      let shadowCount = 0;
      const walk = (node, depth) => {
        if (!node || depth > maxDepth || typeof node.querySelectorAll !== "function") return;
        let allEls = [];
        try {
          allEls = Array.from(node.querySelectorAll("*"));
        } catch {
          return;
        }
        for (const el of allEls) {
          if (PREVIEW_SHADOW_SKIP_RE.test(el?.tagName || "")) continue;
          const sr = el?.shadowRoot;
          if (!sr || visited.has(sr) || typeof sr.querySelectorAll !== "function") continue;
          visited.add(sr);
          shadowCount += 1;
          try {
            results.push(...Array.from(sr.querySelectorAll(selector)));
          } catch {
            // ignore
          }
          walk(sr, depth + 1);
        }
      };
      walk(root, 0);
      lastShadowHostCount = shadowCount;
      return results;
    };

    const collectOpenShadowEntries = (root, maxDepth = 6) => {
      const entries = [];
      const visited = new Set();
      const walk = (node, depth, inAllowedScope) => {
        if (!node || depth > maxDepth || typeof node.querySelectorAll !== "function") return;
        let allEls = [];
        try {
          allEls = Array.from(node.querySelectorAll("*"));
        } catch {
          return;
        }
        for (const el of allEls) {
          if (!el || PREVIEW_SHADOW_SKIP_RE.test(el?.tagName || "")) continue;
          if (typeof el.closest === "function" && el.closest(EXCLUDED_CHIP_ANCESTOR_SEL)) continue;
          const hostInScope =
            inAllowedScope ||
            Boolean(typeof el.matches === "function" && el.matches(COMPOSER_SCOPE_SEL)) ||
            Boolean(typeof el.closest === "function" && el.closest(COMPOSER_SCOPE_SEL));
          const sr = el?.shadowRoot;
          if (!sr || visited.has(sr) || typeof sr.querySelectorAll !== "function") continue;
          visited.add(sr);
          entries.push({ shadowRoot: sr, host: el, hostInScope });
          walk(sr, depth + 1, hostInScope);
        }
      };
      walk(root, 0, false);
      return entries;
    };

    const extractPreviewLabel = (el) => {
      const parts = [
        el.getAttribute("aria-label") || "",
        el.getAttribute("title") || "",
        el.textContent || "",
      ];
      if (typeof el.querySelectorAll === "function") {
        el.querySelectorAll("[aria-label], [title]").forEach((child) => {
          parts.push(child.getAttribute("aria-label") || "", child.getAttribute("title") || "");
        });
      }
      return parts.join(" ").replace(/\s+/g, " ").trim();
    };

    const hasErrorAncestorWithin = (el, scopeRoot) => {
      let cur = el;
      while (cur && cur !== scopeRoot) {
        if (typeof cur.matches === "function" && cur.matches(EXCLUDED_CHIP_ANCESTOR_SEL)) {
          return true;
        }
        const txt = String(cur.textContent || "").replace(/\s+/g, " ").trim();
        if (txt && txt.length <= 240 && UPLOAD_ERROR_TEXT_RE.test(txt)) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    };

    const findComposerScopedFilenameChips = (rootNode) => {
      if (imageBatch || expectedNames.length === 0 || typeof rootNode?.querySelectorAll !== "function") {
        return [];
      }
      const scopes = [];
      const seenScopes = new Set();
      const addScope = (sc) => {
        if (!sc || seenScopes.has(sc)) return;
        if (typeof sc.closest === "function" && sc.closest(EXCLUDED_CHIP_ANCESTOR_SEL)) return;
        seenScopes.add(sc);
        scopes.push(sc);
      };
      for (const sc of Array.from(rootNode.querySelectorAll(COMPOSER_SCOPE_SEL))) {
        addScope(sc);
      }
      const shadowEntries = collectOpenShadowEntries(rootNode);
      for (const { shadowRoot, hostInScope } of shadowEntries) {
        if (hostInScope) {
          addScope(shadowRoot);
        } else {
          for (const sc of Array.from(shadowRoot.querySelectorAll(COMPOSER_SCOPE_SEL))) {
            addScope(sc);
          }
        }
      }
      const matched = [];
      const seen = new Set();
      const visitScopeTree = (scopeRoot, node, depth, visitedShadows) => {
        if (!node || depth > 6 || typeof node.querySelectorAll !== "function") return;
        const candidates = [node, ...Array.from(node.querySelectorAll("*"))];
        for (const el of candidates) {
          if (!el || seen.has(el) || PREVIEW_SHADOW_SKIP_RE.test(el.tagName || "")) continue;
          if (typeof el.closest === "function" && el.closest(EXCLUDED_CHIP_ANCESTOR_SEL)) continue;
          const sr = el?.shadowRoot;
          if (sr && !visitedShadows.has(sr) && typeof sr.querySelectorAll === "function") {
            visitedShadows.add(sr);
            visitScopeTree(sr, sr, depth + 1, visitedShadows);
          }
          // Skip containers holding excluded nodes (e.g. [role="alert"], rich-textarea, error banners)
          // so a wrapper's aggregated textContent never leaks an excluded descendant's filename.
          if (typeof el.querySelector === "function" && el.querySelector(EXCLUDED_CHIP_ANCESTOR_SEL)) continue;
          if (!isVisible(el)) continue;
          const rawLabel = [
            el.getAttribute?.("aria-label") || "",
            el.getAttribute?.("title") || "",
            el.textContent || "",
          ]
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();
          if (!rawLabel || rawLabel.length > 200) continue;
          if (UPLOAD_ERROR_TEXT_RE.test(rawLabel) || hasErrorAncestorWithin(el, scopeRoot)) continue;
          const lower = rawLabel.toLowerCase();
          if (expectedNames.some((n) => matchesExpectedFilename(lower, n))) {
            seen.add(el);
            matched.push(el);
          }
        }
      };
      for (const sc of scopes) {
        visitScopeTree(sc, sc, 0, new Set());
      }
      // Keep innermost elements so an outer composer wrapper never masks distinct file chips.
      return matched.filter(
        (el) => !matched.some((other) => other !== el && typeof el.contains === "function" && el.contains(other)),
      );
    };

    const collectComposerAreaTags = () => {
      if (typeof document?.querySelectorAll !== "function") return "none";
      const priorityTags = new Set();
      const otherTags = new Set();
      const recordEl = (el) => {
        if (!el) return;
        if (typeof el.closest === "function" && el.closest("rich-textarea, model-response, user-query, bard-sidenav")) {
          return;
        }
        const tag = String(el.tagName || "").toLowerCase();
        if (!tag || AREA_NOISE_TAGS.has(tag)) return;
        const cls = typeof el.className === "string" ? el.className.toLowerCase() : "";
        if (PRIORITY_AREA_TAG_RE.test(tag) || PRIORITY_AREA_TAG_RE.test(cls)) {
          priorityTags.add(tag);
        } else if (tag.includes("-")) {
          otherTags.add(tag);
        }
      };
      const visitedShadows = new Set();
      const walkScope = (node, depth) => {
        if (!node || depth > 6 || typeof node.querySelectorAll !== "function") return;
        for (const el of Array.from(node.querySelectorAll("*"))) {
          recordEl(el);
          const sr = el?.shadowRoot;
          if (sr && !visitedShadows.has(sr) && typeof sr.querySelectorAll === "function") {
            visitedShadows.add(sr);
            walkScope(sr, depth + 1);
          }
        }
      };
      const scopes = Array.from(document.querySelectorAll(COMPOSER_SCOPE_SEL));
      for (const sc of scopes) {
        walkScope(sc, 0);
      }
      for (const { shadowRoot, hostInScope } of collectOpenShadowEntries(document)) {
        if (visitedShadows.has(shadowRoot)) continue;
        if (hostInScope) {
          visitedShadows.add(shadowRoot);
          walkScope(shadowRoot, 1);
        } else {
          for (const sc of Array.from(shadowRoot.querySelectorAll(COMPOSER_SCOPE_SEL))) {
            walkScope(sc, 1);
          }
        }
      }
      const merged = [...priorityTags, ...otherTags].slice(0, 32);
      return merged.length > 0 ? merged.join(",") : "none";
    };

    const summarizeScottyResources = () => {
      if (typeof performance?.getEntriesByType !== "function") return "none";
      const entries = performance
        .getEntriesByType("resource")
        .filter((r) => typeof r?.name === "string" && r.name.includes("google.com/upload/"));
      if (entries.length === 0) return "none";
      return entries
        .slice(0, 6)
        .map((r) => {
          let host = "unknown";
          try {
            host = new URL(r.name).host || "unknown";
          } catch {
            // ignore
          }
          const status = typeof r.responseStatus === "number" ? r.responseStatus : "na";
          const bytes = typeof r.encodedBodySize === "number" ? r.encodedBodySize : "na";
          const ms = typeof r.duration === "number" ? Math.round(r.duration) : "na";
          const hasId = r.name.includes("upload_id=") ? 1 : 0;
          return `${host}:s=${status}:b=${bytes}:ms=${ms}:id=${hasId}`;
        })
        .join(";");
    };

    const summarizeFileInputs = (pickedIdx) => {
      if (typeof document?.querySelectorAll !== "function") return "none";
      const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
      if (inputs.length === 0) return "none";
      const menuOpen = isToolsMenuOpen();
      return inputs
        .slice(0, 10)
        .map((inp, idx) => {
          const accept = (inp.getAttribute?.("accept") || "none").replace(/\s+/g, "").slice(0, 40) || "none";
          const parentTag = String(inp.parentElement?.tagName || "none").toLowerCase();
          const inMenu = Boolean(
            typeof inp.closest === "function" &&
              inp.closest("simplified-input-menu, gem-popover, .cdk-overlay-container") &&
              menuOpen,
          );
          return `${idx}${idx === pickedIdx ? "*" : ""}:accept=${accept}:parent=${parentTag}:menu=${inMenu ? 1 : 0}`;
        })
        .join(";");
    };

    const summarizeStemHits = () => {
      const rootBody = document?.body || document;
      if (!rootBody || typeof rootBody.querySelectorAll !== "function" || expectedNames.length === 0) {
        return "none";
      }
      const matched = [];
      const seen = new Set();
      const visit = (node, depth, visitedShadows) => {
        if (!node || depth > 6 || typeof node.querySelectorAll !== "function") return;
        for (const el of Array.from(node.querySelectorAll("*"))) {
          if (!el || seen.has(el) || /^(SCRIPT|STYLE)$/i.test(el.tagName || "")) continue;
          const sr = el?.shadowRoot;
          if (sr && !visitedShadows.has(sr) && typeof sr.querySelectorAll === "function") {
            visitedShadows.add(sr);
            visit(sr, depth + 1, visitedShadows);
          }
          const rawLabel = [
            el.getAttribute?.("aria-label") || "",
            el.getAttribute?.("title") || "",
            el.textContent || "",
          ]
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();
          if (!rawLabel || rawLabel.length > 300) continue;
          const lower = rawLabel.toLowerCase();
          if (expectedNames.some((n) => matchesExpectedFilename(lower, n))) {
            seen.add(el);
            matched.push(el);
          }
        }
      };
      visit(rootBody, 0, new Set());
      const leaves = matched.filter(
        (el) => !matched.some((other) => other !== el && typeof el.contains === "function" && el.contains(other)),
      );
      if (leaves.length === 0) return "none";
      return leaves
        .slice(0, 8)
        .map((el) => {
          const tag = String(el.tagName || "unknown").toLowerCase();
          const firstCls =
            typeof el.className === "string"
              ? el.className
                  .trim()
                  .split(/\s+/)[0]
                  ?.replace(/[^a-zA-Z0-9_-]/g, "")
                  .slice(0, 32) || ""
              : "";
          return `${tag}${firstCls ? `.${firstCls}` : ""}:vis=${isVisible(el) ? 1 : 0}`;
        })
        .join(";");
    };

    const readUploadPreviews = () => {
      const live = imageBatch && queryFirstVisible(SELECTORS.composer);
      const scope = live && (live.closest?.(".text-input-field") || live.closest?.("#composer-area") || live.closest?.("input-area-v2") || live.closest?.("input-container"));
      const container = scope || document;
      const previewSel = SELECTORS.uploadPreview.join(", ");
      const raw = Array.from(container.querySelectorAll(previewSel));
      if (raw.length === 0) {
        raw.push(...queryAllInOpenShadows(container, previewSel));
      }
      if (imageBatch) {
        // Gemini groups several tiles in one wrapper. Count distinct cards,
        // then use one remove button per image when the cards have no names.
        const cards = Array.from(container.querySelectorAll('uploader-file-preview, .file-preview, [data-test-id="file-preview"], .file-preview-container, .attachment-preview-wrapper > *'));
        const leaves = cards.filter(el => !cards.some(other => other !== el && el.contains(other)));
        const remove = Array.from(container.querySelectorAll('button[aria-label*="移除附件"], button[aria-label*="Remove attachment" i], [role="button"][aria-label*="移除附件"], [role="button"][aria-label*="Remove attachment" i]'));
        if (remove.length > leaves.length) return remove.map(el => ({el, label: el.getAttribute("aria-label") || ""}));
        if (leaves.length) raw.splice(0, raw.length, ...leaves);
      } else if (raw.length === 0) {
        const containerChildSel = "uploader-file-preview-container > *, .file-preview-container > *, file-preview-container > *";
        const childCandidates = Array.from(container.querySelectorAll(containerChildSel)).filter(
          (el) => !(typeof el.matches === "function" && el.matches("mat-progress-spinner, .loading-spinner")),
        );
        if (childCandidates.length > 0) {
          raw.push(...childCandidates);
        } else {
          const wrapperSel = "uploader-file-preview-container, .file-preview-container, file-preview-container";
          const wrappers = Array.from(container.querySelectorAll(wrapperSel));
          if (wrappers.length > 0) {
            raw.push(...wrappers);
          } else {
            raw.push(...findComposerScopedFilenameChips(container));
          }
        }
      }
      const topLevel = raw.filter(
        (el, _, arr) => !arr.some((other) => other !== el && typeof other.contains === "function" && other.contains(el)),
      );
      if (!imageBatch) {
        // Gemini wraps multiple <gem-attachment> chips & close buttons inside a single <uploader-file-preview>.
        // Prefer distinct child attachment items or scoped remove/close buttons when more numerous than topLevel.
        const shadowEntries = collectOpenShadowEntries(container);
        const attachSet = new Set();
        const removeSet = new Set();
        const acceptAttach = (el) => {
          if (!el || (typeof el.closest === "function" && el.closest(EXCLUDED_CHIP_ANCESTOR_SEL))) return;
          attachSet.add(el);
        };
        const acceptRemove = (el, inComposerShadow) => {
          if (!el || (typeof el.closest === "function" && el.closest(EXCLUDED_CHIP_ANCESTOR_SEL))) return;
          const aria = el.getAttribute?.("aria-label") || "";
          if (GENERIC_CLOSE_LABEL_RE.test(aria.trim())) return;
          const scoped =
            inComposerShadow ||
            Boolean(typeof el.closest === "function" && el.closest(NON_IMAGE_REMOVE_SCOPE_SEL));
          if (!scoped) return;
          removeSet.add(el);
        };
        for (const el of Array.from(container.querySelectorAll(NON_IMAGE_ATTACHMENT_SEL))) {
          acceptAttach(el);
        }
        for (const el of Array.from(container.querySelectorAll(NON_IMAGE_REMOVE_BTN_SEL))) {
          acceptRemove(el, false);
        }
        for (const { shadowRoot, hostInScope } of shadowEntries) {
          for (const el of Array.from(shadowRoot.querySelectorAll(NON_IMAGE_ATTACHMENT_SEL))) {
            acceptAttach(el);
          }
          for (const el of Array.from(shadowRoot.querySelectorAll(NON_IMAGE_REMOVE_BTN_SEL))) {
            acceptRemove(el, hostInScope);
          }
        }
        const attachAll = Array.from(attachSet);
        const attachLeaves = attachAll.filter(
          (el) => !attachAll.some((other) => other !== el && typeof el.contains === "function" && el.contains(other)),
        );
        const removeBtns = Array.from(removeSet);
        if (attachLeaves.length > topLevel.length && attachLeaves.length >= removeBtns.length) {
          return attachLeaves.map((el) => ({ el, label: extractPreviewLabel(el) }));
        }
        if (removeBtns.length > topLevel.length) {
          return removeBtns.map((el) => ({ el, label: extractPreviewLabel(el) }));
        }
      }
      return topLevel.map((el) => ({ el, label: extractPreviewLabel(el) }));
    };

    const countCompletedScottyUploads = () => {
      if (typeof performance?.getEntriesByType !== "function") return 0;
      return performance
        .getEntriesByType("resource")
        .filter((r) =>
          typeof r.name === "string" && r.name.includes("google.com/upload/") && r.name.includes("upload_id=") &&
          (!browserUpload || r.startTime >= observationSince) &&
          // A completed timing is not a successful upload when HTTP failure is visible.
          !(taskFileBatch && r.responseStatus >= 400 && r.responseStatus < 600)
        )
        .length;
    };
    if (!browserUpload && isLiveGeminiHost && typeof performance?.clearResourceTimings === "function") {
      try {
        performance.clearResourceTimings();
      } catch {
        // ignore
      }
    }
    const initialScottyUploads = !browserUpload && isLiveGeminiHost ? countCompletedScottyUploads() : 0;
    const initialPreviewCount = browserUpload ? 0 : readUploadPreviews().length;
    const initialBanner = findVisibleBannerText();
    const hasNonImageUploadError = () => {
      const banner = findVisibleBannerText();
      return Boolean(
        banner &&
          (UPLOAD_ERROR_TEXT_RE.test(banner) ||
            (banner !== initialBanner &&
              /failed|error|unable|cannot|can['’]?t|unsupported|limit|too\s+large|失败|错误|无法|不支持|过大|超出/i.test(
                banner,
              ))),
      );
    };
    const hasUploadError = () => {
      const banner = findVisibleBannerText();
      return Boolean(banner && (banner !== initialBanner || /failed|error|失败|错误/i.test(banner)));
    };
    const arePreviewsConfirmed = () => {
      const current = readUploadPreviews();
      if (imageBatch) {
        if (initialPreviewCount || current.length !== expectedNames.length) return false;
        for (const {el} of current) {
          const thumb = el.querySelector?.('img[loading="lazy"]');
          if (thumb && thumb.loading === "lazy") thumb.loading = "eager";
        }
        const pending = [...expectedNames];
        for (const {el, label} of current) {
          const text = label.toLowerCase();
          const index = pending.findIndex(n => text.includes(n) ||
            (n.length > 20 && text.includes(n.slice(0, 16)) && !/\.(?:jpe?g|webp|png|gif|avif|bmp)\b/i.test(text)));
          if (index >= 0) { pending.splice(index, 1); continue; }
          // Reject mismatched named files; an anonymous tile needs positive UI evidence.
          if (/\.(?:jpe?g|webp|png|gif|avif|bmp|pdf|txt)\b/i.test(text)) return false;
          if (!/(?:移除附件|移除文件|编辑图片|remove (?:attachment|file)|edit image)/i.test(text) &&
              !el.querySelector?.('img[src^="blob:"], img[src^="data:image/"]')) return false;
        }
        return true;
      }
      if (hasNonImageUploadError()) return false;
      if (current.length < initialPreviewCount + expectedNames.length) return false;
      const joined = current.map((p) => p.label.toLowerCase()).join(" | ");
      return expectedNames.every((n) => matchesExpectedFilename(joined, n));
    };

    const assignToInput = (input) => {
      const allInputs = Array.from(document.querySelectorAll?.('input[type="file"]') || []);
      const idx = allInputs.indexOf(input);
      if (idx >= 0) selectedFileInputIndex = idx;
      try {
        input.value = "";
      } catch {
        // ignore
      }
      input.files = makeDataTransfer().files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      if (input.getAttribute("data-gemini-mcp-temp-attached") === "1") {
        input.removeAttribute("data-gemini-mcp-temp-attached");
        input.removeAttribute("data-gemini-mcp-captured-input");
        input.remove();
      }
    };

    const allMedia = preparedFiles.every(
      (f) =>
        /^(image|video)\//i.test(f.mimeType || "") ||
        /\.(png|jpe?g|gif|webp|bmp|svg|mp4|webm|mov)$/i.test(f.name || ""),
    );
    const pickBestFileInput = () => {
      const captured = document.querySelector?.('input[data-gemini-mcp-captured-input="1"]');
      if (captured) return captured;
      const directUploaderInputs = Array.from(
        document.querySelectorAll('uploader > input[type="file"]'),
      );
      if (directUploaderInputs.length > 0) {
        if (allMedia) {
          const mediaMatches = directUploaderInputs.filter((i) => /image|video/i.test(i.getAttribute("accept") || ""));
          return mediaMatches[mediaMatches.length - 1] || directUploaderInputs[directUploaderInputs.length - 1];
        }
        const docMatches = directUploaderInputs.filter(
          (i) => !/^(image\/\*,\s*video\/\*|image\/\*)$/i.test((i.getAttribute("accept") || "").trim()),
        );
        return docMatches[docMatches.length - 1] || directUploaderInputs[directUploaderInputs.length - 1];
      }
      for (const sel of SELECTORS.uploadFileInput) {
        const candidates = Array.from(document.querySelectorAll(sel));
        const nonDead = candidates.find(
          (i) => !(typeof i.closest === "function" && i.closest("images-files-uploader")),
        );
        if (nonDead) return nonDead;
        if (!isLiveGeminiHost && candidates[0]) return candidates[0];
      }
      return null;
    };

    const closeOpenToolsMenu = (btn) => {
      if (isToolsMenuOpen()) {
        (btn || queryFirstVisible(SELECTORS.toolsDrawerButton))?.click();
      } else {
        closeOverlayEscape();
      }
      nudgeHiddenTimeline();
    };

    const root = document.documentElement;
    const hasMainHook = root?.getAttribute("data-gemini-mcp-hook-ready") === "1";
    const triggerMainUpload = (mode) => {
      if (!hasMainHook || !root) return false;
      let candidateIdx = -1;
      if (mode === "input") {
        const allInputs = Array.from(document.querySelectorAll?.('input[type="file"]') || []);
        candidateIdx = allInputs.indexOf(pickBestFileInput());
      }
      root.removeAttribute("data-gemini-mcp-upload-ok");
      root.setAttribute("data-gemini-mcp-upload-mode", mode);
      // Document capture handles the command. Do not bubble to an older
      // window listener or retry if the first handler consumed the mode.
      const evtInit = { bubbles: false, composed: true };
      root.dispatchEvent?.(new CustomEvent("__gemini_mcp_upload_files", evtInit));
      if (root.getAttribute("data-gemini-mcp-upload-mode") === mode) {
        window.dispatchEvent(new CustomEvent("__gemini_mcp_upload_files"));
      }
      const ok = Boolean(root.getAttribute("data-gemini-mcp-upload-ok"));
      if (ok && mode === "input" && candidateIdx >= 0) {
        selectedFileInputIndex = candidateIdx;
      }
      return ok;
    };

    // Gemini 4 lazily mounts the active composer's <uploader> inside <simplified-input-menu> only while
    // Upload & tools is open. Always open it on upload (even if stale <uploader> inputs from a prior SPA
    // route still exist in the DOM) so we attach to the live composer's UploaderComponent!
    let openedToolsBtn = browserUpload ? queryFirstVisible(SELECTORS.toolsDrawerButton) : null;
    const editor = imageBatch && queryFirstVisible(SELECTORS.composer);
    const activeArea = editor && editor.closest?.("input-area-v2, input-container, #composer-area");
    const imageEditor = activeArea && typeof ClipboardEvent === "function" && editor;
    if (!browserUpload && !imageEditor && document.querySelector?.("simplified-input-menu")) {
      const toolsBtn = queryFirstVisible(SELECTORS.toolsDrawerButton);
      if (toolsBtn) {
        openedToolsBtn = toolsBtn;
        const prevInputCount = document.querySelectorAll('uploader > input[type="file"]').length;
        if (!isToolsMenuOpen()) {
          toolsBtn.click();
          nudgeHiddenTimeline();
        }
        const mounted = await waitForUi(
          () =>
            document.querySelectorAll('uploader > input[type="file"]').length > prevInputCount ||
            (isToolsMenuOpen() && document.querySelectorAll('uploader > input[type="file"]').length > 0),
          1500,
        );
        if (!mounted && !isToolsMenuOpen()) {
          toolsBtn.click();
          nudgeHiddenTimeline();
          await waitForUi(
            () => document.querySelectorAll('uploader > input[type="file"]').length > 0,
            2000,
          );
        }
      }
    }

    try {
      if (imageBatch && initialPreviewCount) throw new Error("Existing image previews in composer; refusing to mix attachments.");
      let attached = browserUpload;
      // Once a batch is dispatched, a missing filename or a slow thumbnail is
      // not evidence that the upload failed. Never replay it on another input.
      const hasUploadActivity = () =>
        Boolean(
          isLiveGeminiHost &&
            (countCompletedScottyUploads() > initialScottyUploads ||
              document.querySelector?.(SELECTORS.uploadSpinner.join(", ")) ||
              hasAnyVisible(SELECTORS.uploadSpinner)),
        );
      // Never spray duplicate uploads across fallback inputs/drop targets once
      // Scotty or a spinner proves the current file batch was already accepted.
      const canSend = () => !browserUpload && !(imageBatch && attached) && !hasUploadActivity() && !arePreviewsConfirmed();
      if (!browserUpload && imageEditor) {
        placeSelectionInEditor(imageEditor, false);
        await nextUnthrottledTick();
        const handled = !imageEditor.dispatchEvent(new ClipboardEvent("paste", {
          clipboardData: makeDataTransfer(), bubbles: true, cancelable: true, composed: true,
        }));
        attached = handled || Boolean(await waitForUi(() => readUploadPreviews().length ||
          document.querySelector(SELECTORS.uploadSpinner.join(", ")) ||
          countCompletedScottyUploads() > initialScottyUploads, 1500));
      }
      if (!attached && hasMainHook) {
        // Primary live path: construct File & DataTransfer directly in MAIN world (bypassing Blink Isolated World boundary)
        if (triggerMainUpload("input")) {
          attached = true;
          await waitForUi(arePreviewsConfirmed, 3500);
        }
        if (canSend() && triggerMainUpload("drop")) {
          attached = true;
          await waitForUi(arePreviewsConfirmed, 3500);
        }
      }

      const directInput = canSend() ? pickBestFileInput() : null;
      if (directInput) {
        assignToInput(directInput);
        attached = true;
        await waitForUi(arePreviewsConfirmed, isLiveGeminiHost ? 4000 : 600);
      }

      // Strategy 2: Silently click Gemini's "+" upload trigger + "Upload files" while
      // MAIN-world page-awake.js intercepts HTMLInputElement.prototype.click (zero OS dialog!)
      if (canSend() && hasMainHook) {
        const trigger = queryFirstVisible(SELECTORS.uploadTrigger);
        if (trigger) {
          root.setAttribute("data-gemini-mcp-intercept-file", "1");
          try {
            if (!isToolsMenuOpen()) {
              openedToolsBtn = openedToolsBtn || trigger;
              trigger.click();
              nudgeHiddenTimeline();
              await unthrottledSleep(180);
            }

            let localItem = queryFirstVisible(SELECTORS.uploadLocalMenuItem);
            if (!localItem) {
              const menuCandidates = Array.from(
                document.querySelectorAll(
                  'gem-popover gem-menu-item, gem-popover [role="menuitem"], gem-popover button, ' +
                  '.cdk-overlay-container gem-menu-item, .cdk-overlay-container [role="menuitem"], ' +
                  '.cdk-overlay-container button, menu button',
                ),
              );
              localItem =
                menuCandidates.find(
                  (el) =>
                    isVisible(el) &&
                    /upload\s*files?|local|上传文件|本地文件/i.test(
                      `${el.getAttribute("aria-label") || ""} ${el.textContent || ""}`,
                    ),
                ) || null;
            }
            if (localItem) {
              localItem.click();
              nudgeHiddenTimeline();
              await unthrottledSleep(180);
            }

            const captured = await waitForUi(() => pickBestFileInput(), 1500);
            if (captured) {
              if (!triggerMainUpload("input")) {
                assignToInput(captured);
              }
              attached = true;
              await waitForUi(arePreviewsConfirmed, isLiveGeminiHost ? 4500 : 600);
            }
          } finally {
            root.removeAttribute("data-gemini-mcp-intercept-file");
          }
        }
      }

      // Strategy 3: Clipboard paste + fresh-DataTransfer drag-and-drop fallback
      if (canSend()) {
        const composer = queryFirstVisible(SELECTORS.composer);
        if (composer && typeof ClipboardEvent !== "undefined") {
          composer.dispatchEvent(
            new ClipboardEvent("paste", {
              clipboardData: makeDataTransfer(),
              bubbles: true,
              cancelable: true,
            }),
          );
          attached = true;
          await waitForUi(arePreviewsConfirmed, isLiveGeminiHost ? 2000 : 300);
        }
      }

      if (canSend() && typeof DragEvent !== "undefined") {
        if (!triggerMainUpload("drop")) {
          const dropTarget =
            document.querySelector?.("[xapfileselectordropzone]") ||
            document.querySelector?.(".text-input-field") ||
            document.querySelector?.("xap-deferred-uploader") ||
            document.querySelector?.("uploader") ||
            document.querySelector?.("input-area-v2") ||
            queryFirstVisible(SELECTORS.composer);
          if (dropTarget) {
            for (const evtName of ["dragenter", "dragover"]) {
              dropTarget.dispatchEvent(
                new DragEvent(evtName, {
                  dataTransfer: makeDataTransfer(),
                  bubbles: true,
                  cancelable: true,
                }),
              );
            }
            await nextUnthrottledTick();
            dropTarget.dispatchEvent(
              new DragEvent("drop", {
                dataTransfer: makeDataTransfer(),
                bubbles: true,
                cancelable: true,
              }),
            );
            attached = true;
          }
        } else {
          attached = true;
        }
      }

      if (!attached) {
        throw new Error("Could not find file input or composer drop target for upload.");
      }

      if (imageBatch && openedToolsBtn && isToolsMenuOpen()) {
        closeOpenToolsMenu(openedToolsBtn);
        await waitForUi(() => !isToolsMenuOpen(), 1500);
      }
      // Image tiles may be anonymous. Allow time for rendering, not another upload.
      const previewTimeoutMs = imageBatch
        ? 15000
        : isLiveGeminiHost
          ? hasUploadActivity()
            ? 10000
            : 6000
          : 4000;
      const confirmed = Boolean(await waitForUi(arePreviewsConfirmed, previewTimeoutMs));
      if (!confirmed) {
        const seenLabels = readUploadPreviews().map((p) => p.label).join(";") || "none";
        const fileInputCount = document.querySelectorAll?.('input[type="file"]')?.length ?? 0;
        const scottyDelta = isLiveGeminiHost ? countCompletedScottyUploads() - initialScottyUploads : 0;
        const banner = findVisibleBannerText() || "none";
        const nameInArea = findComposerScopedFilenameChips(document).length > 0 ? 1 : 0;
        const areaTags = collectComposerAreaTags();
        const scottyInfo = isLiveGeminiHost ? summarizeScottyResources() : "none";
        const inputInfo = summarizeFileInputs(selectedFileInputIndex);
        const stemHits = summarizeStemHits();
        throw new Error(
          `Timed out waiting for uploaded file preview(s): ${expectedNames.join(", ")} ` +
          `[initial=${initialPreviewCount}, count=${readUploadPreviews().length}, seen=${seenLabels}, inputs=${fileInputCount}, scotty=${scottyDelta}, hook=${hasMainHook ? 1 : 0}, banner=${banner}, nameInArea=${nameInArea}, shadow=${lastShadowHostCount}, areaTags=${areaTags}, scottyInfo=${scottyInfo}, pickedInput=${selectedFileInputIndex}, inputInfo=${inputInfo}, stemHits=${stemHits}]`,
        );
      }

      // Wait for upload spinners (<mat-progress-spinner class="loading-spinner"> has 0x0 custom-element box,
      // so check DOM presence!) and Scotty upload / gem-attachment-icon BEFORE closing Upload & tools!
      const uploadSpinnerSelector = SELECTORS.uploadSpinner.join(", ");
      const isUploadStillInProgress = () =>
        Boolean(document.querySelector?.(uploadSpinnerSelector)) ||
        hasAnyVisible(SELECTORS.uploadSpinner);

      const useStrictScottyWait = Boolean(
        document.readyState && (hasMainHook || browserUpload) && typeof performance?.getEntriesByType === "function",
      );
      const hasScottyCompletion = () =>
        countCompletedScottyUploads() >= initialScottyUploads + preparedFiles.length;
      // Do not substitute a preview icon for the existing network wait in Task.
      const hasUploadCompletion = () =>
        hasScottyCompletion() ||
        ((!taskFileBatch || !useStrictScottyWait) &&
          Boolean(document.querySelector?.(
            "uploader-file-preview .gem-attachment-icon, .file-preview-container .gem-attachment-icon",
          )));

      if (isLiveGeminiHost) {
        const scottyWaitOk = useStrictScottyWait
          ? Boolean(
              await waitForUi(
                () => !isUploadStillInProgress() && hasScottyCompletion(),
                18000,
              ),
            )
          : false;
        if (!scottyWaitOk) {
          await waitForUi(
            () => !isUploadStillInProgress() && hasUploadCompletion(),
            useStrictScottyWait ? 4000 : 20000,
          );
        }
        if (document.readyState) dispatchCrossWorldEvent("__gemini_mcp_image_refresh");
        await unthrottledSleep(imageBatch ? 1200 : 450);
      }
      const spinDeadline = Date.now() + (imageBatch ? 5000 : 25000);
      while (Date.now() < spinDeadline) {
        nudgeHiddenTimeline();
        if (!isUploadStillInProgress()) {
          if (isLiveGeminiHost) await unthrottledSleep(150);
          if (taskFileBatch) {
            if (hasNonImageUploadError()) throw new Error("UPLOAD_FAILED: Gemini reported a file upload failure.");
            if (isUploadStillInProgress()) continue;
            if (!hasUploadCompletion()) {
              throw new Error("UPLOAD_NOT_READY: Task attachment completion was not observed.");
            }
          }
          if (imageBatch && (!arePreviewsConfirmed() || isUploadStillInProgress() || hasUploadError())) {
            throw new Error("Image previews changed or upload failed before submission; refusing to submit.");
          }
          if (
            openedToolsBtn &&
            (isToolsMenuOpen() ||
              document.querySelector?.(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing"))
          ) {
            closeOpenToolsMenu(openedToolsBtn);
            await waitForUi(
              () =>
                !isToolsMenuOpen() &&
                !document.querySelector?.(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing"),
              2000,
            );
            if (isLiveGeminiHost && document.readyState) {
              dispatchCrossWorldEvent("__gemini_mcp_image_refresh");
              await unthrottledSleep(200);
            }
          }
          return { uploaded: preparedFiles.length };
        }
        await unthrottledSleep(150);
      }
      throw new Error("Timed out waiting for file upload spinner(s) to finish.");
    } finally {
      triggerMainUpload("clear");
      if (openedToolsBtn && isToolsMenuOpen()) {
        closeOpenToolsMenu(openedToolsBtn);
      }
    }
  }

  function placeSelectionInEditor(composer, selectAll) {
    if (typeof composer.focus === "function") composer.focus();
    if (typeof window.getSelection !== "function" || typeof document.createRange !== "function") return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (selectAll) {
      range.selectNodeContents(composer);
    } else {
      const targetNode = composer.querySelector("p") || composer;
      range.selectNodeContents(targetNode);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function isCandidateSendButton(el) {
    if (!isVisible(el)) return false;
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
    if (el.classList.contains("speech_dictation_mic_button")) return false;
    const aria = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("mattooltip") || ""}`;
    if (MIC_OR_STOP_RE.test(aria)) return false;
    if (el.querySelector('[data-mat-icon-name="mic"], [data-mat-icon-name="graphic_eq"], [data-mat-icon-name="stop"]')) {
      return false;
    }
    return true;
  }

  function findSendButton() {
    for (const sel of SELECTORS.sendButton) {
      const candidates = document.querySelectorAll(sel);
      for (const c of candidates) {
        if (isCandidateSendButton(c)) return c;
      }
    }
    return null;
  }

  function nextUnthrottledTick() {
    return new Promise((resolve) => {
      if (typeof MessageChannel !== "undefined") {
        const mc = new MessageChannel();
        mc.port1.onmessage = () => resolve();
        mc.port2.postMessage(null);
      } else {
        Promise.resolve().then(resolve);
      }
    });
  }

  async function submitPrompt(prompt, mode, foregroundTask) {
    const gate = inspectSession();
    if (
      gate.status === "needs_login" ||
      gate.status === "needs_human_verification" ||
      gate.status === "quota_limited"
    ) {
      return { gateSnapshot: gate };
    }

    const beforeProbe = probeStream();

    let composer = await waitForUi(() => queryFirstVisible(SELECTORS.composer), 10000);
    if (!composer) {
      throw new Error("Could not find visible Gemini prompt composer.");
    }

    const isLiveGeminiHost = window.location?.hostname === "gemini.google.com";
    if (isLiveGeminiHost) {
      if (
        document.readyState &&
        document.hidden &&
        document.documentElement?.getAttribute?.("data-gemini-image-render") !== "active"
      ) {
        dispatchCrossWorldEvent("__gemini_mcp_image_begin");
      }
      // Dismiss any lingering CDK menu/drawer backdrop before interacting with Quill
      if (typeof document.querySelector === "function" && document.querySelector(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing")) {
        closeOverlayEscape();
        await waitForUi(
          () => !document.querySelector?.(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing"),
          1500,
        );
      }
      // Wait for Gemini's session/model controller or /app Chat|Task toggle to hydrate on cold background tabs
      // (zero-state /app lazily mounts bard-mode-switcher only after prompt injection).
      await waitForUi(
        () => {
          if (findModelSwitcherTrigger()) return true;
          const modeBtns = findChatModeControls();
          return Boolean((modeBtns.task || modeBtns.chat) && document.readyState === "complete");
        },
        18000,
      );
      if (beforeProbe.userCount === 0 && beforeProbe.responseCount === 0 && document.readyState !== "complete") {
        await waitForUi(() => document.readyState === "complete", 4000);
      }
    }
    const expected = normalizeText(prompt);
    const collapsePromptWs = (s) => String(s || "").replace(/\s+/g, " ").trim();
    const expectedCollapsed = collapsePromptWs(expected);
    const isTextInput = () => composer.tagName === "TEXTAREA" || composer.tagName === "INPUT";
    const refreshComposer = () => {
      const live = queryFirstVisible(SELECTORS.composer);
      if (live) composer = live;
      return composer;
    };
    const readComposer = () => {
      refreshComposer();
      return normalizeText(
        isTextInput() ? composer.value : composer.innerText || composer.textContent,
      );
    };
    // Chromium renders Quill <p><br></p> blank lines with extra \n in .innerText; compare collapsed
    // whitespace as well so multiline prompts never trigger false mismatch + double-paste!
    const composerMatchesExpected = () => {
      const cur = readComposer();
      return (
        cur === expected ||
        (expectedCollapsed.length > 0 && collapsePromptWs(cur) === expectedCollapsed)
      );
    };
    const dispatchPastePrompt = () => {
      refreshComposer();
      placeSelectionInEditor(composer, false);
      const dt = new DataTransfer();
      dt.setData("text/plain", prompt);
      return !composer.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    if (isTextInput()) {
      composer.focus();
      composer.value = prompt;
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      const isQuillEditor = () =>
        Boolean(
          isLiveGeminiHost ||
            (typeof composer.closest === "function" && composer.closest("rich-textarea")),
        );
      const readRawComposer = () => {
        refreshComposer();
        const raw = String(
          isTextInput() ? composer.value : composer.innerText || composer.textContent || "",
        );
        return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n$/, "");
      };
      const clearComposerSafe = async () => {
        if (readRawComposer().length === 0) return;
        dispatchCrossWorldEvent("__gemini_mcp_clear_composer");
        await nextUnthrottledTick();
        if (readRawComposer().length === 0) {
          if (isLiveGeminiHost && document.readyState) {
            nudgeHiddenTimeline(true);
            await unthrottledSleep(150);
          }
          return;
        }
        placeSelectionInEditor(composer, true);
        if (typeof document.execCommand === "function") {
          document.execCommand("delete", false);
        }
        if (readRawComposer().length > 0 && !isQuillEditor()) {
          composer.innerHTML = "<p><br></p>";
          await nextUnthrottledTick();
        }
        if (isLiveGeminiHost && document.readyState) {
          nudgeHiddenTimeline(true);
          await unthrottledSleep(150);
        }
      };

      // Clear existing text safely without destroying Quill's Parchment __blot tree
      await clearComposerSafe();

      const docRoot = document.documentElement;
      if (docRoot && typeof docRoot.setAttribute === "function" && typeof CustomEvent !== "undefined") {
        docRoot.setAttribute("data-gemini-mcp-prompt", prompt);
        dispatchCrossWorldEvent("__gemini_mcp_inject_prompt");
        await nextUnthrottledTick();
        nudgeHiddenTimeline();
        const injectMode = docRoot.getAttribute("data-gemini-mcp-prompt-ok");
        if (injectMode === "quill_verified" || injectMode === "quill" || injectMode === "paste_async") {
          docRoot.removeAttribute("data-gemini-mcp-prompt-ok");
          await waitForUi(() => composerMatchesExpected() && Boolean(findSendButton()), 3000);
        } else {
          docRoot.removeAttribute("data-gemini-mcp-prompt");
        }
      }

      // Strategy 1: Synthetic ClipboardEvent("paste") — triggers Quill's USER text-change
      // and Angular's ControlValueAccessor! NEVER overwrite composer.innerHTML on Quill!
      if (!composerMatchesExpected()) {
        await clearComposerSafe();
        let pasteHandled = dispatchPastePrompt();
        if (!pasteHandled && isLiveGeminiHost) {
          for (let attempt = 0; attempt < 10 && !pasteHandled && !composerMatchesExpected(); attempt++) {
            await unthrottledSleep(140);
            nudgeHiddenTimeline();
            pasteHandled = dispatchPastePrompt();
          }
        }
        if (pasteHandled) {
          await waitForUi(() => composerMatchesExpected() && Boolean(findSendButton()), 6000);
        }
      }

      // Strategy 2: Native execCommand("insertText") ONLY if composer is empty (never append onto partial text!)
      if (!composerMatchesExpected() && readComposer().length === 0 && typeof document.execCommand === "function") {
        placeSelectionInEditor(composer, false);
        document.execCommand("insertText", false, prompt);
      }

      // Strategy 3: Paragraph-preserving DOM fallback ONLY for non-Quill test fixtures
      if (!composerMatchesExpected() && !isQuillEditor()) {
        const lines = prompt.replace(/\r\n/g, "\n").split("\n");
        const fragment = document.createDocumentFragment();
        for (const line of lines) {
          const p = document.createElement("p");
          if (line.length > 0) {
            p.textContent = line;
          } else {
            p.appendChild(document.createElement("br"));
          }
          fragment.appendChild(p);
        }
        composer.replaceChildren(fragment);
        composer.classList.remove("ql-blank");
        composer.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            cancelable: false,
            inputType: "insertFromPaste",
            data: prompt,
          }),
        );
        await nextUnthrottledTick();
      }
    }

    const actual = readComposer();
    if (!composerMatchesExpected()) {
      throw new Error(
        `Composer content mismatch after injection (expected ${expected.length} chars, got ${actual.length} chars).`,
      );
    }

    // Upload completion and menu dismissal can replace the submit element.
    // Wait for any lingering overlay/upload spinner to clear and stabilize on the live submit button.
    const findLiveSendButton = () => {
      refreshComposer();
      const scope = composer.closest?.("input-area-v2, input-container, #composer-area");
      const hasGemSendHost = Boolean(
        (scope && scope.querySelector?.("gem-icon-button.send-button")) ||
          document.querySelector?.("gem-icon-button.send-button"),
      );
      if (hasGemSendHost) {
        const submitSel = ['gem-icon-button.send-button.submit button:not([disabled]):not([aria-disabled="true"])'];
        const readySubmit =
          (scope && queryFirstVisible(submitSel, scope, isCandidateSendButton)) ||
          queryFirstVisible(submitSel, document, isCandidateSendButton);
        if (readySubmit) return readySubmit;
      }
      return (scope && queryFirstVisible(SELECTORS.sendButton, scope, isCandidateSendButton)) || findSendButton();
    };
    if (isLiveGeminiHost) {
      if (typeof document.querySelector === "function" && document.querySelector(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing")) {
        closeOverlayEscape();
        await waitForUi(
          () => !document.querySelector?.(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing"),
          1500,
        );
      }
      const spinnerSel = SELECTORS.uploadSpinner.join(", ");
      if (document.querySelector?.(spinnerSel) || hasAnyVisible(SELECTORS.uploadSpinner)) {
        await waitForUi(
          () => !document.querySelector?.(spinnerSel) && !hasAnyVisible(SELECTORS.uploadSpinner),
          5000,
        );
      }
    }
    let sendBtn = await waitForUi(findLiveSendButton, 4000);
    if (isLiveGeminiHost && sendBtn) {
      if (document.readyState) dispatchCrossWorldEvent("__gemini_mcp_image_refresh");
      nudgeHiddenTimeline(true);
      const settleStart = Date.now();
      let settleDeadline = settleStart + 4000;
      const maxSettleDeadline = settleStart + 6500;
      let prevBtn = sendBtn;
      let prevTop = Math.round(sendBtn.getBoundingClientRect?.()?.top ?? 0);
      while (Date.now() < settleDeadline) {
        await unthrottledSleep(400);
        nudgeHiddenTimeline();
        const nextBtn = findLiveSendButton();
        if (!nextBtn) {
          prevBtn = null;
          continue;
        }
        const nextTop = Math.round(nextBtn.getBoundingClientRect?.()?.top ?? 0);
        const gemHost = nextBtn.closest?.("gem-icon-button.send-button");
        if (
          gemHost &&
          !gemHost.classList?.contains?.("submit") &&
          settleDeadline < maxSettleDeadline
        ) {
          settleDeadline = Math.min(maxSettleDeadline, Date.now() + 2000);
        }
        const waitingForSubmitClass =
          Boolean(gemHost && !gemHost.classList?.contains?.("submit")) &&
          Date.now() + 1500 < settleDeadline;
        if (
          nextBtn === prevBtn &&
          nextTop === prevTop &&
          isCandidateSendButton(nextBtn) &&
          !waitingForSubmitClass
        ) {
          sendBtn = nextBtn;
          break;
        }
        prevBtn = nextBtn;
        prevTop = nextTop;
        sendBtn = nextBtn;
      }
      if (!sendBtn || !isCandidateSendButton(sendBtn)) {
        sendBtn = await waitForUi(findLiveSendButton, 4000);
      }
    }
    if (!sendBtn) {
      throw new Error("Send button did not become enabled/clickable.");
    }
    if (!composerMatchesExpected()) {
      throw new Error("Composer changed before sending. The prompt was not submitted.");
    }

    lastDomMutationPerfMs = performance.now();
    const hasSubmitted = () => {
      if (readTurnElements(SELECTORS.userQuery).length > beforeProbe.userCount ||
          readTurnElements(SELECTORS.modelResponse).length > beforeProbe.responseCount ||
          hasAnyVisible(SELECTORS.stopButton)) return true;
      const banner = findVisibleBannerText();
      return Boolean(banner && banner !== beforeProbe.bannerText && QUOTA_RE.test(banner));
    };
    const beforeHref = window.location?.href || "";
    const countStreamGenerateRequests = () => {
      if (typeof performance?.getEntriesByType !== "function") return 0;
      return performance
        .getEntriesByType("resource")
        .filter((r) => typeof r.name === "string" && /StreamGenerate/i.test(r.name))
        .length;
    };
    const initialStreamRequests = isLiveGeminiHost ? countStreamGenerateRequests() : 0;
    let foregroundEvidence = () => undefined;
    if (foregroundTask === true) {
      // A rendering lease can override the JavaScript property on this document.
      const nativeHidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden")?.get;
      if (nativeHidden?.call(document) !== false || !document.hasFocus()) {
        throw new Error("FOREGROUND_TASK_NOT_VISIBLE: Task document is not visibly focused before send.");
      }
      const scope = composer.closest("input-area-v2, input-container, #composer-area");
      const card = scope && queryFirstVisible(SELECTORS.uploadPreview, scope);
      const box = sendBtn.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const host = sendBtn.closest("gem-icon-button.send-button");
      const target = hit && (hit === sendBtn || sendBtn.contains(hit)) ? "button"
        : host && hit === host ? "host" : null;
      if (!target) {
        throw new Error("FOREGROUND_TASK_SEND_TARGET: The send control does not own its center point; no send dispatched.");
      }
      const yn = (value) => value ? "yes" : "no";
      foregroundEvidence = () => {
        const banner = findVisibleBannerText();
        return `[foreground=visible card=${yn(card)} hit=${target} requestTiming=${countStreamGenerateRequests() > initialStreamRequests ? "seen" : "unobserved"} user=${yn(readTurnElements(SELECTORS.userQuery).length > beforeProbe.userCount)} reply=${yn(readTurnElements(SELECTORS.modelResponse).length > beforeProbe.responseCount)} stop=${yn(hasAnyVisible(SELECTORS.stopButton))} pageError=${yn(banner && banner !== beforeProbe.bannerText)}]`;
      };
    }
    const hasMainEnterHook =
      document.documentElement?.getAttribute?.("data-gemini-mcp-hook-ready") === "1";

    // Some button implementations commit on pointerdown. Never refill the
    // editor or click again after an uncertain submission.
    const ready = () => !hasSubmitted() && composerMatchesExpected() && isCandidateSendButton(sendBtn);
    let dispatchAttempted = false;
    let clickDispatched = false;
    if (isLiveGeminiHost && typeof PointerEvent === "function" && typeof MouseEvent === "function") {
      const box = sendBtn.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, composed: true, view: window,
        pointerType: "mouse", isPrimary: true, pointerId: 1, button: 0,
        clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
        if (!ready()) break;
        dispatchAttempted = true;
        const EventType = type.startsWith("pointer") ? PointerEvent : MouseEvent;
        const accepted = sendBtn.dispatchEvent(new EventType(type, { ...init, buttons: type.endsWith("down") ? 1 : 0 }));
        if (accepted && type === "mousedown" && ready()) sendBtn.focus?.({preventScroll:true});
      }
      await nextUnthrottledTick();
    }
    if (!dispatchAttempted && !hasSubmitted() && composerMatchesExpected() && !isCandidateSendButton(sendBtn)) {
      const freshBtn = findLiveSendButton();
      if (freshBtn) sendBtn = freshBtn;
    }
    if (ready()) {
      dispatchAttempted = true;
      clickDispatched = true;
      sendBtn.click();
    }
    nudgeHiddenTimeline();
    if (isLiveGeminiHost) {
      let submitted = false;
      let enterFallbackFired = false;
      const hasLiveSendCandidate = () =>
        isCandidateSendButton(sendBtn) || Boolean(findLiveSendButton());
      if (document.readyState && hasMainEnterHook) {
        submitted = Boolean(await waitForUi(hasSubmitted, 4500));
        if (
          !submitted &&
          (mode !== "task" || !dispatchAttempted) &&
          composerMatchesExpected() &&
          (window.location?.href || "") === beforeHref &&
          countStreamGenerateRequests() === initialStreamRequests &&
          !hasAnyVisible(SELECTORS.stopButton) &&
          hasLiveSendCandidate()
        ) {
          enterFallbackFired = true;
          dispatchCrossWorldEvent("__gemini_mcp_image_refresh");
          refreshComposer();
          placeSelectionInEditor(composer, false);
          dispatchCrossWorldEvent("__gemini_mcp_press_enter");
          nudgeHiddenTimeline(true);
          submitted = Boolean(await waitForUi(hasSubmitted, 13500));
        } else if (!submitted) {
          submitted = Boolean(await waitForUi(hasSubmitted, 13500));
        }
      } else {
        submitted = Boolean(await waitForUi(hasSubmitted, 18000));
      }
      if (!submitted && mode === "task" && (dispatchAttempted || enterFallbackFired)) {
        // Resource timing does not establish that a request was never accepted.
        return {
          prevUserCount: beforeProbe.userCount,
          prevResponseCount: beforeProbe.responseCount,
          prevLastResponseHtmlLength: beforeProbe.lastHtmlLength,
          submissionUnconfirmed: true,
          ...(foregroundTask === true ? { foregroundEvidence: foregroundEvidence() } : {}),
          submissionObservation: {
            dispatch: enterFallbackFired ? "enter" : clickDispatched ? "click" : "pointer",
            streamTimingDelta: countStreamGenerateRequests() - initialStreamRequests,
          },
        };
      }
      if (!submitted && readComposer().length > 0) {
        const streamDelta = countStreamGenerateRequests() - initialStreamRequests;
        const btnHost = sendBtn?.closest?.("gem-icon-button.send-button");
        const btnState = !sendBtn
          ? "none"
          : `${sendBtn.isConnected ? "conn" : "det"}:${btnHost ? (btnHost.classList?.contains?.("submit") ? "submit" : "nosubmit") : "plain"}`;
        const banner = findVisibleBannerText() || "none";
        throw new Error(
          "Gemini composer did not submit the prompt in the background tab. No automatic replay. render=" +
            document.documentElement?.getAttribute?.("data-gemini-image-render") +
            ` [stream=${streamDelta}, enter=${enterFallbackFired ? 1 : 0}, hook=${hasMainEnterHook ? 1 : 0}, btn=${btnState}, dispatched=${dispatchAttempted ? 1 : 0}, hidden=${document.hidden ? 1 : 0}, focus=${typeof document.hasFocus === "function" && document.hasFocus() ? 1 : 0}, ml=${expected.includes("\n") ? 1 : 0}, len=${expected.length}, banner=${banner}]`,
        );
      }
    }

    // Keep delayed submissions pollable under the server's existing job lease.
    return {
      ...(foregroundTask === true ? { foregroundEvidence: foregroundEvidence() } : {}),
      prevUserCount: beforeProbe.userCount,
      prevResponseCount: beforeProbe.responseCount,
      prevLastResponseHtmlLength: beforeProbe.lastHtmlLength,
    };
  }

  async function confirmResearchPlan() {
    const btn = findResearchPlanButton();
    if (!btn) return { confirmed: false };
    lastDomMutationPerfMs = performance.now();
    btn.click();
    nudgeHiddenTimeline();
    const transitioned = await waitForUi(
      () =>
        !isVisible(btn) ||
        findResearchPlanButton() === null ||
        hasAnyVisible(SELECTORS.stopButton) ||
        hasAnyVisible(["deep-research-progress"]),
      1200,
    );
    return { confirmed: Boolean(transitioned || !btn.isConnected) };
  }

  async function stopGeneration() {
    const stopBtn = queryFirstVisible(SELECTORS.stopButton);
    if (!stopBtn) return { stopped: false };
    stopBtn.click();
    nudgeHiddenTimeline();
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      nudgeHiddenTimeline();
      if (!isVisible(stopBtn)) break;
      await unthrottledSleep(120);
    }
    return { stopped: true };
  }


  function markOrcaElement(el, mark) {
    if (!el || !/^[a-f0-9-]{36}$/.test(mark)) throw new Error("No identified Gemini element for Orca.");
    el.setAttribute("data-gemini-orca-target", mark);
    return `[data-gemini-orca-target="${mark}"]`;
  }

  async function orcaDigest(value) {
    const input = new TextEncoder().encode(String(value).replace(/\s+/g, " ").trim());
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
    return Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
  }

  function orcaFindPicker() {
    return queryFirstVisible(SELECTORS.uploadLocalMenuItem) ||
      Array.from(document.querySelectorAll('gem-popover gem-menu-item, [role="menu"] [role="menuitem"], [role="menu"] button'))
        .find(el => isVisible(el) && /upload\s*files?|上传文件|本地文件/i.test(
          `${el.getAttribute("aria-label") || ""} ${el.textContent || ""}`,
        ));
  }

  function orcaUploadTarget(mark) {
    const editor = queryFirstVisible(SELECTORS.composer);
    const scope = editor?.closest("input-area-v2, input-container, #composer-area");
    if (!scope) throw new Error("UPLOAD_COMPOSER_MISSING: The Gemini attachment composer was not found.");
    if (scope.querySelector(SELECTORS.uploadPreview.join(", "))) {
      throw new Error("UPLOAD_EXISTING_ATTACHMENT: The Bridge-owned composer already has an attachment.");
    }
    const picker = orcaFindPicker();
    if (picker) return { selector: markOrcaElement(picker, mark), since: performance.now() };
    const trigger = queryFirstVisible(SELECTORS.uploadTrigger, scope);
    if (!trigger) throw new Error("UPLOAD_TRIGGER_MISSING: The Gemini upload menu button was not found.");
    return { trigger: markOrcaElement(trigger, mark) };
  }

  async function orcaUploadPicker(mark) {
    const picker = await waitForUi(orcaFindPicker, 4000);
    if (!picker) throw new Error("UPLOAD_PICKER_MISSING: The local file choice was not found.");
    return { selector: markOrcaElement(picker, mark), since: performance.now() };
  }

  async function orcaPrepareSend(mode, digest) {
    if (mode === "task" && getActiveChatMode() !== "task") {
      throw new Error("TASK_MODE_SWITCH_FAILED: Task is not selected on the Orca page.");
    }
    const composer = queryFirstVisible(SELECTORS.composer);
    const text = composer?.value ?? composer?.innerText ?? "";
    if (!composer || await orcaDigest(text) !== digest) {
      throw new Error("The Orca composer did not retain the expected prompt.");
    }
    const scope = composer.closest("input-area-v2, input-container, #composer-area");
    const target = await waitForUi(() => (scope && queryFirstVisible(SELECTORS.sendButton, scope, isCandidateSendButton)) || findSendButton(), 4000);
    if (!target) throw new Error("The Gemini send button is not enabled.");
    const rect = target.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    const host = target.closest("gem-icon-button.send-button");
    if (!hit || !(target.contains(hit) || hit === host)) {
      throw new Error("The Gemini send button does not own the click point.");
    }
    const before = probeStream();
    return { x, y, before: { prevUserCount: before.userCount, prevResponseCount: before.responseCount,
      prevLastResponseHtmlLength: before.lastHtmlLength } };
  }

  async function orcaArtifactControls(index, pending, savedNames) {
    const turn = readTurnElements(SELECTORS.modelResponse)[index];
    if (!turn) return [];
    const names = new Set(savedNames);
    const keys = new Set();
    const controls = [];
    const cardSelector = [
      "generated-file", "artifact-card", "file-attachment", "remy-artifact-card", "spark-file-card", "download-card",
      ".file-card", ".artifact-card", '[data-test-id*="artifact" i]', '[data-test-id*="file-card" i]',
    ].join(", ");
    const readFilename = (value) => {
      const name = String(value || "").replace(/^(?:download(?:\s+file)?|下载)\s*[:：]?\s*/i, "").trim();
      return name && name.length <= 120 && !/[\\/\r\n]/.test(name) && ARTIFACT_FILE_EXT_RE.test(name) ? name : null;
    };
    for (const el of turn.querySelectorAll('a[href], button, [role="button"]')) {
      if (!isVisible(el) || el.disabled || el.getAttribute("aria-disabled") === "true" ||
          el.closest(ARTIFACT_EXCLUDED_CLOSEST)) continue;
      const card = el.closest(cardSelector);
      const label = el.getAttribute("aria-label") || el.getAttribute("title") || "";
      const explicitlyDownloads = el.hasAttribute("download") ||
        /^(?:download\b|下载)/i.test(label.trim()) ||
        /(?:^|-)download(?:-|$)/i.test(el.getAttribute("data-test-id") || "") ||
        Boolean(el.querySelector('[data-mat-icon-name="download"]'));
      const href = el.getAttribute("href") || el.getAttribute("data-download-url");
      let key = null;
      if (href) {
        const url = new URL(href, location.href);
        const trusted = url.origin === location.origin || ARTIFACT_HOST_RE.test(url.hostname);
        if (!trusted || !["https:", "blob:"].includes(url.protocol)) continue;
        key = await orcaDigest(url.href);
      }
      if (!explicitlyDownloads && !(key && Object.hasOwn(pending, key))) continue;
      const name =
        (key && pending[key]) || readFilename(el.getAttribute("download")) ||
        readFilename(el.getAttribute("data-filename")) || readFilename(label) ||
        readFilename(card?.getAttribute("data-filename")) ||
        [...(card?.querySelectorAll("[data-filename], [data-file-name], [filename], [title], [aria-label]") || [])]
          .flatMap(node => ["data-filename", "data-file-name", "filename", "title", "aria-label"]
            .map(attribute => readFilename(node.getAttribute(attribute))))
          .find(Boolean) ||
        readFilename(card?.querySelector('[data-test-id*="file-name" i], .filename, .file-name')?.textContent) ||
        readFilename(el.textContent);
      if (!name || names.has(name) || (key && keys.has(key))) continue;
      const mark = crypto.randomUUID();
      controls.push({ name, key, selector: markOrcaElement(el, mark) });
      names.add(name);
      if (key) keys.add(key);
    }
    return controls;
  }

  const MANAGED_WINDOW_NAME = "__gemini_mcp_isolated_tab__";

  async function dispatchAction(message) {
    ensureMutationObserver();
    if (message.__claimManagedTab) {
      try {
        window.name = MANAGED_WINDOW_NAME;
      } catch {
        // ignore
      }
    }
    nudgeHiddenTimeline();
    if (message.action === "poll_turn_state") {
      const state = readStreamState();
      const session = inspectSession(state);
      if (session.status === "needs_login" || session.status === "needs_human_verification") {
        return { session };
      }
      return { session, probe: probeStream(state) };
    }
    try {
      switch (message.action) {
        case "orca_mark_composer":
          return markOrcaElement(await waitForUi(() => queryFirstVisible(SELECTORS.composer), 6000), message.mark);
        case "orca_upload_target":
          return await orcaUploadTarget(message.mark);
        case "orca_upload_picker":
          return await orcaUploadPicker(message.mark);
        case "orca_confirm_upload":
          return await uploadFiles(message.files, message.since);
        case "orca_prepare_send":
          return await orcaPrepareSend(message.mode, message.digest);
        case "orca_artifact_controls":
          return await orcaArtifactControls(message.index, message.pending, message.savedNames);
        case "check_managed_ownership":
          return { owned: window.name === MANAGED_WINDOW_NAME };
        case "claim_managed_ownership":
          window.name = MANAGED_WINDOW_NAME;
          return { owned: true };
        case "inspect_session":
          return inspectSession();
        case "probe_stream":
          return probeStream();
        case "start_new_chat":
          return await startNewChat(message);
        case "list_conversations":
          return await listConversations(message.limit || 20, message.query);
        case "click_conversation_link":
          return await clickConversationLink(message.id);
        case "wait_for_conversation_ready": {
          const isDeletedBanner = () =>
            /(?:couldn['’]?t|could not|unable to)\s+load this chat|doesn['’]?t exist or was deleted|无法加载此对话|对话不存在或已被删除/i.test(
              document.body?.innerText || document.body?.textContent || "",
            );
          const ready = Boolean(
            await waitForUi(
              () =>
                isDeletedBanner() ||
                hasAnyVisible([...SELECTORS.userQuery, ...SELECTORS.modelResponse]) ||
                hasAnyVisible(SELECTORS.composer),
              6000,
            ),
          );
          if (isDeletedBanner()) {
            return { ready: false, notFound: true };
          }
          if (ready && !hasAnyVisible([...SELECTORS.userQuery, ...SELECTORS.modelResponse])) {
            await waitForUi(
              () => isDeletedBanner() || hasAnyVisible([...SELECTORS.userQuery, ...SELECTORS.modelResponse]),
              8000,
            );
            if (isDeletedBanner()) {
              return { ready: false, notFound: true };
            }
          }
          if (message.id && !String(location.pathname || "").includes(message.id)) {
            return { ready: false, notFound: true };
          }
          if (
            typeof document.querySelector === "function" &&
            (document.querySelector(
              ".immersives-mode, .immersives-open, immersive-entry-chip, deep-research-immersive-entry-point, deep-research-confirmation-widget",
            ) ||
              /completed your research|已完成.*研究/i.test(document.body?.textContent || ""))
          ) {
            await waitForUi(() => Boolean(findImmersiveReportPanel()), 7500);
          }
          return { ready };
        }
        case "list_models":
          return await listModels();
        case "select_model":
          return await selectModel(message.model);
        case "set_feature":
          return await setFeature(message.feature);
        case "set_chat_mode":
          return await setChatMode(message.mode);
        case "handle_task_approval":
          return await handleTaskApproval(message.decision);
        case "upload_files": {
          const files = message.files || [];
          const hasRenderLease = Boolean(message.__claimManagedTab && files.length);
          let ready = false;
          try {
            const result = await uploadFiles(files);
            ready = result.uploaded === files.length;
            return result;
          } finally {
            if (
              !ready &&
              (hasRenderLease ||
                document.documentElement?.getAttribute?.("data-gemini-image-render") === "active")
            ) {
              dispatchCrossWorldEvent("__gemini_mcp_image_end");
            }
          }
        }
        case "submit_prompt":
          try {
            return await submitPrompt(message.prompt || "", message.mode, message.foregroundTask);
          } finally {
            if (
              message.__claimManagedTab ||
              document.documentElement?.getAttribute?.("data-gemini-image-render") === "active"
            ) {
              dispatchCrossWorldEvent("__gemini_mcp_image_end");
            }
          }
        case "confirm_research_plan":
          return await confirmResearchPlan();
        case "stop_generation":
          return await stopGeneration();
        case "extract_raw_turn":
          return await extractRawTurn(
            message.index,
            Boolean(message.includeThoughts),
            Boolean(message.extractImages),
            Boolean(message.extractArtifacts),
          );
        case "extract_raw_conversation":
          return await extractRawConversation(
            message.lastNTurns || 10,
            Boolean(message.includeThoughts),
          );
        default:
          throw new Error(`Unknown content action: "${message.action}"`);
      }
    } finally {
      nudgeHiddenTimeline();
    }
  }

  // Expose API for automated testing in Playwright without chrome.runtime
  window.__geminiMcpContentApi = { dispatchAction };

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || !message.action) return false;
      dispatchAction(message)
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            __error: err instanceof Error ? err.message : String(err),
          }),
        );
      return true;
    });
  }
})();
