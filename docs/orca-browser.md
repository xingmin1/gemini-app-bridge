# Orca embedded browser backend

The Bridge defaults to the local Orca embedded browser. The MCP tools and the
`gemini-bridge ask`, `poll` and `status` commands are unchanged. An already
running daemon keeps its backend until it is replaced. Use one authenticated
daemon for submission and polling.

Set `GEMINI_ORCA_WORKTREE` in the daemon environment to a stable Orca selector
such as `path:/absolute/path/to/workspace`. Set `GEMINI_ORCA_PROFILE` to the ID of
an existing Orca browser profile if the Orca default is unsuitable. On Linux
the backend resolves `ORCA_CLI_COMMAND` or `orca-ide`. It asks the local Orca
runtime to create an embedded page without activating it and pins subsequent
commands to the returned page ID. It does not use the server-side
`--headless` placement or open regular Chrome.

The Orca browser profile must already be signed in. The Bridge does not import
cookies, transfer an extension pairing, or open a remote debugging endpoint.
The authenticated loopback MCP endpoint retains the existing Bridge protocol.
The legacy Chrome extension is available only when explicitly requested with
`--driver extension` or `GEMINI_DRIVER=extension`. Playwright/CDP remains an
explicit choice for stdio.

Use explicit `--model Helium --mode task` for a Gemini Task. The driver fills a
draft before switching the Task control, uses the Orca file chooser and waits
for upload evidence, and clicks the verified send point once. If submission
cannot be confirmed, poll the same Bridge job ID. Do not resend. A Bridge job
ID belongs to its daemon instance, and a browser page ID belongs to its Orca
runtime.

The Orca backend is DOM-based. The Chrome extension's zero-tab token checks,
private RPC, account-pool operations, and remote bulk deletion require the
extension. Foreground Chrome diagnostics are unsupported. Artifact download requires returned bytes from the matching reply. The Orca
backend can download explicit file-card controls even when the card itself has
no URL. If needed, recover an already-created file without another submission
with `gemini-bridge read <conversation-id> --output-dir <dir> --turn-index <n> --json`.
The command returns `savedArtifacts`, `failedArtifacts` and the response index.
Closing the Bridge-owned page does not delete the remote conversation. Run `gemini-bridge status --no-auto-serve --ensure-open --json` for readiness,
then inspect `.bridge.readiness` in the JSON. It reports `backend`, `state`,
`ready` and `idle`. Check `ready` before submission and use `idle` to distinguish
an active job from a session failure. Without `--ensure-open`, the command only
observes an existing managed page or connector. The older extension fields
remain available for extension callers, and the Orca backend never synthesizes
extension readiness or a token. Callers must remove any Chrome auto-start
behavior before using Orca. Omit `--foreground-task` and
`--allow-active-tab-reuse` with Orca. Those flags ask for operations outside
Orca's managed background page contract.
