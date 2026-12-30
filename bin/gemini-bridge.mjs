#!/usr/bin/env node
/**
 * CLI-first entrypoint for gemini-app-bridge on NixOS.
 * Connects over authenticated loopback Streamable HTTP (/mcp) with automatic
 * secret redaction checks, extension auto-pairing sync, and optional pool dispatch.
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const pkgDir = process.env.GEMINI_BRIDGE_REPO || path.resolve(import.meta.dirname, "..");
const distEntry = process.env.GEMINI_BRIDGE_DIST || path.join(pkgDir, "dist", "index.js");
const cliPy =
  process.env.GEMINI_BRIDGE_CLI_PY ||
  path.join(pkgDir, "integrations", "antigravity-plugin", "cli.py");
const pythonExe = process.env.GEMINI_PYTHON_EXE || "python3";
const extTemplateDir =
  process.env.GEMINI_EXTENSION_TEMPLATE || path.join(pkgDir, "extension");
const orchServerScript = path.join(pkgDir, "orchestrator", "server.mjs");

function resolveOrchestratorUrl() {
  const raw = (process.env.GEMINI_ORCHESTRATOR_URL || "http://127.0.0.1:17421").trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid GEMINI_ORCHESTRATOR_URL "${raw}": expected http://127.0.0.1:<port>.`);
  }
  if (
    parsed.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
  ) {
    throw new Error(
      `Unsafe GEMINI_ORCHESTRATOR_URL "${raw}": only loopback http URLs are allowed.`,
    );
  }
  return parsed.origin;
}

const orchestratorUrl = resolveOrchestratorUrl();

function defaultXdgDataHome() {
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
}

function defaultBridgeConfigPath() {
  if (process.env.GEMINI_BRIDGE_CONFIG_PATH?.trim()) {
    return path.resolve(process.env.GEMINI_BRIDGE_CONFIG_PATH.trim());
  }
  return path.join(defaultXdgDataHome(), "gemini-app-mcp", "bridge.json");
}

function defaultExtensionDir() {
  if (process.env.GEMINI_EXTENSION_DIR?.trim()) {
    return path.resolve(process.env.GEMINI_EXTENSION_DIR.trim());
  }
  return path.join(defaultXdgDataHome(), "gemini-app-bridge", "extension");
}

function getPoolProfilesPath() {
  return path.join(os.homedir(), ".gemini", "orchestrator", "profiles.json");
}

function getSdkModules() {
  const require = createRequire(path.join(pkgDir, "package.json"));
  const clientPath = require.resolve("@modelcontextprotocol/sdk/client/index.js");
  const httpPath = require.resolve("@modelcontextprotocol/sdk/client/streamableHttp.js");
  return { clientUrl: pathToFileURL(clientPath).href, httpUrl: pathToFileURL(httpPath).href };
}

function parseIntStrict(raw, flagName, min, max) {
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(n) || String(n) !== String(raw).trim() || n < min || n > max) {
    throw new Error(`Invalid ${flagName} "${raw}": expected integer in ${min}..${max}.`);
  }
  return n;
}

function parseDaysOfWeek(raw) {
  const parts = String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 7) {
    throw new Error(
      `Invalid --days-of-week "${raw}": expected 1..7 comma-separated integers in 1..7.`,
    );
  }
  return parts.map((p) => parseIntStrict(p, "--days-of-week", 1, 7));
}

function splitFirstPositional(argv, valuedFlags = new Set(["port", "p", "config"])) {
  const passthrough = [];
  let first = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (first === null && a === "--") {
      passthrough.push(...argv.slice(i));
      break;
    }
    if (first === null && a.startsWith("-") && a !== "-") {
      passthrough.push(a);
      const eqIdx = a.indexOf("=");
      const key = (eqIdx === -1 ? a : a.slice(0, eqIdx)).replace(/^--?/, "");
      if (eqIdx === -1 && valuedFlags.has(key) && i + 1 < argv.length) {
        passthrough.push(argv[++i]);
      }
      continue;
    }
    if (first === null) {
      first = a;
      continue;
    }
    passthrough.push(a);
  }
  return { sub: first, rest: passthrough };
}

function parseCliArgs(argv, optionSpecs = {}) {
  const opts = {};
  const positionals = [];
  for (const [key, spec] of Object.entries(optionSpecs)) {
    if (spec.multiple) opts[key] = [];
  }

  let endOfFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (endOfFlags || !arg.startsWith("-") || arg === "-") {
      positionals.push(arg);
      continue;
    }
    if (arg === "--") {
      endOfFlags = true;
      continue;
    }
    const eqIdx = arg.indexOf("=");
    const rawKey = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
    const key = rawKey === "-p" ? "port" : rawKey === "-h" ? "help" : rawKey.replace(/^--?/, "");
    const spec = optionSpecs[key];
    if (!spec) {
      throw new Error(`Unknown option: ${rawKey}`);
    }
    if (spec.type === "boolean") {
      if (eqIdx !== -1) {
        const v = arg.slice(eqIdx + 1).toLowerCase();
        opts[key] = v === "true" || v === "1" || v === "yes";
      } else {
        opts[key] = true;
      }
      continue;
    }
    const val = eqIdx !== -1 ? arg.slice(eqIdx + 1) : argv[++i];
    if (val === undefined) {
      throw new Error(`Option ${rawKey} requires a value.`);
    }
    if (spec.multiple) {
      opts[key].push(val);
    } else {
      opts[key] = val;
    }
  }
  return { opts, positionals };
}

const GLOBAL_SPECS = {
  port: { type: "string" },
  config: { type: "string" },
  "no-auto-serve": { type: "boolean" },
  json: { type: "boolean" },
  help: { type: "boolean" },
};

function probeLoopbackPort(port, timeoutMs = 250) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host: "127.0.0.1", port });
    const done = (ok) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function resolvePortAndConfig(opts) {
  const configPath = opts.config ? path.resolve(opts.config) : defaultBridgeConfigPath();
  const stored = readJsonSafe(configPath);
  const envPort = process.env.GEMINI_EXTENSION_PORT?.trim();
  const rawPort = opts.port ?? envPort ?? (stored?.port ? String(stored.port) : "17321");
  const port = parseIntStrict(rawPort, "--port", 1024, 65535);
  return { port, configPath, stored };
}

async function waitForBridgeToken(configPath, maxWaitMs = 0) {
  if (process.env.GEMINI_EXTENSION_TOKEN?.trim()) {
    return process.env.GEMINI_EXTENSION_TOKEN.trim();
  }
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const stored = readJsonSafe(configPath);
    if (typeof stored?.token === "string" && stored.token.trim().length >= 32) {
      return stored.token.trim();
    }
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, 150));
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function ensureBridgeListening({ port, configPath, noAutoServe }) {
  if (await probeLoopbackPort(port)) return true;
  if (noAutoServe || process.env.GEMINI_NO_AUTO_SERVE === "1") return false;

  const lockSuffix = port === 17321 ? "" : `-${port}`;
  const lockPath = path.join(path.dirname(configPath), `daemon-start${lockSuffix}.lock`);
  await fsp.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });

  let acquired = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await fsp.open(lockPath, "wx", 0o600);
      await fh.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }), "utf8");
      await fh.close();
      acquired = true;
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") break;
      const st = await fsp.stat(lockPath).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 15_000) {
        const holder = readJsonSafe(lockPath);
        if (!holder || !isPidAlive(holder.pid)) {
          await fsp.unlink(lockPath).catch(() => {});
          continue;
        }
      }
      break;
    }
  }

  try {
    if (acquired && !(await probeLoopbackPort(port))) {
      const child = spawn(
        process.execPath,
        [distEntry, "--serve", "--extension-port", String(port)],
        {
          detached: true,
          stdio: "ignore",
          env: {
            ...process.env,
            GEMINI_EXTENSION_PORT: String(port),
            GEMINI_BRIDGE_CONFIG_PATH: configPath,
            GEMINI_EXTENSION_TEST_ORIGIN: "",
          },
        },
      );
      child.unref();
    }
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 150));
      if (await probeLoopbackPort(port)) return true;
    }
    return false;
  } finally {
    if (acquired) await fsp.unlink(lockPath).catch(() => {});
  }
}

async function withMcpClient(globalOpts, fn) {
  const { port, configPath } = resolvePortAndConfig(globalOpts);
  const up = await ensureBridgeListening({
    port,
    configPath,
    noAutoServe: Boolean(globalOpts["no-auto-serve"]),
  });
  if (!up) {
    throw new Error(`Bridge daemon is not listening on 127.0.0.1:${port}.`);
  }
  const token = await waitForBridgeToken(configPath, 3000);
  if (!token) {
    throw new Error(`Bridge pairing token unavailable at ${configPath}.`);
  }

  const { clientUrl, httpUrl } = getSdkModules();
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import(clientUrl),
    import(httpUrl),
  ]);

  const client = new Client({ name: "gemini-bridge-cli", version: "2.12.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    },
  );
  await client.connect(transport);
  try {
    return await fn(client, { port, configPath });
  } finally {
    await client.close().catch(() => {});
  }
}

function extractToolPayload(res) {
  if (res?.structuredContent && typeof res.structuredContent === "object") {
    return {
      isError: Boolean(res.isError),
      payload: res.structuredContent,
      rawContent: res.content || [],
    };
  }
  const texts = (res?.content || [])
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text);
  const joined = texts.join("\n").trim();
  let parsed = null;
  if (joined) {
    try {
      parsed = JSON.parse(joined);
    } catch {
      parsed = { text: joined };
    }
  }
  return {
    isError: Boolean(res?.isError),
    payload: parsed ?? {},
    rawContent: res?.content || [],
  };
}

function runRedactCheck(pathsToScan, { configPath, quiet = false } = {}) {
  if (!pathsToScan.length) return { ok: true, checkedFiles: 0, findingsCount: 0, findings: [] };
  for (const p of pathsToScan) {
    if (!fs.existsSync(p)) {
      throw new Error(`Upload path does not exist: ${p}`);
    }
  }
  try {
    const out = execFileSync(pythonExe, [cliPy, "redact-check", ...pathsToScan], {
      encoding: "utf8",
      env: {
        ...process.env,
        GEMINI_BRIDGE_REPO: pkgDir,
        ...(configPath ? { GEMINI_BRIDGE_CONFIG_PATH: configPath } : {}),
      },
    });
    return JSON.parse(out);
  } catch (err) {
    const stdout = err?.stdout ? String(err.stdout).trim() : "";
    const stderr = err?.stderr ? String(err.stderr).trim() : "";
    if (!quiet) {
      console.error("Blocked upload by redact-check:");
      if (stdout) console.error(stdout);
      if (stderr) console.error(stderr);
    }
    process.exitCode = 2;
    throw new Error("redact-check detected sensitive files or secrets.");
  }
}

function copyTemplateFiles(srcDir, dstDir, preserveNames) {
  fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dstDir, 0o700);
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  const keepNames = new Set(preserveNames);
  for (const entry of entries) {
    if (entry.name === "local-config.json" || entry.name === "__pycache__") continue;
    keepNames.add(entry.name);
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTemplateFiles(srcPath, dstPath, []);
    } else if (entry.isFile()) {
      const data = fs.readFileSync(srcPath);
      const tmp = `${dstPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, data, { mode: 0o644 });
      fs.renameSync(tmp, dstPath);
    }
  }
  for (const existing of fs.readdirSync(dstDir, { withFileTypes: true })) {
    if (!keepNames.has(existing.name)) {
      fs.rmSync(path.join(dstDir, existing.name), { recursive: true, force: true });
    }
  }
}

async function cmdSyncExtension(argv) {
  const { opts } = parseCliArgs(argv, {
    ...GLOBAL_SPECS,
    quiet: { type: "boolean" },
    force: { type: "boolean" },
    "no-local-config": { type: "boolean" },
    "sync-only": { type: "boolean" },
    "wait-ms": { type: "string" },
  });
  if (opts.help) return printHelp();

  const { port, configPath } = resolvePortAndConfig(opts);
  const extDir = defaultExtensionDir();
  const parentDir = path.dirname(extDir);
  fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(parentDir, 0o700);

  copyTemplateFiles(extTemplateDir, extDir, ["local-config.json"]);

  const poolActive = fs.existsSync(getPoolProfilesPath());
  const skipLocalCfg =
    Boolean(opts["no-local-config"]) ||
    Boolean(opts["sync-only"]) ||
    (poolActive && !opts.force);

  const localConfigPath = path.join(extDir, "local-config.json");
  let localConfigSynced = false;
  let reason = skipLocalCfg ? (poolActive ? "pool_mode_active" : "skipped_by_flag") : "ok";

  if (!skipLocalCfg) {
    const waitMs = opts["wait-ms"] !== undefined ? parseIntStrict(opts["wait-ms"], "--wait-ms", 0, 60_000) : 0;
    const deadline = Date.now() + waitMs;
    let bridge = readJsonSafe(configPath);
    while ((!bridge?.token || String(bridge.token).trim().length < 32) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      bridge = readJsonSafe(configPath);
    }
    if (bridge?.token && String(bridge.token).trim().length >= 32) {
      const prevLocal = readJsonSafe(localConfigPath);
      const effectivePort = opts.port
        ? port
        : Number.isInteger(bridge.port) && bridge.port >= 1024 && bridge.port <= 65535
          ? bridge.port
          : port;
      const nextLocal = {
        enabled: true,
        port: effectivePort,
        token: String(bridge.token).trim(),
      };
      const hasBridgeAuthUser =
        typeof bridge.authUser === "string" && bridge.authUser.trim().length > 0;
      const hasPrevAuthUser = typeof prevLocal?.authUser === "string";
      if (hasBridgeAuthUser) {
        nextLocal.authUser = bridge.authUser.trim();
      } else if (hasPrevAuthUser) {
        nextLocal.authUser = prevLocal.authUser.trim();
      }
      if (typeof prevLocal?.accountTier === "string" && prevLocal.accountTier.trim()) {
        nextLocal.accountTier = prevLocal.accountTier.trim().toLowerCase();
      }
      const tmp = `${localConfigPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(nextLocal, null, 2) + "\n", { mode: 0o600 });
      fs.renameSync(tmp, localConfigPath);
      localConfigSynced = true;
    } else {
      reason = "bridge_config_pending";
    }
  }

  if (!opts.quiet) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          extensionDir: extDir,
          bridgeConfigPath: configPath,
          localConfigPath,
          localConfigSynced,
          reason,
        },
        null,
        2,
      ),
    );
  }
  return 0;
}

function pairSummary(configPath, port) {
  const bridge = readJsonSafe(configPath);
  const localCfg = readJsonSafe(path.join(defaultExtensionDir(), "local-config.json"));
  const bTok = typeof bridge?.token === "string" ? bridge.token.trim() : "";
  const lTok = typeof localCfg?.token === "string" ? localCfg.token.trim() : "";
  return {
    bridgeConfigExists: Boolean(bridge),
    extensionLocalConfigExists: Boolean(localCfg),
    portMatch: localCfg ? Number(localCfg.port) === port : Number(bridge?.port) === port,
    bridgeConfigPortMatch: Number(bridge?.port) === port,
    tokenMatch: Boolean(bTok) && bTok === lTok,
  };
}

async function cmdStatus(argv) {
  const { opts } = parseCliArgs(argv, { ...GLOBAL_SPECS, "ensure-open": { type: "boolean" } });
  if (opts.help) return printHelp();
  const { port, configPath } = resolvePortAndConfig(opts);
  const up = await ensureBridgeListening({
    port,
    configPath,
    noAutoServe: Boolean(opts["no-auto-serve"]),
  });
  let bridge = null;
  let error = null;
  if (up) {
    try {
      const res = await withMcpClient(opts, (c) =>
        c.callTool({ name: "gemini_status", arguments: { ensureOpen: Boolean(opts["ensure-open"]) } }),
      );
      bridge = extractToolPayload(res).payload;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  } else {
    error = `Bridge daemon is not listening on 127.0.0.1:${port}.`;
  }
  const out = {
    ok: Boolean(up && !error),
    daemonListening: up,
    port,
    bridgeConfigPath: configPath,
    extensionDir: defaultExtensionDir(),
    poolMode: fs.existsSync(getPoolProfilesPath()),
    pairing: pairSummary(configPath, port),
    ...(bridge ? { bridge } : {}),
    ...(error ? { error } : {}),
  };
  console.log(JSON.stringify(out, null, 2));
  return out.ok ? 0 : 1;
}

async function cmdTools(argv) {
  const { opts } = parseCliArgs(argv, GLOBAL_SPECS);
  if (opts.help) return printHelp();
  const list = await withMcpClient(opts, (c) => c.listTools());
  const tools = (list.tools || []).map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    required: t.inputSchema?.required || [],
    parameters: Object.keys(t.inputSchema?.properties || {}),
  }));
  console.log(JSON.stringify({ ok: true, count: tools.length, tools }, null, 2));
  return 0;
}

function readPromptInput(positionals, promptOpt) {
  if (promptOpt !== undefined) return promptOpt;
  const joined = positionals.join(" ");
  if (joined === "-") {
    return fs.readFileSync(0, "utf8");
  }
  return joined;
}

export function resolveCallToolOptions(toolName, args = {}) {
  if (toolName === "gemini_ask" || toolName === "gemini_send_message") {
    const rawTimeout = Number(args?.timeoutMs);
    const defaultBase =
      toolName === "gemini_ask" && args?.feature === "deep_research"
        ? 2_700_000
        : toolName === "gemini_ask" && args?.mode === "task"
          ? 1_800_000
          : 600_000;
    const baseTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : defaultBase;
    return {
      timeout: Math.max(180_000, baseTimeout + 30_000),
      resetTimeoutOnProgress: true,
    };
  }
  if (toolName === "gemini_poll") {
    const rawWait = Number(args?.waitMs);
    const baseWait = Number.isFinite(rawWait) && rawWait > 0 ? rawWait : 0;
    return {
      timeout: Math.max(120_000, baseWait + 30_000),
      resetTimeoutOnProgress: true,
    };
  }
  return {
    timeout: 660_000,
    resetTimeoutOnProgress: true,
  };
}

function printToolOutput(parsed, { jsonMode, markdownText, savedNotice } = {}) {
  if (jsonMode || !markdownText) {
    console.log(JSON.stringify(parsed.payload, null, 2));
    return;
  }
  if (savedNotice) console.error(savedNotice);
  process.stdout.write(markdownText.endsWith("\n") ? markdownText : `${markdownText}\n`);
}

export function buildAskArgs(argv) {
  const { opts, positionals } = parseCliArgs(argv, {
    ...GLOBAL_SPECS,
    prompt: { type: "string" },
    mode: { type: "string" },
    isolation: { type: "string" },
    "session-key": { type: "string" },
    "conversation-id": { type: "string" },
    "new-chat": { type: "boolean" },
    "foreground-task": { type: "boolean" },
    "keep-in-history": { type: "boolean" },
    model: { type: "string" },
    feature: { type: "string" },
    "research-plan": { type: "string" },
    gem: { type: "string" },
    notebook: { type: "string", multiple: true },
    file: { type: "string", multiple: true },
    "save-to-file": { type: "string" },
    overwrite: { type: "boolean" },
    "output-dir": { type: "string" },
    "download-artifacts-dir": { type: "string" },
    "task-approval": { type: "string" },
    "download-images-dir": { type: "string" },
    "inline-images": { type: "boolean" },
    sources: { type: "boolean" },
    "include-sources": { type: "boolean" },
    thoughts: { type: "boolean" },
    "include-thoughts": { type: "boolean" },
    "no-wait": { type: "boolean" },
    "timeout-ms": { type: "string" },
    "max-chars": { type: "string" },
    "auth-user": { type: "string" },
  });
  if (opts.help) return { help: true, opts, args: null };

  const prompt = readPromptInput(positionals, opts.prompt);
  if (!prompt || !prompt.trim()) {
    throw new Error("gemini-bridge ask requires a non-empty prompt (or '-' for stdin).");
  }

  let mode;
  if (opts.mode !== undefined) {
    mode = String(opts.mode).trim().toLowerCase();
    if (mode !== "chat" && mode !== "task") {
      throw new Error(`Invalid --mode "${opts.mode}": expected chat|task.`);
    }
  }

  let taskApproval;
  if (opts["task-approval"] !== undefined) {
    taskApproval = String(opts["task-approval"]).trim().toLowerCase();
    if (taskApproval !== "report_only" && taskApproval !== "auto_allow_once") {
      throw new Error(
        `Invalid --task-approval "${opts["task-approval"]}": expected report_only|auto_allow_once.`,
      );
    }
  }

  let researchPlanAction;
  if (opts["research-plan"] !== undefined) {
    researchPlanAction = String(opts["research-plan"]).trim().toLowerCase();
    if (researchPlanAction !== "auto_confirm" && researchPlanAction !== "pause") {
      throw new Error(
        `Invalid --research-plan "${opts["research-plan"]}": expected auto_confirm|pause.`,
      );
    }
  }

  const args = { prompt };
  if (mode) args.mode = mode;
  if (taskApproval) args.taskApproval = taskApproval;
  if (researchPlanAction) args.researchPlanAction = researchPlanAction;

  const featureName = opts.feature ? String(opts.feature).trim().toLowerCase() : undefined;

  if (opts.isolation) {
    if (opts.isolation === "persistent") {
      args.isolation = "session";
      if (opts["keep-in-history"] === undefined) args.keepInHistory = true;
    } else if (opts.isolation === "temporary" || opts.isolation === "session") {
      if (mode === "task" && opts.isolation === "temporary") {
        throw new Error(
          "Cannot combine --mode task with --isolation temporary. Gemini /app Task mode runs in an isolated /app task thread.",
        );
      }
      args.isolation = opts.isolation;
    } else {
      throw new Error(`Invalid --isolation "${opts.isolation}": expected temporary|session|persistent.`);
    }
  } else if (
    mode !== "task" &&
    featureName !== "deep_research" &&
    featureName !== "canvas" &&
    !opts["session-key"] &&
    !opts["conversation-id"] &&
    !opts["keep-in-history"]
  ) {
    args.isolation = "temporary";
  }

  const outputDir = opts["output-dir"] || opts["download-artifacts-dir"];
  if (opts["session-key"]) args.sessionKey = opts["session-key"];
  if (opts["conversation-id"]) args.conversationId = opts["conversation-id"];
  if (opts["new-chat"]) args.newChat = true;
  if (opts["foreground-task"]) args.foregroundTask = true;
  if (opts["keep-in-history"] !== undefined) args.keepInHistory = Boolean(opts["keep-in-history"]);
  if (opts.model) args.model = opts.model;
  if (featureName) args.feature = featureName;
  if (opts.gem) args.gemId = opts.gem;
  if (opts.notebook.length > 0) args.notebookIds = opts.notebook;
  if (opts.file.length > 0) args.files = opts.file.map((p) => path.resolve(p));
  if (opts["save-to-file"]) args.saveToFile = path.resolve(opts["save-to-file"]);
  if (opts.overwrite) args.overwriteSaveFile = true;
  if (outputDir) args.downloadArtifactsDir = path.resolve(outputDir);
  if (opts["download-images-dir"]) args.downloadImagesDir = path.resolve(opts["download-images-dir"]);
  if (opts["inline-images"]) args.includeImagesInline = true;
  if (opts.sources || opts["include-sources"]) args.includeSources = true;
  if (opts.thoughts || opts["include-thoughts"]) args.includeThoughts = true;
  if (opts["no-wait"]) args.wait = false;
  if (opts["timeout-ms"]) args.timeoutMs = parseIntStrict(opts["timeout-ms"], "--timeout-ms", 5000, 7_200_000);
  if (opts["max-chars"]) args.maxResponseChars = parseIntStrict(opts["max-chars"], "--max-chars", 200, 500_000);
  if (opts["auth-user"]) args.authUser = opts["auth-user"];

  return { help: false, opts, args };
}

async function cmdAsk(argv) {
  const { help, opts, args } = buildAskArgs(argv);
  if (help) return printHelp();

  const { configPath } = resolvePortAndConfig(opts);
  if (opts.file.length > 0) {
    runRedactCheck(opts.file, { configPath });
  }

  const res = await withMcpClient(opts, (c) =>
    c.callTool(
      { name: "gemini_ask", arguments: args },
      undefined,
      resolveCallToolOptions("gemini_ask", args),
    ),
  );
  const parsed = extractToolPayload(res);
  const job = parsed.payload?.job;
  const md = job?.status === "completed" ? job?.response?.markdown : undefined;
  const savedFile = job?.response?.savedFile?.path;
  const savedImages = job?.response?.savedImages?.length;
  const savedArtifacts = job?.response?.savedArtifacts?.length;
  const notice =
    savedFile || savedImages || savedArtifacts
      ? `[saved${savedFile ? ` file=${savedFile}` : ""}${savedImages ? ` images=${savedImages}` : ""}${savedArtifacts ? ` artifacts=${savedArtifacts}` : ""}]`
      : undefined;

  printToolOutput(parsed, { jsonMode: Boolean(opts.json), markdownText: md, savedNotice: notice });
  return parsed.isError || parsed.payload?.ok === false ? 1 : 0;
}

export function buildPollArgs(argv) {
  const { opts, positionals } = parseCliArgs(argv, {
    ...GLOBAL_SPECS,
    "wait-ms": { type: "string" },
    action: { type: "string" },
    "max-chars": { type: "string" },
  });
  if (opts.help) return { help: true, opts, positionals, args: null };
  if (positionals.length === 0) throw new Error("gemini-bridge poll requires at least one <jobId>.");

  const args = positionals.length === 1 ? { jobId: positionals[0] } : { jobIds: positionals };
  if (opts["wait-ms"]) args.waitMs = parseIntStrict(opts["wait-ms"], "--wait-ms", 0, 300_000);
  if (opts.action) {
    const validActions = new Set(["poll", "confirm_research_plan", "approve_task_once", "cancel"]);
    if (!validActions.has(opts.action)) {
      throw new Error(
        `Invalid --action "${opts.action}": expected poll|confirm_research_plan|approve_task_once|cancel.`,
      );
    }
    args.action = opts.action;
  }
  if (opts["max-chars"]) args.maxResponseChars = parseIntStrict(opts["max-chars"], "--max-chars", 200, 500_000);
  return { help: false, opts, positionals, args };
}

async function cmdPoll(argv) {
  const { help, opts, positionals, args } = buildPollArgs(argv);
  if (help) return printHelp();

  const res = await withMcpClient(opts, (c) =>
    c.callTool(
      { name: "gemini_poll", arguments: args },
      undefined,
      resolveCallToolOptions("gemini_poll", args),
    ),
  );
  const parsed = extractToolPayload(res);
  const job = positionals.length === 1 ? parsed.payload?.job : undefined;
  const md = job?.status === "completed" ? job.response?.markdown : undefined;
  const savedFile = job?.response?.savedFile?.path;
  const savedImages = job?.response?.savedImages?.length;
  const savedArtifacts = job?.response?.savedArtifacts?.length;
  const notice =
    savedFile || savedImages || savedArtifacts
      ? `[saved${savedFile ? ` file=${savedFile}` : ""}${savedImages ? ` images=${savedImages}` : ""}${savedArtifacts ? ` artifacts=${savedArtifacts}` : ""}]`
      : undefined;
  printToolOutput(parsed, { jsonMode: Boolean(opts.json), markdownText: md, savedNotice: notice });
  return parsed.isError || parsed.payload?.ok === false ? 1 : 0;
}

async function cmdCall(argv) {
  const { opts, positionals } = parseCliArgs(argv, GLOBAL_SPECS);
  if (opts.help) return printHelp();
  const [toolName, rawJson] = positionals;
  if (!toolName) throw new Error("gemini-bridge call requires <toolName> ['<jsonArgs>'].");
  let args = {};
  if (rawJson === "-") {
    args = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } else if (rawJson !== undefined && rawJson.trim() !== "") {
    args = JSON.parse(rawJson);
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  if ((toolName === "gemini_ask" || toolName === "gemini_send_message") && Array.isArray(args.files) && args.files.length > 0) {
    const { configPath } = resolvePortAndConfig(opts);
    runRedactCheck(args.files.map(String), { configPath });
  }
  const res = await withMcpClient(opts, (c) =>
    c.callTool(
      { name: toolName, arguments: args },
      undefined,
      resolveCallToolOptions(toolName, args),
    ),
  );
  const parsed = extractToolPayload(res);
  console.log(JSON.stringify(parsed.payload, null, 2));
  return parsed.isError ? 1 : 0;
}

async function cmdSimpleTool(toolName, argv, buildArgs, mdExtractor) {
  const builtArgs = buildArgs(argv.opts, argv.positionals);
  const res = await withMcpClient(argv.opts, (c) =>
    c.callTool(
      { name: toolName, arguments: builtArgs },
      undefined,
      resolveCallToolOptions(toolName, builtArgs),
    ),
  );
  const parsed = extractToolPayload(res);
  const md = mdExtractor ? mdExtractor(parsed.payload) : undefined;
  printToolOutput(parsed, { jsonMode: Boolean(argv.opts.json), markdownText: md });
  return parsed.isError || parsed.payload?.ok === false ? 1 : 0;
}

function delegateCliPy(subArgs, globalOpts = {}) {
  const { port, configPath } = resolvePortAndConfig(globalOpts);
  const res = spawnSyncResult(pythonExe, [cliPy, ...subArgs], {
    ...process.env,
    GEMINI_BRIDGE_REPO: pkgDir,
    GEMINI_BRIDGE_CONFIG_PATH: configPath,
    GEMINI_EXTENSION_PORT: String(port),
    GEMINI_EXTENSION_DIR: defaultExtensionDir(),
    GEMINI_NODE_EXE: process.execPath,
  });
  return res;
}

function spawnSyncResult(cmd, args, env) {
  try {
    const out = execFileSync(cmd, args, { encoding: "utf8", env });
    if (out) process.stdout.write(out);
    return 0;
  } catch (err) {
    if (err?.stdout) process.stdout.write(String(err.stdout));
    if (err?.stderr) process.stderr.write(String(err.stderr));
    return typeof err?.status === "number" ? err.status : 1;
  }
}

async function ensureOrchestratorRunning(noAutoServe) {
  const healthy = async () => {
    try {
      const r = await fetch(`${orchestratorUrl}/health`, { signal: AbortSignal.timeout(500) });
      const data = await r.json();
      return data?.service === "gmo-v1";
    } catch {
      return false;
    }
  };
  if (await healthy()) return;
  if (noAutoServe || process.env.GEMINI_NO_AUTO_SERVE === "1") {
    throw new Error(`Orchestrator is not listening on ${orchestratorUrl}.`);
  }
  const child = spawn(process.execPath, [orchServerScript], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, GEMINI_BRIDGE_DIST: distEntry },
  });
  child.unref();
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (await healthy()) return;
  }
  throw new Error(`Orchestrator failed to start on ${orchestratorUrl}.`);
}

function formatJsonOrText(raw) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

async function cmdPool(argv) {
  const { sub, rest } = splitFirstPositional(argv);
  if (!sub || sub === "help") {
    if (rest.includes("--help") || rest.includes("-h") || !sub || sub === "help") {
      return printHelp();
    }
  }
  if (sub === "status") {
    const { opts } = parseCliArgs(rest, GLOBAL_SPECS);
    if (opts.help) return printHelp();
    try {
      const r = await fetch(`${orchestratorUrl}/api/state`, { signal: AbortSignal.timeout(1500) });
      const text = await r.text();
      let state = null;
      try {
        state = text ? JSON.parse(text) : null;
      } catch {
        state = text;
      }
      if (!r.ok) {
        console.log(
          JSON.stringify(
            { ok: false, running: true, status: r.status, url: orchestratorUrl, state },
            null,
            2,
          ),
        );
        return 1;
      }
      console.log(JSON.stringify({ ok: true, running: true, url: orchestratorUrl, state }, null, 2));
      return 0;
    } catch {
      const profiles = readJsonSafe(getPoolProfilesPath()) || [];
      console.log(JSON.stringify({ ok: false, running: false, url: orchestratorUrl, profiles }, null, 2));
      return opts["no-auto-serve"] || process.env.GEMINI_NO_AUTO_SERVE === "1" ? 1 : 0;
    }
  }
  if (sub === "metrics" || sub === "policy") {
    const { opts } = parseCliArgs(rest, GLOBAL_SPECS);
    if (opts.help) return printHelp();
    await ensureOrchestratorRunning(Boolean(opts["no-auto-serve"]));
    const toolName = sub === "metrics" ? "gemini_metrics" : "gemini_policy";
    const r = await fetch(`${orchestratorUrl}/internal/tool`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "cli", name: toolName, args: {} }),
    });
    console.log(formatJsonOrText(await r.text()));
    return r.ok ? 0 : 1;
  }
  if (sub === "delegate") {
    const { opts, positionals } = parseCliArgs(rest, {
      ...GLOBAL_SPECS,
      workspace: { type: "string" },
      session: { type: "string" },
      prompt: { type: "string" },
      key: { type: "string" },
      lane: { type: "string" },
      role: { type: "string" },
      model: { type: "string" },
      profile: { type: "string" },
      file: { type: "string", multiple: true },
      "write-scope": { type: "string", multiple: true },
      check: { type: "string", multiple: true },
      cap: { type: "string", multiple: true },
    });
    if (opts.help) return printHelp();
    const workspace = path.resolve(opts.workspace || process.cwd());
    const prompt = readPromptInput(positionals, opts.prompt);
    const session = opts.session || `cli-${path.basename(workspace)}`;
    const key = opts.key || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!prompt?.trim()) throw new Error("gemini-bridge pool delegate requires a prompt.");
    if (opts.file.length > 0) {
      const absFiles = opts.file.map((f) => (path.isAbsolute(f) ? f : path.resolve(workspace, f)));
      runRedactCheck(absFiles, { configPath: resolvePortAndConfig(opts).configPath });
    }
    await ensureOrchestratorRunning(Boolean(opts["no-auto-serve"]));
    const payload = {
      workspace,
      session,
      prompt,
      key,
      ...(opts.lane ? { lane: opts.lane } : {}),
      ...(opts.role ? { role: opts.role } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.profile ? { profile: opts.profile } : {}),
      ...(opts.file.length ? { files: opts.file } : {}),
      ...(opts["write-scope"].length ? { writeScope: opts["write-scope"] } : {}),
      ...(opts.check.length ? { checks: opts.check } : {}),
      ...(opts.cap.length ? { caps: opts.cap } : {}),
    };
    const r = await fetch(`${orchestratorUrl}/internal/tool`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "cli", name: "gemini_delegate", args: payload }),
    });
    console.log(formatJsonOrText(await r.text()));
    return r.ok ? 0 : 1;
  }
  if (sub === "collect" || sub === "cancel") {
    const { opts, positionals } = parseCliArgs(rest, {
      ...GLOBAL_SPECS,
      id: { type: "string" },
      workspace: { type: "string" },
      session: { type: "string" },
      ticket: { type: "string" },
      "wait-ms": { type: "string" },
    });
    if (opts.help) return printHelp();
    const id = opts.id || positionals[0];
    if (!id) throw new Error(`gemini-bridge pool ${sub} requires --id <taskId> (or positional <taskId>).`);
    const workspace = opts.ticket ? undefined : path.resolve(opts.workspace || process.cwd());
    const session = opts.ticket ? undefined : opts.session || `cli-${path.basename(workspace)}`;
    const args = {
      id,
      ...(opts.ticket ? { ticket: opts.ticket } : { workspace, session }),
      ...(sub === "collect" && opts["wait-ms"]
        ? { waitMs: parseIntStrict(opts["wait-ms"], "--wait-ms", 0, 55_000) }
        : {}),
    };
    await ensureOrchestratorRunning(Boolean(opts["no-auto-serve"]));
    const toolName = sub === "collect" ? "gemini_collect" : "gemini_task_cancel";
    const r = await fetch(`${orchestratorUrl}/internal/tool`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ host: "cli", name: toolName, args }),
    });
    console.log(formatJsonOrText(await r.text()));
    return r.ok ? 0 : 1;
  }
  throw new Error(`Unknown pool subcommand: ${sub}`);
}

function printHelp() {
  console.log(`gemini-bridge - CLI-first client for gemini-app-bridge (NixOS)

Usage:
  gemini-bridge [--port <n>] [--config <bridge.json>] [--no-auto-serve] [--json] [--help] <command> ...

Core Commands:
  status [--ensure-open]                  Show daemon and backend readiness; optionally open a managed page
  health [--auth-user <slot>]             Run full health diagnostic via cli.py
  tools                                   List all 19 Bridge MCP tools and arguments
  ask [options] <prompt|->                Ask Gemini (default --mode chat, --isolation temporary)
    --mode chat|task  --output-dir <dir>  --task-approval report_only|auto_allow_once
    --isolation temporary|session|persistent
    --session-key <k>  --conversation-id <id>  --new-chat  --keep-in-history
    --foreground-task (explicit extension backend only, with --mode task --new-chat --keep-in-history)
    --model Carbon|Neon|Hydrogen|Auto  --feature default|deep_research|create_image|canvas
    --research-plan auto_confirm|pause (for --feature deep_research; default auto_confirm)
    --gem <id>  --notebook <id> (repeatable)  --file <path> (repeatable; runs redact-check)
    --save-to-file <path>  --overwrite  --download-images-dir <dir>  --inline-images
    --sources  --thoughts  --no-wait  --timeout-ms <5000..7200000>  --max-chars <n>  --auth-user <slot>
  poll <jobId...> [--wait-ms <0..300000>] [--action poll|confirm_research_plan|approve_task_once|cancel] [--max-chars <n>]
  sessions [list|get|bind|delete|clear|purge_remote|sweep_untitled]
    --session-key <k>  --conversation-id <id>  --conversation-ids <c1,c2>
    --dry-run  --limit <1..200>  --no-delete-remote
  models | select-model <model>
  gems [list|get|enable|disable|delete] [gemId]
    --gem <id>  --custom-only  --include-hidden  --auth-user <slot>
  notebooks [--auth-user <slot>]
  tasks [list|get|create|update|pause|resume|confirm|delete] [taskId]
    --task-id <id>  --prompt <text>  --title <text>
    --hour <0..23>  --minute <0..59>  --every <1..365>  --unit day|week|month|year
    --days-of-week <1..7,...>  --repeat-count <1..1000>  --time-zone <iana>
    --model <m>  --language-code <code>  --conversation-id <id>  --no-auto-confirm  --auth-user <slot>
  conversations [--limit <1..200>] [--query <text>] [--fast-only]
  read [<conversationId>] [--last-turns <1..100>] [--thoughts] [--fast-only] [--output-dir <dir> --turn-index <n>]
  new-chat [--model <m>] [--temporary]
  send [<conversationId>] <prompt>
    --conversation-id <id>  --new-chat  --no-keep-history  --model <m>
    --file <path> (repeatable; runs redact-check)  --thoughts  --no-wait  --timeout-ms <5000..7200000>
  stop [<jobId>]
  call <toolName> ['<jsonArgs>'|-]        Call any Bridge MCP tool directly

Admin & Auto-Pairing:
  sync-extension [--quiet] [--wait-ms <ms>] [--sync-only] [--no-local-config] [--force]
  redact-check <paths...>
  copy-ext-path
  sync-gems [--dry-run] [--only <slug>] [--auth-user <slot>] [--file <catalog>]
  onboard [--auth-user <slot>] [--set-default] [--only <slug>]

Orchestrator Pool (GEMINI_ORCHESTRATOR_URL, default http://127.0.0.1:17421):
  pool status|metrics|policy
  pool delegate [--workspace <dir>] [--session <s>] [--key <k>] [--lane <l>] [--role <r>]
    [--model Neon|Hydrogen] [--profile <id>] [--file <rel>]...
    [--write-scope <glob>]... [--check <cmd>]... [--cap <cap>]... [--prompt <text>|<prompt>]
  pool collect|cancel --id <taskId> [--workspace <dir> --session <s> | --ticket <t>] [--wait-ms <ms>]`);
  return 0;
}

async function main() {
  const rawArgv = process.argv.slice(2);
  if (rawArgv.length === 0) return printHelp();

  // Extract leading global options cleanly before matching subcommand
  const leading = [];
  let idx = 0;
  while (idx < rawArgv.length && rawArgv[idx].startsWith("-")) {
    const a = rawArgv[idx];
    leading.push(a);
    idx++;
    const key = a.split("=")[0].replace(/^--?/, "");
    if (!a.includes("=") && (key === "port" || key === "p" || key === "config") && idx < rawArgv.length) {
      leading.push(rawArgv[idx++]);
    }
  }
  const sub = rawArgv[idx];
  const rest = [...leading, ...rawArgv.slice(idx + 1)];
  const { opts: globalOpts } = parseCliArgs(leading, GLOBAL_SPECS);
  if (!sub || sub === "help" || (globalOpts.help && !sub)) return printHelp();

  switch (sub) {
    case "status":
      return cmdStatus(rest);
    case "health": {
      const { opts } = parseCliArgs(rest, { ...GLOBAL_SPECS, "auth-user": { type: "string" } });
      if (opts.help) return printHelp();
      return delegateCliPy(["health", ...(opts["auth-user"] ? ["--auth-user", opts["auth-user"]] : [])], opts);
    }
    case "tools":
      return cmdTools(rest);
    case "ask":
      return cmdAsk(rest);
    case "poll":
      return cmdPoll(rest);
    case "sessions": {
      const parsed = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        "session-key": { type: "string" },
        "conversation-id": { type: "string" },
        "conversation-ids": { type: "string" },
        "dry-run": { type: "boolean" },
        limit: { type: "string" },
        "no-delete-remote": { type: "boolean" },
      });
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool("gemini_sessions", parsed, (o, pos) => ({
        action: pos[0] || "list",
        ...(o["session-key"] ? { sessionKey: o["session-key"] } : {}),
        ...(o["conversation-id"] ? { conversationId: o["conversation-id"] } : {}),
        ...(o["conversation-ids"] ? { conversationIds: o["conversation-ids"].split(",").filter(Boolean) } : {}),
        ...(o["dry-run"] ? { dryRun: true } : {}),
        ...(o.limit ? { limit: parseIntStrict(o.limit, "--limit", 1, 200) } : {}),
        ...(o["no-delete-remote"] ? { deleteRemote: false } : {}),
      }));
    }
    case "models": {
      const parsed = parseCliArgs(rest, GLOBAL_SPECS);
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool("gemini_list_models", parsed, () => ({}));
    }
    case "select-model": {
      const parsed = parseCliArgs(rest, GLOBAL_SPECS);
      if (parsed.opts.help) return printHelp();
      if (!parsed.positionals[0]) throw new Error("select-model requires <model>.");
      return cmdSimpleTool("gemini_select_model", parsed, (_, pos) => ({ model: pos[0] }));
    }
    case "gems": {
      const parsed = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        gem: { type: "string" },
        "custom-only": { type: "boolean" },
        "include-hidden": { type: "boolean" },
        "auth-user": { type: "string" },
      });
      if (parsed.opts.help) return printHelp();
      const action = parsed.positionals[0] || "list";
      if (action === "list" && !parsed.opts["custom-only"]) {
        return cmdSimpleTool("gemini_list_gems", parsed, (o) => ({
          ...(o["include-hidden"] ? { includeHidden: true } : {}),
          ...(o["auth-user"] ? { authUser: o["auth-user"] } : {}),
        }));
      }
      return cmdSimpleTool("gemini_gems", parsed, (o, pos) => ({
        action,
        ...(o.gem || pos[1] ? { gemId: o.gem || pos[1] } : {}),
        ...(o["custom-only"] ? { customOnly: true } : {}),
        ...(o["include-hidden"] ? { includeHidden: true } : {}),
        ...(o["auth-user"] ? { authUser: o["auth-user"] } : {}),
      }));
    }
    case "notebooks": {
      const parsed = parseCliArgs(rest, { ...GLOBAL_SPECS, "auth-user": { type: "string" } });
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool("gemini_list_notebooks", parsed, (o) => ({
        ...(o["auth-user"] ? { authUser: o["auth-user"] } : {}),
      }));
    }
    case "tasks": {
      const parsed = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        "task-id": { type: "string" },
        prompt: { type: "string" },
        title: { type: "string" },
        hour: { type: "string" },
        minute: { type: "string" },
        every: { type: "string" },
        unit: { type: "string" },
        "days-of-week": { type: "string" },
        "repeat-count": { type: "string" },
        "time-zone": { type: "string" },
        model: { type: "string" },
        "language-code": { type: "string" },
        "conversation-id": { type: "string" },
        "no-auto-confirm": { type: "boolean" },
        "auth-user": { type: "string" },
      });
      if (parsed.opts.help) return printHelp();
      const action = parsed.positionals[0] || "list";
      return cmdSimpleTool("gemini_tasks", parsed, (o, pos) => {
        const lang = o["language-code"]?.trim();
        if (lang !== undefined && (lang.length < 2 || lang.length > 16)) {
          throw new Error(`Invalid --language-code "${o["language-code"]}": expected 2..16 characters.`);
        }
        return {
          action,
          ...(o["task-id"] || pos[1] ? { taskId: o["task-id"] || pos[1] } : {}),
          ...(o.prompt ? { prompt: o.prompt } : {}),
          ...(o.title ? { title: o.title } : {}),
          ...(o.hour !== undefined ? { hour: parseIntStrict(o.hour, "--hour", 0, 23) } : {}),
          ...(o.minute !== undefined ? { minute: parseIntStrict(o.minute, "--minute", 0, 59) } : {}),
          ...(o.every !== undefined ? { every: parseIntStrict(o.every, "--every", 1, 365) } : {}),
          ...(o.unit ? { unit: o.unit } : {}),
          ...(o["days-of-week"] !== undefined ? { daysOfWeek: parseDaysOfWeek(o["days-of-week"]) } : {}),
          ...(o["repeat-count"] !== undefined
            ? { repeatCount: parseIntStrict(o["repeat-count"], "--repeat-count", 1, 1000) }
            : {}),
          ...(o["time-zone"] ? { timeZone: o["time-zone"] } : {}),
          ...(o.model ? { model: o.model } : {}),
          ...(lang ? { languageCode: lang } : {}),
          ...(o["conversation-id"] ? { conversationId: o["conversation-id"] } : {}),
          ...(o["no-auto-confirm"] ? { autoConfirm: false } : {}),
          ...(o["auth-user"] ? { authUser: o["auth-user"] } : {}),
        };
      });
    }
    case "conversations": {
      const parsed = parseCliArgs(rest, {
        "fast-only": { type: "boolean" },
        ...GLOBAL_SPECS,
        limit: { type: "string" },
        query: { type: "string" },
      });
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool("gemini_list_conversations", parsed, (o, pos) => ({
        ...(o["fast-only"] ? { fastOnly: true } : {}),
        ...(o.limit ? { limit: parseIntStrict(o.limit, "--limit", 1, 200) } : {}),
        ...(o.query || pos[0] ? { query: o.query || pos[0] } : {}),
      }));
    }
    case "read": {
      const parsed = parseCliArgs(rest, {
        "fast-only": { type: "boolean" },
        ...GLOBAL_SPECS,
        "last-turns": { type: "string" },
        "output-dir": { type: "string" },
        "turn-index": { type: "string" },
        thoughts: { type: "boolean" },
        "include-thoughts": { type: "boolean" },
      });
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool(
        "gemini_get_conversation",
        parsed,
        (o, pos) => ({
          ...(o["fast-only"] ? { fastOnly: true } : {}),
          ...(pos[0] ? { conversationId: pos[0] } : {}),
          ...(o["last-turns"] ? { lastNTurns: parseIntStrict(o["last-turns"], "--last-turns", 1, 100) } : {}),
          ...(o["output-dir"] ? { downloadArtifactsDir: o["output-dir"] } : {}),
          ...(o["turn-index"] !== undefined ? { artifactTurnIndex: parseIntStrict(o["turn-index"], "--turn-index", 0, Number.MAX_SAFE_INTEGER) } : {}),
          ...(o.thoughts || o["include-thoughts"] ? { includeThoughts: true } : {}),
        }),
        (payload) =>
          Array.isArray(payload?.turns)
            ? payload.turns
                .map((t) => `## Turn ${t.index}\n### User\n${t.userText || ""}\n\n### Gemini\n${t.assistantMarkdown || ""}`)
                .join("\n\n---\n\n")
            : undefined,
      );
    }
    case "new-chat": {
      const parsed = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        model: { type: "string" },
        temporary: { type: "boolean" },
      });
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool("gemini_new_chat", parsed, (o, pos) => ({
        ...(o.model || pos[0] ? { model: o.model || pos[0] } : {}),
        ...(o.temporary ? { temporary: true } : {}),
      }));
    }
    case "send": {
      const parsed = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        "conversation-id": { type: "string" },
        "new-chat": { type: "boolean" },
        "no-keep-history": { type: "boolean" },
        model: { type: "string" },
        file: { type: "string", multiple: true },
        thoughts: { type: "boolean" },
        "include-thoughts": { type: "boolean" },
        "no-wait": { type: "boolean" },
        "timeout-ms": { type: "string" },
      });
      if (parsed.opts.help) return printHelp();
      let convId = parsed.opts["conversation-id"];
      let promptParts = parsed.positionals;
      if (!convId && !parsed.opts["new-chat"] && promptParts.length >= 2) {
        convId = promptParts[0] === "-" ? undefined : promptParts[0];
        promptParts = promptParts.slice(1);
      }
      const prompt = promptParts.join(" ");
      if (!prompt.trim()) throw new Error("gemini-bridge send requires <convId> <prompt> (or --new-chat <prompt>).");
      if (parsed.opts.file.length > 0) {
        runRedactCheck(parsed.opts.file, { configPath: resolvePortAndConfig(parsed.opts).configPath });
      }
      return cmdSimpleTool(
        "gemini_send_message",
        parsed,
        (o) => ({
          prompt,
          ...(convId ? { conversationId: convId } : {}),
          ...(o["new-chat"] ? { newChat: true } : {}),
          ...(o["no-keep-history"] ? { keepInHistory: false } : {}),
          ...(o.model ? { model: o.model } : {}),
          ...(o.file.length ? { files: o.file.map((p) => path.resolve(p)) } : {}),
          ...(o.thoughts || o["include-thoughts"] ? { includeThoughts: true } : {}),
          ...(o["no-wait"] ? { waitForCompletion: false } : {}),
          ...(o["timeout-ms"] ? { timeoutMs: parseIntStrict(o["timeout-ms"], "--timeout-ms", 5000, 7_200_000) } : {}),
        }),
        (payload) => payload?.job?.response?.markdown,
      );
    }
    case "stop": {
      const parsed = parseCliArgs(rest, GLOBAL_SPECS);
      if (parsed.opts.help) return printHelp();
      return cmdSimpleTool("gemini_stop_generation", parsed, (_, pos) => ({
        ...(pos[0] ? { jobId: pos[0] } : {}),
      }));
    }
    case "call":
      return cmdCall(rest);
    case "redact-check": {
      const { opts, positionals } = parseCliArgs(rest, GLOBAL_SPECS);
      if (opts.help) return printHelp();
      if (positionals.length === 0) {
        throw new Error("redact-check requires at least one path.");
      }
      return delegateCliPy(["redact-check", ...positionals], opts);
    }
    case "sync-extension":
      return cmdSyncExtension(rest);
    case "copy-ext-path": {
      const { opts } = parseCliArgs(rest, GLOBAL_SPECS);
      if (opts.help) return printHelp();
      return delegateCliPy(["copy-ext-path"], opts);
    }
    case "sync-gems": {
      const { opts } = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        "dry-run": { type: "boolean" },
        only: { type: "string" },
        "auth-user": { type: "string" },
        file: { type: "string" },
      });
      if (opts.help) return printHelp();
      return delegateCliPy(
        [
          "sync-gems",
          ...(opts["dry-run"] ? ["--dry-run"] : []),
          ...(opts.only ? ["--only", opts.only] : []),
          ...(opts["auth-user"] ? ["--auth-user", opts["auth-user"]] : []),
          ...(opts.file ? ["--file", opts.file] : []),
        ],
        opts,
      );
    }
    case "onboard": {
      const { opts } = parseCliArgs(rest, {
        ...GLOBAL_SPECS,
        "auth-user": { type: "string" },
        "set-default": { type: "boolean" },
        only: { type: "string" },
      });
      if (opts.help) return printHelp();
      return delegateCliPy(
        [
          "onboard",
          ...(opts["auth-user"] ? ["--auth-user", opts["auth-user"]] : []),
          ...(opts["set-default"] ? ["--set-default"] : []),
          ...(opts.only ? ["--only", opts.only] : []),
        ],
        opts,
      );
    }
    case "pool":
      return cmdPool(rest);
    default:
      throw new Error(`Unknown command: ${sub}. Run 'gemini-bridge --help'.`);
  }
}

const isDirectEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();

function flushStream(stream) {
  return new Promise((resolve) => {
    if (!stream || stream.destroyed || stream.writableEnded) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      stream.removeListener("error", onError);
      resolve();
    };
    const onError = () => {
      // Handle EPIPE (e.g. closed downstream reader) without crashing or hanging.
      done();
    };
    stream.once("error", onError);
    try {
      stream.write("", () => {
        done();
      });
    } catch {
      done();
    }
  });
}

async function flushAndExit(code) {
  const exitCode = typeof code === "number" ? code : 0;
  // Drain buffered stdout/stderr writes before exiting so >64 KiB pipe outputs are never truncated,
  // while still exiting promptly even if HTTP keep-alive sockets remain open.
  await Promise.all([flushStream(process.stdout), flushStream(process.stderr)]);
  process.exit(exitCode);
}

if (isDirectEntry) {
  process.stdout.on("error", (err) => {
    if (err?.code === "EPIPE") process.exit(0);
  });
  process.stderr.on("error", (err) => {
    // Swallow stderr EPIPE without masking the command's real exit code.
    if (err?.code === "EPIPE") return;
  });
  main()
    .then((code) => flushAndExit(typeof code === "number" ? code : 0))
    .catch((err) => {
      if (err?.code !== "EPIPE") {
        console.error(err instanceof Error ? err.message : String(err));
      }
      void flushAndExit(process.exitCode || 1);
    });
}
