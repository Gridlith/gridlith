// SPDX-License-Identifier: Apache-2.0
// Exercise CoreMIDI callbacks without creating a client, opening USB or contacting a provider.
#define main unusedDeviceMain
#import "main.m"
#undef main
#include <assert.h>

static void feed(const uint8_t *bytes, size_t n, uint64_t timestamp, NSUInteger gen) {
    MIDIPacketList list;
    assert(MIDIPacketListAdd(&list,sizeof list,MIDIPacketListInit(&list),timestamp,n,bytes));
    incoming(&list,NULL,(void *)gen);
}

static NSMutableArray<NSData *> *messages;
static bool captureLED(const uint8_t *bytes,unsigned size) {
    [messages addObject:[NSData dataWithBytes:bytes length:size]];
    return true;
}
static NSData *message(uint8_t status,uint8_t key,uint8_t value) {
    return [NSData dataWithBytes:(uint8_t[]){status,key,value} length:3];
}

static void checkLEDs(void) {
    messages=[NSMutableArray array];
    resetLEDs();
    assert(updateLEDs(nil,captureLED) && messages.count==0);
    NSMutableDictionary *cell=[@{@"id":@"1",@"column":@0,@"row":@0,@"attention":@"human",@"unread":@YES} mutableCopy];
    NSMutableDictionary *frame=[@{@"cells":@[cell],@"selectedId":@"1",@"canNext":@YES,
        @"items":@[@{@"id":@"1",@"options":@[@{@"id":@"x"}],@"canDocs":@YES,@"canFocus":@NO}],
        @"banks":@2,@"bank":@0,@"pages":@3,@"page":@2} mutableCopy];
    assert(updateLEDs(frame,captureLED));
    assert([messages containsObject:message(0x90,92,127)] && pulseTimer);
    assert(!animationRunning);
    [messages removeAllObjects];
    assert(pulseStep(6000000,captureLED)==1000000 && [messages.lastObject isEqual:message(0x90,92,0)]);
    assert(pulseStep(7000000,captureLED)==6000000 && [messages.lastObject isEqual:message(0x90,92,127)]);
    assert(pulseStep(1000000000,captureLED)==1000000000 && [messages.lastObject isEqual:message(0x90,92,0)]);
    [messages removeAllObjects];
    assert(pulseStep(1100000000,captureLED)==900000000 && !messages.count);
    for (NSNumber *cc in @[@20,@27,@45,@46,@102,@103]) assert(buttonColor(frame,cc.intValue));
    for (NSNumber *cc in @[@21,@26,@44,@47,@62,@63,@109]) assert(!buttonColor(frame,cc.intValue));
    [messages removeAllObjects];
    assert(updateLEDs(frame,captureLED) && messages.count==0);
    cell[@"unread"]=@NO;
    cell[@"priority"]=@"high";
    cell[@"unread"]=@YES;
    assert(updateLEDs(frame,captureLED));
    assert([messages containsObject:message(0x9e,92,127)]);
    cell[@"unread"]=@NO;
    assert(updateLEDs(frame,captureLED));
    assert([messages containsObject:message(0x90,92,127)]);
    cell[@"priority"]=@"regular";
    cell[@"unread"]=@YES;
    assert(updateLEDs(frame,captureLED));
    [messages removeAllObjects];
    cell[@"unread"]=@NO;
    frame[@"pending"]=@{@"optionId":@"x",@"nonce":@"current"};
    assert(updateLEDs(frame,captureLED) && messages.count==3);
    assert([messages containsObject:message(0x90,92,127)] && [messages containsObject:message(0xb0,20,126)]);
    assert([messages containsObject:message(0xb0,109,126)]);
    assert(!animationRunning);
    [messages removeAllObjects];
    assert(updateLEDs(nil,captureLED));
    assert([messages containsObject:message(0x90,92,0)] && [messages containsObject:message(0xb0,109,0)]);
    [messages removeAllObjects];
    assert(updateLEDs(nil,captureLED) && !messages.count);
    frame[@"items"]=@[@{@"id":@"1",@"options":@[@{},@{},@{},@{},@{},@{},@{}]}];
    assert(buttonColor(frame,63) && !buttonColor(frame,62));
    frame[@"optionPage"]=@1;
    assert(buttonColor(frame,62) && !buttonColor(frame,63) && buttonColor(frame,20) && !buttonColor(frame,21));
}
static void checkRunningCell(void) {
    resetLEDs();
    NSMutableDictionary *active=[@{@"id":@"a",@"row":@0,@"column":@0,@"status":@"running"} mutableCopy];
    NSDictionary *attention=@{@"id":@"b",@"row":@0,@"column":@1,@"status":@"running",@"attention":@"human"};
    NSMutableDictionary *frame=[@{@"items":@[],@"selectedId":@"a",@"cells":@[active,attention]} mutableCopy];
    [messages removeAllObjects];
    assert(updateLEDs(frame,captureLED) && runningPads && regularPads && pulseTimer);
    assert([messages containsObject:message(0x90,92,125)] && [messages containsObject:message(0x90,93,127)]);
    const uint64_t period=7000000;
    assert(blueOnTime(0,period)==period && blueOnTime(3000000000,period)==period);
    assert(blueOnTime(750000000,period)==4725000 && blueOnTime(2250000000,period)==4725000);
    assert(blueOnTime(1500000000,period)==2450000);
    // At a PWM period near the trough, blue goes dark before the steady red pad.
    const uint64_t t=214*period;
    [messages removeAllObjects];
    assert(pulseStep(t+3000000,captureLED)==3000000 && [messages.lastObject isEqual:message(0x90,92,0)]);
    assert(pulseStep(t+6000000,captureLED)==1000000 && [messages.lastObject isEqual:message(0x90,93,0)]);
    [messages removeAllObjects];
    pulseStep(t+period,captureLED);
    const uint8_t next[]={0x90,92,125,0x90,93,127};
    assert([messages.lastObject isEqual:[NSData dataWithBytes:next length:sizeof next]]);
    frame[@"cells"]=@[active];
    active[@"status"]=@"idle";
    assert(updateLEDs(frame,captureLED) && !runningPads && !regularPads && !pulseTimer);
    assert([messages containsObject:message(0x90,92,126)]);
    active[@"status"]=@"stale";
    [messages removeAllObjects];
    assert(updateLEDs(frame,captureLED) && [messages.lastObject isEqual:message(0x90,92,124)]);
    active[@"status"]=@"running"; active[@"completing"]=@YES; active[@"completionPhase"]=@0;
    assert(updateLEDs(frame,captureLED) && !pulseTimer && [messages.lastObject isEqual:message(0x90,92,23)]);
}

