// SPDX-License-Identifier: Apache-2.0
#import <CoreMIDI/CoreMIDI.h>
#import <Foundation/Foundation.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <IOKit/IOMessage.h>
#include <fcntl.h>
#include <mach/mach_time.h>
#include <poll.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>
#import "../midi-input.h"
#import "frame.h"

static MIDIClientRef client;
static MIDIPortRef inputPort, outputPort;
static MIDIEndpointRef inputEndpoint, outputEndpoint;
static NSUInteger generation;
static NSObject *guard;
static MidiInput parser;
static MidiOwnership mode;
static bool heldCC[128];
static NSDictionary *shown, *wanted;
static NSInteger shownMaximum, wantedMaximum;
static uint64_t shownAt;
static NSDictionary *deviceStatus;
static NSData *pixels;
static bool dirty, connected, yielded, sleeping;
static io_connect_t powerRoot;
static volatile sig_atomic_t stopping;
static double lastWrite, lastTry;
static uint16_t padLEDs[64];
static const uint8_t buttons[]={20,21,22,23,24,25,26,27,44,45,46,47,62,63,102,103,109};
static uint16_t buttonLEDs[sizeof buttons];
static bool animationRunning;
static double nextClock;
static unsigned nextPaletteEntry;
static const uint8_t measuredRegularRed=4; // Observed 172/31/0 on Push 2.
static uint8_t regularRed=4;
static int redDistance;
static const char endpointName[] = "Ableton Push 2 User Port";

static double now(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)/1e9; }
static void stop(int signum) { (void)signum; stopping = 1; }

static MIDIEndpointRef findEndpoint(bool source) {
    MIDIEndpointRef found = 0;
    ItemCount count = source ? MIDIGetNumberOfSources() : MIDIGetNumberOfDestinations();
    for (ItemCount n=0;n<count;n++) {
        MIDIEndpointRef ep = source ? MIDIGetSource(n) : MIDIGetDestination(n);
        CFStringRef name = NULL;
        if (MIDIObjectGetStringProperty(ep,kMIDIPropertyDisplayName,&name) || !name) continue;
        bool same = [(__bridge NSString *)name isEqualToString:@(endpointName)];
        CFRelease(name);
        if (!same) continue;
        SInt32 offline = 0;
        if (MIDIObjectGetIntegerProperty(ep,kMIDIPropertyOffline,&offline) || offline) continue;
        if (found) return 0;
        found = ep;
    }
    return found;
}

static bool samePorts(void) {
    return inputEndpoint && findEndpoint(true)==inputEndpoint && findEndpoint(false)==outputEndpoint;
}

static bool midiWrite(const uint8_t *bytes, unsigned size) {
    MIDIPacketList packet;
    MIDIPacket *initial = MIDIPacketListInit(&packet);
    return MIDIPacketListAdd(&packet,sizeof packet,initial,0,size,bytes)
        && MIDISend(outputPort,outputEndpoint,&packet)==noErr;
}

static void emit(NSDictionary *event) {
    if (!event) return;
    NSData *json = [NSJSONSerialization dataWithJSONObject:event options:0 error:NULL];
    if (!json) return;
    flockfile(stdout);
    fwrite(json.bytes,1,json.length,stdout);
    fputc('\n',stdout);
    fflush(stdout);
    funlockfile(stdout);
}

static void report(NSString *status, NSString *reason) {
    NSMutableDictionary *event = [@{@"type":@"deviceStatus", @"status":status} mutableCopy];
    if (reason) event[@"reason"] = reason;
    if (![deviceStatus isEqual:event]) {
        deviceStatus = event;
        emit(event);
    }
}

// Called under guard on a complete SysEx message, before the input parser consumes EOX.
static void inspectPaletteReply(const MidiInput *input) {
    const uint8_t prefix[]={0xf0,0,0x21,0x1d,1,1,4};
    const uint8_t *v=input->sysex;
    if (input->sysex_size!=16 || memcmp(v,prefix,sizeof prefix) || !v[7]) return;
    for (unsigned i=9;i<16;i+=2) if (v[i]>1) return;
    int r=v[8]+128*v[9], g=v[10]+128*v[11], b=v[12]+128*v[13];
    if (!r || r>=255 || 5*g>r || 5*b>r) return;
    int distance=(r-179)*(r-179)+g*g+b*b;
    if (distance<redDistance) {
        redDistance=distance;
        regularRed=v[7];
    }
}

