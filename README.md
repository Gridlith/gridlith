# Gridlith

Gridlith is a read-only monitor for work across agent orchestrators. Its core represents execution state independently of a provider, user interface or hardware client.

## Development

Use the Node version in `.nvmrc` and pnpm 11.28.9. Run `pnpm install --frozen-lockfile`, `pnpm run lint`, `pnpm run typecheck` and `pnpm test`. The test command builds the packages first. Run `pnpm run acceptance` to install and exercise the packed core in a fresh consumer.

The workspace is in private development. The current package is `@gridlith/core`. See [the implementation map](docs/implementation-map.md) for the development sequence.
