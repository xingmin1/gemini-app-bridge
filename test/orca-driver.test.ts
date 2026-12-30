import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { OrcaDriver, type OrcaCommand } from "../src/drivers/orca-driver.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { JobManager } from "../src/core/job-manager.js";
import { SessionStore } from "../src/core/session-store.js";

const url = "https://gemini.google.com/app";
const pageId = "owned-orca-test";
const before = { prevUserCount: 0, prevResponseCount: 0, prevLastResponseHtmlLength: 0 };

function fixture(overrides: { wrongPage?: boolean; gateSend?: boolean; lostClick?: boolean; lostUpload?: boolean; lostDownload?: boolean } = {}) {
  const command = vi.fn<OrcaCommand>(async (args, stdin) => {
    if (args[0] === "tab" && args[1] === "create") return { browserPageId: pageId };
    if (args[0] === "tab" && args[1] === "show") {
      return { tab: { browserPageId: overrides.wrongPage ? "foreign-page" : pageId, url } };
    }
    expect(args).toContain(pageId);
    if (args[0] === "tab" && args[1] === "close") return { closed: true };
    expect(args).toContain(url);
    if (args[0] === "fill") {
      expect(stdin).toBe("sensitive prompt");
      expect(args).not.toContain(stdin);
      return {};
    }
    if (args[0] === "upload") {
      const filename = args[args.indexOf("--files") + 1];
      expect(await fs.readFile(filename, "utf8")).toBe("fixture");
      if (overrides.lostUpload) throw new Error("upload reply lost");
      return {};
    }
    if (args[0] === "download") {
      if (overrides.lostDownload) throw new Error("Orca browser download failed.");
      await fs.writeFile(args[args.indexOf("--path") + 1], "download proof");
      return {};
    }
    if (args[0] === "mouse") {
      if (overrides.lostClick) throw new Error("click reply lost");
      return {};
    }
    const expression = args[args.indexOf("--expression") + 1];
    const value = expression.includes("orca_mark_composer") ? "[data-composer]"
      : expression.includes("orca_prepare_send") ? { x: 10, y: 20, before }
      : expression.includes("orca_upload_target") ? { since: 100, selector: "[data-picker]" }
      : expression.includes("orca_confirm_upload") ? { uploaded: 1 }
      : expression.includes("extract_raw_turn") ? { cleanedHtml: "<p>Answer</p>", plainText: "Answer", artifacts: [] }
      : expression.includes("orca_artifact_controls") ? [{name:"receipt.txt",key:null,selector:"[data-receipt-card]"}]
      : expression.includes("probe_stream") ? { userCount: 1, responseCount: 0, stopVisible: true }
      : { status: "ready", chatMode: "task", currentModel: "Helium" };
    if (expression.includes("orca_prepare_send") && overrides.gateSend) throw new Error("Task not selected");
    return { result: JSON.stringify({ value: { loaded: true, value: { value } } }) };
  });
  return { command, driver: new OrcaDriver(loadConfig(["--orca-worktree", "folder:test", "--orca-profile", "profile-test"], {}), command) };
}

