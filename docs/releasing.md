# Release preparation

The workspace is private during bootstrap. A draft pull request and a successful build do not publish a package.

1. Record the candidate commit, package versions, compatibility changes, changelog entries and dependency notices. Use a new version for a changed contract.
2. From a fresh clone, install the frozen lockfile and run lint, types, tests, build, dependency-license review and the standalone packed-consumer checks. Inspect an npm dry pack from each package directory. Save the actual CI results and any live verification separately.
3. Before a first publication, the owner verifies the target scope, publishing identity, trusted workflow, environment restrictions, provenance and package access. The owner approves the package/version and repository visibility separately.
4. For rollback, keep consumers pinned to the previous verified version. Revert the change on a reviewed branch and release a corrected version only with owner approval.
