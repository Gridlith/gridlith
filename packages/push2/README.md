# Gridlith Push 2 client

This terminal client consumes the bridge’s read-only v1 viewport. Each of its 64 slots identifies the same task as the corresponding browser viewport. It can drive pads on a Mac through an explicitly selected Ableton Push 2 User port. The terminal is the simulator and remains available without a device.

For live project tasks, start the [Paperclip controller host](../paperclip/README.md#send-a-live-project-to-the-terminal-or-push-2) and pair this client with its URL and code.

## Run or install

Use Node 22.13 or later. From a checkout, install the pinned workspace and build the bridge with `pnpm install --frozen-lockfile` and `pnpm --filter @gridlith/bridge... run build`. In one terminal, run `node packages/bridge/dist/demo.js`. In a second, run `node packages/push2/cli.mjs <bridge-url>` and enter its one-use code at the hidden terminal prompt. Pairing and session credentials remain in the client process. On session expiry request a new code and restart the client.

To install the client independently, run `npm pack` in this package. From a fresh directory, run `npm install --offline --ignore-scripts --no-save <absolute-path-to-tarball>` and invoke `./node_modules/.bin/gridlith-push2 <bridge-url>`. Uninstall with `npm uninstall --ignore-scripts @gridlith/push2` in that directory. The client has no runtime npm dependencies or system service. Quit with **q** or Ctrl-C.

Arrows move the terminal cursor. Enter selects the task by its stable ID. Brackets change project banks, and minus/plus change task pages. A bank or page beyond the available tasks is empty. A stale frame disables pad selection. Reconnecting requests the last bank, page and selection. Terminal labels are sanitized before display.

## Mac pads

The optional physical path compiles the supplied small CoreMIDI C helper with an already-installed Apple Command Line Tools SDK. It links system frameworks and sends only pad data over its pipes. No vendor library, third-party MIDI driver, Redistributable SDK or display component ships with the client. Text and hardware share the same bridge frames. The client uses the Apple system toolchain under the machine owner’s existing installation. No toolchain installation runs automatically.

Connect USB and power. Release Live’s Track, Sync and Remote switches for port 2 and confirm the exact source and destination User-port names in Audio MIDI Setup. For the documented macOS name, run `gridlith-push2 <bridge-url> --midi "Ableton Push 2 User Port"`. A numbered suffix is accepted for a distinct named device. The helper requires one matching input and one matching output. Pairing precedes activation. The helper requests User mode, waits for acknowledgement, and writes pad LEDs. Positive-velocity pad presses select tasks. The four arrow buttons send read-only bank and page navigation (CC 44–47). The Live port, display and controller-wide palette are never written. After unplug, a name change or loss of User mode, reconnect or release the port and press **m** to rearm. Press **q** for a graceful handoff. On the original, connected User port the helper clears the pads, requests Live mode, and waits up to two seconds for the device to confirm it. Live can then resume its own control-surface session. A disconnect, a mode takeover or an abrupt pipe closure ends the helper without requesting a mode change. If the device cannot confirm the handoff, check the connection and Live’s Push 2 settings.

Note 36 is the bottom-left pad and 99 is the top-right pad. Channel 1 Note On sets each pad’s palette index. The client uses the documented default palette subset for off, gray, white, blue, green and red. The terminal shows the text labels. Hardware shades depend on the current device palette. [Ableton Push 2 interface, sections 2.1, 2.5, 2.6 and 2.8](https://github.com/Ableton/push-interface/blob/5eb352fe3da9d07891efb7447191c03a66d9fbdd/doc/AbletonPush2MIDIDisplayInterface.asc)

Run `pnpm test` for bridge pairing and resume, 8×8 projection parity, simulated device reattachment and MIDI mapping. Physical pad input/output, USB reconnect, Mac sleep/wake, Live coexistence and hardware operator sign-off require a real Push 2.
