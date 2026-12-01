// SPDX-License-Identifier: Apache-2.0
#import <CoreMIDI/CoreMIDI.h>
#import <Foundation/Foundation.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <IOKit/IOMessage.h>
#include <fcntl.h>
#include <mach/mach_time.h>
#include <math.h>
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
static NSString *recordFrameKey;
static uint64_t recordAt;
static NSInteger shownMaximum, wantedMaximum;
static uint64_t shownAt;
static NSDictionary *deviceStatus;
static NSData *pixels;
static bool dirty, connected, yielded, sleeping;
static io_connect_t powerRoot;
static volatile sig_atomic_t stopping;
static double lastWrite, lastTry;
static uint16_t padLEDs[64];
static const uint8_t buttons[]={20,21,22,23,24,25,26,27,36,37,38,39,40,41,42,43,44,45,46,47,62,63,RecordCC,102,103,ChatViewCC,108,109};
static uint16_t buttonLEDs[sizeof buttons];
static bool animationRunning;
static double nextClock;
enum { RegularPad = 128 }; // Internal marker outside the 7-bit palette.
static uint64_t regularPads, unreadPads, runningPads, litPads, pulseEpoch;
static dispatch_source_t pulseTimer;
static bool pulseFailed;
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

// Called under guard. Match the release to the exact press even during a display refresh.
static void endRecord(bool cancelled) {
    if (!recordFrameKey) return;
    NSMutableDictionary *edge=[@{@"type":@"record",@"pressed":@NO,@"frameKey":recordFrameKey} mutableCopy];
    if (cancelled) edge[@"cancelled"]=@YES;
    recordFrameKey=nil;
    emit(edge);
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
                    MidiEvent event = midi_input_byte(&parser,byte,&code);
                    if (event == MIDI_MODE) {
                        mode = midi_observe_mode(mode,code);
                        if (mode != MIDI_OWN_USER) { endRecord(true); shown=nil; }
                    }
                    if (!complete || mode!=MIDI_OWN_USER) continue;
                    bool fresh=shown && (!packet->timeStamp || packet->timeStamp>=shownAt);
                    if (status==0xb0 && key==RecordCC) {
                        if (!byte) {
                            if (recordFrameKey && packet->timeStamp && packet->timeStamp<recordAt) continue;
                            heldCC[key]=false;
                            endRecord(false);
                        }
                        else if (byte==127 && !heldCC[key]) {
                            heldCC[key]=true;
                            NSDictionary *edge=fresh ? actionFor(shown,shownMaximum,status,key,byte) : nil;
                            if (edge) { recordFrameKey=edge[@"frameKey"]; recordAt=packet->timeStamp; emit(edge); }
                        }
                        continue;
                    }
                    if (status==0xb0 && key!=ReviewScrollCC && key!=MasterScrollCC) {
                        if (!byte) { heldCC[key]=false; continue; }
                        if (heldCC[key]) continue;
                        heldCC[key]=true;
                    }
                    if (fresh) emit(actionFor(shown,shownMaximum,status,key,byte));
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

// These operations run under guard. No MIDI event is timestamped into the future.
static void stopPulse(void) {
    pulseEpoch++;
    if (pulseTimer) dispatch_source_cancel(pulseTimer);
    pulseTimer=nil;
    regularPads=unreadPads=runningPads=litPads=0;
}

// Sample the breathing envelope once per PWM period so its off edge stays fixed.
static uint64_t blueOnTime(uint64_t t,uint64_t period) {
    const uint64_t cycle=3000000000;
    double angle=(2.0*M_PI)*(t%cycle)/(double)cycle;
    return llround(period*(0.675+0.325*cos(angle)));
}

static uint64_t pulseStep(uint64_t t,LEDWrite write) {
    const uint64_t period=7000000, onTime=6000000, halfBlink=1000000000;
    uint64_t phase=t%period;
    uint64_t visible=((t/halfBlink)%2) ? regularPads & ~unreadPads : regularPads;
    uint64_t on=phase<onTime ? visible : 0;
    uint64_t blueTime=runningPads ? blueOnTime(t-phase,period) : 0;
    if (phase<blueTime) on |= runningPads;
    uint64_t changed=(on ^ litPads) & (regularPads | runningPads);
    uint8_t bytes[64*3];
    unsigned length=0;
    while (changed) {
        unsigned i=__builtin_ctzll(changed);
        bytes[length++]=0x90;
        bytes[length++]=36+i;
        uint64_t bit=UINT64_C(1)<<i;
        bytes[length++]=(on & bit) ? ((runningPads & bit) ? 125 : 127) : 0;
        changed &= changed-1;
    }
    if (length && !write(bytes,length)) return 0;
    litPads=on;
    uint64_t untilBlink=halfBlink-(t%halfBlink);
    uint64_t next=unreadPads ? untilBlink : UINT64_MAX;
    if (visible) next=MIN(next,(phase<onTime ? onTime : period)-phase);
    if (runningPads) next=MIN(next,(phase<blueTime ? blueTime : period)-phase);
    return next;
}

static void armPulse(LEDWrite write) {
    uint64_t epoch=++pulseEpoch;
    pulseTimer=dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER,0,DISPATCH_TIMER_STRICT,
                                       dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE,0));
    dispatch_source_set_event_handler(pulseTimer,^{
        @synchronized(guard) {
            if (epoch!=pulseEpoch || mode!=MIDI_OWN_USER || stopping) return;
            uint64_t t=clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
            uint64_t delay=pulseStep(t,write);
            if (!delay) { stopPulse(); pulseFailed=true; return; }
            // Wake for the next absolute edge. Missed edges are skipped after stalls.
            uint64_t spent=clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)-t;
            int64_t remaining=delay>spent ? delay-spent : 1;
            dispatch_source_set_timer(pulseTimer,dispatch_time(DISPATCH_TIME_NOW,remaining),DISPATCH_TIME_FOREVER,0);
        }
    });
    dispatch_source_set_timer(pulseTimer,DISPATCH_TIME_NOW,DISPATCH_TIME_FOREVER,0);
    dispatch_resume(pulseTimer);
}