describe("Orca backend", () => {
  it("defaults to Orca and keeps explicit extension and CDP choices", () => {
    expect(loadConfig([], {}).driver).toBe("orca");
    expect(loadConfig(["--driver", "extension"], {}).driver).toBe("extension");
    expect(loadConfig(["--cdp-url", "http://127.0.0.1:9222"], {}).driver).toBe("playwright");
  });

  it("owns a background page, fills through stdin, and uses one click", async () => {
    const { command, driver } = fixture();
    await driver.ensureReady();
    expect(command.mock.calls[0][0]).toEqual(["tab", "create", "--worktree", "folder:test", "--url", url, "--profile", "profile-test"]);
    await driver.prepareTaskDraft("sensitive prompt");
    expect((await driver.inspectSession()).chatMode).toBe("task");
    expect(await driver.submitPrompt("sensitive prompt", "task")).toEqual({ ...before, composerUrl: url });
    expect(command.mock.calls.filter(([args]) => args[0] === "mouse")).toHaveLength(1);
    await driver.shutdown();
    expect(command.mock.calls.at(-1)?.[0]).toEqual(["tab", "close", "--page", pageId]);
  });

  it("stops at an explicitly unselected Task with no click", async () => {
    const { command, driver } = fixture({ gateSend: true });
    await driver.ensureReady();
    await expect(driver.submitPrompt("sensitive prompt", "task")).rejects.toThrow("Task not selected");
    expect(command.mock.calls.filter(([args]) => args[0] === "mouse")).toHaveLength(0);
  });

  it("reports an attempted send as unknown after a lost acknowledgement", async () => {
    const { command, driver } = fixture({ lostClick: true });
    await driver.ensureReady();
    expect(await driver.submitPrompt("sensitive prompt", "task")).toEqual({ ...before, composerUrl: url, submissionUnconfirmed: true });
    expect(command.mock.calls.filter(([args]) => args[0] === "mouse")).toHaveLength(1);
  });

  it.each([false, true])("downloads URL-less file controls once and retains the answer on error (loss=%s)", async (lostDownload) => {
    const { command, driver } = fixture({ lostDownload });
    await driver.ensureReady();
    const result = await driver.extractRawTurn(0, { includeThoughts: false, extractImages: false, extractArtifacts: true });
    expect(result.plainText).toBe("Answer");
    expect(result.artifacts).toMatchObject(lostDownload
      ? [{ name: "receipt.txt", source: "card", extractionError: "Orca browser download failed." }]
      : [{ name: "receipt.txt", source: "card", bytes: 14, base64: Buffer.from("download proof").toString("base64") }]);
    const calls = command.mock.calls.filter(([args]) => args[0] === "download");
    expect(calls).toHaveLength(1);
    const args = calls[0][0];
    expect(args[args.indexOf("--selector") + 1]).toBe("[data-receipt-card]");
    const output = args[args.indexOf("--path") + 1];
    await expect(fs.stat(output)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not act on a different returned page", async () => {
    const { command, driver } = fixture({ wrongPage: true });
    await driver.ensureReady();
    await expect(driver.prepareTaskDraft("sensitive prompt")).rejects.toThrow("Bridge-owned page");
    expect(command.mock.calls.map(([args]) => args.slice(0, 2))).toEqual([["tab", "create"], ["tab", "show"]]);
  });

  it.each([false, true])("uses one upload and never retries (loss=%s)", async (lostUpload) => {
    const { command, driver } = fixture({ lostUpload });
    await driver.ensureReady();
    const upload = driver.uploadFiles([{ name: "probe.zip", path: "/ignored", mimeType: "application/zip", bytes: 7, base64: "Zml4dHVyZQ==" }]);
    if (lostUpload) await expect(upload).rejects.toThrow("upload reply lost");
    else await expect(upload).resolves.toEqual({});
    const calls = command.mock.calls.filter(([args]) => args[0] === "upload");
    expect(calls).toHaveLength(1);
    const target = calls[0][0][calls[0][0].indexOf("--files") + 1];
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it.each([
  { name: "new Task", target: null, resolved: "fixture-new-task", baseline: 0 },
  { name: "existing Task", target: "fixture-target-task", resolved: "fixture-target-task", baseline: 1 },
])("binds $name before reporting an unconfirmed send and selects only the next reply", async ({ target, resolved, baseline }) => {
  const previous = "fixture-previous-task";
  let pageUrl = `${url}/${previous}`;
  let responded = false;
  let clicks = 0;
  const peek = () => ({
    status: responded ? "generating" : "ready",
    url: pageUrl,
    conversationId: pageUrl === url ? null : pageUrl.split("/").at(-1),
    title: pageUrl === `${url}/${previous}` ? "Previous card" : null,
    currentModel: "Helium",
    chatMode: "task",
  });
  const probe = () => ({
    userCount: baseline + Number(responded),
    responseCount: baseline + Number(responded),
    lastHtmlLength: (baseline + Number(responded)) * 10,
    lastHtmlHash: responded ? "next-response" : "initial",
    lastHtmlNonEmpty: baseline > 0 || responded,
    stopVisible: responded,
    busyVisible: responded,
  });
  const extract = vi.fn(() => ({ cleanedHtml: "<p>Fresh reply</p>", plainText: "Fresh reply" }));
  const command: OrcaCommand = async (args) => {
    if (args[0] === "tab" && args[1] === "create") return { browserPageId: pageId };
    if (args[0] === "tab" && args[1] === "show") return { tab: { browserPageId: pageId, url: pageUrl } };
    expect(args).toContain(pageId);
    if (args[0] === "tab" && args[1] === "close") return { closed: true };
    expect(args[args.indexOf("--expect-url") + 1]).toBe(pageUrl);
    if (args[0] === "goto") {
      pageUrl = args[args.indexOf("--url") + 1];
      return {};
    }
    if (args[0] === "fill") return {};
    if (args[0] === "mouse") { clicks++; return {}; }
    const expr = args[args.indexOf("--expression") + 1];
    const action = expr.match(/"action":"([^"]+)"/)?.[1];
    const value = {
      inspect_session: () => peek(),
      start_new_chat: () => ({ temporaryActive: false }),
      wait_for_conversation_ready: () => ({ ready: true }),
      orca_mark_composer: () => "[data-test-composer]",
      set_chat_mode: () => ({ mode: "task", verified: true }),
      select_model: () => ({ previousModel: null, selectedModel: "Helium" }),
      orca_prepare_send: () => ({
        x: 1, y: 2,
        before: { prevUserCount: baseline, prevResponseCount: baseline, prevLastResponseHtmlLength: 10 * baseline },
      }),
      probe_stream: probe,
      poll_turn_state: () => ({ session: peek(), probe: probe() }),
      extract_raw_turn: extract,
    }[action ?? ""]?.();
    if (!value) throw new Error(`Unexpected fixture action ${action}`);
    return { result: JSON.stringify({ value: { loaded: true, value: { value } } }) };
  };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "orca-bind-test-"));
  const driver = new OrcaDriver(loadConfig(["--orca-worktree", "folder:test"], {}), command);
  const jobs = new JobManager(driver, new SessionStore(path.join(dir, "sessions.json")));
  try {
    const ask = await jobs.submitAsk({
      prompt: "Fresh fixture prompt", model: "Helium", mode: "task", keepInHistory: true,
      ...(target ? { conversationId: target } : { newChat: true }),
    });
    expect(ask).toMatchObject({
      handedOffToAsync: true,
      note: expect.stringContaining("SUBMISSION_UNCONFIRMED"),
      job: {
        conversationId: target, turnIndex: null,
        session: { conversationId: target, url: target ? `${url}/${target}` : url, title: null },
      },
    });
    const jobId = ask.job!.jobId;
    const unchanged = await jobs.pollJob(jobId, { waitMs: 0 });
    expect(unchanged).toMatchObject({ jobId, conversationId: target, turnIndex: null });
    expect(extract).not.toHaveBeenCalled();

    pageUrl = `${url}/${resolved}`;
    responded = true;
    const next = await jobs.pollJob(jobId, { waitMs: 0 });
    expect(next).toMatchObject({ jobId, conversationId: resolved, turnIndex: baseline });
    expect(clicks).toBe(1);
  } finally {
    jobs.dispose();
    await driver.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
