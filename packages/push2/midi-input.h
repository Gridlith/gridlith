// SPDX-License-Identifier: Apache-2.0
#ifndef GRIDLITH_PUSH2_MIDI_INPUT_H
#define GRIDLITH_PUSH2_MIDI_INPUT_H

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

static const uint8_t user_mode_command[] = {0xf0, 0x00, 0x21, 0x1d, 0x01, 0x01, 0x0a, 0x01, 0xf7};

typedef enum {
    MIDI_AWAIT_USER, MIDI_OWN_USER, MIDI_LOST, MIDI_RELEASING, MIDI_RETURNED
} MidiOwnership;

// Only a confirmed User session can be handed back. Once ownership is lost, a
// subsequent mode broadcast cannot rearm this attachment.
static inline MidiOwnership midi_observe_mode(MidiOwnership state, uint8_t mode) {
    if (state == MIDI_AWAIT_USER) return mode == 1 ? MIDI_OWN_USER : MIDI_AWAIT_USER;
    if (state == MIDI_OWN_USER) return mode == 1 ? MIDI_OWN_USER : MIDI_LOST;
    if (state == MIDI_RELEASING) {
        if (mode == 0) return MIDI_RETURNED;
        if (mode != 1) return MIDI_LOST;
    }
    return state;
}

typedef struct {
    uint8_t sysex[17]; // Includes room to distinguish a 16-byte palette reply from an overlong message.
    size_t sysex_size;
    uint8_t status;
    uint8_t first_data;
    bool has_first_data;
} MidiInput;

typedef enum { MIDI_NONE, MIDI_MODE, MIDI_PAD, MIDI_NAV } MidiEvent;

// Feed one byte at a time. Packet and callback boundaries do not delimit MIDI messages.
static inline MidiEvent midi_input_byte(MidiInput *input, uint8_t byte, uint8_t *value) {
    // Real-time messages can appear between any two bytes, including inside SysEx.
    if (byte >= 0xf8) return MIDI_NONE;

    if (byte == 0xf7) {
        size_t length = input->sysex_size;
        input->sysex_size = 0;
        input->status = 0;
        input->has_first_data = false;
        if (length == sizeof(user_mode_command) - 1 &&
            memcmp(input->sysex, user_mode_command, sizeof(user_mode_command) - 2) == 0) {
            *value = input->sysex[length - 1];
            return MIDI_MODE;
        }
        return MIDI_NONE;
    }

    if (byte & 0x80) {
        // A new status cancels any unfinished message. Only channel-1 Note On and CC
        // can produce input here; discard data for all other statuses, including their repeats.
        input->sysex_size = 0;
        input->has_first_data = false;
        input->status = byte;
        if (byte == 0xf0) input->sysex[input->sysex_size++] = byte;
        return MIDI_NONE;
    }

    if (input->sysex_size) {
        // Keep the saturated length until EOX so a long message cannot match a short one.
        if (input->sysex_size < sizeof(input->sysex)) input->sysex[input->sysex_size++] = byte;
        return MIDI_NONE;
    }

    if (input->status != 0x90 && input->status != 0xb0) return MIDI_NONE;
    if (!input->has_first_data) {
        input->first_data = byte;
        input->has_first_data = true;
        return MIDI_NONE;
    }
    // Channel running status persists for subsequent pairs until another status arrives.
    input->has_first_data = false;
    *value = input->first_data;
    if (input->status == 0x90 && *value >= 36 && *value <= 99 && byte > 0) return MIDI_PAD;
    if (input->status == 0xb0 && *value >= 44 && *value <= 47 && byte == 127) return MIDI_NAV;
    return MIDI_NONE;
}

#endif
