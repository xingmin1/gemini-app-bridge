# Local development

This fork carries the Task and CLI behavior from the local deployment based on
upstream [`9b18525028ce607cde4b9167907ff723b6a112ad`](https://github.com/nariahlamb/gemini-app-bridge/commit/9b18525028ce607cde4b9167907ff723b6a112ad).
The branch keeps that commit and its history. The browser extension is in
`extension/`, the server is in `src/`, and the local CLI is
`bin/gemini-bridge.mjs`. Nix packages this tree directly.

Use Node.js 24 and the committed npm lockfile. These commands build the server
and run the tests that do not require a live browser or account.

```sh
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
npm run build
npm run check
node bin/gemini-bridge.mjs --help
node --test orchestrator/*.test.mjs orchestrator/hosts/tests/*.test.mjs
npx --no-install vitest run --exclude test/extension-e2e.test.ts \
  --exclude test/gates.test.ts --exclude test/integration.test.ts
```

The Task tests cover model selection and a missing model button with synthetic
page controls. They do not establish the cause of a missing button in a live
browser. Keep browser profiles, pairing material, bridge state, account data,
and job outputs outside the source tree.
