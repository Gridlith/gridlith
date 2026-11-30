// SPDX-License-Identifier: Apache-2.0
#import "frame.h"
#include <assert.h>

typedef struct {
    const uint8_t *pixels;
    size_t writes, abortAt;
} Sink;

static bool checkWrite(void *context, const uint8_t *bytes, uint32_t length) {
    Sink *sink=context;
    static const uint8_t header[16]={255,204,170,136};
    if (!sink->writes) assert(length==16 && !memcmp(bytes,header,length));
    else {
        assert(length==16384);
        assert(bytes==sink->pixels+(sink->writes-1)*16384);
    }
    return ++sink->writes != sink->abortAt;
}

int main(void) {
    @autoreleasepool {
        NSDictionary *item=@{@"id":@"T1",@"title":@"Check the new draft",
            @"text":@"Question\nFirst\nSecond\nThird\nFourth\nFifth\nSixth",
            @"options":@[@{@"id":@"yes",@"label":@"Use the revised brief"}],
            @"canDocs":@YES,@"canFocus":@YES};
        NSMutableDictionary *frame=[@{@"frameKey":@"v1",@"selectedId":@"T1",@"items":@[item],
            @"cells":@[@{@"row":@0,@"column":@0,@"id":@"T1",@"status":@"review",@"attention":@"human"}],
            @"pending":NSNull.null,@"optionPage":@0,@"scroll":@0} mutableCopy];
        NSDictionary *match = CFBridgingRelease(display_matching());
        NSDictionary *properties = match[@"IOPropertyMatch"];
        assert([properties[@"idVendor"] isEqual:@0x2982] && [properties[@"idProduct"] isEqual:@0x1967]);
        assert([properties[@"bInterfaceNumber"] isEqual:@0] && match[@"bInterfaceNumber"] == nil);
        NSInteger maximum=0;
        NSData *pixels=renderFrame(frame,&maximum);
        assert(maximum>=3 && pixels.length==FrameBytes);
        const uint8_t *wire=pixels.bytes;
        const uint8_t pattern[]={231,243,231,255};
        for (unsigned y=0;y<Height;y++)
            for (unsigned x=1920;x<Stride;x++) assert(wire[y*Stride+x]==pattern[x%4]);
        // Top labels, body, and option row each contain light text, in physical display order.
        for (int region=0; region<3; region++) {
            int low=(int[]){0,44,134}[region], high=(int[]){19,125,160}[region], lit=0;
            for (int y=low;y<high;y++) for (int x=0;x<110;x++) {
                uint16_t value=(wire[y*Stride+x*2]^pattern[x*2%4]) |
                    ((uint16_t)(wire[y*Stride+x*2+1]^pattern[(x*2+1)%4])<<8);
                if ((value&31)>19 && ((value>>11)&31)>19) lit++;
            }
            assert(lit>10);
        }
        Sink sink={.pixels=wire};
        assert(transfer_frame(wire,checkWrite,&sink) && sink.writes==21);
        sink.writes=0; sink.abortAt=3;
        assert(!transfer_frame(wire,checkWrite,&sink) && sink.writes==3);
        assert(padColor(frame,92)>0 && padColor(frame,36)==0);
        NSDictionary *pad=actionFor(frame,maximum,0x90,92,37);
        assert([pad[@"type"] isEqual:@"pad"] && [pad[@"row"] isEqual:@0] && [pad[@"column"] isEqual:@0]);
        assert(actionFor(frame,maximum,0x90,92,0)==nil && actionFor(frame,maximum,0x90,36,120)==nil);
        assert([actionFor(frame,maximum,0xb0,20,127)[@"index"] isEqual:@0]);
        assert(!actionFor(frame,maximum,0xb0,21,127) && !actionFor(frame,maximum,0xb0,20,0));
        assert([actionFor(frame,maximum,0xb0,71,1)[@"delta"] isEqual:@1]);
        frame[@"scroll"]=@(maximum);
        assert(!actionFor(frame,maximum,0xb0,71,1));
        assert([actionFor(frame,maximum,0xb0,71,127)[@"delta"] isEqual:@(-1)]);
        NSInteger maxAgain;
        assert(![renderFrame(frame,&maxAgain) isEqual:pixels]);
        assert(!actionFor(frame,maximum,0xb0,109,127));
        frame[@"pending"]=@{@"nonce":@"one-use",@"label":@"Use the revised brief"};
        NSDictionary *confirm=actionFor(frame,maximum,0xb0,109,127);
        assert([confirm[@"nonce"] isEqual:@"one-use"] && [confirm[@"frameKey"] isEqual:@"v1"]);
        assert(!actionFor(frame,maximum,0xb0,109,0));
        assert([actionFor(frame,maximum,0xb0,27,127)[@"type"] isEqual:@"docs"]);
        assert([actionFor(frame,maximum,0xb0,26,127)[@"type"] isEqual:@"focus"]);
        puts("Push 2 frame, bulk transfer and action mapping passed.");
    }
}