static void incoming(const MIDIPacketList *list, void *unused, void *origin) {
    (void)unused;
    @autoreleasepool {
        @synchronized(guard) {
            if ((NSUInteger)origin != generation) return;
            const MIDIPacket *packet = list->packet;
            for (UInt32 i=0;i<list->numPackets;i++, packet=MIDIPacketNext(packet)) {
                for (UInt16 j=0;j<packet->length;j++) {
                    uint8_t byte = packet->data[j], code=0;
                    bool complete = byte<128 && parser.has_first_data && !parser.sysex_size;
                    uint8_t key = parser.first_data, status = parser.status;
                    if (byte==0xf7 && mode==MIDI_OWN_USER) inspectPaletteReply(&parser);
                    MidiEvent event = midi_input_byte(&parser,byte,&code);
                    if (event == MIDI_MODE) {
                        mode = midi_observe_mode(mode,code);
                        if (mode != MIDI_OWN_USER) shown=nil;
                    }
                    if (!complete || mode!=MIDI_OWN_USER) continue;
                    if (status==0xb0 && key!=ReviewScrollCC) {
                        if (!byte) { heldCC[key]=false; continue; }
                        if (heldCC[key]) continue;
                        heldCC[key]=true;
                    }
                    if (shown && (!packet->timeStamp || packet->timeStamp>=shownAt)) emit(actionFor(shown,shownMaximum,status,key,byte));
                }
            }
        }
    }
}

static MidiOwnership ownership(void) { @synchronized(guard) { return mode; } }

static bool waitMode(MidiOwnership expected, MidiOwnership waiting) {
    const double deadline=now()+2;
    while (now()<deadline && ownership()==waiting) {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode,0,false);
        usleep(10000);
    }
    return ownership()==expected && samePorts();
}

typedef bool (*LEDWrite)(const uint8_t *,unsigned);

static bool userWrite(const uint8_t *bytes,unsigned size) {
    @synchronized(guard) { return mode==MIDI_OWN_USER && midiWrite(bytes,size); }
}

static void resetLEDs(void) {
    memset(padLEDs,0xff,sizeof padLEDs);
    memset(buttonLEDs,0xff,sizeof buttonLEDs);
    animationRunning=false;
    nextPaletteEntry=0;
    @synchronized(guard) { regularRed=measuredRegularRed; redDistance=INT_MAX; }
}

static bool updateLED(uint8_t status,uint8_t key,uint16_t state,uint16_t *old,LEDWrite write) {
    if (*old==state) return true;
    if ((state>>8) && !write((const uint8_t[]){status,key,0},3)) return false;
    if (!write((const uint8_t[]){status|(state>>8),key,state&127},3)) return false;
    *old=state;
    return true;
}

static bool updateLEDs(NSDictionary *frame,LEDWrite write) {
    // A nil frame releases only LEDs initialized during this ownership.
    bool blinking=false;
    uint8_t dimRed;
    @synchronized(guard) { dimRed=regularRed; }
    for (unsigned i=0;i<64;i++) {
        if (!frame && padLEDs[i]==UINT16_MAX) continue;
        uint16_t light=frame ? padLight(frame,36+i,dimRed) : 0;
        blinking |= (light>>8)!=0;
        if (!updateLED(0x90,36+i,light,&padLEDs[i],write)) return false;
    }
    for (unsigned i=0;i<sizeof buttons;i++) {
        if (!frame && buttonLEDs[i]==UINT16_MAX) continue;
        uint8_t light=frame ? buttonColor(frame,buttons[i]) : 0;
        if (!updateLED(0xb0,buttons[i],light,&buttonLEDs[i],write)) return false;
    }
    if (blinking!=animationRunning) {
        if (!write((const uint8_t[]){blinking ? 0xfa : 0xfc},1)) return false;
        animationRunning=blinking;
        nextClock=now();
    }
    return true;
}

static void detach(bool returnLive) {
    @synchronized(guard) { shown=nil; }
    usb_close();
    if (returnLive && ownership()==MIDI_OWN_USER && samePorts()) {
        updateLEDs(nil,userWrite);
        bool releasing=false;
        @synchronized(guard) {
            if (mode==MIDI_OWN_USER) { mode=MIDI_RELEASING; releasing=true; }
        }
        uint8_t command[sizeof user_mode_command];
        memcpy(command,user_mode_command,sizeof command);
        command[sizeof command-2]=0;
        if (releasing && samePorts() && midiWrite(command,sizeof command)
            && waitMode(MIDI_RETURNED,MIDI_RELEASING))
            fputs("Push 2 acknowledged Live mode.\n",stderr);
    }
    @synchronized(guard) { generation++; mode=MIDI_LOST; }
    if (inputEndpoint) MIDIPortDisconnectSource(inputPort,inputEndpoint);
    inputEndpoint=0; outputEndpoint=0; connected=false;
}

