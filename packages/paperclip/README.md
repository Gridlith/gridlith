# Paperclip read-only adapter

This package maps an explicitly configured set of Paperclip projects into the Gridlith session matrix. It reads execution metadata through the provider SDK. It has no memory, recall or write dependency.

## Run the synthetic integration

From the repository root with the pinned Node and pnpm versions:

```sh
pnpm install --frozen-lockfile
pnpm --filter @gridlith/paperclip... run build
node --test packages/paperclip/test/paperclip.test.mjs
```

The test starts a synthetic Paperclip HTTP service and a real loopback bridge, pairs a WebSocket client, and renders the MC3 matrix projection. It disconnects, resumes, removes authorization, then restores it. The remaining cases exercise scope violations, repeated cursors, malformed data, response-size limits and redirects. These commands require only local socket access after dependencies are installed.

## Connect an authorized test installation

Supply the selected installation's exact origin, company identity and local workstream mappings. Provide a credential callback for an authorized read-only viewer. An installation that independently authorizes anonymous local reads can omit the callback. HTTP is accepted only on a literal loopback address. Other origins require HTTPS. The adapter requests the current reader's attention feed.

```js
import { createPaperclipProvider } from '@gridlith/paperclip';

const origin = process.env.PAPERCLIP_ORIGIN;
const provider = createPaperclipProvider({
  origin,
  allowedOrigins: [origin],
  token: () => process.env.PAPERCLIP_READ_TOKEN,
  companyId: process.env.PAPERCLIP_COMPANY_ID,
  companyPrefix: process.env.PAPERCLIP_COMPANY_PREFIX,
  companyName: 'Sample workspace',
  workspaceId: 'sample-desk',
  projects: [
    {
      projectId: process.env.PAPERCLIP_PROJECT_ID,
      workstreamId: 'sample-stream',
      workstreamName: 'Sample work',
      ownerId: 'sample-owner',
      goal: 'Observe the authorized test project.',
    },
  ],
});
await provider.discover(AbortSignal.timeout(15000));
const snapshot = await provider.snapshot({ signal: AbortSignal.timeout(15000), previousSequence: null });
console.log(provider.buildInfo, provider.evidence, snapshot.entities.length);
```

Keep the origin allowlist under operator control. Keep the read credential in the host. Give `createReplica` this provider, `provider.scope`, an owner-only cache directory and a principal identifier that changes when the viewer changes. Reuse the bridge's pairing and viewport protocol for hardware. See `test/paperclip.test.mjs` for the full provider-to-viewport wiring. A source URL is available only for an entity observed in the latest completed snapshot. Hardware receives the viewport projection.

## Send a live project to the terminal or Push 2

