import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncMutex, isConfiguredOrigin } from "../core/primitives.js";
import { normalizeConversationTarget } from "../dom/sidebar.js";
import type {
  AppConfig, ConversationSummary, ExtractedArtifactRaw, GeminiChatMode, GeminiFeature, ModelOption,
  PreparedUploadFile, RawDomResponseExtraction, SessionSnapshot, StreamProbe,
} from "../types.js";
import type { GeminiDriver, RawConversationTurn, SubmitPromptResult } from "./types.js";

type CliResult = Record<string, unknown>;
type Page = { id: string; url: string };
export type OrcaCommand = (args: string[], stdin?: string) => Promise<CliResult>;

const contentScript = new URL("../../extension/content.js", import.meta.url);
const maxCliBytes = 24 * 1024 * 1024;

function localOrcaCommand(args: string[], stdin?: string): Promise<CliResult> {
  const executable = process.env.ORCA_CLI_COMMAND?.trim() || (process.platform === "linux" ? "orca-ide" : "orca");
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ["browser", ...args, "--environment", "local", "--json"], {
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 90_000,
    });
    let bytes = 0;
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxCliBytes) child.kill();
      else chunks.push(chunk);
    });
    child.stdin.on("error", reject);
    child.once("error", reject);
    child.once("close", (code) => {
      let reply: { ok?: boolean; result?: CliResult; error?: { code?: unknown } };
      try {
        reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        reject(new Error(`Orca browser ${args[0]} returned no valid JSON (exit ${code}).`));
        return;
      }
      if (code !== 0 || reply?.ok === false || !reply?.result || typeof reply.result !== "object") {
        const code = reply?.error?.code;
        const detail = typeof code === "string" && /^[a-z_]{1,80}$/i.test(code) ? ` (${code})` : "";
        reject(new Error(`Orca browser ${args[0]} failed${detail}.`));
        return;
      }
      resolve(reply.result);
    });
    child.stdin.end(stdin);
  });
}

function digest(value: string): string {
  return createHash("sha256").update(value.replace(/\s+/g, " ").trim()).digest("hex");
}

/** Gemini DOM driver for a page created through the local Orca runtime. */
export class OrcaDriver implements GeminiDriver {
  readonly connectionMode = "orca" as const;
  private readonly mutex = new AsyncMutex();
  private pageId?: string;
  private script?: Promise<string>;

  constructor(readonly config: AppConfig, private readonly command: OrcaCommand = localOrcaCommand) {}

  async start(): Promise<void> {}
  isConnected(): boolean { return this.pageId !== undefined; }
  withDomLock<T>(fn: () => Promise<T>): Promise<T> { return this.mutex.runExclusive(fn, 90_000); }

  private appUrl(authUser = this.config.authUser): string {
    const url = new URL(this.config.appUrl);
    if (authUser && url.hostname === "gemini.google.com") {
      url.pathname = `/u/${authUser}/app`;
    }
    return url.href;
  }

  private async readPage(): Promise<Page> {
    const id = this.pageId;
    if (!id) throw new Error("No Bridge-owned Orca browser page.");
    const result = await this.command(["tab", "show", "--page", id]);
    const tab = result.tab as CliResult | undefined;
    if (tab?.browserPageId !== id || typeof tab.url !== "string") {
      throw new Error("Orca did not return the Bridge-owned page.");
    }
    return { id, url: tab.url };
  }

  private async pageCommand(page: Page, args: string[], stdin?: string): Promise<CliResult> {
    return this.command([...args, "--page", page.id, "--expect-url", page.url], stdin);
  }

  private async evaluate<T>(page: Page, expression: string): Promise<T> {
    const encoded = `(async () => JSON.stringify({value:await (${expression})}))()`;
    const result = await this.pageCommand(page, ["eval", "--expression", encoded]);
    if (typeof result.result !== "string") throw new Error("Orca browser eval returned no JSON value.");
    let decoded: { value?: T };
    try {
      decoded = JSON.parse(result.result);
    } catch {
      throw new Error("Orca browser eval returned an invalid JSON value.");
    }
    return decoded.value as T;
  }

