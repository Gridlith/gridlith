# Gridlith

Gridlith is a read-only monitor for work across agent orchestrators. Its core represents execution state independently of a provider, user interface or hardware client.

## Standalone demo

With the pinned toolchain installed, run:

```sh
pnpm install --frozen-lockfile
pnpm run demo
```

Open the loopback URL printed by the server. The session matrix uses synthetic execution data. Select a task to inspect its state, runs, artifacts and attention. Page through the project tracks or task rows, collapse a workstream, or simulate a disconnect to see how the view handles stale data. Stop the server with Ctrl+C.

## Development

Use the Node version in `.nvmrc` and pnpm 11.28.9. Run `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run typecheck` and `pnpm test`. The test command builds the packages first. Run `pnpm run acceptance` to install and exercise the packed core in a fresh consumer.

The workspace is in private development. The workspace includes `@gridlith/core` and the reference UI. See [the implementation map](docs/implementation-map.md) for the development sequence.
