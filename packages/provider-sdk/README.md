# Gridlith provider SDK

A trusted adapter implements `ReadProvider` and scopes every normalized result to the configured workspace and provider instance. The SDK uses schema v1 from `@gridlith/core`.

| Method                                      | Contract                                                                                                                     |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `discover(signal)`                          | Return protocol version 1, the configured scope and the three boolean capabilities `poll`, `subscribe` and `deepLink`.       |
| `snapshot({ signal, previousSequence })`    | Return a complete authoritative snapshot of the authorized scope. Paginate and validate all required reads before returning. |
| `poll({ signal, after, previousSequence })` | Return a snapshot replacement or an event page resuming the supplied opaque cursor.                                          |
| `subscribe(request)`                        | Yield the same page shape. The bridge may end an iterator after any page and resume from its committed cursor.               |
| `deepLink(type, id)`                        | Map a known entity ID to a canonical operator URL. Validate the destination against your configured source origin.           |

A page is either `{kind: 'snapshot', snapshot}` or `{kind: 'events', after, events}`. Every event has a stable opaque cursor. Event progress requires a contiguous sequence. An unknown revision, expired cursor or provider without incremental reads can return a complete snapshot. A polling adapter with an unversioned source may use the next local observation sequence after a complete read, beginning at zero. Preserve any upstream entity revisions independently. Document the exact mapped scope, especially for sources with rolling history windows.

Honor the abort signal and bound the time, bytes and rows read from the external source. Drop diagnostics, secrets and unmapped payloads before constructing normalized entities. Run statuses and task statuses belong to separate entities. Throw `ProviderAccessDenied` when the configured identity loses access. The bridge then clears its checkpoint and hides the scope. Other failures leave the previous authorized state available with a disconnected indication.

`validateDiscovery`, `validateSnapshot` and `validatePage` check version, exact fields and scope. `sourceLink` accepts HTTP(S) URLs without embedded credentials. Callers can omit unsupported links. Version 1 only exposes read operations.
