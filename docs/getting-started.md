# Your first Gridlith session

Use the session matrix to find work that needs your attention and inspect its evidence. The standalone demo opens a fictional studio with ten projects and 100 tasks. You need Git, a terminal and a web browser. The demo runs on your computer without an account, provider credentials or a hardware controller.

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

To try the controller with a fictional task, start `node packages/bridge/dist/demo.js` from the built checkout in one terminal. In a second terminal at the repository root, start `node packages/push2/cli.mjs <bridge-url>`, replacing `<bridge-url>` with the address the bridge printed. Enter its one-use code when prompted. The terminal simulator displays the bridge’s own synthetic task, **Review the sample**. Press **Enter** to select it. Press **q** to quit the client, then **Ctrl+C** in the bridge terminal. For physical pads on macOS, follow the [Push 2 User port setup](../packages/push2/README.md).
