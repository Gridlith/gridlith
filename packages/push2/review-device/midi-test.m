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
    NSUInteger base=[messages indexOfObject:message(0x90,92,0)];
    assert(base!=NSNotFound && [messages[base+1] isEqual:message(0x9f,92,4)]);
    assert([messages.lastObject isEqual:[NSData dataWithBytes:(uint8_t[]){0xfa} length:1]]);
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
    assert([messages containsObject:message(0x90,92,4)] && [messages containsObject:message(0xb0,20,126)]);
    assert([messages containsObject:message(0xb0,109,126)]);
    assert([messages.lastObject isEqual:[NSData dataWithBytes:(uint8_t[]){0xfc} length:1]]);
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
int main(void) {
    @autoreleasepool {
        guard=[NSObject new];
        checkLEDs();
        FILE *capture=tmpfile();
        int original=dup(STDOUT_FILENO);
        assert(capture && original>=0 && dup2(fileno(capture),STDOUT_FILENO)>=0);
        generation=5;
        mode=MIDI_AWAIT_USER;
        feed(user_mode_command,4,0,5);
        feed(user_mode_command+4,sizeof(user_mode_command)-4,0,5);
        assert(mode==MIDI_OWN_USER);
        // Fragmented palette reads use typed SysEx replies and active ownership only.
        uint8_t reply[]={0xf0,0,0x21,0x1d,1,1,4,11,51,1,0,0,0,0,0,0,0xf7};
        feed(reply,6,0,5);
        const uint8_t clock=0xf8;
        feed(&clock,1,0,5);
        feed(reply+6,sizeof reply-6,0,5);
        assert(regularRed==11 && redDistance==0); // exact same-hue 179/255 wins.
        reply[7]=15; reply[8]=44; reply[10]=31;
        feed(reply,sizeof reply,0,5);
        assert(regularRed==11);
        resetLEDs();
        reply[10]=100; // Reject a bright orange with too much green.
        feed(reply,sizeof reply,0,5);
        assert(regularRed==measuredRegularRed && redDistance==INT_MAX);
        reply[10]=31; feed(reply,sizeof reply,0,4);
        assert(redDistance==INT_MAX);
        feed(reply,sizeof reply,0,5);
        assert(regularRed==15 && redDistance==1010);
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
        assert(!fgets(line,sizeof line,capture));
        fclose(capture);
        puts("MIDI ownership, displayed revision, held-button and confirmation tests passed.");
    }
}
