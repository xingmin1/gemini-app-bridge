---
name: gemini-app-bridge
description: CLI-first bridge to the user's logged-in Gemini Web App via Chrome extension. Use `gemini-bridge` CLI commands for second-brain queries, `/app` Task cloud Debian 12 sandbox deliverables, deep web grounding, Canvas, image generation, Gems, and NotebookLM without mounting permanent MCP schemas.
---

# Gemini App Bridge (CLI-First)

Use the `gemini-bridge` command directly from the shell. Do **not** mount permanent MCP servers unless an explicit host-native plugin integration requires it.

## Quick Health & Status Check

```sh
gemini-bridge status
gemini-bridge health
```

- **Liveness rule**: Upstream Google removed `ViewerRpcs.getUserStatus`, so `gemini_usage` returns `usageUnsupported: true`. Judge readiness by `bridge.diagnostics.extensionConnected === true`, `bridge.zeroTabReady === true`, and `bridge.tokenStatus.status === "valid"`.
- For the tuf3 Orca route use the paired extension and dedicated daemon on 53255. A connected local MCP client uses `gemini-app-mcp --connect` with the same environment. For the old Chrome extension, only sync explicitly with `env GEMINI_EXTENSION_DIR="$HOME/.local/share/gemini-app-bridge/extension" gemini-bridge --port 17321 --config "$HOME/.local/share/gemini-app-mcp/bridge.json" sync-extension`. Do not sync the Orca extension as a repair step while it is in use.
- On tuf3 port 53255, create private output directories under `"${XDG_STATE_HOME:-$HOME/.local/state}/gemini-app-bridge-orca"`. The `/tmp` output examples below apply only to a daemon whose configured output root allows those paths.
- For strict history, use `conversations --fast-only` or `read <conversationId> --fast-only` and require `transport=fast_rpc`. This requires a matching daemon and extension. Omit this flag for explicit same-turn artifact download.

## Mode Routing Policy (`--mode task` vs `--mode chat`)

- **Prefer `--mode task` for file-producing or material-heavy deliverables**: Whenever a task takes read-only local inputs (background notes, requirements, codebases, PDFs/DOCX/XLSX/PPTX/ZIP/images or packaged directories via `--file`) and asks Gemini to analyze, run cloud sandbox tooling, and produce downloadable files or structured reports, explicitly pass `--mode task` together with `--output-dir <dir>` (and optionally `--save-to-file <path>`).
- **Why `/app` `Task` instead of `/agent`**: `/app` `Chat | Task` -> `Task` starts a fresh isolated `/app` task thread in the background tab (`active: false`, zero focus stealing), lets you choose `Carbon` (`4 Carbon`), `Neon` (`4 Neon`), `Hydrogen` (`4 Hydrogen`), or `Auto`, and exposes the cloud Debian 12 sandbox for multi-format artifact generation. If the isolated tab was previously on `/agent`, the bridge navigates back to `/app` automatically. If the `Task` toggle cannot be verified active, the bridge fails closed with `TASK_MODE_UNAVAILABLE` or `TASK_MODE_SWITCH_FAILED` rather than silently falling back to `Chat`.
- **Keep `--mode chat` (the default)** for fast zero-tab Q&A, quick web grounding, Gems, NotebookLM, and lightweight code discussions.

## Common Commands

```sh
# 1. One-shot isolated Chat prompt (defaults to --mode chat --isolation temporary)
gemini-bridge ask "Summarize Node 24 vs 22 built-in SQLite differences."

# 2. Cloud sandbox Task mode with packaged inputs, Carbon model, and artifact download
gemini-bridge ask --mode task --model Carbon --file ./context-dir --file ./spec.pdf \
  --output-dir /tmp/gemini-out --save-to-file /tmp/gemini-out/summary.md --json \
  "Audit the attached materials and generate an Excel comparison workbook plus executive summary."

# 3. Continue a long-running Task after 135s automatic async handoff
gemini-bridge poll <jobId> --wait-ms 30000 --json

# 4. Handle Task 154 / Allow confirmation card explicitly
# Default --task-approval report_only returns awaitingTaskApproval=true / TASK_APPROVAL_REQUIRED
# Review the returned prompt, then either approve once or cancel:
gemini-bridge poll <jobId> --action approve_task_once --wait-ms 30000 --json
gemini-bridge poll <jobId> --action cancel

# 5. True Gemini Deep Research (research plan -> cloud research -> immersive report; default 45m timeout)
gemini-bridge ask --feature deep_research --model Neon --sources --save-to-file /tmp/deep-report.md \
  "Compare 2026 Rust async runtime architectures and production benchmarks."

# 5b. Pause at the Deep Research plan before confirming execution
gemini-bridge ask --feature deep_research --research-plan pause --json "Survey 2026 embodied AI companies."
gemini-bridge poll <jobId> --action confirm_research_plan --wait-ms 60000 --json

# 5c. Quick grounded web search with source links (Chat mode)
gemini-bridge ask --sources --save-to-file /tmp/report.md "Verify upstream release notes for ..."

# 6. Upload code/docs safely in Chat mode (automatically runs cli.py redact-check first)
gemini-bridge ask --model Neon --file src/main.ts --file docs/spec.md "Audit edge cases in this module."

# 7. Multi-turn isolated session or existing conversation ID
gemini-bridge ask --isolation session --session-key arch-review "Analyze option A vs B."
gemini-bridge ask --isolation session --session-key arch-review "Drill into failure modes of option A."
gemini-bridge ask --conversation-id <convId> "Follow up on the existing conversation."

# 8. Image generation (requires --download-images-dir)
gemini-bridge ask --feature create_image --model Neon --download-images-dir /tmp/gemini-images "Retro pixel server rack"

# 9. Long-running async dispatch & polling
gemini-bridge ask --no-wait --json "Deep architecture comparison..."
gemini-bridge poll <jobId> --wait-ms 45000

# 10. Models, Gems/Skills, NotebookLM, Scheduled Tasks, Conversations
gemini-bridge models
gemini-bridge gems
gemini-bridge notebooks
gemini-bridge tasks list
gemini-bridge tasks create --prompt "Daily tech digest" --hour 9 --minute 0 --unit week --days-of-week 1,3,5 --time-zone Asia/Shanghai
gemini-bridge conversations --limit 20
gemini-bridge read <conversationId> --last-turns 10

# 11. Escape hatch for any of the 19 Bridge MCP tools
gemini-bridge tools
gemini-bridge call gemini_sessions '{"action":"sweep_untitled","dryRun":true}'
```

