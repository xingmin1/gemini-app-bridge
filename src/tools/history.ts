import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { JobManager } from "../core/job-manager.js";
import { saveDownloadedArtifacts, validateSafeOutputPath } from "../core/artifacts.js";
import { finalizeExtraction, stripGeminiCites } from "../core/markdown.js";
import type { GeminiDriver } from "../drivers/types.js";
import type { CodeBlock } from "../types.js";
import { errorToolResult, formatPublicSessionSnapshot, isGatedStatus, okToolResult } from "./helpers.js";

const FENCED_CODE_RE = /```([a-zA-Z0-9_+#.-]*)\n([\s\S]*?)```/g;
const FAST_CODE_MARKER_RE =
  /```([a-zA-Z0-9_+#.-]+)\?code_(?:reference|stdout)&code_event_index=\d+/g;

function extractCodeBlocksFromMd(md: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  FENCED_CODE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCED_CODE_RE.exec(md)) !== null) {
    blocks.push({
      language: (m[1] || "").trim().toLowerCase(),
      code: m[2].replace(/\r\n/g, "\n").replace(/\n$/, ""),
    });
  }
  return blocks;
}

const GET_CONVERSATION_INPUT = {
  fastOnly: z.boolean().default(false).describe("Require fast RPC without browser history fallback."),
  conversationId: z.string().min(1).optional().describe("Conversation ID or URL."),
  lastNTurns: z.number().int().min(1).max(100).default(10).describe("Recent turns limit."),
  includeThoughts: z.boolean().default(false).describe("Include thoughts."),
  downloadArtifactsDir: z.string().min(1).optional().describe("Download file artifacts from the specified conversation to this local directory."),
  artifactTurnIndex: z.number().int().min(0).optional().describe("Response index for download; defaults to the last returned turn."),
};

const LIST_CONVERSATIONS_INPUT = {
  fastOnly: z.boolean().default(false).describe("Require fast RPC without sidebar fallback."),
  limit: z.number().int().min(1).max(200).default(20).describe("Max conversations."),
  query: z.string().optional().describe("Case-insensitive title/ID filter."),
};

const OPEN_CONVERSATION_INPUT = {
  conversationId: z.string().min(1).describe("Conversation ID or URL."),
};

export function registerHistoryTools(
  server: McpServer,
  driver: GeminiDriver,
  jobManager: JobManager,
): void {
  server.registerTool(
    "gemini_get_conversation",
    {
      title: "Get Gemini Conversation Turns",
      description: "Read recent turns from the active or specified conversation.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: GET_CONVERSATION_INPUT,
    },
    async ({ conversationId, lastNTurns, includeThoughts, downloadArtifactsDir, artifactTurnIndex, fastOnly }) => {
      try {
        if (fastOnly && (!conversationId || downloadArtifactsDir || artifactTurnIndex !== undefined || !driver.fastGetConversation)) {
          throw new Error("FAST_HISTORY_UNAVAILABLE: Strict read requires a conversation ID and a fast driver, without artifact download.");
        }
        if (downloadArtifactsDir && !conversationId) {
          throw new Error("A conversation ID is required to download existing artifacts.");
        }
        if (artifactTurnIndex !== undefined && !downloadArtifactsDir) {
          throw new Error("artifactTurnIndex requires downloadArtifactsDir.");
        }
        if (downloadArtifactsDir) {
          validateSafeOutputPath(downloadArtifactsDir, { outputRoot: driver.config.outputRoot, isDirectory: true });
        }
        // Zero-tab fast-path via hNvQHb (ListConversationTurns): no Chrome tab, no DOM lease needed!
        if (conversationId && !downloadArtifactsDir && typeof driver.fastGetConversation === "function") {
          try {
            const fastConv = await driver.fastGetConversation({
              conversationId,
              lastNTurns,
              includeThoughts,
              ...(fastOnly ? { fastOnly: true } : {}),
            });
            if (fastOnly && fastConv.transport !== "fast_rpc") {
              throw new Error("FAST_HISTORY_UNCONFIRMED: The extension did not confirm strict fast read.");
            }
            const turns = fastConv.turns.map((t) => {
              const md = stripGeminiCites(
                t.assistantMarkdown.replace(FAST_CODE_MARKER_RE, "```$1"),
              ).trim();
              const thoughts =
                includeThoughts && t.thoughts ? stripGeminiCites(t.thoughts).trim() : undefined;
              return {
                index: t.index,
                userText: t.userText,
                assistantMarkdown: md,
                assistantPlainText: md,
                ...(thoughts ? { thoughts } : {}),
                codeBlocks: extractCodeBlocksFromMd(md),
                ...(t.sources && t.sources.length > 0 ? { sources: t.sources } : {}),
                ...(t.canvas ? { canvas: t.canvas } : {}),
              };
            });
            return okToolResult({
              ok: true,
              transport: "fast_rpc",
              session: {
                status: fastConv.inProgress ? "generating" : "ready",
                url: fastConv.url,
                conversationId: fastConv.conversationId,
                title: fastConv.title,
                currentModel: null,
                connectionMode: driver.connectionMode,
              },
              turns,
            });
          } catch (fastErr) {
            const msg = fastErr instanceof Error ? fastErr.message : String(fastErr);
            if (fastOnly) throw fastErr;
            if (msg.includes("NEEDS_LOGIN:")) {
              return okToolResult({
                ok: false,
                session: {
                  status: "needs_login",
                  url: driver.config.appUrl,
                  conversationId: null,
                  title: null,
                  currentModel: null,
                  connectionMode: driver.connectionMode,
                  actionRequired: "Google session is not signed in or expired in Chrome.",
                },
                turns: [],
              });
            }
            if (msg.includes("CONVERSATION_NOT_FOUND:")) {
              return errorToolResult(msg);
            }
            // Otherwise fall back to DOM conversation reading below
          }
        }

        const readTurns = async () => {
          const preSession = await driver.inspectSession({ ensureOpen: true });
          if (isGatedStatus(preSession)) {
            return okToolResult({ ok: false, session: preSession, turns: [] });
          }

          let openedId: string | undefined;
          if (conversationId) {
            const opened = await driver.openConversation(conversationId);
            openedId = opened.id;
            if (opened.gateSnapshot) {
              return okToolResult({ ok: false, session: opened.gateSnapshot, turns: [] });
            }
          }

          const session = await driver.inspectSession({ ensureOpen: false });
          if (isGatedStatus(session)) {
            return okToolResult({ ok: false, session, turns: [] });
          }

          if (downloadArtifactsDir && (!openedId || session.conversationId !== openedId)) {
            throw new Error("The browser did not confirm the requested conversation for download.");
          }

          const rawTurns = await driver.extractRawConversation({
            lastNTurns,
            includeThoughts,
          });
          const turns = rawTurns.map((t) => {
            const finalized = finalizeExtraction(t.raw, includeThoughts);
            return {
              index: t.index,
              userText: t.userText,
              assistantMarkdown: finalized.markdown,
              assistantPlainText: finalized.plainText,
              ...(finalized.thoughts ? { thoughts: finalized.thoughts } : {}),
              codeBlocks: finalized.codeBlocks,
              ...(finalized.sources.length > 0 ? { sources: finalized.sources } : {}),
            };
          });

          if (downloadArtifactsDir) {
            const index = artifactTurnIndex ?? rawTurns.at(-1)?.index;
            if (index === undefined) throw new Error("The conversation has no response turn to download.");
            const raw = await driver.extractRawTurn(index, { includeThoughts: false, extractImages: false, extractArtifacts: true });
            const { saved, failed } = await saveDownloadedArtifacts(
              raw.artifacts ?? [], downloadArtifactsDir, `conversation-turn-${index}`, { outputRoot: driver.config.outputRoot },
            );
            return okToolResult({ ok: true, session, turns, artifactTurnIndex: index, savedArtifacts: saved, failedArtifacts: failed });
          }
          return okToolResult({
            ok: true,
            session,
            turns,
          });
        };

        if (conversationId) {
          const lease = await jobManager.withExclusiveLease("get_conv", readTurns);
          if (!lease.acquired) {
            const session = await driver.inspectSession({ ensureOpen: false });
            return okToolResult({
              ok: false,
              busy: true,
              activeJobId: lease.activeJobId,
              session: {
                ...session,
                actionRequired: `Managed tab is reserved by active job "${lease.activeJobId}". Cannot navigate while running.`,
              },
              turns: [],
            });
          }
          return lease.value;
        }

        return await readTurns();
      } catch (err) {
        return errorToolResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "gemini_list_conversations",
    {
      title: "List Recent Gemini Conversations",
      description:
        "Expand the Gemini App sidebar if collapsed and list recent and pinned conversations. (For MCP-isolated sessions only, prefer gemini_sessions.)",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: LIST_CONVERSATIONS_INPUT,
    },
    async ({ limit, query, fastOnly }) => {
      try {
        if (fastOnly) {
          if (!driver.fastListConversations) {
            throw new Error("FAST_HISTORY_UNAVAILABLE: Driver does not support strict fast list.");
          }
          const conversations = await driver.fastListConversations({ limit, query });
          return okToolResult({ ok: true, transport: "fast_rpc", conversations });
        }
        const listOnce = async () => {
          const res = await driver.listConversations({ limit, query });
          if (res.gateSnapshot) {
            return okToolResult({ ok: false, session: res.gateSnapshot, conversations: [] });
          }
          const rawSession = await driver.inspectSession({ ensureOpen: false });
          return okToolResult({
            ok: true,
            session: formatPublicSessionSnapshot(rawSession, driver, { ensureOpen: false }),
            conversations: res.conversations,
          });
        };

        // Both zero-tab list RPCs require the live app and extension >= 2.4.
        // Legacy drivers navigate the sidebar and must respect the DOM lease.
        if (driver.supportsZeroTabListModels?.()) {
          return await listOnce();
        }

        const lease = await jobManager.withExclusiveLease("list_conversations", listOnce);
        if (lease.acquired) return lease.value;
        return okToolResult({
          ok: false, busy: true, activeJobId: lease.activeJobId, conversations: [],
        });
      } catch (err) {
        return errorToolResult(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.registerTool(
    "gemini_open_conversation",
    {
      title: "Open Gemini Conversation",
      description:
        "Navigate to an existing Gemini App conversation by conversationId or full /app/<id> URL.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: OPEN_CONVERSATION_INPUT,
    },
    async ({ conversationId }) => {
      try {
        const lease = await jobManager.withExclusiveLease("open_conv", async () => {
          const opened = await driver.openConversation(conversationId);
          if (opened.gateSnapshot) {
            return okToolResult({ ok: false, session: opened.gateSnapshot, turnCount: 0 });
          }

          const session = await driver.inspectSession({ ensureOpen: false });
          if (isGatedStatus(session)) {
            return okToolResult({ ok: false, session, turnCount: 0 });
          }

          const probe = await driver.probeStream();
          return okToolResult({
            ok:
              session.status === "ready" ||
              session.status === "generating" ||
              session.status === "awaiting_research_plan",
            session,
            turnCount: probe.responseCount,
          });
        });

        if (!lease.acquired) {
          const session = await driver.inspectSession({ ensureOpen: false });
          return okToolResult({
            ok: false,
            busy: true,
            activeJobId: lease.activeJobId,
            session: {
              ...session,
              actionRequired: `Managed tab is reserved by active job "${lease.activeJobId}". Poll or stop it first.`,
            },
            turnCount: 0,
          });
        }
        return lease.value;
      } catch (err) {
        return errorToolResult(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
