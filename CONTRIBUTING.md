# Contributing to Gridlith

Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in project spaces. Use the [issue forms](https://github.com/Gridlith/gridlith/issues/new/choose) for bugs, proposals and questions. Send vulnerabilities through the [private reporting channels](SECURITY.md#report-a-vulnerability).

## Prepare a change

Start from a recorded commit and keep each pull request focused on one reviewable change. State its actual base, especially when it depends on another pull request. Explain a change to a public contract, provide versioned fixtures and describe how existing consumers can migrate. Include package changelog and version changes when the published interface changes.

The core must work offline with zero runtime dependencies. Keep adapters and provider credentials outside the core. Generate fictional examples and fixtures. Check code, history, test output, branch names, package metadata and pull request text for private material. Use an SPDX Apache-2.0 identifier on new source files that support comments, and retain the licenses and notices for third-party materials.

Use the repository’s pinned toolchain and lockfile. Pin new dependencies to exact versions, review their licenses and advisories, and document why each is needed. Allow at least 14 days after a dependency release unless a reviewed security fix requires an exception. Review dependency installation scripts before enabling them.

## Sign off and sign commits

Use your own GitHub noreply address for Git author and committer identity. Sign off every commit with `git commit -s` to certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/). The `Signed-off-by` trailer must match the commit author’s name and email. A squash merge made on GitHub takes the author name from the GitHub profile, so for those signed, single-parent commits the trailer must match the author’s email. Root commits require the author’s name and email. Maintainers must also cryptographically sign commits with a registered SSH or GPG signing key. To do both, use `git commit -S -s`.

Write commit messages and pull request descriptions without AI attribution. This includes AI co-author trailers and generated-by footers. Each contributor remains responsible for their work and its provenance.

## Verify and submit

Run the checks that exercise the change, including a frozen install, formatting and lint, type checks, tests and build where applicable. For a package change, inspect `npm pack --dry-run --json` from the package directory and check the installed artifact in a fresh consumer. Record the exact commands, results and any skipped checks with their reasons. Identify simulator and fixture evidence separately from observations on a real service or device.

Open a draft pull request for review. Link the CI run for the proposed head commit, record review evidence and address outstanding failures. Mark the pull request ready when the required checks and Bugbot pass. A repository administrator handles the merge. A release, a visibility change and a production deployment each require separate approval.
