// SPDX-License-Identifier: Apache-2.0
#include <assert.h>
#include "../midi-input.h"

typedef struct {
    MidiEvent event;
    uint8_t value;
} Expected;

static void check(MidiInput *input, const uint8_t *bytes, size_t size, const Expected *expected, size_t count) {
    size_t seen = 0;
    for (size_t i = 0; i < size; ++i) {
        uint8_t value = 0;
        MidiEvent event = midi_input_byte(input, bytes[i], &value);
        if (event == MIDI_NONE) continue;
        assert(seen < count);
        assert(event == expected[seen].event && value == expected[seen].value);
        ++seen;
    }
    assert(seen == count);
}

int main(void) {
    MidiOwnership starting = midi_observe_mode(MIDI_AWAIT_USER, 0);
    assert(starting == MIDI_AWAIT_USER);
    starting = midi_observe_mode(starting, 2);
    assert(starting == MIDI_AWAIT_USER);
    assert(midi_observe_mode(starting, 1) == MIDI_OWN_USER);
    assert(midi_observe_mode(MIDI_OWN_USER, 0) == MIDI_LOST);
    assert(midi_observe_mode(MIDI_OWN_USER, 2) == MIDI_LOST);
    assert(midi_observe_mode(MIDI_LOST, 1) == MIDI_LOST);
    assert(midi_observe_mode(MIDI_RELEASING, 1) == MIDI_RELEASING);
    assert(midi_observe_mode(MIDI_RELEASING, 2) == MIDI_LOST);
    assert(midi_observe_mode(MIDI_RELEASING, 0) == MIDI_RETURNED);
    const Expected mode_on[] = {{MIDI_MODE, 1}};
    // Exercise every split, including an observed six-byte header followed by the three-byte tail.
    for (size_t split = 1; split < sizeof(user_mode_command); ++split) {
        MidiInput input = {0};
        check(&input, user_mode_command, split, NULL, 0);
        check(&input, user_mode_command + split, sizeof(user_mode_command) - split, mode_on, 1);
    }

    MidiInput input = {0};
    const uint8_t start[] = {0xf0, 0x00, 0x21, 0xf8, 0x1d, 0x01, 0x01};
    const uint8_t tail_and_channel[] = {0x0a, 1, 0xf7, 0x90, 36, 0xfe, 64, 99, 1, 40, 0, 0xb0, 47};
    const Expected tail_events[] = {{MIDI_MODE, 1}, {MIDI_PAD, 36}, {MIDI_PAD, 99}};
    check(&input, start, sizeof(start), NULL, 0);
    check(&input, tail_and_channel, sizeof(tail_and_channel), tail_events, 3);
    const uint8_t navigation[] = {127, 47, 0, 44, 127, 0xc0, 1, 2, 3, 0xd0, 10, 0x91, 99, 64};
    const Expected moves[] = {{MIDI_NAV, 47}, {MIDI_NAV, 44}};
    check(&input, navigation, sizeof(navigation), moves, 2);

    const uint8_t invalid[] = {
        0xf0, 0x00, 0x21, 0x1d, 0x01, 0x01, 0x0a, 1, 2, 0xf7,  // extra data
        0xf0, 0x00, 0x21, 0x1d, 0x01, 0x01, 0x0a, 0xf7,         // missing mode
        0xf0, 0x00, 0x21, 0x2d, 0x01, 0x01, 0x0a, 1, 0xf7,    // different manufacturer
        0x90, 36, 0xf1, 3, 36, 127,                          // common status cancels pending note
        0x90, 36, 0xf0, 44, 127, 0xf7, 36, 64,              // SysEx cancels running status
        0x80, 36, 64, 0xd0, 36, 127,                         // note-off and pressure
    };
    check(&input, invalid, sizeof(invalid), NULL, 0);

    const uint8_t mode_changes[] = {
        0xf0, 0x00, 0x21, 0x1d, 0x01, 0x01, 0x0a, 0, 0xf7,
        0xf0, 0x00, 0xf0, 0x00, 0x21, 0x1d, 0x01, 0x01, 0x0a, 2, 0xf7
    };
    const Expected changed[] = {{MIDI_MODE, 0}, {MIDI_MODE, 2}};
    check(&input, mode_changes, sizeof(mode_changes), changed, 2);
    return 0;
}