static void checkCompletedCell(void) {
    resetLEDs();
    NSMutableDictionary *cell=[@{@"id":@"t4",@"row":@1,@"column":@3,@"completionId":@"receipt-1",
        @"completing":@YES,@"status":@"done",@"attention":@"none"} mutableCopy];
    NSMutableDictionary *frame=[@{@"frameKey":@"board",@"cells":@[cell],@"focusedProjectId":@"p2",
        @"items":@[],@"optionPage":@0,@"scroll":@0,
        @"rows":@[@{@"row":@1,@"id":@"p2"},@{@"row":@3,@"id":@"p4"}],
        @"bank":@1,@"banks":@2,@"page":@0,@"pages":@2} mutableCopy];
    const uint8_t note=87; // Row 1, task column 3 counted from the top left.
    unsigned lit=0;
    for (int phase=0;phase<6;phase++) {
        [messages removeAllObjects];
        cell[@"completionPhase"]=@(phase);
        assert(validFrame(frame) && updateLEDs(frame,captureLED));
        assert([messages containsObject:message(0x90,note,phase%2==0 ? 23 : 0)]);
        if ([messages containsObject:message(0x90,note,23)]) lit++;
        assert(!actionFor(frame,0,0x90,note,127));
        [messages removeAllObjects];
        assert(updateLEDs(frame,captureLED) && !messages.count);
    }
    assert(lit==3 && !animationRunning && !pulseTimer);
    frame[@"draft"]=@{@"id":@"task", @"url":@"https://github.com/example/project/pull/1", @"text":@""};
    assert(validFrame(frame));
    [frame removeObjectForKey:@"draft"];
    cell[@"completionPhase"]=@6; assert(!validFrame(frame));
    frame[@"cells"]=@[]; assert(updateLEDs(frame,captureLED) && !messages.count);
    assert(buttonColor(frame,42)==126 && buttonColor(frame,40)==123 && !buttonColor(frame,43));
    assert([actionFor(frame,0,0xb0,42,127)[@"row"] isEqual:@1]);
    assert([actionFor(frame,0,0xb0,40,127)[@"type"] isEqual:@"project"]);
    assert(!actionFor(frame,0,0xb0,43,127));
    assert([actionFor(frame,0,0xb0,44,127)[@"type"] isEqual:@"bank"] && !buttonColor(frame,45));
    assert([actionFor(frame,0,0xb0,47,127)[@"type"] isEqual:@"page"] && !buttonColor(frame,46));
    [cell removeObjectForKey:@"completing"];
    frame[@"cells"]=@[cell];
    NSDictionary *tap=actionFor(frame,0,0x90,note,127);
    assert([tap[@"row"] isEqual:@1] && [tap[@"column"] isEqual:@3]);
    frame[@"activeChatsOnly"]=@YES; frame[@"activeChatCount"]=@(-1);
    assert(!validFrame(frame));
    frame[@"activeChatCount"]=@0;
    assert(validFrame(frame) && updateLEDs(frame,captureLED));
    assert([messages containsObject:message(0xb0,ChatViewCC,126)]);
    frame[@"activeChatsOnly"]=@NO;
    assert(updateLEDs(frame,captureLED) && [messages containsObject:message(0xb0,ChatViewCC,123)]);
    [messages removeAllObjects];
    assert(updateLEDs(nil,captureLED));
    assert([messages containsObject:message(0xb0,42,0)] && [messages containsObject:message(0xb0,40,0)]);
}

