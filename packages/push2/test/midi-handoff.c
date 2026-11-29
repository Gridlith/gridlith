// SPDX-License-Identifier: Apache-2.0
// Run the native release path against in-memory endpoints. No MIDI client opens.
#include <CoreFoundation/CoreFoundation.h>
#include <CoreMIDI/CoreMIDI.h>
#include <assert.h>
#include <errno.h>
#include <string.h>
#include <time.h>

enum { SOURCE = 7, DEST = 8, PORT = 9 };
static MIDIEndpointRef present_source = SOURCE, present_dest = DEST;
static unsigned pads_sent, commands_sent, waits;
static int reply_mode, fail_after, takeover_after;
static bool offline, interrupt_first_sleep, disconnect_on_sleep;
static uint64_t elapsed_ns;
static int user_ack_at_wait;

static OSStatus mock_name(MIDIObjectRef item, CFStringRef property, CFStringRef *out) {
    (void)item;
    assert(property == kMIDIPropertyDisplayName);
    *out = CFStringCreateCopy(NULL, CFSTR("Ableton Push 2 User Port"));
    return noErr;
}
static OSStatus mock_online(MIDIObjectRef item, CFStringRef property, SInt32 *out) {
    assert(item == SOURCE || item == DEST);
    assert(property == kMIDIPropertyOffline);
    *out = offline;
    return noErr;
}
static OSStatus mock_send(MIDIPortRef port, MIDIEndpointRef dest, const MIDIPacketList *packets);
static int mock_sleep(const struct timespec *interval, struct timespec *remaining);
#define MIDIGetNumberOfSources() 1
#define MIDIGetNumberOfDestinations() 1
#define MIDIGetSource(index) ((void)(index), present_source)
#define MIDIGetDestination(index) ((void)(index), present_dest)
#define MIDIObjectGetStringProperty mock_name
#define MIDIObjectGetIntegerProperty mock_online
#define MIDISend mock_send
// An empty run loop provides no passive wait for acknowledgement.
#define CFRunLoopRunInMode(mode, seconds, return_early) abort()
#define nanosleep mock_sleep
#define clock_gettime_nsec_np(clock) (assert((clock) == CLOCK_MONOTONIC_RAW), elapsed_ns)
#define main coremidi_main
#include "../coremidi.c"
#undef main

static void device_mode(int mode) {
    Byte bytes[] = {0xf0, 0, 0x21, 0x1d, 1, 1, 0x0a, (Byte)mode, 0xf7};
    MIDIPacketList list;
    MIDIPacket *first = MIDIPacketListInit(&list);
    assert(MIDIPacketListAdd(&list, sizeof(list), first, 0, sizeof(bytes), bytes));
    incoming(&list, NULL, NULL);
}

static OSStatus mock_send(MIDIPortRef port, MIDIEndpointRef dest, const MIDIPacketList *packets) {
    assert(port == PORT && dest == DEST && packets->numPackets == 1);
    const MIDIPacket *packet = &packets->packet[0];
    if (packet->length == 3) {
        assert(packet->data[0] == 0x90 && packet->data[1] == 36 + pads_sent && packet->data[2] == 0);
        ++pads_sent;
        if ((int)pads_sent == takeover_after) device_mode(2);
        return (int)pads_sent == fail_after ? -1 : noErr;
    }
    const Byte live[] = {0xf0, 0, 0x21, 0x1d, 1, 1, 0x0a, 0, 0xf7};
    assert(packet->length == sizeof(live) && memcmp(packet->data, live, sizeof(live)) == 0);
    assert(pads_sent == 64 && commands_sent++ == 0);
    return noErr;
}

static int mock_sleep(const struct timespec *interval, struct timespec *remaining) {
    assert(remaining == NULL && interval->tv_sec == 0 && interval->tv_nsec > 0);
    ++waits;
    assert(interval->tv_nsec <= 50000000 && waits <= 41);
    if (waits == 1 && interrupt_first_sleep) {
        elapsed_ns += 7000000;
        errno = EINTR;
        return -1;
    }
    elapsed_ns += (uint64_t)interval->tv_nsec;
    if (disconnect_on_sleep) offline = true;
    if ((int)waits == user_ack_at_wait) device_mode(1);
    else if (reply_mode >= 0) device_mode(reply_mode);
    return 0;
}

static int release(void) {
    return return_to_live("Ableton Push 2 User Port", SOURCE, DEST, PORT);
}

static void reset(void) {
    atomic_store(&ownership, MIDI_OWN_USER);
    present_source = SOURCE; present_dest = DEST; offline = false;
    pads_sent = commands_sent = waits = 0;
    elapsed_ns = 0; user_ack_at_wait = -1;
    interrupt_first_sleep = disconnect_on_sleep = false;
    reply_mode = 0; fail_after = takeover_after = -1;
}

int main(void) {
    for (int pre_ack = 0; pre_ack <= 2; pre_ack += 2) {
        reset(); atomic_store(&ownership, MIDI_AWAIT_USER);
        reply_mode = pre_ack;
        user_ack_at_wait = 30; // A valid reply late in the two-second window.
        assert(wait_for_mode("Ableton Push 2 User Port", SOURCE, DEST, MIDI_AWAIT_USER, MIDI_OWN_USER));
        assert(waits == 30 && pads_sent == 0 && commands_sent == 0);
    }
    reset(); atomic_store(&ownership, MIDI_AWAIT_USER); reply_mode = 2;
    assert(!wait_for_mode("Ableton Push 2 User Port", SOURCE, DEST, MIDI_AWAIT_USER, MIDI_OWN_USER));
    assert(elapsed_ns == 2000000000ULL && atomic_load(&ownership) == MIDI_LOST);
    device_mode(1);
    assert(atomic_load(&ownership) == MIDI_LOST && pads_sent == 0 && commands_sent == 0);
    reset();
    assert(release() == 0 && commands_sent == 1 && waits == 1);
    reset(); reply_mode = 2;
    assert(release() != 0 && waits == 1);
    reset(); reply_mode = -1;
    assert(release() != 0 && waits == 40 && elapsed_ns == 2000000000ULL);
    reset(); reply_mode = -1; interrupt_first_sleep = true;
    assert(release() != 0 && waits == 41 && elapsed_ns == 2000000000ULL);
    reset(); reply_mode = -1; disconnect_on_sleep = true;
    assert(release() != 0 && waits == 1 && elapsed_ns == 50000000ULL);

    reset(); present_source++;
    assert(release() != 0 && pads_sent == 0 && commands_sent == 0);
    reset(); present_dest++;
    assert(release() != 0 && pads_sent == 0 && commands_sent == 0);
    reset(); offline = true;
    assert(release() != 0 && pads_sent == 0 && commands_sent == 0);
    reset(); fail_after = 8;
    assert(release() != 0 && pads_sent == 8 && commands_sent == 0);
    reset(); takeover_after = 8;
    assert(release() != 0 && pads_sent == 8 && commands_sent == 0);
    reset(); atomic_store(&ownership, MIDI_AWAIT_USER);
    assert(release() != 0 && pads_sent == 0 && commands_sent == 0);
    return 0;
}