static void resetLEDs(void) {
    memset(padLEDs,0xff,sizeof padLEDs);
    memset(buttonLEDs,0xff,sizeof buttonLEDs);
    animationRunning=false;
    @synchronized(guard) { stopPulse(); pulseFailed=false; }
}

static bool updateLED(uint8_t status,uint8_t key,uint16_t state,uint16_t *old,LEDWrite write) {
    if (*old==state) return true;
    if ((state>>8) && !write((const uint8_t[]){status,key,0},3)) return false;
    if (!write((const uint8_t[]){status|(state>>8),key,state&127},3)) return false;
    *old=state;
    return true;
}

static bool updateLEDs(NSDictionary *frame,LEDWrite write) {
    @synchronized(guard) {
        bool blinking=false;
        uint64_t regular=0,unread=0,running=0;
        for (unsigned i=0;i<64;i++) {
            if (!frame && padLEDs[i]==UINT16_MAX) continue;
            uint16_t light=frame ? padLight(frame,36+i,RegularPad) : 0;
            uint64_t bit=UINT64_C(1)<<i;
            if ((light&255)==RegularPad || light==RunningBlue) {
                if (light==RunningBlue) running |= bit;
                else {
                    regular |= bit;
                    if (light>>8) unread |= bit;
                }
                if (padLEDs[i]!=light) {
                    if (!write((const uint8_t[]){0x90,36+i,light==RunningBlue ? 125 : 127},3)) return false;
                    litPads |= bit;
                    padLEDs[i]=light;
                }
            } else {
                blinking |= (light>>8)!=0;
                if (!updateLED(0x90,36+i,light,&padLEDs[i],write)) return false;
            }
        }
        bool changed=regularPads!=regular || unreadPads!=unread || runningPads!=running;
        regularPads=regular; unreadPads=unread; runningPads=running; litPads &= regular|running;
        if (!regular && !running && pulseTimer) stopPulse();
        if ((regular || running) && !pulseTimer) armPulse(write);
        else if ((regular || running) && changed)
            dispatch_source_set_timer(pulseTimer,DISPATCH_TIME_NOW,DISPATCH_TIME_FOREVER,0);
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
}

static void detach(bool returnLive) {
    @synchronized(guard) { endRecord(true); shown=nil; stopPulse(); }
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
    bool failed;
    @synchronized(guard) { failed=pulseFailed; }
    if (failed) { detach(true); report(@"error", @"midi_write"); return; }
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
    for (NSString *key in @[@"bank",@"banks",@"page",@"pages",@"canNext",@"submitting",@"attentionOnly",@"activeChatsOnly",@"chatgptActivityUnavailable"])
        if (frame[key] && ![frame[key] isKindOfClass:NSNumber.class]) return false;
    if (frame[@"activeChatsOnly"] && (![frame[@"activeChatCount"] isKindOfClass:NSNumber.class] ||
        [frame[@"activeChatCount"] integerValue]<0)) return false;
    for (NSString *key in @[@"optionPage",@"scroll"]) {
        if (![frame[key] isKindOfClass:NSNumber.class] || [frame[key] integerValue]<0
            || [frame[key] integerValue]>1000000) return false;
    }
    for (id item in frame[@"items"]) {
        if (![item isKindOfClass:NSDictionary.class] || !stringField(item[@"id"]).length
            || ![item[@"options"] isKindOfClass:NSArray.class]) return false;
        for (id flag in @[item[@"canFocus"] ?: @NO,item[@"canCloseTab"] ?: @NO,item[@"canDocs"] ?: @NO,item[@"canRecord"] ?: @NO])
            if (![flag isKindOfClass:NSNumber.class]) return false;
        for (id option in item[@"options"])
            if (![option isKindOfClass:NSDictionary.class] || !stringField(option[@"label"]).length) return false;
    }
    id draft=frame[@"draft"];
    if (draft && draft!=NSNull.null &&
        (![draft isKindOfClass:NSDictionary.class] || !stringField(draft[@"id"]).length ||
         !stringField(draft[@"url"]).length || ![draft[@"text"] isKindOfClass:NSString.class])) return false;
    id rows=frame[@"rows"];
    if (rows && (![rows isKindOfClass:NSArray.class] || [rows count]>8)) return false;
    for (id row in rows)
        if (![row isKindOfClass:NSDictionary.class] || !stringField(row[@"id"]).length ||
            ![row[@"row"] isKindOfClass:NSNumber.class] || [row[@"row"] integerValue]<0 ||
            [row[@"row"] integerValue]>7) return false;
    for (id cell in frame[@"cells"]) {
        if (![cell isKindOfClass:NSDictionary.class] || ![cell[@"row"] isKindOfClass:NSNumber.class]
            || (cell[@"unread"] && ![cell[@"unread"] isKindOfClass:NSNumber.class])
            || ![cell[@"column"] isKindOfClass:NSNumber.class] || ![cell[@"status"] isKindOfClass:NSString.class]) return false;
        if (cell[@"completing"] && ![cell[@"completing"] isKindOfClass:NSNumber.class]) return false;
        if ([cell[@"completing"] boolValue] && (!stringField(cell[@"completionId"]).length ||
            ![cell[@"completionPhase"] isKindOfClass:NSNumber.class] ||
            [cell[@"completionPhase"] integerValue]<0 || [cell[@"completionPhase"] integerValue]>5)) return false;
    }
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
