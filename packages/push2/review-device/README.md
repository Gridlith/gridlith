# Push 2 review surface

The macOS application launches this native Apple Silicon helper, writes session frames to its standard input and reads actions from its standard output. The protocol uses one JSON object per line. Credentials and upstream mutations belong to the host. The helper needs the device's USB and power cables and the CoreMIDI endpoints named `Ableton Push 2 User Port`.

## Controls

| Control                             | Action                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lit pad                             | Inspect its task. The screen shows the task title, question or update and current result.                                                                    |
| Rightmost encoder above the display | Scroll the title, question and selected answer together across six lines.                                                                                    |
| Master volume encoder               | Scroll the selected GitHub pull request when the native host enables recording controls.                                                                     |
| Record                              | Send the press and release for an eligible GitHub pull request. A lost connection cancels a held gesture.                                                    |
| First six buttons below the display | Select or switch the highlighted answer. Page Left and Page Right switch sets of six.                                                                        |
| Last two buttons below the display  | Focus the selected source (seventh) or select the next request (far right).                                                                                  |
| First two buttons above the display | Filter for attention (first) or open the selected document (second).                                                                                         |
| Third button above the display      | Toggle Active chats and All chats. The header shows the current view and active count.                                                                       |
| Seventh button above the display    | Close the Chrome tab for the selected PR or Paperclip issue on the Mac. The button sits above Focus.                                                         |
| Fourth and fifth above the display  | Open dismissed entries (fourth) or Undo the latest board customization (fifth).                                                                              |
| Last button above the display       | Tap to dismiss the selected task. Hold and press a scene button to dismiss that project. During answer or draft review, this button is reserved for Confirm. |
| Scene buttons beside the pads       | Focus the project on that row. Press its button again to return to the project matrix.                                                                       |
| Shift + pad or scene button         | Choose a base color for a task (pad) or a project (scene).                                                                                                   |
| Arrow keys                          | Navigate task columns horizontally and project rows vertically.                                                                                              |

Hold **Shift** and tap an occupied pad or project’s scene button. Release Shift and tap any of the 28 lit pads around the outer edge to apply its color. **Reset color** clears that override and **Back** leaves the picker. Project scene buttons show their assigned color. Normal task pads inherit the project color unless the task has its own. Completion, selection, attention and working indications take priority over the base color.

**Dismiss** hides the selected task on release. To hide a whole project, hold Dismiss and press its scene button before releasing Dismiss. To bring an entry back, press **Dismissed**, use Page Left or Page Right to browse, then press the numbered **Restore** button beneath the screen. **Undo** reverses the latest color, dismissal or restoration. The upstream task and project keep their current state.

In the Mac Session matrix, **Close tab** sits beside **Focus source**. Both controls target the selected pull request, or its Paperclip issue when the task has no pull request link. Closing a browser tab leaves the task and its draft in the matrix.

When the source confirms that an open task has completed, its pad stops accepting selections and flashes purple three times. The host times the pulses and retires the cell. Palette slot 23 measured RGB 151/43/255 on the test unit.

The selected pad stays solid cyan (palette slot 46, measured RGB 128/243/255). The display header shows the last successful board refresh, task status and request priority. For a selected chat, the detail shows the source activity status and the time of its last observation. Selecting another task restores the previous pad’s current status color. After a source outage or Mac wake, the matrix restores the selected task if it is still visible and clears any earlier answer preview. Only confirmed completion overrides cyan.

Unselected working pads use the controller’s native blue pulse between black and palette slot 125 over 48 MIDI clocks (two seconds at 60 bpm). Without a custom color, idle chats stay green and stale observations use neutral gray. Attention overrides working blue. Confirmed completion takes precedence over both.

Unread requests blink pure red (slot 127) once per second for high priority and once every two seconds for regular priority. Once viewed, both priorities remain steadily lit. The tested palette has no matching red near 85% brightness, so both use full red. Gridlith preserves the shared palette. Changed pads receive a base color on channel 0 and, when animated, a target on zero-based channel 10 (pulse), 14 or 15 (blink). While animations run the helper sends 24 MIDI clocks per second on the owned User port. Refreshing an unchanged frame sends no pad notes. See the [Ableton LED animation protocol](https://github.com/Ableton/push-interface/blob/main/doc/AbletonPush2MIDIDisplayInterface.asc#led-animation).

The option, navigation, Focus, Close tab, Docs and Confirm buttons light when available. The selected option and active attention filter are green. Quitting clears the LEDs Gridlith initialized while it still owns User mode.

After dictating a PR message, use the first two buttons below the display to choose **Ask agent** (default) or **Post comment**. The screen shows the destination, pull request, and exact wording. Scroll the preview with the rightmost display encoder. The upper-right **Confirm** button sends the displayed message when available. The same draft and routing choices appear in Session matrix. Sending a message leaves the PR pad on the board until the source confirms closure.

For a Codex thread, Record previews a direct **Reply to thread**. Focus opens that conversation. The upper-right Confirm sends the displayed wording. A queued reply shows its delivery status on the pad’s display.

Confirmation is a separate button press. The helper echoes the nonce and frame identity from its last completed display write. It drops releases, held-button repeats and timestamped events predating that display. The application owns final revision, authorization and submission checks.

The helper waits for User mode acknowledgement, then opens interface 0 of a single Ableton Push 2 using its vendor and product IDs. It matches the USB descriptor fields as registry properties and checks the bulk OUT endpoint before sending a frame. The device reports connected after the first completed display transfer and pad update. Failure reports distinguish a missing display, multiple displays, exclusive access, interface open failure, endpoint mismatch and transfer errors. Rendering uses system fonts, line wrapping and a scroll indicator. Unchanged frames repeat at a low rate to keep the device display awake.

Quitting normally releases the USB display, clears the pads and requests Live mode on the same connected User port. USB disconnection returns the helper to discovery. Sleep relinquishes the device and wake waits for a new host frame. If another application or the User button takes over the mode, Gridlith yields until reconnect or a new device session. If the USB display is occupied, release it in the other application before reconnecting.

## Build and verification

```sh
packages/push2/review-device/build.sh /tmp/gridlith-review-device
packages/push2/review-device/test.sh
```

Build with Apple's Command Line Tools on macOS. The arm64 executable targets macOS 13 or newer. It links system CoreMIDI, CoreGraphics, CoreText, Foundation, IOKit and CoreFoundation. The installer ships the compiled helper. No third-party USB binary, font or driver is bundled. Source is Apache-2.0. [Ableton Push 2 MIDI and Display Interface Manual](https://github.com/Ableton/push-interface/blob/5eb352fe3da9d07891efb7447191c03a66d9fbdd/doc/AbletonPush2MIDIDisplayInterface.asc)

Offline tests cover frame shape, scanline padding and XOR, USB framing and failed transfers, text wrapping, scrolling, note and control mapping, receipt confirmation, MIDI mode acknowledgement, delayed input and held buttons. They do not open a physical MIDI client or USB interface. The hardware acceptance requires an operator to inspect the screen, respond with the encoder and buttons, verify selection parity in the browser and exercise USB reconnect, sleep/wake and return to Live.
