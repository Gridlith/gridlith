# Gridlith bridge

Run the standalone demo in a local terminal from a checkout using the workspace's pinned Node and pnpm versions.

```sh
pnpm install --frozen-lockfile
pnpm --filter @gridlith/bridge... run build
node packages/bridge/dist/demo.js
```

The demo displays its loopback WebSocket URL and a one-use pairing code on the controlling terminal. Copy the code into the local client. The code expires after one minute. Send SIGUSR1 to the demo process for another code, or restart the demo. Ctrl-C shuts it down and removes the synthetic checkpoint. The packed bridge exports the same demo as `gridlith-bridge-demo`.

## Wire protocol v1

Connect to the displayed `ws://127.0.0.1:<port>/v1` endpoint. Send one JSON object per text frame. Keep codes and session tokens out of URLs and logs. The initial unauthenticated socket times out after five seconds.

| Client sends                                              | Bridge returns                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `{"v":1,"op":"pair","code":"<one-use-code>"}`             | `{"v":1,"op":"paired","token":"<session-token>"}`                                                            |
| `{"v":1,"op":"resume","token":"<session-token>"}`         | `{"v":1,"op":"resumed"}`                                                                                     |
| `{"v":1,"op":"view","bank":0,"page":0,"selectedId":null}` | `{"v":1,"op":"viewport","freshness":"fresh","sequence":0,"bank":0,"page":0,"selectedId":null,"cells":[...]}` |

A cell has `row`, `column`, `taskId`, `projectId`, `label`, `status` and `attention`. Each viewport is 8 by 8 with zero-based coordinates. Empty positions are omitted. `status` uses the core task vocabulary and `attention` is `none`, `human`, `review`, `collaboration` or `provider`. Clients keep their own bank, page and selected task ID. Send the desired view again after reconnect, or poll for refreshed state. A selection identifies a task by stable ID. No operation sends commands to providers.

Invalid requests close the connection with code 1008. An oversized message closes it with 1009. A valid native client can omit Origin. A trusted host may authorize exact browser origins when it starts the server. The server checks the Host header and binds only to the IPv4 loopback address. Requests are limited to 4096 bytes, 32 per second per socket and 32 clients. Idle clients reconnect after 60 seconds. A session lasts one hour by default and can be revoked independently. Restarting the bridge invalidates all codes and sessions.

## Hosting a provider

Pass the provider, scope, a stable non-secret principal identifier and an owner-only cache directory to `createReplica`. Pass the resulting replica and a pure `project(state, scope, view)` function to `startBridge`. Use `bridge.issuePairingCode()` to pair a local client, `bridge.revoke(token)` to revoke a session and `await bridge.close()` to release resources. `startBridge` starts synchronization. Hosts may await `replica.sync()` before listening if startup requires a confirmed source. The demo provides a runnable example.

The cache includes normalized snapshots, accepted event envelopes and their cursors. A full reconciliation runs at startup, after disconnection or a sequence gap, at least once per minute during healthy polling and before the event journal exceeds its bound. The bridge retains the last committed view on a failed read or write and backs off retries. A restarted bridge hides cached state until the provider confirms access and a new full snapshot succeeds. Partition the cache by source and principal. Use one running bridge per cache partition. Keep provider credentials in the adapter host. Hardware receives only projected cells, view selection, observation sequence and freshness.
