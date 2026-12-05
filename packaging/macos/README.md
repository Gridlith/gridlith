# Gridlith for Apple Silicon

Open the local installer package on a Mac running macOS 13 or later. Installer places **Gridlith.app** in Applications. Launch Gridlith and it opens the Session matrix in your default browser. The hardware connection uses the bundled native helper. The Mac app and browser share the current session with the controller. The menu-bar item lets you reopen the matrix, release or reconnect the device, return to settings and quit. Settings shows the device status beneath the session status. After a connection error choose **Retry Push 2**. When waiting for hardware, **Stop looking for Push 2** pauses detection and **Connect Push 2** resumes it. After selecting **Use demo**, the next launch starts a demo again.

For a Paperclip session, enter the authenticated origin, company, project, issue and viewer user identifiers, or import a nonsecret JSON file with `origin`, `companyId`, `projectId`, `issueId`, `userId` and optional `companyPrefix`, `interactionId` and HTTPS `docsUrl`. Copy IDs from the relevant upstream records. The optional document link should lead to reference material this viewer can already open. Enter the board viewer key in the secure field and choose **Open Paperclip project**. By default, Gridlith stores it in macOS Keychain bound to the origin, company and viewer. The nonsecret settings live in Application Support. Opening the project selects it for future launches. Switching sessions ends prior pairings.

For all review questions in one Paperclip project, select **Open the project-wide review queue** and then **Open Paperclip project**. Supply the origin, company, project and viewer for that project. A project-wide settings file uses `"scope": "project"` and omits `issueId` and `interactionId`. Existing single-issue settings retain their pinned scope.

To open this project without Keychain prompts, select **Store key as plaintext in a private file on this Mac** and choose **Open Paperclip project**. Enter a viewer key or leave the field blank to copy the existing key from Keychain once. Future launches read the file for this origin, company, project and viewer. The file contains the plaintext key, uses mode 0600 and sits inside `~/.gridlith-viewer-keys/` (0700). Processes running as your user can read it. A missing or damaged file stops the project from opening. An entered replacement key can recreate a missing file. Check the directory and file permissions if the launcher reports unsafe storage.

To switch back, clear the checkbox and choose **Open Paperclip project**. Gridlith saves the key to Keychain and removes this project's local file. Enter a replacement key first if the file is missing.

To remove the app, quit Gridlith and move it from Applications to Trash. For a complete reset, remove its Gridlith project settings from the user's Application Support folder, any private key files in `~/.gridlith-viewer-keys/`, and the matching `dev.gridlith.operator.paperclip` items in Keychain Access. Revoke an unused viewer key at its source.

## My PRs

Open the project-wide review board with the GitHub CLI (`gh`) installed and signed in on this Mac. **My PRs** appears immediately below the primary review project. It includes open pull requests you authored, including drafts, across repositories visible to your GitHub account. On either surface, select a pad to inspect the pull request and its target branch. **Focus** opens the pull request.

Work that needs you moves to the left. Red means a failing check, unresolved Bugbot finding, requested change or merge conflict. Amber means finish a draft or request review. Green means approved and ready to merge. Steady blue means another reviewer is next. Breathing blue means checks are running. Gray means the source could not verify the current state. The selected pad uses the usual cyan highlight. Confirmed closure or merge uses the purple completion flash.

## Upgrade an existing PR queue importer

On the Mac and user account running the PR queue poll, run this after installing the new package. If Gridlith is installed under your home directory, use `"$HOME/Applications/Gridlith.app/Contents/Resources/review-queue/install_macos.py"` as the script path.

```sh
python3 "/Applications/Gridlith.app/Contents/Resources/review-queue/install_macos.py" --upgrade
```

The command locates the standard per-user queue launch agent and replaces its sync program. Its interpreter, schedule, profile and database stay in place. The next scheduled poll uses the new closure rules. Opening Gridlith on a MacBook does not upgrade an importer on a Mac mini. For a separate or headless poll host, copy the bundled `review-queue` directory there and run `python3 /path/to/review-queue/install_macos.py --upgrade` as the user who installed the queue. See the [importer instructions](../../scripts/review-queue/README.md) for initial setup and status checks.

## Build and verify the local installer

Run this from a complete checkout with the review server, provider adapter and device helper. The Apple Command Line Tools and an Apple Silicon Mac are required to build. The installed application includes its own Node runtime and compiled helper.

```sh
packaging/macos/build.sh /tmp/Gridlith-arm64.pkg
packaging/macos/verify.sh /tmp/Gridlith-arm64.pkg
```

Use a fresh output filename for each build. The builder reuses the pinned Node 22.23.1 Darwin arm64 archive in the nvm cache, or fetches the official archive over HTTPS when absent. To build offline with a separate verified archive, set `GRIDLITH_NODE_ARCHIVE` to its path. The builder checks SHA-256, includes the Node distribution license and signs the local application bundle ad hoc. Public distribution requires an appropriate Developer ID and notarization workflow. The local package has no installer signing identity or notarization ticket.

