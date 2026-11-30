# Release preparation

Package publication requires separate owner approval. Build and acceptance jobs produce local artifacts for verification.

1. Record the candidate commit, package versions, compatibility changes, changelog entries and dependency notices. The packages currently use `0.0.0`. Choose an approved release version and use a new version for a changed contract.
2. From a fresh clone, install the frozen lockfile and run lint, types, tests, build, dependency-license review and `pnpm run acceptance`. Save the actual CI results and any live verification separately.
3. Rehearse the release with the archives below. Before a first publication, the owner verifies the target scope, publishing identity, trusted workflow, environment restrictions, provenance and package access. The owner approves the package/version and repository visibility separately.
4. For rollback, keep consumers pinned to the previous verified version. Revert the change on a reviewed branch and release a corrected version only with owner approval.

## Pack the six distributable packages

From the built repository root, run the following in a POSIX shell. The npm dry run lists the files npm would include. Use pnpm for the actual archives because it replaces internal `workspace:*` dependencies with package versions. A plain `npm pack` preserves those workspace ranges, and an independent npm consumer rejects them with `EUNSUPPORTEDPROTOCOL`. The browser reference UI runs from the checkout.

```sh
set -eu
release_dir=$(mktemp -d)
mkdir "$release_dir/packages" "$release_dir/transport" "$release_dir/consumer"

for package in core provider-sdk bridge paperclip paradev push2; do
  (
    cd "packages/$package"
    npm pack --dry-run --json > "$release_dir/$package.inventory.json"
    pnpm pack --out "$release_dir/packages/$package.tgz"
  )
done
```

Inspect the npm inventories and the contents of each final archive. The following checks its license and notice against the repository and rejects a remaining workspace dependency in its published manifest.

```sh
for archive in "$release_dir"/packages/*.tgz; do
  tar -tzf "$archive"
  tar -xOzf "$archive" package/LICENSE > "$release_dir/LICENSE.check"
  tar -xOzf "$archive" package/NOTICE > "$release_dir/NOTICE.check"
  cmp LICENSE "$release_dir/LICENSE.check"
  cmp NOTICE "$release_dir/NOTICE.check"
  tar -xOzf "$archive" package/package.json > "$release_dir/manifest.json"
  node -e '
    const pkg = require(process.argv[1])
    for (const group of ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"]) {
      if (Object.values(pkg[group] || {}).some(range => range.startsWith("workspace:"))) {
        throw new Error(pkg.name + " has a workspace range in " + group)
      }
    }
    console.log(pkg.name, pkg.version, pkg.bin || {})
  ' "$release_dir/manifest.json"
done
```

## Install the release candidate offline

Stage the bridge’s locked `ws` dependency separately from the public release archives. Install all seven local archives into the empty consumer, then verify the installed command names and executable targets.

```sh
(
  cd packages/bridge/node_modules/ws
  npm pack --ignore-scripts --pack-destination "$release_dir/transport"
)
(
  cd "$release_dir/consumer"
  echo '{"private":true,"type":"module"}' > package.json
  npm install --offline --ignore-scripts --no-audit --no-fund --no-package-lock \
    "$release_dir"/packages/*.tgz "$release_dir"/transport/*.tgz
  npm ls --all
  node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { accessSync, constants, realpathSync } from 'node:fs';
const commands = {
  'gridlith-bridge-demo': 'bridge/dist/demo.js',
  'gridlith-paperclip-controller': 'paperclip/controller-cli.mjs',
  'gridlith-paradev': 'paradev/cli.mjs',
  'gridlith-push2': 'push2/cli.mjs',
};
for (const [name, target] of Object.entries(commands)) {
  const command = 'node_modules/.bin/' + name;
  assert.equal(realpathSync(command), realpathSync('node_modules/@gridlith/' + target));
  accessSync(command, constants.X_OK);
}
NODE
  node_modules/.bin/gridlith-paperclip-controller --help
  node_modules/.bin/gridlith-paradev --help
  node_modules/.bin/gridlith-push2 --help
)
```

For a controller smoke test, run `./node_modules/.bin/gridlith-bridge-demo` from the consumer in a terminal. In another terminal using the pinned Node version, start `./node_modules/.bin/gridlith-push2 <bridge-url>` from the same directory. Enter the bridge’s one-use code and select **Review the sample**. Quit the client and stop the bridge. Record the candidate commit, archive digests, checks and results before requesting publication approval.
