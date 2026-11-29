// SPDX-License-Identifier: Apache-2.0
// Local CoreMIDI helper. Its only input is a pad note and palette index; outputs are pressed pads and navigation buttons.
#include <CoreMIDI/CoreMIDI.h>
#include <CoreFoundation/CoreFoundation.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <poll.h>
#include <unistd.h>

static atomic_bool user_mode;
static const Byte user_mode_command[] = {0xf0, 0, 0x21, 0x1d, 1, 1, 0x0a, 1, 0xf7};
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
        const Byte *data = packet->data;
        if (packet->length == sizeof(user_mode_command) && !memcmp(data, user_mode_command, 7)) {
            atomic_store(&user_mode, data[7] == 1 && data[8] == 0xf7);
            continue;
        }
        if (!atomic_load(&user_mode)) continue;
        for (size_t j = 0; j + 2 < packet->length; j += 3) {
            if (data[j] == 0x90 && data[j+1] >= 36 && data[j+1] <= 99 && data[j+2] > 0 && data[j+2] < 128) {
                printf("pad %u\n", data[j+1]);
                fflush(stdout);
            } else if (data[j] == 0xb0 && data[j+1] >= 44 && data[j+1] <= 47 && data[j+2] == 127) {
                printf("nav %u\n", data[j+1]);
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
    for (int wait = 0; !atomic_load(&user_mode) && wait < 20; wait++) CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.1, false);
    int result = 0, note, color;
    char line[48];
    setvbuf(stdin, NULL, _IONBF, 0);
    while (atomic_load(&user_mode)) {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.001, false);
        if (endpoint(argv[1], 1) != source || endpoint(argv[1], 0) != dest) { result = 4; break; }
        struct pollfd fd = {STDIN_FILENO, POLLIN, 0};
        int ready = poll(&fd, 1, 250);
        if (ready < 0) { result = 4; break; }
        if (!ready) continue;
        if (!fgets(line, sizeof(line), stdin)) break;
        if (sscanf(line, "%d %d", &note, &color) != 2 || note < 36 || note > 99 || color < 0 || color > 127) {result=4;break;}
        const Byte message[] = {0x90, (Byte)note, (Byte)color};
        if (send_bytes(output, dest, message, sizeof(message))) { result=4;break; }
    }
    if (atomic_load(&user_mode) && endpoint(argv[1], 0) == dest) {
        for (Byte key = 36; key <= 99; key++) {
            const Byte off[] = {0x90, key, 0};
            send_bytes(output, dest, off, sizeof(off));
        }
    } else result=4;
    MIDIClientDispose(client);
    return result;
}
