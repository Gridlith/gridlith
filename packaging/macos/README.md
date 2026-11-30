# Gridlith for Apple Silicon

Open the local installer package on a Mac running macOS 13 or later. Installer places **Gridlith.app** in Applications. Launch Gridlith and it opens the Session matrix in your default browser. The hardware connection uses the bundled native helper. The Mac app and browser share the current session with the controller. The menu-bar item lets you reopen the matrix, release or reconnect the device, return to settings and quit. Settings shows the device status beneath the session status. After a connection error choose **Retry Push 2**. When waiting for hardware, **Stop looking for Push 2** pauses detection and **Connect Push 2** resumes it. After selecting **Use demo**, the next launch starts a demo again.

For a Paperclip session, enter the authenticated origin, company, project, issue and viewer user identifiers, or import a nonsecret JSON file with `origin`, `companyId`, `projectId`, `issueId`, `userId` and optional `companyPrefix`, `interactionId` and HTTPS `docsUrl`. Copy IDs from the relevant upstream records. The optional document link should lead to reference material this viewer can already open. Enter the board viewer key in the secure field and choose **Open Paperclip project**. Gridlith stores it in macOS Keychain bound to the origin, company and viewer. The nonsecret settings live in Application Support. Opening the project selects it for future launches. Switching sessions ends prior pairings.

To remove the app, quit Gridlith and move it from Applications to Trash. For a complete reset, remove its Gridlith project settings from the user's Application Support folder and the matching `dev.gridlith.operator.paperclip` items in Keychain Access. Revoke an unused viewer key at its source.

## Build and verify the local installer

Run this from a complete checkout with the review server, provider adapter and device helper. The Apple Command Line Tools and an Apple Silicon Mac are required to build. The installed application includes its own Node runtime and compiled helper.

```sh
packaging/macos/build.sh /tmp/Gridlith-arm64.pkg
packaging/macos/verify.sh /tmp/Gridlith-arm64.pkg
```

Use a fresh output filename for each build. The builder reuses the pinned Node 22.23.1 Darwin arm64 archive in the nvm cache, or fetches the official archive over HTTPS when absent. To build offline with a separate verified archive, set `GRIDLITH_NODE_ARCHIVE` to its path. The builder checks SHA-256, includes the Node distribution license and signs the local application bundle ad hoc. Public distribution requires an appropriate Developer ID and notarization workflow. The local package has no installer signing identity or notarization ticket.

Verification expands the package into a disposable location, checks the application signature, bundled binaries and licenses, launches the packaged demo without device or credentials, requests a fresh local browser link and checks graceful shutdown. Physical USB ownership and Live handoff are operator checks.

An operator can preload a designated local project using the installed application's executable with `--provision-local-profile /path/to/profile.json`. This accepts an owner-only regular file (0600), a literal loopback origin, the project settings, and a `token` string. It writes the credential to Keychain and selects the project for the next launch. This command opens no device and submits no answer. Keep that input outside version control, installers and synced folders.