Notice flag names in `ask`: use `--mode task|chat`, `--feature default|deep_research|create_image|canvas`, `--research-plan auto_confirm|pause`, `--output-dir <dir>` (`downloadArtifactsDir`), `--task-approval report_only|auto_allow_once`, `--sources` (`includeSources`), `--thoughts` (`includeThoughts`), `--no-wait` (`wait: false`), `--timeout-ms <5000..7200000>`, `--gem <id>` (`gemId`), `--notebook <id>` (`notebookIds`).

## Deep Research, Task Mode Timeouts, Approvals & Artifacts

- **True Deep Research (`--feature deep_research`)**: Runs Gemini's real multi-stage Deep Research workflow in an isolated background tab (`active: false`): proposes a Research Plan, automatically confirms `Start research` by default (`--research-plan auto_confirm`), detaches to zero-tab cloud polling (`hNvQHb` + `vCj0tc`), and extracts the full immersive Deep Research Report with citations. Pass `--research-plan pause` to stop at `awaiting_research_plan` and review before calling `gemini-bridge poll <jobId> --action confirm_research_plan`.
- **Long timeouts, async handoff & timeout preservation**:
  - `--timeout-ms` accepts up to **`7200000` (2 hours)**. Default timeouts are **`2700000` (45 minutes)** for `--feature deep_research` and **`1800000` (30 minutes)** for `--mode task`.
  - When a synchronous wait exceeds 135s, the bridge hands the job off cleanly and returns `handedOffToAsync: true` with `job.jobId` so callers can resume via `gemini-bridge poll <jobId> --wait-ms 60000` (`poll --wait-ms` accepts up to **`300000` / 5 minutes**).
  - **Timeout safety invariant**: If any job reaches `timed_out` after a remote `conversationId` was created, the bridge strictly preserves that remote conversation (skipping `auto_delete`) and returns the `conversationId` so you can read the finished cloud report later with `gemini-bridge read <conversationId>`.
- **154 / Allow safety gate**: When Gemini Task pauses for external action permission (`spark-waiting-for-user-banner`, `remy-confirmation-card-v2`, or Allow/Deny confirmation buttons), `--task-approval report_only` (the default) stops immediately and returns `awaitingTaskApproval: true`, `errorCode: "TASK_APPROVAL_REQUIRED"`, and the card prompt text. Only pass `--task-approval auto_allow_once` in controlled workflows where single-step approval is explicitly desired; the bridge never clicks `Always allow`.
- **Sandbox artifact download**: Pass `--output-dir <dir>` to download cloud sandbox file cards, download links, generated images, and Canvas outputs through the extension's existing minimal host permissions (zero `<all_urls>` or `cookies` permissions). Filenames are sanitized against path traversal and returned under `job.response.savedArtifacts` (`[{ name, path, bytes, mimeType }]`).

## Security & Upstream Quirks

- **Secrets protection**: Never upload `.env`, private keys, tokens, cookies, or `bridge.json`. Always check untrusted folders with `gemini-bridge redact-check <path>` before sending external context; `--file` runs `redact-check` automatically before dispatching.
- **Supported models**: Use `Carbon`, `Neon`, `Hydrogen`, or `Auto`. When the logged-in Gemini account exposes non-disabled `4 Carbon`, the bridge allows `Carbon` directly without static Pro-tier downgrade.
- **Avoid deprecated patterns**:
  - Do **not** combine `--mode task` with `--isolation temporary` (Task mode runs in an isolated `/app` task thread).
  - Do **not** use `gemini-bridge new-chat --temporary` (`TEMP_CHAT_UNAVAILABLE` on many accounts); use `gemini-bridge ask --isolation temporary` for Chat mode instead.
  - Prefer `gemini-bridge ask` / `gemini-bridge read` over `send` (legacy DOM path) and note `gemini_screenshot` is intentionally disabled in extension privacy mode.
  - Only use `gemini-bridge pool {status,metrics,policy,delegate,collect,cancel}` after configuring `~/.gemini/orchestrator/{profiles,policy}.json` for multi-profile Chrome orchestration (`127.0.0.1:17421`).
