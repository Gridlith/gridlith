# Your first Gridlith session

Use the session matrix to find work that needs your attention and inspect its evidence. The standalone demo opens a fictional studio with ten projects and 100 tasks. The installed live queue reads the selected Paperclip project. You need Git, a terminal and a web browser. The demo runs on your computer without an account, provider credentials or a hardware controller.

## Review questions from the Apple Silicon app

Open the locally built Gridlith installer, then open **Gridlith** from Applications. Choose the demo for practice or configure your Paperclip viewer and the issue containing a question addressed to you. The app opens a paired Session matrix and connects the Push 2 User port and display. Both surfaces show the same selected task. Press a choice to see its answer beneath the question. Press another choice to compare. The upper-right Confirm button submits the selected answer. To try scrolling, open the demo, select **Choose a hardware test path**, and press the second choice below the display. Turn the rightmost encoder above the display until you reach “End of walkthrough.” The Focus and Docs actions open the selected source or configured project document on your Mac. [Installer and source settings](../packaging/macos/README.md) · [Device controls](../packages/push2/review-device/README.md)

In the installed Session matrix each row represents one project. Up and down page through projects, and left and right page through tasks. Press the scene button beside a row to focus or leave that project. Open tasks retain their order while earlier completions shift them left. On a confirmed completion, its old pad flashes purple three times while input on it is disabled. Selection follows the task ID. The host polls Paperclip every six seconds while connected and clears the live view when it cannot verify access.

In the installed demo, compare the first two pads in the top row. **Choose a hardware test path** is a regular-priority decision. **Choose the render format** holds up a render agent and has high priority. High-priority requests blink bright red. Regular requests blink half as often in a dimmer red. Opening either request stops its blink and preserves its priority color.

## Start the app

If you already have Gridlith checked out, open a terminal in that repository. To create a new checkout, clone the repository and enter it.

```sh
git clone https://github.com/Gridlith/gridlith.git
cd gridlith
```

Use Node 22.23.1 and pnpm 11.28.9. On macOS or Linux with nvm installed, the following commands select the Node version in `.nvmrc` and enable the pnpm version pinned in `package.json`. If you already manage those versions another way, check them with the last two commands.

```sh
nvm install
corepack enable pnpm
node --version
pnpm --version
```

Expect `v22.23.1` and `11.28.9`. From the repository root, install the locked dependencies and start the demo.

```sh
pnpm install --frozen-lockfile
pnpm run demo
```

Open the URL printed after **Gridlith demo at** and keep the terminal running. The default is `http://127.0.0.1:4173`. The **Session matrix** heading and **10 projects · 100 tasks** confirm the demo is ready. If startup reports `EADDRINUSE`, the default port is occupied. After the build, run `node packages/reference-ui/serve.mjs 0` and open its printed URL.

## Find a task waiting for you

Imagine you’re checking the Field recorder project before a studio session.

1. In **Focus project**, choose **Field recorder**. Select **Draft brief**. The Inspector shows a running task with a collaboration request, a running attempt and a published artifact. The request and the task’s lifecycle are separate signals.
2. Choose **Attention only**, then choose **Field recorder** again. Switching views resets the project filter. Tasks without requests leave empty slots so the remaining tasks keep their places.
3. Select **Label clips**. Its lifecycle is **blocked** and its attention reason is **human**. Open **View fixture source** in the Inspector to inspect the underlying record. In a connected project, handle the request in the source system; Gridlith is a read-only monitor.
4. Choose **Simulate disconnect**. The footer changes to **Provider disconnected** while the last observed task still reads **blocked**. Choose **Reconnect simulator** to return to **Provider fresh**.
5. Choose **Portfolio** to see all projects again. Use the arrow next to **Bank** to move across project columns. Use the down arrow next to **Page** to reach **Page 2 / 2** and see later tasks in each project.

Stop the server with **Ctrl+C** in its terminal. To start another fixture session, run `pnpm run demo` from the checkout again.

## Use a real source or a controller

For an authorized Paperclip installation, prepare a local configuration with your installation, company and project IDs. Supply the viewer credential in the host environment, run the command below from the built checkout, and open the one-use link printed in the terminal. Keep that link private. The source-backed page offers **Refresh Paperclip** and links to authorized issues. The [Paperclip browser setup](../packages/reference-ui/README.md#open-a-paperclip-matrix) includes a sample configuration and session renewal instructions.

```sh
node packages/reference-ui/paperclip-serve.mjs /path/to/your-local-config.json
```

To inspect the same authorized Paperclip projects from a terminal controller or Push 2, use the [live controller host](../packages/paperclip/README.md#send-a-live-project-to-the-terminal-or-push-2) with the same local configuration.

To try the controller with a fictional task, start `node packages/bridge/dist/demo.js` from the built checkout in one terminal. Open a second terminal at the repository root and select the pinned Node version in that shell.

```sh
nvm use
node --version
```

After confirming `v22.23.1`, run `node packages/push2/cli.mjs <bridge-url>` with the address the bridge printed in place of `<bridge-url>`. Enter its one-use code when prompted. The terminal simulator displays the bridge’s own synthetic task, **Review the sample**. Press **Enter** to select it. Press **q** to quit the client, then **Ctrl+C** in the bridge terminal. For physical pads on macOS, follow the [Push 2 User port setup](../packages/push2/README.md).

## View several sources together

Copy the [example portfolio configuration](../packages/reference-ui/portfolio.example.json) to a local file. Set each source's label, installation address and identifiers. For Paradev, use the local host's origin, project and workspace UUIDs and the viewer's stable principal ID. The label appears in the browser. Put each viewer's authorized read credential in the environment variable named by that entry. Use a separate configuration and host process for each viewer. Give the pairing link only to the viewer authorized for every configured source. The Paradev host key may authorize more than this adapter's single workspace read. Keep credential values in your credential manager or environment and out of the JSON file. Restart the host and pair again if you change a viewer or credential.

```sh
pnpm run build
node packages/reference-ui/portfolio-serve.mjs path/to/portfolio.json
```

Open the one-use link in the terminal. **All providers** shows the configured sources together. Expand a Paperclip project to see its tasks and attention. Choose a source in **Provider** to focus on it. Paradev reports the authorized workspace name and explicitly identifies unavailable task and run data. The refresh button rereads the selected sources, and each source expires or recovers independently. Close the host with **Ctrl+C**.
