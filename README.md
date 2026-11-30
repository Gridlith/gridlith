# Gridlith

Gridlith is a read-only monitor for work across agent orchestrators. Its core represents execution state independently of a provider, user interface or hardware client.

## Standalone demo

For setup from a fresh checkout and a guided task inspection, follow [Your first Gridlith session](docs/getting-started.md).

With the pinned toolchain installed, run:

```sh
pnpm install --frozen-lockfile
pnpm run demo
```

Open the loopback URL printed by the server. The session matrix uses synthetic execution data. Select a task to inspect its state, runs, artifacts and attention. Page through the project tracks or task rows, collapse a workstream, or simulate a disconnect to see how the view handles stale data. Stop the server with Ctrl+C.

## Development

Use the Node version in `.nvmrc` and pnpm 11.28.9. Run `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run typecheck` and `pnpm test`. The test command builds the packages first. Run `pnpm run acceptance` to install and exercise the packed core and standalone adapters in fresh consumers.

## Providers and devices

- [Paperclip](packages/paperclip/README.md) reads selected projects, issues, run summaries and attention with the configured viewer's permissions.
- [The bridge](packages/bridge/README.md) serves a paired loopback connection. Start `pnpm run bridge:demo` in a terminal for a synthetic session.
- [The Push 2 client](packages/push2/README.md) can join the bridge from a second terminal. Use `node packages/push2/cli.mjs <bridge-url>` to start the simulator and enter the one-use code shown by the host. The optional macOS MIDI mode requires an explicitly selected device.
- [The core](packages/core/README.md) defines the execution model and matrix projection. [The provider SDK](packages/provider-sdk/README.md) defines read-only integration contracts.

See the [implementation map](docs/implementation-map.md) for the development sequence. To report a bug or propose a change, open an issue with a synthetic example. Read the [contribution guide](CONTRIBUTING.md) before opening a pull request.