On macOS or Linux, use the same [local JSON configuration and viewer credential as the Paperclip browser](../reference-ui/README.md#open-a-paperclip-matrix). From a built checkout, start the host in a terminal. Give only this host the `PAPERCLIP_READ_TOKEN` environment variable.

```sh
node packages/paperclip/controller-cli.mjs /path/to/your-local-config.json
```

Once the selected projects are readable, the host prints a loopback WebSocket URL and a one-use code. Open a second terminal in the checkout. Use the printed URL in place of `<bridge-url>`, then enter the code at the hidden prompt.

```sh
node packages/push2/cli.mjs <bridge-url>
```

The terminal shows task labels from your configured projects. Use the arrow keys to move and Enter to select a task. Use `[` and `]` for project banks, `-` and `+` for task pages. The [Push 2 client guide](../push2/README.md) covers adding physical pads on macOS. In a locally installed distribution, the host command is `gridlith-paperclip-controller /path/to/your-local-config.json`.

A paired controller shares this host’s viewer access. Run a separate host for each viewer. Only projected cells reach the controller. The running host periodically refreshes project access and clears the viewport when the source denies access, fails a refresh, or the last successful snapshot expires. A pending pairing code lasts one minute and a paired session lasts 15 minutes. Send SIGUSR1 to the host process for another code, or restart the host to invalidate all pairings. Press **q** to quit the client and **Ctrl+C** in the host terminal to remove its temporary, owner-only checkpoint.

## Source contract and mapping

The inspected [source revision](https://github.com/paperclipai/paperclip/tree/629281b1e8a4bae014d682a99aa6cd790508414d) declares server package version 0.3.1. `GET /api/health` can omit the version or commit depending on build, actor and startup state. `buildInfo` records what a ready server actually reported. Its `matchesReference` is null unless the server reported a full commit. A source match does not verify a deployment's permissions or link behavior. [Package metadata](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/package.json#L3) · [Health route](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/routes/health.ts#L236)

| Read under `/api/companies/{id}`                                        | Mapped result and limits                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/projects?includeArchived=true`                                        | Select only configured project IDs. The local mapping supplies the persistent workstream, operator and goal. Model each imported track as continuous, with owner-confirmed closure. Preserve archival. Upstream completed or cancelled does not certify a governing project closure.                     |
| `/issues?projectId=…&projection=index&sortField=id&sortDir=asc&limit=…` | Keep the persistent issue ID and current task state. Advance `afterId` to the last row ID. Backlog and todo map to queued, in_progress to running, and in_review to review. Preserve blocked, done and cancelled. Other values map to unknown.                                                           |
| `/heartbeat-runs?summary=true&limit=…`                                  | Select only non-redacted attempts linked to accessible mapped tasks. Queued and scheduled_retry map to queued, succeeded to done, timed_out and failed to failed. Preserve running and cancelled. Interrupted and unrecognized values map to unknown. An attempt outcome never changes the task's state. |
| `/attention?view=mine&limit=…`                                          | Follow `nextCursor` until null. Coalesce cards with one obligationKey; otherwise use the card's dedupKey. Prefer the lead card, preserve an explicit required gate on any member, and retain stale required obligations. Audience identifies placement. The adapter grants no resolution authority.      |

The company run summary is a recent window. An attempt falling out of the window leaves this view; its historical outcome remains unknown to the client. The issue-specific run-history GET schedules a background liveness write at this source revision, so the adapter uses only the bounded company summary. [Run-list handler](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/routes/agents.ts#L7261) · [Summary projection](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/services/heartbeat/run-state.ts#L128) · [Issue-history side effect](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/server/src/services/activity.ts#L514)

Paperclip has no exact persistent workstream or governing acceptance mapping in these responses. Company-scope attempts, unmapped tasks, outside-project cards and redacted runs stay out of the matrix. A personal feed can omit decisions routed to other people. Failed attempts alone do not establish a request for a human. Evidence reports observation time, attention-feed generation time, window size and counts of mapping losses, including stale cards. Upstream update timestamps are preserved as entity revisions when supplied. The company prefix is an operator-supplied navigation value. Verify canonical project, issue and agent/run links on the target installation. [Issues paging](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/ui/src/api/issues.ts#L328) · [Attention obligation identity](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/packages/shared/src/types/attention.ts#L634) · [UI routes](https://github.com/paperclipai/paperclip/blob/629281b1e8a4bae014d682a99aa6cd790508414d/ui/src/App.tsx#L311)

## Polling, access and limits

A poll reconciles the entire configured read model. Each completed observation gets the next local sequence. Paperclip's issue and attention cursors apply only to their respective listings. The endpoints provide no cross-list transaction or global revision. A failed, contradictory or incomplete read does not advance the bridge checkpoint. Losing access to a configured project invalidates the whole scope. An HTTP 401, 403 or 404 clears the adapter's link/evidence cache and signals the bridge to discard its authorized checkpoint. Other failures leave the last confirmed view disconnected until the next full reconciliation.

One reconciliation allows 15 seconds, 128 requests, 1 MiB per response and 8 MiB in total. Configure up to 16 projects. `issuePageSize` and `attentionPageSize` default to 100 and 50. `runLimit` defaults to 50. Each accepts 1–100. All source reads use GET. Redirects are refused. Request bodies, raw server errors, tokens, prompts, output excerpts, project environment data and provider diagnostics are excluded from the normalized result. For live evidence, record the reported build, granted read permissions, task/attempt/attention and canonical-link parity using an authorized synthetic project.

## Open the browser matrix

For a paired browser view of the authorized account and mapped projects, run `node packages/reference-ui/paperclip-serve.mjs /path/to/your-local-config.json` from a built checkout. The host reads the source credential from `PAPERCLIP_READ_TOKEN`. Its one-use local pairing link opens the session matrix. The browser can refresh its normalized snapshot and inspect tasks and source links. See the [reference UI instructions](../reference-ui/README.md#open-a-paperclip-matrix) for the config shape, session lifetime, recovery and browser test.
