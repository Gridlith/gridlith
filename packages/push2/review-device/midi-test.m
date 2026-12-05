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
    NSMutableDictionary *cell=[@{@"id":@"unsel",@"column":@0,@"row":@0,@"attention":@"human",@"unread":@YES} mutableCopy];
    NSMutableDictionary *frame=[@{@"cells":@[cell],@"selectedId":@"1",@"canNext":@YES,
        @"items":@[@{@"id":@"1",@"options":@[@{@"id":@"x"}],@"canDocs":@YES,@"canFocus":@NO}],
        @"banks":@2,@"bank":@0,@"pages":@3,@"page":@2} mutableCopy];
    assert(updateLEDs(frame,captureLED));
    assert([messages containsObject:message(0x9f,92,127)] && animationRunning);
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
    assert(updateLEDs(frame,captureLED) && messages.count==4);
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
    NSMutableDictionary *frame=[@{@"items":@[],@"cells":@[active,attention]} mutableCopy];
    [messages removeAllObjects];
    NSDictionary *unread=@{@"id":@"c",@"row":@0,@"column":@2,@"attention":@"human",@"unread":@YES,@"priority":@"high"};
    frame[@"cells"]=@[active,attention,unread];
    assert(updateLEDs(frame,captureLED) && animationRunning);
    assert([messages containsObject:message(0x90,92,0)] && [messages containsObject:message(0x9a,92,125)]);
    assert([messages containsObject:message(0x90,93,127)] && [messages containsObject:message(0x9e,94,127)]);
    // Multiple animation cycles and repeated frames produce only realtime clock bytes.
    NSData *tick=[NSData dataWithBytes:(uint8_t[]){0xf8} length:1];
    for (unsigned i=0;i<120;i++) {
        [messages removeAllObjects];
        assert(updateLEDs(frame,captureLED) && advanceLEDClock(nextClock,captureLED));
        assert(([messages isEqual:@[tick]]));
    }
    [messages removeAllObjects];
    frame[@"cells"]=@[active];
    active[@"status"]=@"idle";
    assert(updateLEDs(frame,captureLED) && !animationRunning);
    assert([messages containsObject:message(0x90,92,126)]);
    [messages removeAllObjects];
    assert(advanceLEDClock(nextClock,captureLED) && !messages.count);
    active[@"status"]=@"stale";
    [messages removeAllObjects];
    assert(updateLEDs(frame,captureLED) && [messages.lastObject isEqual:message(0x90,92,124)]);
    frame[@"selectedId"]=@"a";
    for (NSString *status in @[@"running",@"blocked",@"idle",@"review",@"stale"]) {
        active[@"status"]=status;
        active[@"attention"]=@"none";
        assert(padLight(frame,92)==SelectedCyan);
        active[@"attention"]=@"human"; active[@"unread"]=@YES;
        assert(padLight(frame,92)==SelectedCyan);
    }
    assert(updateLEDs(frame,captureLED) && !animationRunning);
    assert([messages.lastObject isEqual:message(0x90,92,SelectedCyan)]);
    [frame removeObjectForKey:@"selectedId"];
    assert(updateLEDs(frame,captureLED) && animationRunning);
    assert([messages containsObject:message(0x9f,92,127)]);
    frame[@"selectedId"]=@"a";
    active[@"status"]=@"running"; active[@"completing"]=@YES; active[@"completionPhase"]=@0;
    [messages removeAllObjects];
    assert(updateLEDs(frame,captureLED) && [messages containsObject:message(0x90,92,23)] && !animationRunning);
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
    assert(lit==3 && !animationRunning);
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

// Drive press/release pairs against the same immutable frames used by the display.
static NSDictionary *gesture(GridGestures *input,NSDictionary *frame,uint8_t status,uint8_t key,uint8_t value) {
    NSDictionary *action=nil;
    assert([input consume:frame status:status key:key value:value action:&action]);
    return action;
}