  private async content<T>(page: Page, action: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!isConfiguredOrigin(page.url, this.config.appUrl)) {
      throw new Error("Refusing to run Gemini DOM actions outside the configured app origin.");
    }
    const request = JSON.stringify({ action, ...args });
    const invoke = `(async () => {
      try { return {value:await globalThis.__geminiMcpContentApi.dispatchAction(${request})}; }
      catch (err) { return {code:String(err?.message || "").match(/^[A-Z][A-Z0-9_]+(?=:)/)?.[0] || "DOM_ACTION_FAILED"}; }
    })()`;
    const unwrap = (result: { value?: T; code?: string }) => {
      if (result.code) throw new Error(`Orca Gemini ${action}: ${result.code}.`);
      return result.value as T;
    };
    const result = await this.evaluate<{ loaded: boolean; value?: {value?: T; code?: string} }>(page,
      `(async () => globalThis.__geminiMcpContentApi
        ? {loaded:true,value:await ${invoke}} : {loaded:false})()`);
    if (result.loaded && result.value) return unwrap(result.value);

    // The CLI passes this expression as one argument. Stage only shipped code in
    // smaller arguments so the program never needs a remote debugging endpoint.
    this.script ??= fs.readFile(contentScript, "utf8");
    const source = await this.script;
    const key = `__bridgeScript_${randomUUID().replace(/-/g, "")}`;
    // JSON strings can contain non-ASCII. Split below Linux's per-argument byte limit.
    for (let offset = 0; offset < source.length; offset += 24_000) {
      await this.evaluate(page, `(globalThis.${key} ??= []).push(${JSON.stringify(source.slice(offset, offset + 24_000))})`);
    }
    return unwrap(await this.evaluate<{value?: T; code?: string}>(page, `(async () => {
      const code = globalThis.${key}.join(""); delete globalThis.${key};
      (0,eval)(code); return await ${invoke};
    })()`));
  }

  async ensureReady(opts?: { navigateIfNeeded?: boolean; authUser?: string; bringToFront?: boolean; forceReload?: boolean }): Promise<void> {
    if (opts?.bringToFront) throw new Error("Orca backend never activates a browser window.");
    await this.withDomLock(async () => {
      if (!this.pageId) {
        if (opts?.navigateIfNeeded === false) throw new Error("No Bridge-owned Orca browser page.");
        if (!this.config.orcaWorktree) {
          throw new Error("Set GEMINI_ORCA_WORKTREE to the Orca workspace for new Bridge pages.");
        }
        const opened = await this.command(["tab", "create", "--worktree", this.config.orcaWorktree,
          "--url", this.appUrl(opts?.authUser),
          ...(this.config.orcaProfile ? ["--profile", this.config.orcaProfile] : [])]);
        if (typeof opened.browserPageId !== "string" || !opened.browserPageId) {
          throw new Error("Orca tab creation did not confirm an owned page ID.");
        }
        this.pageId = opened.browserPageId;
      } else if (opts?.forceReload) {
        const page = await this.readPage();
        if (isConfiguredOrigin(page.url, this.config.appUrl)) {
          await this.pageCommand(page, ["reload"]);
        }
      }
      if (opts?.authUser) {
        const page = await this.readPage();
        if (isConfiguredOrigin(page.url, this.config.appUrl) &&
            !new URL(page.url).pathname.startsWith(`/u/${opts.authUser}/`)) {
          throw new Error("Orca page did not confirm the requested Google account route.");
        }
      }
    });
  }

  private async inspect(page: Page): Promise<SessionSnapshot> {
    if (!isConfiguredOrigin(page.url, this.config.appUrl)) {
      const origin = new URL(page.url).origin;
      return {
        status: origin === "https://accounts.google.com" ? "needs_login" : "error",
        actionRequired: "The Bridge-owned Orca page is outside the Gemini app origin.",
        url: origin, conversationId: null, title: null, currentModel: null, connectionMode: "orca",
      };
    }
    return { ...await this.content<SessionSnapshot>(page, "inspect_session"), connectionMode: "orca" };
  }

  async inspectSession(opts?: { ensureOpen?: boolean; bringToFront?: boolean }): Promise<SessionSnapshot> {
    if (opts?.bringToFront) throw new Error("Orca backend never activates a browser window.");
    if (opts?.ensureOpen) await this.ensureReady();
    if (!this.pageId) return { status: "disconnected", url: "", conversationId: null,
      title: null, currentModel: null, connectionMode: "orca" };
    return this.withDomLock(async () => this.inspect(await this.readPage()));
  }

  private async dom<T extends object>(action: string, args: Record<string, unknown> = {}, stopped: T):
    Promise<T & { gateSnapshot?: SessionSnapshot }> {
    return this.withDomLock(async () => {
      const page = await this.readPage();
      const session = await this.inspect(page);
      if (session.status === "needs_login" || session.status === "needs_human_verification" ||
          session.status === "error" || session.status === "quota_limited") {
        return { ...stopped, gateSnapshot: session };
      }
      return this.content<T>(page, action, args);
    });
  }

  private async freshPage(url: string): Promise<Page> {
    const page = await this.readPage();
    await this.pageCommand(page, ["goto", "--url", url]);
    const next = await this.readPage();
    if (!isConfiguredOrigin(next.url, this.config.appUrl)) {
      throw new Error("Orca page did not reach Gemini.");
    }
    return next;
  }

  async startNewChat(opts?: { temporary?: boolean; authUser?: string }): Promise<{ temporaryActive: boolean; gateSnapshot?: SessionSnapshot }> {
    await this.ensureReady({ authUser: opts?.authUser });
    return this.withDomLock(async () => {
      const page = await this.readPage();
      const session = await this.inspect(page);
      if (session.status === "needs_login" || session.status === "needs_human_verification") {
        return { temporaryActive: false, gateSnapshot: session };
      }
      if (session.conversationId || session.temporaryActive) await this.freshPage(this.appUrl(opts?.authUser));
      const next = await this.readPage();
      return this.content<{ temporaryActive: boolean; freshChatNavigationRequired?: boolean }>(next, "start_new_chat", {
        temporary: Boolean(opts?.temporary), appUrl: this.appUrl(opts?.authUser),
        permitNavigation: true, afterNavigation: next.url !== page.url,
      }).then(async (result: { temporaryActive: boolean; freshChatNavigationRequired?: boolean }) => {
        if (!result.freshChatNavigationRequired) return result;
        const fresh = await this.freshPage(this.appUrl(opts?.authUser));
        return this.content(fresh, "start_new_chat", { temporary: Boolean(opts?.temporary), afterNavigation: true });
      });
    });
  }

  async openConversation(target: string, opts?: { authUser?: string }): Promise<{ id: string; gateSnapshot?: SessionSnapshot }> {
    await this.ensureReady({ authUser: opts?.authUser });
    const { id, url } = normalizeConversationTarget(target, this.appUrl(opts?.authUser));
    return this.withDomLock(async () => {
      const page = await this.freshPage(url);
      const result = await this.content<{ ready: boolean; notFound?: boolean }>(page, "wait_for_conversation_ready", { id });
      if (!result.ready) throw new Error(result.notFound ? "CONVERSATION_NOT_FOUND: Gemini did not find this conversation." : "Gemini conversation was not ready.");
      return { id };
    });
  }

  async listConversations(opts: { limit: number; query?: string }): Promise<{ conversations: ConversationSummary[] }> {
    await this.ensureReady();
    return this.withDomLock(async () => ({ conversations: await this.content(await this.readPage(), "list_conversations", opts) }));
  }

  async listModels() {
    await this.ensureReady();
    return this.dom<{ currentModel: string | null; models: ModelOption[] }>("list_models", {}, { currentModel: null, models: [] });
  }
  selectModel(model: string) {
    return this.dom<{ previousModel: string | null; selectedModel: string }>("select_model", { model }, { previousModel: null, selectedModel: model });
  }
  setFeature(feature: GeminiFeature) { return this.dom("set_feature", { feature }, {}); }
  setChatMode(mode: GeminiChatMode) {
    return this.dom<{ mode: GeminiChatMode; verified: boolean; matchedLabel?: string }>("set_chat_mode", { mode }, { mode, verified: false });
  }
  handleTaskApproval(action: "allow_once" | "deny") {
    return this.dom<{ acted: boolean; buttonLabel?: string }>("handle_task_approval", { decision: action }, { acted: false });
  }

  private async fill(page: Page, prompt: string): Promise<void> {
    const mark = randomUUID();
    const selector = await this.content<string>(page, "orca_mark_composer", { mark });
    await this.pageCommand(page, ["fill", "--selector", selector, "--value-stdin"], prompt);
  }

  async prepareTaskDraft(prompt: string): Promise<void> {
    await this.withDomLock(async () => this.fill(await this.readPage(), prompt));
  }

  async uploadFiles(files: PreparedUploadFile[]): Promise<{ gateSnapshot?: SessionSnapshot }> {
    if (!files.length) return {};
    return this.withDomLock(async () => {
      const page = await this.readPage();
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-orca-upload-"));
      try {
        const localFiles = await Promise.all(files.map(async (file, index) => {
          const target = path.join(dir, String(index), path.basename(file.name));
          await fs.mkdir(path.dirname(target), { mode: 0o700 });
          await fs.writeFile(target, Buffer.from(file.base64, "base64"), { mode: 0o600, flag: "wx" });
          return target;
        }));
        const target = await this.content<{trigger: string} | {selector: string; since: number}>(
          page, "orca_upload_target", { mark: randomUUID() },
        );
        if ("trigger" in target) await this.pageCommand(page, ["click", "--selector", target.trigger]);
        const { selector, since } = "trigger" in target
          ? await this.content<{selector: string; since: number}>(page, "orca_upload_picker", { mark: randomUUID() })
          : target;
        await this.pageCommand(page, ["upload", "--selector", selector, "--files", localFiles.join(",")]);
        await this.content(page, "orca_confirm_upload", {
          since, files: files.map(({ name, mimeType }) => ({ name, mimeType })),
        });
        return {};
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
    });
  }

  async submitPrompt(prompt: string, mode?: GeminiChatMode): Promise<SubmitPromptResult> {
    return this.withDomLock(async () => {
      const page = await this.readPage();
      if (mode !== "task") await this.fill(page, prompt);
      const { x, y, before }: { x: number; y: number; before: SubmitPromptResult } =
        await this.content(page, "orca_prepare_send", { mode, digest: digest(prompt) });
      const baseline = { ...before, composerUrl: page.url };
      try {
        await this.pageCommand(page, ["mouse", "click", "--x", String(x), "--y", String(y)]);
        const probe = await this.content<StreamProbe>(await this.readPage(), "probe_stream");
        if (probe.userCount > before.prevUserCount || probe.responseCount > before.prevResponseCount || probe.stopVisible) {
          return baseline;
        }
      } catch {
        // A CLI error after dispatch cannot rule out browser acceptance. The
        // existing JobManager lease keeps this page available under the same ID.
        return { ...baseline, submissionUnconfirmed: true };
      }
      return { ...baseline, submissionUnconfirmed: true };
    });
  }

  confirmResearchPlan() { return this.dom("confirm_research_plan", {}, { confirmed: false }); }
  stopGeneration() { return this.dom("stop_generation", {}, { stopped: false }); }
  async probeStream(): Promise<StreamProbe> {
    return this.withDomLock(async () => this.content(await this.readPage(), "probe_stream"));
  }
  async pollTurnState(): Promise<{ session: SessionSnapshot; probe?: StreamProbe }> {
    return this.withDomLock(async () => {
      const page = await this.readPage();
      if (!isConfiguredOrigin(page.url, this.config.appUrl)) return { session: await this.inspect(page) };
      const result = await this.content<{ session: SessionSnapshot; probe?: StreamProbe }>(page, "poll_turn_state");
      return { ...result, session: { ...result.session, connectionMode: "orca" } };
    });
  }

  async extractRawTurn(index: number, opts: { includeThoughts: boolean; extractImages: boolean; extractArtifacts?: boolean }): Promise<RawDomResponseExtraction> {
    return this.withDomLock(async () => {
      const page = await this.readPage();
      const result = await this.content<RawDomResponseExtraction>(page, "extract_raw_turn", { index, ...opts });
      if (!opts.extractArtifacts) return result;
      const artifacts = result.artifacts ??= [];
      const pending = new Map(artifacts
        .filter(item => !item.base64 && item.url && item.extractionError === "artifact_fetch_unavailable")
        .map(item => [digest(item.url!), item]));
      const controls = await this.content<Array<{ name: string; key: string | null; selector: string }>>(
        page, "orca_artifact_controls", {
          index,
          pending: Object.fromEntries([...pending].map(([key, item]) => [key, item.name])),
          savedNames: artifacts.filter(item => item.base64).map(item => item.name),
        },
      );
      for (const control of controls) {
        const previous = control.key ? pending.get(control.key) : undefined;
        const item: ExtractedArtifactRaw = previous ?? { name: control.name, source: "card" };
        if (!previous) artifacts.push(item);
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gemini-orca-download-"));
        try {
          const file = path.join(dir, "artifact");
          await this.pageCommand(page, ["download", "--selector", control.selector, "--path", file]);
          const stat = await fs.lstat(file);
          if (!stat.isFile()) {
            item.extractionError = "orca_download_not_a_file";
          } else if (stat.size > 7_864_320) {
            item.extractionError = "exceeds_bridge_payload_limit";
          } else {
            const bytes = await fs.readFile(file);
            item.base64 = bytes.toString("base64");
            item.bytes = bytes.length;
            item.source = "card";
            delete item.extractionError;
          }
        } catch (err) {
          // Retain the successful reply and surface this specific failed artifact.
          item.extractionError = err instanceof Error ? err.message : "orca_download_failed";
        } finally {
          await fs.rm(dir, { recursive: true, force: true });
        }
      }
      return result;
    });
  }
  async extractRawConversation(opts: { lastNTurns: number; includeThoughts: boolean }): Promise<RawConversationTurn[]> {
    await this.ensureReady();
    return this.withDomLock(async () => this.content(await this.readPage(), "extract_raw_conversation", opts));
  }
  async captureScreenshot(opts: { fullPage?: boolean; activateIfNeeded?: boolean }): Promise<Buffer> {
    if (opts.activateIfNeeded) throw new Error("Orca backend never activates a browser window.");
    await this.ensureReady();
    return this.withDomLock(async () => {
      const page = await this.readPage();
      const result = await this.pageCommand(page, [opts.fullPage ? "full-screenshot" : "screenshot", "--format", "png"]);
      if (typeof result.path !== "string") throw new Error("Orca screenshot file was not returned.");
      return fs.readFile(result.path.startsWith("file:") ? fileURLToPath(result.path) : result.path);
    });
  }
  getDiagnostics(): Record<string, unknown> {
    return { driver: "orca", connectionMode: this.connectionMode, managedPageOpen: this.isConnected() };
  }
  async closeManagedTab(): Promise<void> {
    await this.withDomLock(async () => {
      if (!this.pageId) return;
      await this.command(["tab", "close", "--page", this.pageId]);
      this.pageId = undefined;
    });
  }
  async shutdown(): Promise<void> { await this.closeManagedTab(); }
}