static void attach(void) {
    inputEndpoint=findEndpoint(true); outputEndpoint=findEndpoint(false);
    if (!inputEndpoint || !outputEndpoint) { yielded=false; report(@"waiting", @"midi_ports"); return; }
    if (yielded) return;
    @synchronized(guard) {
        parser=(MidiInput){0}; mode=MIDI_AWAIT_USER; generation++;
        memset(heldCC,0,sizeof heldCC);
    }
    if (MIDIPortConnectSource(inputPort,inputEndpoint,(void *)generation)
        || !midiWrite(user_mode_command,sizeof user_mode_command)
        || !waitMode(MIDI_OWN_USER,MIDI_AWAIT_USER)) {
        detach(false);
        fprintf(stderr,"Push 2 User mode unavailable.\n");
        yielded=true; report(@"error", @"mode_ack"); return;
    }
    resetLEDs();
    const char *displayError = usb_open();
    if (displayError) {
        fprintf(stderr,"Push 2 display unavailable. Release its USB display and reconnect.\n");
        detach(true); yielded=true; report(@"error", @(displayError)); return;
    }
    connected=true; dirty=true;
    fprintf(stderr,"Push 2 connected.\n");
}

static bool ownedWrite(void *unused, const uint8_t *bytes, uint32_t length) {
    return ownership()==MIDI_OWN_USER && usb_write(unused,bytes,length);
}

static void powerEvent(void *unused, io_service_t service, natural_t message, void *argument) {
    (void)unused; (void)service;
    if (message==kIOMessageSystemWillSleep) {
        sleeping=true;
        if (connected) detach(true);
        wanted=nil; pixels=nil; // Wait for a fresh host observation following wake.
        report(@"waiting", @"sleep");
    }
    if (message==kIOMessageSystemWillSleep || message==kIOMessageCanSystemSleep)
        IOAllowPowerChange(powerRoot,(long)argument);
    if (message==kIOMessageSystemHasPoweredOn) {
        sleeping=false; lastTry=0;
    }
}

static void updateDevice(void) {
    if (sleeping) return;
    if (!connected) {
        if (now()-lastTry>=1 && wanted) { lastTry=now(); attach(); }
        return;
    }
    if (!samePorts() || ownership()!=MIDI_OWN_USER) {
        yielded=samePorts(); // A user-initiated return to Live holds until unplug or restart.
        detach(false);
        report(yielded ? @"released" : @"waiting", yielded ? @"mode_changed" : @"midi_ports");
        fprintf(stderr,"Push 2 released.\n");
        return;
    }
    // Discover the current palette incrementally without changing colors shared with Live.
    for (unsigned n=0;n<4 && nextPaletteEntry<128;n++,nextPaletteEntry++) {
        uint8_t query[]={0xf0,0,0x21,0x1d,1,1,4,(uint8_t)nextPaletteEntry,0xf7};
        if (!userWrite(query,sizeof query)) {
            nextPaletteEntry=128; // Keep the best known red when palette queries fail.
            break;
        }
    }
    if (animationRunning && now()>=nextClock) {
        if (!userWrite((const uint8_t[]){0xf8},1)) {
            detach(true); report(@"error", @"midi_write"); return;
        }
        // 24 ticks per quarter note at 60 bpm on the owned User port.
        nextClock=MAX(nextClock+1.0/24,now());
    }
    if (!pixels || (!dirty && now()-lastWrite<.8)) return;
    if (dirty) { @synchronized(guard) { shown=nil; } }
    if (ownership()!=MIDI_OWN_USER || !transfer_frame(pixels.bytes,ownedWrite,NULL)) {
        detach(true); report(@"error", @"display_write"); return;
    }
    if (!updateLEDs(wanted,userWrite)) {
        detach(true); report(@"error", @"midi_write"); return;
    }
    @synchronized(guard) {
        if (mode==MIDI_OWN_USER) { if (dirty) shownAt=mach_absolute_time(); shown=wanted; shownMaximum=wantedMaximum; }
    }
    dirty=false; lastWrite=now();
    report(@"connected", nil);
}

