# Working on Gridlith

Read [CONTRIBUTING.md](CONTRIBUTING.md) before making a change. Follow the repository’s pull request and review requirements for changes to the default branch. Open a draft pull request with its actual base branch and base commit. Leave publication, repository visibility changes and production deployment to the owner’s separate approval.

Use a dedicated worktree and branch per task. Record the starting commit, paths you own and prerequisites. Check the working tree before editing and preserve existing changes. Coordinate edits to shared contracts with the integration lead. Review the combined diff and rerun the affected checks after integration.

Keep the domain and reducer deterministic. Supply clocks, provider events and freshness observations as explicit inputs. Keep host-specific storage, authentication, hardware and network access in adapters. Validate data at those boundaries. Use synthetic fixtures and exercise the standalone path with no external credentials. Identify live integration or device checks separately.

Keep repository history, documentation, fixtures, package contents and diagnostics suitable for public distribution. Keep private source, documents, routes, identifiers, secrets and operational evidence in their authorized private systems. Commit messages and pull request descriptions must omit AI attribution, including co-author trailers naming tools and generated-by footers.
