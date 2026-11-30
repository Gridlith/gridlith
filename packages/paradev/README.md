# @gridlith/paradev

Read one registered workspace from a local Paradev host. The observation contains its workspace ID, project ID, display name and the host’s `worktreeExists` flag. Each read uses the released host’s authenticated `workspace.get` operation and checks both returned IDs before exposing any fields.

## Try it on a disposable workspace

1. Open a disposable local Paradev workspace you control. The tested host ships with [CLI v2.0.12](https://github.com/ParadevAI/Paradev/releases/tag/cli-v2.0.12). Identify its loopback HTTP origin and the exact project and workspace UUIDs from your local configuration. Only use origins on your own machine.
2. Save the following as `registration.json`, replacing the fictional origin and IDs with yours. Choose a stable nonsecret principal label for the operator. Use a different label when changing principals.

```json
{
  "origin": "http://127.0.0.1:4800",
  "workspaceId": "workshop",
  "principalId": "workshop-operator",
  "projectId": "a61ad152-06c1-455f-a0bf-29c0672dc521",
  "paradevWorkspaceId": "a804bcb4-dd1f-4147-b2c8-c019f62f6912"
}
```

3. Supply the host’s bearer credential to the reader process through `PARADEV_HOST_TOKEN` using your local secret manager. It belongs only on the trusted host. The upstream host key can authorize broader access than this adapter’s fixed read. Keep it out of registration files, browsers, controllers and command-line arguments.
4. In a built checkout, run `node packages/paradev/cli.mjs registration.json`. The installed package provides the equivalent `gridlith-paradev registration.json`. Confirm the reported name, IDs and worktree flag. Rename the disposable workspace in Paradev and rerun to observe the new name. Stop the disposable host and confirm the command exits unsuccessfully with no workspace output. After rotating its host credential, verify the old credential is denied and repeat with the current credential.

## Repeat the released-host smoke test

On a machine with Docker and Linux arm64 support, start from the built checkout. The following uses a fresh directory, the released host’s SQLite migrations and one synthetic workspace. It exercises the installed SDK and CLI, checks wrong-project denial, observes a source rename and repeats the read after a host restart and credential rotation. Fetch the public bundle and container image first. The test itself runs with external networking disabled.

```sh
fixture=$(mktemp -d)
mkdir "$fixture/release" "$fixture/consumer"
curl --fail --location --output "$fixture/bundle.tgz" \
  https://github.com/ParadevAI/Paradev/releases/download/cli-v2.0.12/superset-linux-arm64.tar.gz
(cd "$fixture" && echo 'a1f60dc354074171e3faa143192cf7697858ecc079e5cdb358d37da2033c88bb  bundle.tgz' | shasum -a 256 -c -) &&
  tar xzf "$fixture/bundle.tgz" -C "$fixture/release"

pnpm run build
for package in core provider-sdk paradev; do
  pnpm --filter "@gridlith/$package" pack --out "$fixture/$package.tgz"
done
npm --prefix "$fixture/consumer" install --offline --ignore-scripts --no-audit --no-fund \
  "$fixture/core.tgz" "$fixture/provider-sdk.tgz" "$fixture/paradev.tgz"
cp packages/paradev/smoke/released-host.mjs "$fixture/consumer/"
docker run --rm --platform linux/arm64 --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:rw,exec,mode=1777 \
  --mount "type=bind,source=$fixture/release,target=/release,readonly" \
  --mount "type=bind,source=$fixture/consumer,target=/consumer,readonly" \
  -e PARADEV_DISPOSABLE_SMOKE=1 \
  oven/bun@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 \
  /release/lib/node /consumer/released-host.mjs
```

Only the downloaded artifacts and the temporary consumer remain in `$fixture` after the test. The host database and credentials live in the container's temporary filesystem.

## Provider scope and coverage

`createParadevProvider({ ...registration, token: () => process.env.PARADEV_HOST_TOKEN })` implements the Gridlith read-provider contract. `readWorkspace(signal)` returns the four observed fields above. The provider makes a fresh request for each discovery, snapshot or observation. It never lists the host’s projects or workspaces, follows redirects, stores the last result, or sends its credential to another origin. Recheck access before every disclosure and discard previously displayed metadata when a read fails. Recreate the provider on principal changes.

A provider instance is scoped by the registered origin, principal, project and native workspace. The Gridlith workspace is a separate scope dimension. The released [workspace endpoint](https://github.com/ParadevAI/Paradev/blob/f8ec8e2c02944913f3f85f357a4055c7b735ec58/packages/host-service/src/trpc/router/workspace/workspace.ts) does not establish task state, runs, closure or a safe deep link. Discovery therefore advertises no polling, subscription or deep-link capability. A successful SDK snapshot contains zero execution entities under this provider’s scope. The workspace observation remains available through the separate typed read.
