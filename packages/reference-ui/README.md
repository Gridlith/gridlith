# Gridlith reference UI

For authorized mixed sources, start the [provider portfolio](../../docs/getting-started.md#view-several-sources-together) with its [example configuration](portfolio.example.json). A single paired browser session reads each configured source independently and keeps each projection scoped to its provider. A source denial or timeout clears its observed data. Paradev displays the workspace observation available to that principal. The portfolio sends only the normalized workspace name for that source. The host’s workspace handle, project selector, principal selector and credential stay on the host.

Run `node packages/reference-ui/portfolio-browser-smoke.mjs` in the Chromium/Playwright test environment to exercise the mixed view against synthetic, credential-checked loopback sources.

From the checkout, run `pnpm install --frozen-lockfile` and `pnpm run build`. Start the standalone studio fixture with `pnpm --filter @gridlith/reference-ui run demo` and open the loopback address printed by the server. To choose an unused port, run `node packages/reference-ui/serve.mjs 0` from the root. Stop the server with Ctrl-C. The page uses local assets and the built core. It starts without accounts or provider credentials and makes no external requests.

Ten fictional projects contain 100 tasks. Each column belongs to one project, each task retains its independent row, and banks and pages move across the matrix eight slots at a time. Choose a clip to inspect its lifecycle, active requests, attempts, artifacts and source record. Arrow keys navigate available clips, Enter selects, Page Up and Page Down change task pages. Double-click opens the validated source link in a new tab, or expands the synthetic record when the task has no usable link. Project-level requests appear in the track header with their reason and owner, including in folded groups. Attention-only retains empty slots. Focus opens an individual project even when its group is folded. Disconnect and reconnect simulate transport changes without mutating task status.

The core exports `projectMatrix(state, scope, options, previousSlots?)`. Pass the previous result's `slots` when processing another snapshot or changing the view. This allocation belongs to the local view. A client starting without prior slots allocates the current tasks by stable ID. Previously known task IDs reserve holes on deletion and recover their slot on return. Drop local slot history when disposing a session. Devices call `getViewport(matrix, columnBank, rowPage)` and `selectAt(viewport, x, y)`. The zero-based default viewport is eight by eight. A selection carries the scope and task ID. It survives a page, filter or status change while the source remains authorized. No row has shared meaning across tracks.

Run `pnpm test` for deterministic fixture replay, stable allocation and viewport parity, and `pnpm run acceptance` for a separate installed-tarball replay. The simulator uses synthetic data. Physical pad behavior and live provider parity need their own checks.

For an optional browser regression run, use a test environment with Playwright 1.65.1 and Chromium. Run `node packages/reference-ui/browser-smoke.mjs` after building. A separate test environment can supply `PLAYWRIGHT_MODULE` (absolute path to its Playwright module) and `CHROME_BIN` (installed Chrome executable). An optional positional PNG path saves the resulting view. The harness launches a temporary browser context, blocks requests outside the fixture origin and exercises actual clicks, keyboard navigation and reconnect.

## Open a Paperclip matrix

Run this from an installed, built checkout. Keep a local JSON configuration outside the repository with the exact authorized installation, company and project IDs. For example:

```json
{
  "origin": "https://paperclip.example.invalid",
  "companyId": "sample-company",
  "companyPrefix": "SMP",
  "companyName": "Sample company",
  "workspaceId": "sample-desk",
  "projects": [
    {
      "projectId": "sample-project",
      "workstreamId": "sample-workstream",
      "workstreamName": "Sample workstream",
      "ownerId": "sample-owner",
      "goal": "Observe the authorized test project."
    }
  ]
}
```

Set `PAPERCLIP_READ_TOKEN` in the host environment using the authorized viewer credential. For an explicitly anonymous local installation using an HTTP literal loopback origin, set `"anonymousLoopback": true` in the config and omit the token. Leave the credential out of the JSON file. Start the view in a local terminal:

```sh
pnpm install --frozen-lockfile
pnpm run build
node packages/reference-ui/paperclip-serve.mjs /path/to/your-local-config.json
```

Open the one-use link printed on the controlling terminal within 60 seconds. The browser exchanges its fragment for a 15-minute tab session and removes the fragment from the address bar. Reloading the page or opening a second tab requires a new pairing link. Send SIGUSR1 to the Node process for another link, or restart the view. Stop it with Ctrl-C. This is a loopback-only operator view. The people given pairing links share the permissions of the configured upstream viewer. Use separate host processes and credentials for different upstream identities.

The browser can request only a fresh normalized snapshot for the operator-configured scope. The host retains the source credential and reads the authorized project list, issue index, recent run summaries and personal attention feed. The browser displays the resulting task/project labels, attempts, attention and canonical source links. Opening a source link requires the source installation's own browser authorization. The client refreshes every ten seconds while visible, hides expired data after at most fifteen seconds and clears labels, links, filters and selection on access or transport failure. Switching away hides the live data. Returning to the tab rechecks access. No browser cookie, local storage or session storage is used. The studio simulator remains available at its usual command.

Run `node packages/reference-ui/paperclip-browser-smoke.mjs` in the same Chromium/Playwright test environment as the default browser smoke. It checks a synthetic HTTP source through the real adapter and browser, including one-use pairing, tab isolation, link validation, loss of authorization, unavailable source, expiry and recovery.

To follow these projects on a terminal controller or Push 2, start a separate [Paperclip controller host](../paperclip/README.md#send-a-live-project-to-the-terminal-or-push-2) with the same local configuration.