// Optional local measurement of the actual dispatch timer with synthetic MIDI output.
static uint64_t timeStart,lastEdge,onNanos;
static bool timingOn;
static unsigned cycles;
static bool timeWrite(const uint8_t *bytes,unsigned length) {
    for (unsigned i=0;i+2<length;i+=3) if (bytes[i]==0x90 && bytes[i+1]==92) {
        uint64_t t=clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
        if (lastEdge && timingOn) onNanos+=t-lastEdge;
        if (!timeStart) timeStart=t;
        timingOn=bytes[i+2]!=0; lastEdge=t;
        if (timingOn) cycles++;
    }
    return true;
}

static void measurePulse(void) {
    mode=MIDI_OWN_USER;
    resetLEDs();
    NSDictionary *frame=@{@"items":@[],@"cells":@[@{@"id":@"1",@"row":@0,@"column":@0,@"attention":@"human"}]};
    assert(updateLEDs(frame,timeWrite));
    for (unsigned i=0;i<40;i++) {
        NSInteger max;
        assert(renderFrame(frame,&max) && updateLEDs(frame,timeWrite));
        usleep(100000);
    }
    assert(updateLEDs(nil,timeWrite));
    double elapsed=(lastEdge-timeStart)/1e9;
    printf("Synthetic MIDI timing: %.3f s, %.1f%% red, %.2f ms per cycle, %u cycles.\n",
           elapsed,onNanos/1e7/elapsed,elapsed*1000/cycles,cycles);
}
int main(void) {
    @autoreleasepool {
        guard=[NSObject new];
        if (getenv("GRIDLITH_MEASURE_PULSE")) { measurePulse(); return 0; }
        checkLEDs();
        checkRunningCell();
        checkCompletedCell();
        FILE *capture=tmpfile();
        int original=dup(STDOUT_FILENO);
        assert(capture && original>=0 && dup2(fileno(capture),STDOUT_FILENO)>=0);
        generation=5;
        mode=MIDI_AWAIT_USER;
        feed(user_mode_command,4,0,5);
        feed(user_mode_command+4,sizeof(user_mode_command)-4,0,5);
        assert(mode==MIDI_OWN_USER);
        shown=@{@"frameKey":@"first",@"pending":@{@"nonce":@"n1"}};
        shownAt=100;
        const uint8_t down[]={0xb0,109,127}, up[]={0xb0,109,0};
        feed(down,3,150,4); // detached input
        feed(down,3,99,5);  // buffered before frame appeared
        feed(up,3,151,5);
        feed(down,3,152,5);
        shown=@{@"frameKey":@"second",@"pending":@{@"nonce":@"n2"}};
        shownAt=153;
        feed(down,3,154,5); // still held across a frame change
        feed(up,3,155,5);
        feed(down,3,156,5);
        NSDictionary *gestureFrame=@{@"frameKey":@"gesture",@"selectedId":@"T1",
            @"items":@[@{@"id":@"T1",@"canFocus":@YES,@"canRecord":@YES}]};
        const uint8_t turn[]={0xb0,79,3}, left[]={0xb0,79,127};
        const uint8_t recordDown[]={0xb0,86,127}, recordUp[]={0xb0,86,0};
        shown=gestureFrame;
        feed(turn,3,157,5);feed(turn,3,158,5);feed(left,3,159,5);
        feed(recordDown,3,160,5);feed(recordDown,3,161,5);
        shown=nil; // The release must survive a display refresh and carry the original identity.
        feed(recordUp,3,159,5);feed(recordUp,3,162,5);feed(recordUp,3,163,5);
        shown=gestureFrame;feed(recordDown,3,165,5);
        uint8_t live[sizeof user_mode_command];
        memcpy(live,user_mode_command,sizeof live);
        live[sizeof live-2]=0;
        feed(live,sizeof live,157,5);
        assert(mode==MIDI_LOST && shown==nil);
        feed(up,3,158,5);
        feed(down,3,159,5);
        fflush(stdout);
        assert(dup2(original,STDOUT_FILENO)>=0);
        close(original);
        rewind(capture);
        char line[1024];
        for (NSString *nonce in @[@"n1",@"n2"]) {
            assert(fgets(line,sizeof line,capture));
            NSDictionary *action=[NSJSONSerialization JSONObjectWithData:
                [NSData dataWithBytes:line length:strlen(line)] options:0 error:NULL];
            assert([action[@"type"] isEqual:@"confirm"] && [action[@"nonce"] isEqual:nonce]);
        }
        for (NSNumber *delta in @[@3,@3,@(-1)]) {
            assert(fgets(line,sizeof line,capture));
            NSDictionary *action=[NSJSONSerialization JSONObjectWithData:
                [NSData dataWithBytes:line length:strlen(line)] options:0 error:NULL];
            assert([action[@"type"] isEqual:@"pageScroll"] && [action[@"delta"] isEqual:delta]);
        }
        for (unsigned edge=0;edge<4;edge++) {
            assert(fgets(line,sizeof line,capture));
            NSDictionary *action=[NSJSONSerialization JSONObjectWithData:
                [NSData dataWithBytes:line length:strlen(line)] options:0 error:NULL];
            assert([action[@"type"] isEqual:@"record"] && [action[@"frameKey"] isEqual:@"gesture"]);
            assert(CFGetTypeID((__bridge CFTypeRef)action[@"pressed"]) == CFBooleanGetTypeID());
            assert([action[@"pressed"] boolValue]==(edge%2==0));
            assert([action[@"cancelled"] boolValue]==(edge==3));
        }
        assert(!fgets(line,sizeof line,capture));
        fclose(capture);
        puts("MIDI ownership, displayed revision, held-button and confirmation tests passed.");
    }
}
