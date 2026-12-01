# Import requested GitHub reviews into local Paperclip

The importer reads the signed-in GitHub user's open review requests and maintains one local Paperclip issue per pull request. It sets new issues to `in_review`, assigns them to the configured operator and includes the canonical GitHub link. It sends every GitHub request with HTTP GET. After discovery the importer tracks each PR until GitHub reports it closed or merged, including after a review request is withdrawn. An open PR whose mirror was marked done or cancelled returns to review on the next successful poll. A subsequent review request reopens the same issue.

## Setup

Use Python 3.9 or newer, a signed-in GitHub CLI and a dedicated project on a loopback Paperclip board. The importer needs a local board API credential that can read that project, create and edit issues, and assign issues to the chosen operator. Create a private directory (mode 0700) and a profile within it (0600) with the following fields. The values below are placeholders.

```json
{
  "origin": "http://127.0.0.1:3100",
  "companyId": "company-id",
  "projectId": "project-id",
  "userId": "operator-id",
  "token": "local-board-credential"
}
```

With `PROFILE` set to the absolute profile path, run one sync and inspect its counts. On macOS, install the per-user launch agent to run at login and every five minutes.

```sh
python3 scripts/review-queue/sync.py "$PROFILE"
python3 scripts/review-queue/install_macos.py "$PROFILE"
```

The installer copies the sync program beside the profile. To upgrade an existing standard installation, run `python3 scripts/review-queue/install_macos.py --upgrade` on the poll host as the user who installed it. This reads the installed launch agent to find the program beside the current profile and atomically replaces that program. The job keeps its configured Python interpreter and schedule. Check the next poll in `sync-status.json`. The same upgrade command is [included in the Mac package](../../packaging/macos/README.md#upgrade-an-existing-pr-queue-importer). The profile, queue database and status file stay in the private directory. The launch agent inherits the signed-in user's GitHub CLI configuration and stores no tokens in its property list. It runs while that user is logged in and the Mac is awake. Start the local board after restarting the Mac.

Read `sync-status.json` alongside the profile for the latest poll time, success and counts. Run the first command manually for a sanitized diagnostic after a failed poll. An overlapping invocation exits without modifying the queue. To stop the scheduled job, unload it and remove its property list from the LaunchAgents directory.

```sh
launchctl bootout "gui/$(id -u)/dev.gridlith.review-queue"
mv "$HOME/Library/LaunchAgents/dev.gridlith.review-queue.plist" "$HOME/"
```

## Recovery and checks

The database binds the queue to the local origin, company, project, operator and GitHub account. Preserve the database and profile together. Creates carry a per-PR idempotency key derived from that binding and the immutable GitHub node identifier. Retrying an interrupted poll reconciles each completed or uncertain write.

The importer checks every search page, total count and duplicate identity before writing. It pauses on partial results, more than 1,000 matches, or inaccessible prior issues. When a PR leaves search results, the importer reads its detail and checks the immutable PR identity before updating the mirror. A GitHub visibility or authorization failure leaves the queue intact. Requests to the local board reject redirects and bypass proxies.

```sh
python3 -B -m unittest discover -s scripts/review-queue
```
