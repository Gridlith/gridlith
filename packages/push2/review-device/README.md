# Push 2 review surface

The macOS application launches this native Apple Silicon helper, writes session frames to its standard input and reads actions from its standard output. The protocol uses one JSON object per line. Credentials and upstream mutations belong to the host. The helper needs the device's USB and power cables and the CoreMIDI endpoints named `Ableton Push 2 User Port`.

## Controls

| Control                             | Action                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| Lit pad                             | Inspect its task. The screen shows the task title, question or update and current result. |
| Rightmost encoder above the display | Scroll the title, question and selected answer together across six lines.                 |
| First six buttons below the display | Select or switch the highlighted answer. Page Left and Page Right switch sets of six.     |
| Last two buttons below the display  | Focus the selected source (seventh) or select the next request (far right).               |
| First two buttons above the display | Filter for attention (first) or open the selected document (second).                      |
| Last button above the display       | Confirm the displayed answer.                                                             |
| Arrow keys                          | Navigate project banks horizontally and task pages vertically.                            |

High-priority requests blink full red. Regular requests blink at half that frequency, using the available red nearest 70% red-channel intensity. Once inspected, a request stays solid at its priority color while it needs attention. The helper queries the current palette once per attachment and retains the measured fallback index 4 if no suitable reply arrives. The tested device returned RGB 172/31/0 for that index. The Push User port drives the blink with MIDI clock. The option, navigation, Focus, Docs and Confirm buttons light when available. The selected option and active attention filter are green. Quitting clears the LEDs Gridlith initialized while it still owns User mode.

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
