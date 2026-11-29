# Implementation map

The build starts with a typed execution contract and synthetic replay. Each provider retains authority over the work it reports.

| Increment                         | Dependency             | Evidence                                                                       |
| --------------------------------- | ---------------------- | ------------------------------------------------------------------------------ |
| Workspace and core package        | Initial baseline       | Frozen install, static checks, clean package and offline consumer              |
| Versioned domain and reducer      | Workspace              | Workspace-scoped identity, repeatable replay, ordering and closure fixtures    |
| Session matrix                    | Reducer                | Stable independent task slots, accessible selection and paging beyond 64 tasks |
| Read-only provider SDK and bridge | Reducer                | Capability, pairing, stale-state, reconnect and cursor tests                   |
| Paperclip adapter                 | SDK                    | Fixture mapping and separate test-instance parity                              |
| Push 2 client                     | Matrix and bridge      | Simulator parity and separate physical sign-off                                |
| Second provider                   | Verified host contract | Documented installed interface and source parity                               |

Keep product-specific host integrations in their owning repositories. Runtime adapters may access their explicitly configured provider. The core and simulator must run offline.
