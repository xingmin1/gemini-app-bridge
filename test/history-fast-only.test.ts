import { expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { JobManager } from "../src/core/job-manager.js";
import { ExtensionDriver } from "../src/drivers/extension-driver.js";
import type { ExtensionBridgeServer } from "../src/extension/bridge.js";
import { createLogger } from "../src/logger.js";
import { registerHistoryTools } from "../src/tools/history.js";
import type { AppConfig } from "../src/types.js";

function fixture() {
  const rpc = vi.fn();
  const driver = new ExtensionDriver(
    { appUrl: "https://gemini.google.com/app" } as AppConfig,
    createLogger(false),
    { callRpc: rpc, isClientConnected: () => true, extensionVersion: "2.12.0" } as unknown as ExtensionBridgeServer,
  );
  const dom = vi.spyOn(driver, "inspectSession").mockRejectedValue(new Error("unexpected DOM"));
  const lease = vi.fn();
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<{isError?: boolean; structuredContent?: Record<string, unknown>}>>();
  const server = { registerTool: (name: string, _spec: unknown, handler: (typeof handlers extends Map<string, infer T> ? T : never)) => handlers.set(name, handler) };
  registerHistoryTools(server as unknown as McpServer, driver, { withExclusiveLease: lease } as unknown as JobManager);
  const list = () => handlers.get("gemini_list_conversations")!({ limit: 10, fastOnly: true });
  const read = (overrides = {}) => handlers.get("gemini_get_conversation")!({
    conversationId: "fixture123", lastNTurns: 10, includeThoughts: false, fastOnly: true, ...overrides,
  });
  return { rpc, dom, lease, list, read };
}

it("strict list and read return only extension-confirmed fast RPC", async () => {
  const f = fixture();
  const conversation = { conversationId: "fixture123", turns: [], transport: "fast_rpc" };
  f.rpc.mockResolvedValueOnce({ transport: "fast_rpc", conversations: [] }).mockResolvedValueOnce(conversation);
  expect((await f.list()).structuredContent).toMatchObject({ ok: true, transport: "fast_rpc", conversations: [] });
  expect((await f.read()).structuredContent).toMatchObject({ ok: true, transport: "fast_rpc", turns: [] });
  expect(f.rpc.mock.calls.map(([name]) => name)).toEqual([
    "strict_list_conversations", "strict_get_conversation",
  ]);
  expect(f.dom).not.toHaveBeenCalled();
  expect(f.lease).not.toHaveBeenCalled();
});

it("rejects failed fast RPC or legacy responses without entering DOM or leasing a page", async () => {
  const f = fixture();
  for (const action of [f.list, f.read]) {
    f.rpc.mockRejectedValueOnce(new Error("fixture RPC failed"));
    expect(await action()).toMatchObject({ isError: true, structuredContent: { error: "fixture RPC failed" } });
  }
  f.rpc.mockResolvedValueOnce([]).mockResolvedValueOnce({ turns: [] });
  for (const action of [f.list, f.read]) {
    expect(await action()).toMatchObject({ isError: true,
      structuredContent: { error: expect.stringContaining("FAST_HISTORY_UNCONFIRMED") } });
  }
  expect(f.rpc).toHaveBeenCalledTimes(4);
  expect(f.dom).not.toHaveBeenCalled();
  expect(f.lease).not.toHaveBeenCalled();
});

it("strict history and artifact download are separate entry paths", async () => {
  const f = fixture();
  expect(await f.read({ downloadArtifactsDir: "/fixture" })).toMatchObject({ isError: true });
  f.lease.mockResolvedValue({ acquired: true, value: { existingArtifactPath: true } });
  expect(await f.read({ fastOnly: false, downloadArtifactsDir: "/fixture", artifactTurnIndex: 0 }))
    .toMatchObject({ existingArtifactPath: true });
  expect(f.lease).toHaveBeenCalledWith("get_conv", expect.any(Function));
  expect(f.rpc).not.toHaveBeenCalled();
});