static bool validFrame(id frame) {
    if (![frame isKindOfClass:NSDictionary.class] || !stringField(frame[@"frameKey"]).length
        || ![frame[@"items"] isKindOfClass:NSArray.class] || ![frame[@"cells"] isKindOfClass:NSArray.class]
        || [frame[@"cells"] count]>64) return false;
    for (NSString *key in @[@"bank",@"banks",@"page",@"pages",@"canNext",@"submitting",@"attentionOnly"])
        if (frame[key] && ![frame[key] isKindOfClass:NSNumber.class]) return false;
    for (NSString *key in @[@"optionPage",@"scroll"]) {
        if (![frame[key] isKindOfClass:NSNumber.class] || [frame[key] integerValue]<0
            || [frame[key] integerValue]>1000000) return false;
    }
    for (id item in frame[@"items"]) {
        if (![item isKindOfClass:NSDictionary.class] || !stringField(item[@"id"]).length
            || ![item[@"options"] isKindOfClass:NSArray.class]) return false;
        for (id flag in @[item[@"canFocus"] ?: @NO,item[@"canDocs"] ?: @NO])
            if (![flag isKindOfClass:NSNumber.class]) return false;
        for (id option in item[@"options"])
            if (![option isKindOfClass:NSDictionary.class] || !stringField(option[@"label"]).length) return false;
    }
    for (id cell in frame[@"cells"])
        if (![cell isKindOfClass:NSDictionary.class] || ![cell[@"row"] isKindOfClass:NSNumber.class]
            || (cell[@"unread"] && ![cell[@"unread"] isKindOfClass:NSNumber.class])
            || ![cell[@"column"] isKindOfClass:NSNumber.class] || ![cell[@"status"] isKindOfClass:NSString.class]) return false;
    return true;
}

static bool acceptFrame(NSData *line) {
    id frame=[NSJSONSerialization JSONObjectWithData:line options:0 error:NULL];
    if (!validFrame(frame)) return false;
    if (sleeping || [wanted isEqual:frame]) return true;
    wanted=frame;
    pixels=renderFrame(wanted,&wantedMaximum);
    dirty=true;
    return pixels!=nil;
}

#ifndef REVIEW_DEVICE_TEST
int main(void) {
    @autoreleasepool {
        guard=[NSObject new];
        mode=MIDI_LOST;
        signal(SIGINT,stop); signal(SIGTERM,stop); signal(SIGPIPE,SIG_IGN);
        if (MIDIClientCreate(CFSTR("Gridlith review"),NULL,NULL,&client)
            || MIDIInputPortCreate(client,CFSTR("Review input"),incoming,NULL,&inputPort)
            || MIDIOutputPortCreate(client,CFSTR("Review output"),&outputPort)) return 2;
        IONotificationPortRef powerNotifications=NULL;
        io_object_t powerObserver=IO_OBJECT_NULL;
        powerRoot=IORegisterForSystemPower(NULL,&powerNotifications,powerEvent,&powerObserver);
        if (powerRoot) CFRunLoopAddSource(CFRunLoopGetCurrent(),
            IONotificationPortGetRunLoopSource(powerNotifications),kCFRunLoopDefaultMode);
        int flags=fcntl(STDIN_FILENO,F_GETFL);
        if (flags<0 || fcntl(STDIN_FILENO,F_SETFL,flags|O_NONBLOCK)<0) return 2;
        NSMutableData *line=[NSMutableData data];
        int result=0;
        report(@"waiting", @"midi_ports");
        while (!stopping) @autoreleasepool {
            uint8_t bytes[16384];
            ssize_t count;
            while ((count=read(STDIN_FILENO,bytes,sizeof bytes))>0) {
                NSUInteger start=0;
                for (NSUInteger i=0;i<(NSUInteger)count;i++) if (bytes[i]=='\n') {
                    [line appendBytes:bytes+start length:i-start];
                    if (!acceptFrame(line)) { result=2; stopping=1; break; }
                    line.length=0; start=i+1;
                }
                if (stopping) break;
                [line appendBytes:bytes+start length:count-start];
                if (line.length>4*1024*1024) { result=2; stopping=1; break; }
            }
            if (count==0 || (count<0 && errno!=EAGAIN && errno!=EINTR)) stopping=1;
            if (!stopping) {
                updateDevice();
                CFRunLoopRunInMode(kCFRunLoopDefaultMode,0,false);
                struct pollfd fd = {STDIN_FILENO,POLLIN,0};
                poll(&fd,1,20);
            }
        }
        detach(true);
        if (powerRoot) {
            CFRunLoopRemoveSource(CFRunLoopGetCurrent(),
                IONotificationPortGetRunLoopSource(powerNotifications),kCFRunLoopDefaultMode);
            IODeregisterForSystemPower(&powerObserver);
            IOServiceClose(powerRoot);
            IONotificationPortDestroy(powerNotifications);
        }
        MIDIClientDispose(client);
        return result;
    }
}
#endif
