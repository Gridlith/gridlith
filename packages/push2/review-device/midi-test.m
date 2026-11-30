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

int main(void) {
    @autoreleasepool {
        guard=[NSObject new];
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
