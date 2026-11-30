// SPDX-License-Identifier: Apache-2.0
// Local CoreMIDI helper for pad rendering, navigation and explicit User-port handoff.
#include <CoreMIDI/CoreMIDI.h>
#include <CoreFoundation/CoreFoundation.h>
#include <errno.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <poll.h>
#include <time.h>
#include <unistd.h>
#include "midi-input.h"

static _Atomic(MidiOwnership) ownership = MIDI_AWAIT_USER;
static MidiInput midi_input;
static MIDIEndpointRef endpoint(const char *name, int source) {
    MIDIEndpointRef match = 0;
    ItemCount count = source ? MIDIGetNumberOfSources() : MIDIGetNumberOfDestinations();
    for (ItemCount i = 0; i < count; i++) {
        MIDIEndpointRef item = source ? MIDIGetSource(i) : MIDIGetDestination(i);
        CFStringRef title = NULL;
        char text[512];
        if (MIDIObjectGetStringProperty(item, kMIDIPropertyDisplayName, &title) || !title) continue;
        int same = CFStringGetCString(title, text, sizeof(text), kCFStringEncodingUTF8) && !strcmp(name, text);
        CFRelease(title);
        if (same) { if (match) return 0; match = item; }
    }
    return match;
}
static void incoming(const MIDIPacketList *list, void *unused, void *connection) {
    (void)unused; (void)connection;
    const MIDIPacket *packet = &list->packet[0];
    for (UInt32 i = 0; i < list->numPackets; i++, packet = MIDIPacketNext(packet)) {
        for (size_t j = 0; j < packet->length; j++) {
            uint8_t value = 0;
            MidiEvent event = midi_input_byte(&midi_input, packet->data[j], &value);
            if (event == MIDI_MODE) {
                MidiOwnership observed = atomic_load(&ownership);
                while (!atomic_compare_exchange_weak(&ownership, &observed, midi_observe_mode(observed, value))) {}
            } else if ((event == MIDI_PAD || event == MIDI_NAV) && atomic_load(&ownership) == MIDI_OWN_USER) {
                printf("%s %u\n", event == MIDI_PAD ? "pad" : "nav", (unsigned)value);
                fflush(stdout);
            }
        }
    }
}
static OSStatus send_bytes(MIDIPortRef port, MIDIEndpointRef output, const Byte *data, size_t size) {
    MIDIPacketList packets;
    MIDIPacket *packet = MIDIPacketListInit(&packets);
    if (!MIDIPacketListAdd(&packets, sizeof(packets), packet, 0, size, data)) return -1;
    return MIDISend(port, output, &packets);
}
static bool same_ports(const char *name, MIDIEndpointRef source, MIDIEndpointRef dest) {
    SInt32 source_offline = 0, dest_offline = 0;
    return endpoint(name, 1) == source && endpoint(name, 0) == dest &&
        MIDIObjectGetIntegerProperty(source, kMIDIPropertyOffline, &source_offline) == noErr && !source_offline &&
        MIDIObjectGetIntegerProperty(dest, kMIDIPropertyOffline, &dest_offline) == noErr && !dest_offline;
}

// CoreMIDI receives mode replies on its own thread. Sleep between ownership
// checks even when this thread has no run-loop sources.
static bool wait_for_mode(const char *name, MIDIEndpointRef source, MIDIEndpointRef dest,
                          MidiOwnership pending, MidiOwnership confirmed) {
    const uint64_t deadline = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) + 2000000000ULL;
    while (atomic_load(&ownership) == pending && same_ports(name, source, dest)) {
        uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
        if (now >= deadline) break;
        uint64_t remaining = deadline - now;
        struct timespec interval = {.tv_nsec = (long)(remaining < 50000000ULL ? remaining : 50000000ULL)};
        if (nanosleep(&interval, NULL) < 0 && errno != EINTR) break;
    }
    if (atomic_load(&ownership) == confirmed && same_ports(name, source, dest)) return true;
    atomic_store(&ownership, MIDI_LOST);
    return false;
}

static int return_to_live(const char *name, MIDIEndpointRef source, MIDIEndpointRef dest, MIDIPortRef output) {
    for (Byte key = 36; key <= 99; key++) {
        if (atomic_load(&ownership) != MIDI_OWN_USER || !same_ports(name, source, dest)) return 4;
        const Byte off[] = {0x90, key, 0};
        if (send_bytes(output, dest, off, sizeof(off))) return 4;
    }
    MidiOwnership expected = MIDI_OWN_USER;
    if (!same_ports(name, source, dest) ||
        !atomic_compare_exchange_strong(&ownership, &expected, MIDI_RELEASING)) return 4;
    Byte command[sizeof(user_mode_command)];
    memcpy(command, user_mode_command, sizeof(command));
    command[sizeof(command) - 2] = 0; // Live mode, addressed to the original User port.
    if (atomic_load(&ownership) != MIDI_RELEASING || send_bytes(output, dest, command, sizeof(command))) return 4;
    return wait_for_mode(name, source, dest, MIDI_RELEASING, MIDI_RETURNED) ? 0 : 4;
}

int main(int argc, char **argv) {
    if (argc != 2 || strncmp(argv[1], "Ableton Push 2 User Port", 23) || strstr(argv[1], "Live")) return 2;
    MIDIClientRef client = 0;
    MIDIPortRef input = 0, output = 0;
    MIDIEndpointRef source = endpoint(argv[1], 1), dest = endpoint(argv[1], 0);
    if (!source || !dest || MIDIClientCreate(CFSTR("Gridlith pads"), NULL, NULL, &client)
        || MIDIInputPortCreate(client, CFSTR("Pads in"), incoming, NULL, &input)
        || MIDIOutputPortCreate(client, CFSTR("Pads out"), &output)
        || MIDIPortConnectSource(input, source, NULL)
        || send_bytes(output, dest, user_mode_command, sizeof(user_mode_command))) return 3;
    if (!wait_for_mode(argv[1], source, dest, MIDI_AWAIT_USER, MIDI_OWN_USER)) {
        MIDIClientDispose(client);
        return 4;
    }
    int result = 4;
    char line[48];
    setvbuf(stdin, NULL, _IONBF, 0);
    while (atomic_load(&ownership) == MIDI_OWN_USER) {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, false);
        if (!same_ports(argv[1], source, dest)) break;
        struct pollfd fd = {STDIN_FILENO, POLLIN, 0};
        int ready = poll(&fd, 1, 250);
        if (ready < 0 || (fd.revents & (POLLERR | POLLNVAL))) break;
        if (!ready) continue;
        // The parent explicitly requests release before closing its pipe. A
        // bare HUP/EOF, bad line or send failure must never switch devices.
        if (!fgets(line, sizeof(line), stdin)) break;
        if (!strcmp(line, "release\n")) {
            result = return_to_live(argv[1], source, dest, output);
            break;
        }
        int note, color, consumed = 0;
        char separator;
        if (sscanf(line, "%3d%c%3d%n", &note, &separator, &color, &consumed) != 3 ||
            separator != ' ' || strcmp(line + consumed, "\n") ||
            note < 36 || note > 99 || color < 0 || color > 127) break;
        if (atomic_load(&ownership) != MIDI_OWN_USER || !same_ports(argv[1], source, dest)) break;
        const Byte message[] = {0x90, (Byte)note, (Byte)color};
        if (send_bytes(output, dest, message, sizeof(message))) break;
    }
    MIDIClientDispose(client);
    return result;
}