static void checkCustomization(void) {
    GridGestures *input=[GridGestures new];
    NSMutableDictionary *cell=[@{@"row":@0,@"column":@0,@"id":@"task",@"color":@0,@"status":@"idle"} mutableCopy];
    NSDictionary *row=@{@"id":@"project",@"name":@"Project",@"row":@0,@"color":@1};
    NSMutableDictionary *frame=[@{@"frameKey":@"first",@"items":@[@{@"id":@"task",@"title":@"A task",@"options":@[]}],
        @"cells":@[cell],@"rows":@[row],@"dismissed":@[],@"canUndo":@YES,@"scroll":@0,@"optionPage":@0} mutableCopy];
    assert(validFrame(frame) && padLight(frame,92)==1 && buttonColor(frame,43)==25);
    // Authored PR states override an assigned color, including a steady blue distinct from firmware pulse.
    NSDictionary *prLights = @{@"action": @127, @"draft": @8, @"request": @8, @"merge": @126,
                                @"waiting": @125, @"running": @(RunningBlue), @"stale": @124};
    for (NSString *state in prLights) {
        cell[@"prState"]=state;
        assert(padLight(frame,92)==[prLights[state] unsignedShortValue]);
    }
    cell[@"prState"]=@"action"; cell[@"attention"]=@"human"; cell[@"unread"]=@YES;
    assert(padLight(frame,92)==(RegularBlink | 127));
    frame[@"selectedId"]=@"task"; assert(padLight(frame,92)==SelectedCyan);
    cell[@"completing"]=@YES; cell[@"completionPhase"]=@0; assert(padLight(frame,92)==23);
    [cell removeObjectsForKeys:@[@"prState",@"attention",@"unread",@"completing",@"completionPhase"]];
    [frame removeObjectForKey:@"selectedId"];
    cell[@"status"]=@"running"; assert(padLight(frame,92)==RunningBlue);
    cell[@"attention"]=@"human"; assert(padLight(frame,92)==127);
    frame[@"selectedId"]=@"task"; assert(padLight(frame,92)==SelectedCyan);
    NSInteger maxScroll=0;
    for (int project=0;project<2;project++) {
        // A physical Shift press can arrive while a repaint has temporarily blanked the frame.
        gesture(input,nil,0xb0,ShiftCC,127);
        gesture(input,frame,project ? 0xb0 : 0x90,project ? 43 : 92,127);
        gesture(input,frame,0xb0,ShiftCC,0);
        NSDictionary *picked=[input presentation:frame];
        assert(picked[@"deviceOverlay"] && renderFrame(picked,&maxScroll).length==FrameBytes && !maxScroll);
        NSMutableSet *slots=[NSMutableSet set];
        for (int n=36;n<=99;n++) if (padLight(picked,n)) [slots addObject:@(padLight(picked,n))];
        assert(slots.count==28 && ![slots containsObject:@(SelectedCyan)] && ![slots containsObject:@23]);
        assert(padLight(picked,92)==1 && padLight(picked,99)==40 && padLight(picked,43)==15 && padLight(picked,36)==22);
        assert(!gesture(input,picked,0x90,82,127) && input.overlay);
        NSDictionary *a=gesture(input,picked,0x90,99,40);
        assert([a[@"type"] isEqual:@"setColor"] && [a[@"color"] isEqual:@7] &&
               [a[@"target"] isEqual:project ? @"project" : @"item"] && [a[@"id"] isEqual:project ? @"project" : @"task"]);
        assert(!input.overlay && !gesture(input,picked,0x90,99,127));
    }
    gesture(input,frame,0xb0,ShiftCC,127);
    gesture(input,frame,0xb0,43,127);
    NSDictionary *picked=[input presentation:frame];
    assert([gesture(input,picked,0xb0,108,127)[@"color"] isEqual:NSNull.null]);
    gesture(input,frame,0xb0,ShiftCC,0);
    gesture(input,frame,0xb0,DismissCC,127);
    assert([gesture(input,frame,0xb0,DismissCC,0)[@"target"] isEqual:@"item"]);
    gesture(input,frame,0xb0,DismissCC,127);
    NSDictionary *release=gesture(input,nil,0xb0,DismissCC,0);
    assert([release[@"frameKey"] isEqual:frame[@"frameKey"]] && [release[@"id"] isEqual:@"task"]);
    NSDictionary *duplicate=nil;
    [input consume:frame status:0xb0 key:DismissCC value:0 action:&duplicate];
    assert(!duplicate);
    gesture(input,frame,0xb0,DismissCC,127);
    assert([gesture(input,frame,0xb0,43,127)[@"id"] isEqual:@"project"]);
    assert(!gesture(input,frame,0xb0,DismissCC,0));
    gesture(input,frame,0xb0,DismissCC,127);
    frame[@"frameKey"]=@"updated";
    assert(!gesture(input,frame,0xb0,DismissCC,0));
    gesture(input,frame,0xb0,DismissCC,127);
    assert(!gesture(input,nil,0xb0,43,127) && !gesture(input,frame,0xb0,DismissCC,0));
    assert([gesture(input,frame,0xb0,UndoCC,127)[@"type"] isEqual:@"undo"]);
    NSMutableArray *hidden=[NSMutableArray array];
    for (int n=0;n<5;n++)
        [hidden addObject:@{@"target":n==4 ? @"project" : @"item",@"id":@(n).stringValue,@"label":@"Hidden entry"}];
    frame[@"dismissed"]=hidden;
    gesture(input,frame,0xb0,DismissedCC,127);
    NSDictionary *list=[input presentation:frame];
    assert(!padLight(list,92) && buttonColor(list,63) && !buttonColor(list,62) && !buttonColor(list,24));
    gesture(input,list,0xb0,63,127);
    list=[input presentation:frame];
    assert(renderFrame(list,&maxScroll).length==FrameBytes && buttonColor(list,62) && !buttonColor(list,63));
    NSDictionary *restored=gesture(input,list,0xb0,20,127);
    assert([restored[@"type"] isEqual:@"restore"] && [restored[@"target"] isEqual:@"project"] && [restored[@"id"] isEqual:@"4"]);
    frame[@"pending"]=@{@"nonce":@"review"};
    NSDictionary *a=nil;
    assert(![input consume:frame status:0xb0 key:DismissCC value:127 action:&a]);
    assert([actionFor(frame,0,0xb0,DismissCC,127)[@"type"] isEqual:@"confirm"]);
    frame[@"pending"]=NSNull.null; cell[@"color"]=@28;
    assert(!validFrame(frame));
}

int main(void) {
    @autoreleasepool {
        guard=[NSObject new]; gestures=[GridGestures new];
        checkCustomization();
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
