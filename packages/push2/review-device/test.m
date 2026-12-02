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
        assert(maximum==1 && pixels.length==FrameBytes);
        NSMutableDictionary *observed=[frame mutableCopy];
        NSMutableDictionary *chat=[item mutableCopy];
        chat[@"sourceKind"]=@"chat-inventory"; chat[@"inventorySource"]=@"claude-code";
        observed[@"items"]=@[chat];
        observed[@"lastRefreshAt"]=@"2026-02-12T18:43:25.000Z";
        observed[@"sourceObservations"]=@{@"claude-code":@{@"status":@"stale",@"observedAt":@"2026-02-10T13:12:04Z"}};
        NSInteger observedScroll;
        NSData *old=renderFrame(observed,&observedScroll);
        observed[@"lastRefreshAt"]=@"2026-02-12T18:44:25.000Z";
        NSData *recent=renderFrame(observed,&observedScroll);
        assert(memcmp(old.bytes,recent.bytes,19*Stride)); // Board time is visible in the header.
        observed[@"sourceObservations"]=@{};
        NSData *missing=renderFrame(observed,&observedScroll);
        assert(!memcmp(recent.bytes,missing.bytes,19*Stride));
        assert(memcmp((const uint8_t *)recent.bytes+20*Stride,(const uint8_t *)missing.bytes+20*Stride,110*Stride));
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
        assert(padLight(frame,92)>0 && padLight(frame,36)==0);
        NSDictionary *pad=actionFor(frame,maximum,0x90,92,37);
        assert([pad[@"type"] isEqual:@"pad"] && [pad[@"row"] isEqual:@0] && [pad[@"column"] isEqual:@0]);
        assert(actionFor(frame,maximum,0x90,92,0)==nil && actionFor(frame,maximum,0x90,36,120)==nil);
        assert([actionFor(frame,maximum,0xb0,20,127)[@"index"] isEqual:@0]);
        assert(!actionFor(frame,maximum,0xb0,21,127) && !actionFor(frame,maximum,0xb0,20,0));
        assert([actionFor(frame,maximum,0xb0,78,1)[@"delta"] isEqual:@1]);
        assert(!actionFor(frame,maximum,0xb0,71,1));
        frame[@"scroll"]=@(maximum);
        assert(!actionFor(frame,maximum,0xb0,78,1));
        assert([actionFor(frame,maximum,0xb0,78,127)[@"delta"] isEqual:@(-1)]);
        NSInteger maxAgain;
        assert(![renderFrame(frame,&maxAgain) isEqual:pixels]);
        assert(!actionFor(frame,maximum,0xb0,109,127));
        frame[@"scroll"]=@0;
        frame[@"pending"]=@{@"optionId":@"yes",@"nonce":@"one-use",
            @"label":@"First answer line\nSecond answer line\nThird answer line\nFinal answer line"};
        NSData *selected=renderFrame(frame,&maximum);
        // Appending an answer preserves all visible question lines and highlights the choice.
        const uint8_t *selectedBytes=selected.bytes;
        assert(maximum==5);
        for (int y=20; y<134; y++) assert(!memcmp(wire+y*Stride,selectedBytes+y*Stride,940*2));
        assert(memcmp(wire+134*Stride,selectedBytes+134*Stride,120*2));
        assert([actionFor(frame,maximum,0xb0,20,127)[@"type"] isEqual:@"option"]);
        assert(!actionFor(frame,maximum,0xb0,108,127));
        frame[@"scroll"]=@(maximum-1);
        NSData *beforeEnd=renderFrame(frame,&maxAgain);
        frame[@"scroll"]=@(maximum);
        NSData *atEnd=renderFrame(frame,&maxAgain);
        const uint8_t *earlier=beforeEnd.bytes,*later=atEnd.bytes;
        assert(!memcmp(earlier,later,20*Stride));
        assert(memcmp(earlier+20*Stride,later+20*Stride,19*Stride));
        assert(memcmp(earlier+86*Stride,later+86*Stride,38*Stride));
        assert(!memcmp(earlier+134*Stride,later+134*Stride,26*Stride));
        NSMutableDictionary *shortFrame=[frame mutableCopy];
        NSMutableDictionary *shortItem=[item mutableCopy];
        shortItem[@"text"]=@"Which walkthrough?";
        shortFrame[@"items"]=@[shortItem]; shortFrame[@"scroll"]=@0;
        NSData *withAnswer=renderFrame(shortFrame,&maxAgain);
        assert(maxAgain==0);
        shortFrame[@"pending"]=NSNull.null;
        NSData *withoutAnswer=renderFrame(shortFrame,&maxAgain);
        const uint8_t *with=withAnswer.bytes,*without=withoutAnswer.bytes;
        // One line for title + question. The answer begins on the very next line.
        for (int y=20;y<39;y++) assert(!memcmp(with+y*Stride,without+y*Stride,940*2));
        for (int row=1;row<=4;row++)
            assert(memcmp(with+(20+row*19)*Stride,without+(20+row*19)*Stride,19*Stride));
        NSString *longDraft=@"First line\n2\n3\n4\n5\n6\nFinal wording";
        NSDictionary *draft=@{@"id":item[@"id"],@"url":@"https://example.test/review/1",@"text":longDraft};
        shortFrame[@"draft"]=draft;
        assert(!actionFor(shortFrame,0,0xb0,79,1) && !buttonColor(shortFrame,86));
        assert(!actionFor(shortFrame,0,0xb0,86,127)); // Focus alone cannot record or scroll a PR.
        shortFrame[@"pending"]=@{@"nonce":@"stale",@"label":@"Other action"};
        assert(!buttonColor(shortFrame,109) && !actionFor(shortFrame,0,0xb0,109,127));
        NSData *withStaleAnswer=renderFrame(shortFrame,&maxAgain);
        shortFrame[@"pending"]=NSNull.null;
        assert([withStaleAnswer isEqual:renderFrame(shortFrame,&maxAgain)]);

        NSMutableDictionary *message=[draft mutableCopy];
        message[@"mode"]=@"agent"; message[@"status"]=@"editing"; message[@"canChangeMode"]=@YES; message[@"destination"]=@"Operator in example";
        message[@"canConfirm"]=@YES; message[@"nonce"]=@"agent-wording";
        shortFrame[@"draft"]=message;
        assert(buttonColor(shortFrame,20)==126 && buttonColor(shortFrame,21)==123);
        assert([actionFor(shortFrame,0,0xb0,21,127)[@"mode"] isEqual:@"comment"]);
        assert(!actionFor(shortFrame,0,0xb0,22,127));
        NSDictionary *send=actionFor(shortFrame,0,0xb0,109,127);
        assert([send[@"type"] isEqual:@"draftConfirm"] && [send[@"nonce"] isEqual:@"agent-wording"] &&
               [send[@"frameKey"] isEqual:@"v1"]);
        message[@"status"]=@"failed";
        assert(buttonColor(shortFrame,21) && [actionFor(shortFrame,0,0xb0,21,127)[@"type"] isEqual:@"draftMode"]);
        message[@"canChangeMode"]=@NO;
        assert(!buttonColor(shortFrame,21) && !actionFor(shortFrame,0,0xb0,21,127));
        message[@"canChangeMode"]=@YES;
        message[@"mode"]=@"comment"; message[@"canConfirm"]=@NO;
        assert(buttonColor(shortFrame,21)==126 && !actionFor(shortFrame,0,0xb0,109,127));
        NSDictionary *publicDraft=[message copy];
        message[@"mode"]=@"thread"; message[@"canChangeMode"]=@NO; message[@"canConfirm"]=@YES;
        shortItem[@"sourceKind"]=@"codex-thread"; shortItem[@"canRecord"]=@YES;
        assert(buttonColor(shortFrame,86) && !buttonColor(shortFrame,20) && !buttonColor(shortFrame,21));
        assert(!actionFor(shortFrame,0,0xb0,79,1) && !actionFor(shortFrame,0,0xb0,108,127));
        assert([actionFor(shortFrame,0,0xb0,109,127)[@"type"] isEqual:@"draftConfirm"]);
        shortFrame[@"draft"]=publicDraft;
        [shortItem removeObjectForKey:@"sourceKind"]; [shortItem removeObjectForKey:@"canRecord"];
        NSData *preview=renderFrame(shortFrame,&maxAgain);
        assert(maxAgain>=2 && ![preview isEqual:withoutAnswer]);
        shortFrame[@"scroll"]=@(maxAgain);
        assert(![preview isEqual:renderFrame(shortFrame,&maxAgain)]);
        shortFrame[@"scroll"]=@0;
        shortFrame[@"draft"]=@{@"id":@"another-item",@"url":draft[@"url"],@"text":longDraft};
        assert([renderFrame(shortFrame,&maxAgain) isEqual:withoutAnswer]);
        NSDictionary *confirm=actionFor(frame,maximum,0xb0,109,127);
        assert([confirm[@"nonce"] isEqual:@"one-use"] && [confirm[@"frameKey"] isEqual:@"v1"]);
        assert(!actionFor(frame,maximum,0xb0,109,0));
        assert([actionFor(frame,maximum,0xb0,103,127)[@"type"] isEqual:@"docs"]);
        frame[@"canNext"]=@YES;
        assert([actionFor(frame,maximum,0xb0,27,127)[@"type"] isEqual:@"next"]);
        frame[@"canNext"]=@NO;
        assert(!buttonColor(frame,27) && !actionFor(frame,maximum,0xb0,27,127));
        assert(buttonColor(frame,103));
        assert([actionFor(frame,maximum,0xb0,26,127)[@"type"] isEqual:@"focus"]);
        NSMutableDictionary *closable=[item mutableCopy];
        closable[@"canCloseTab"]=@YES;
        frame[@"items"]=@[closable];
        assert(buttonColor(frame,108)==122);
        assert(([actionFor(frame,maximum,0xb0,108,127) isEqual:@{@"type":@"closeTab",@"frameKey":@"v1"}]));
        assert(!actionFor(frame,maximum,0xb0,108,0));
        assert(!buttonColor(frame,ChatViewCC));
        frame[@"activeChatsOnly"]=@YES; frame[@"activeChatCount"]=@4;
        NSData *activeView=renderFrame(frame,&maxAgain);
        assert(buttonColor(frame,ChatViewCC)==126);
        NSDictionary *toggle=actionFor(frame,maximum,0xb0,ChatViewCC,127);
        assert(([toggle isEqual:@{@"type":@"toggleChatView",@"frameKey":@"v1"}]));
        assert(!actionFor(frame,maximum,0xb0,ChatViewCC,0));
        frame[@"activeChatsOnly"]=@NO;
        assert(buttonColor(frame,ChatViewCC)==123 && ![activeView isEqual:renderFrame(frame,&maxAgain)]);
        frame[@"chatgptActivityUnavailable"]=@YES;
        NSData *unavailableView=renderFrame(frame,&maxAgain);
        frame[@"activeChatCount"]=@0;
        assert(![unavailableView isEqual:renderFrame(frame,&maxAgain)]);
        frame[@"submitting"]=@YES;
        assert(!buttonColor(frame,ChatViewCC) && !actionFor(frame,maximum,0xb0,ChatViewCC,127));
        assert(!buttonColor(frame,108) && !actionFor(frame,maximum,0xb0,108,127));
        puts("Push 2 frame, bulk transfer and action mapping passed.");
    }
}