Verification tests local credential storage with an isolated home and synthetic keys, then expands the package into a disposable location, checks the application signature, bundled binaries and licenses, launches the packaged demo without device or credentials, requests a fresh local browser link and checks graceful shutdown. Physical USB ownership and Live handoff are operator checks.

An operator can preload a designated local project using the installed application's executable with `--provision-local-profile /path/to/profile.json`. This accepts an owner-only regular file (0600), a literal loopback origin, the project settings, and a `token` string. It writes the credential to Keychain and selects the project for the next launch. This command opens no device and submits no answer. Keep that input outside version control, installers and synced folders.

## Focus, scrolling and reply drafts

Focus opens the selected GitHub issue or pull request in Google Chrome. It reuses a matching tab in Chrome’s front regular window, including a Files or Commits view on the same PR. When Chrome is frontmost and Accessibility exposes a unique checked profile in Chrome’s Profiles menu, Focus also reuses a matching tab in another regular window of that profile. An ambiguous profile, unavailable menu or missing permission keeps Focus in the front regular window. Incognito windows are excluded. Allow Gridlith to control Chrome under **System Settings → Privacy & Security → Automation**. Turn the master encoder clockwise to scroll down. Scrolling stops when the foreground browser, tab or resource changes.

Record opens a plain-text draft on this Mac. With Wispr Flow running, hold Record to dictate and release to stop. Double-tap Record to keep dictating and tap once to finish. Short taps within 400 ms form a double-tap. Wispr pastes into the focused draft, and Gridlith previews up to 12 KiB of UTF-8 text on the controller. Moving to another item cancels capture. A draft stays in memory for the current session. On the Push, use the first two lower display buttons for **Ask agent** (default) or **Post comment**. Read the displayed destination and wording, use the rightmost display encoder to scroll, then press **Confirm** at the upper right. In the Session matrix, enter text, choose **Preview**, review the same destination and wording, and confirm. Ask agent creates a child instruction in Paperclip. A posted comment appears in the GitHub PR conversation. The pad stays until the queue importer observes GitHub closure. See [operator delivery setup](../../packages/paperclip/review.md#operator-delivery-from-the-pr-queue) for account and agent configuration.

The native window displays **Mac input** and **Wispr** status. Click **Accessibility settings…** to allow the current Gridlith app in **System Settings → Privacy & Security → Accessibility** for dictation and scrolling. The controller reports a missing permission or obscured review, and confirms Record hold, lock and release. In **Wispr Flow → Settings → General → Shortcuts**, set **Push to talk** to **Fn**. For **Control + Option**, run `defaults write dev.gridlith.operator wisprControlOption -bool true` and match the binding in Flow. The Flow account and microphone permissions must be ready. A keyboard and ordinary paste also work in the reply draft.


### Close the selected source tab

**Close tab** closes the Chrome tab last selected by Focus for that destination, including a background tab or one moved to another normal window. Without a remembered tab, Gridlith requires a unique matching tab in the current Chrome profile. If the target cannot be verified, press Focus and try again.

GitHub review links use Chrome. Paperclip issue links use the default browser, with tab reuse and Close tab available when Chrome is the default. Closing the tab leaves the source issue or pull request open.

### Register rows and reply to a Codex thread

Use **Manage rows…** in the Gridlith menu or Settings to open the row picker for the current portfolio. Add the projects and thread destinations you want on the matrix there.

On a thread pad, **Focus** opens that exact conversation in the Codex desktop app. Hold **Record** to dictate or enter a message in Session matrix. **Reply to thread** shows the conversation destination and exact wording. Press the upper-right **Confirm** to submit. **Queued for thread** means the reply is waiting for delivery. **Delivered to thread** appears after the thread connection acknowledges it.

### Reply to the two enrolled pilot sessions

On the project-wide board, open the shared project row and select the Codex or Claude Code pad. Each pad keeps its own session ID, activity and latest available text. On Push, hold **Record** to dictate or double-tap for hands-free dictation. In the web matrix, type and choose **Preview on Push and matrix**. Check the provider, destination and wording, then press **Confirm** once. Keep the pad selected. When **Thread replied** appears, the answer replaces the preview on both displays. Scroll to read longer answers. **Queued for thread** means Gridlith is waiting for the enrolled receiver. **Delivered to thread** means the receiver accepted the message and a reply is pending. If delivery is unverified, check the chat before starting a new request. Reloading the matrix checks the same receipt.

Use an already registered Codex thread and a dedicated local Claude Code pilot conversation. The Claude session runs in its own private working directory with tools disabled. The Mac must be awake and signed in to the local clients. Focus on an enrolled Codex pad uses its native window; Claude replies go to the enrolled session through the local CLI. Imported conversations outside this enrollment retain their existing board behavior.

Concord keeps confirmations and correlated replies on this Mac, scoped to the enrolled project and local viewer. The Claude receiver resumes the dedicated session. The Codex receiver uses the exact thread ID and checks which process owns it. An existing native owner can pick up the queued input itself. For an idle, released session Gridlith can resume that same thread automatically. Each session accepts one outstanding request at a time.

### Grouped desktop chats

The local portfolio can load a complete, owner-only desktop chat inventory. Each unarchived chat has a stable pad. An explicit project or workstream binding takes precedence over its native project. Unassigned conversations share **Other chats**. The real PR project and any enrolled reply-enabled chats keep their rows. Running work uses the Push’s native two-second blue pulse. The web matrix uses a three-second blue sine wave. Idle chats are green, attention is red and stale observations are gray. The web view respects reduced-motion settings.

Both surfaces share the last **Active chats** or **All chats** choice for this board. A new board starts in **Active chats**. Gridlith remembers previously observed open chats across restarts. Restored entries appear as stale until the relevant source refreshes. A verified closure removes that source’s open indication. Imported chats appear when an agent is working or waiting for you. The PR queue and enrolled conversation rows stay pinned. A selected active chat stays under your hand if it becomes idle while you read it. Press the third button from the left above the Push display, or the chat-view toggle on the matrix, to switch both surfaces to **All chats**. Press again to return to Active. **ChatGPT activity unavailable** means the desktop feed cannot currently establish which ChatGPT chats are active.

For GitHub, Paperclip in Chrome, or a ChatGPT web chat, press **Close** directly above **Focus** on Push (second from the right above the display), or use the button beside **Focus** in the matrix. For a Codex chat, press **Focus** first. Press **Close**, check the Mac window title on the controller, then press **Close** again within eight seconds. This closes the captured window and preserves the chat and pad. Allow Gridlith in macOS Accessibility for native window control.

The desktop inventory reader uses an owner-only `chat-inventory.json` beside the local portfolio. A trusted desktop integration can enumerate nonarchived history with `list_projects` and paginated `list_threads`, then use the bundled Node runtime and `runtime/scripts/chat-inventory/import.mjs` to import a complete snapshot for that portfolio. Only chat IDs, titles, project labels, states and timestamps are needed. The importer retains existing explicit bindings and validates the full replacement before publishing it. Set `syncThreadId` to a locally enrolled chat ID to allow read-only refresh through that chat’s connected desktop tools.

The collector attempts a complete refresh at five-minute intervals while the controller runs. The desktop connector must be available to the app server owning the enrolled chat. An unavailable connector leaves the last complete inventory in place. After 15 minutes without a new observation, affected pads turn gray. Current-account activity from a reachable Codex app server can refresh individual Codex pads independently. Imported chats support Focus and Close. Enrolled chat destinations retain their separate reply controls.

On wake, the launcher finishes a fresh local activity collection before asking the matrix to read again. A collection already running before sleep completes first. The matrix still refreshes its other sources when local collection is unavailable.

### Local pad and row preferences

Hold Shift and press a pad or scene button to open the color wheel. On the web, Shift-click the pad or row, or use **Cell color** and **Row options** in the selected task. A cell override takes priority over its row color. Task signals and the cyan selection remain visible. Resetting the cell color restores the row default.

Tap the upper-right **Dismiss** button to hide the selected task. Hold it and press a scene button to hide that project, including future tasks in the project. In answer and message confirmation contexts the same upper-right button confirms the reviewed choice. On the web, use **Dismiss** on the selected task or **Dismiss row** under Row options. Dismissal changes the local board. **Undo** reverses the last change and **Show dismissed** can restore a specific entry.

## Local Concord runtime

The arm64 installer includes Concord 0.23.0's local message repository, identity and messaging modules. They use better-sqlite3 13.2.0 and Zod 4.6.7 inside the app. SQLite opens the scoped local store. Building and installing the app registers no Concord hooks or agents. The packaged runtime can start and queue messages offline.

The builder verifies the SHA-512 registry digest of each archive before extracting the reviewed payload. It preserves MIT licenses for Concord, better-sqlite3, node-addon-api and Zod under `Contents/Resources/licenses`. For an offline build, set `GRIDLITH_CONCORD_ARCHIVES` to a directory containing `concord-mcp-0.23.0.tgz`, `better-sqlite3-13.2.0.tgz`, `node-addon-api-8.5.0.tgz` and `zod-4.6.7.tgz`, and supply the pinned Node archive through `GRIDLITH_NODE_ARCHIVE`. The app uses its sealed payload at runtime. The package verifier exercises the messaging modules and queues an idempotent synthetic request in memory with the bundled Node and arm64 SQLite addon.
