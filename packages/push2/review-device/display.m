// SPDX-License-Identifier: Apache-2.0
#import "frame.h"
#import <CoreText/CoreText.h>

static NSAttributedString *textStyle(NSString *text, CGFloat size, BOOL strong, CGFloat white) {
    CTFontRef font = CTFontCreateWithName(strong ? CFSTR("Helvetica-Bold") : CFSTR("Helvetica"), size, NULL);
    CGColorRef color = CGColorCreateGenericGray(white, 1);
    NSDictionary *attributes = @{(__bridge NSString *)kCTFontAttributeName:(__bridge id)font,
                                  (__bridge NSString *)kCTForegroundColorAttributeName:(__bridge id)color};
    NSAttributedString *result = [[NSAttributedString alloc] initWithString:text attributes:attributes];
    CGColorRelease(color);
    CFRelease(font);
    return result;
}

static void lineAt(CGContextRef ctx, NSAttributedString *text, CGFloat x, CGFloat baseline, CGFloat width) {
    CTLineRef line = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)text);
    CTLineRef ellipsis = CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)textStyle(@"…",15,NO,1));
    CTLineRef shortened = CTLineCreateTruncatedLine(line, width, kCTLineTruncationEnd, ellipsis);
    CGContextSaveGState(ctx);
    CGContextClipToRect(ctx, CGRectMake(x,0,width,Height));
    CGContextSetTextPosition(ctx, x, Height-baseline);
    CTLineDraw(shortened ?: line, ctx);
    CGContextRestoreGState(ctx);
    if (shortened) CFRelease(shortened);
    CFRelease(ellipsis); CFRelease(line);
}

static void bar(CGContextRef ctx, CGFloat top, CGFloat h, CGFloat r, CGFloat g, CGFloat b) {
    CGContextSetRGBFillColor(ctx,r,g,b,1);
    CGContextFillRect(ctx, CGRectMake(0,Height-top-h,Width,h));
}

static NSArray *wrappedLines(NSAttributedString *text) {
    CTTypesetterRef setter = CTTypesetterCreateWithAttributedString((__bridge CFAttributedStringRef)text);
    NSMutableArray *lines = [NSMutableArray array];
    for (CFIndex offset=0; offset<(CFIndex)text.length;) {
        CFIndex length = MAX(1,CTTypesetterSuggestLineBreak(setter,offset,938));
        CTLineRef line = CTTypesetterCreateLine(setter,CFRangeMake(offset,length));
        [lines addObject:CFBridgingRelease(line)];
        offset+=length;
    }
    CFRelease(setter);
    return lines;
}

static void drawLines(CGContextRef ctx, NSArray *lines, NSInteger start, NSInteger rows, NSInteger baseline) {
    for (NSInteger n=0;n<rows && start+n<(NSInteger)lines.count;n++) {
        CGContextSetTextPosition(ctx,6,Height-(baseline+n*19));
        CTLineDraw((__bridge CTLineRef)lines[start+n],ctx);
    }
}

static NSString *observationTime(id value, BOOL date) {
    NSString *stamp=stringField(value);
    if (!stamp.length) return @"";
    static NSISO8601DateFormatter *full,*whole;
    static NSDateFormatter *timeOnly,*withDate;
    static dispatch_once_t once;
    dispatch_once(&once,^{
        whole=[NSISO8601DateFormatter new];
        full=[NSISO8601DateFormatter new];
        full.formatOptions=whole.formatOptions|NSISO8601DateFormatWithFractionalSeconds;
        timeOnly=[NSDateFormatter new];
        timeOnly.timeStyle=NSDateFormatterMediumStyle;
        withDate=[NSDateFormatter new];
        withDate.dateStyle=NSDateFormatterShortStyle;
        withDate.timeStyle=NSDateFormatterShortStyle;
    });
    NSDate *instant=[full dateFromString:stamp] ?: [whole dateFromString:stamp];
    return instant ? [(date ? withDate : timeOnly) stringFromDate:instant] : @"";
}

static void drawOverlay(CGContextRef ctx, NSDictionary *frame) {
    NSDictionary *overlay=frame[@"deviceOverlay"];
    BOOL palette=[overlay[@"kind"] isEqual:@"palette"];
    lineAt(ctx,textStyle(@"Back",13,YES,.85),845,14,110);
    if (palette) {
        lineAt(ctx,textStyle(@"Reset color",13,YES,.85),725,14,110);
        NSString *target=[overlay[@"target"] isEqual:@"project"] ? @"Project" : @"Task";
        lineAt(ctx,textStyle([NSString stringWithFormat:@"%@ color · %@",target,overlay[@"label"]],19,YES,1),8,54,942);
        lineAt(ctx,textStyle(@"Tap a lit pad on the outside edge to apply its color.",17,NO,1),8,83,942);
        return;
    }
    NSUInteger page=[overlay[@"page"] unsignedIntegerValue], count=[frame[@"dismissed"] count];
    NSString *title=[NSString stringWithFormat:@"Dismissed · %lu/%lu",(unsigned long)page+1,
                     (unsigned long)((count+RestorePageSize-1)/RestorePageSize)];
    lineAt(ctx,textStyle(title,15,YES,1),8,15,810);
    for (NSUInteger slot=0;slot<RestorePageSize && page*RestorePageSize+slot<count;slot++) {
        NSDictionary *entry=frame[@"dismissed"][page*RestorePageSize+slot];
        NSString *kind=[entry[@"target"] isEqual:@"project"] ? @"Project" : @"Task";
        lineAt(ctx,textStyle([NSString stringWithFormat:@"%lu. %@ · %@",(unsigned long)slot+1,kind,entry[@"label"]],17,NO,1),
               8,42+slot*22,944);
        lineAt(ctx,textStyle([NSString stringWithFormat:@"Restore %lu",(unsigned long)slot+1],15,YES,1),5+120*slot,153,112);
    }
}

static void drawBoard(CGContextRef ctx, NSDictionary *frame, NSInteger *maxScroll) {
    NSDictionary *item = selectedItem(frame);
    NSDictionary *draft=selectedDraft(frame);
    NSDictionary *pending = !draft && [frame[@"pending"] isKindOfClass:NSDictionary.class] ? frame[@"pending"] : nil;
    BOOL desktopChat = [item[@"sourceKind"] isEqual:@"codex-thread"] || [item[@"inventorySource"] isEqual:@"codex"];
    NSString *viewLabel = frame[@"activeChatsOnly"] ? ([frame[@"activeChatsOnly"] boolValue] ? @"Active chats" : @"All chats") : @"";
    NSArray *top = @[@"Attention", [item[@"canDocs"] boolValue] ? @"Docs" : @"", viewLabel, buttonColor(frame,DismissedCC) ? @"Dismissed" : @"", buttonColor(frame,UndoCC) ? @"Undo" : @"", @"", buttonColor(frame,108) ? (desktopChat ? @"Close window" : @"Close tab") : @"", buttonColor(frame,109) ? (customControlsAvailable(frame) ? @"Dismiss" : @"Confirm") : @""];
    for (NSUInteger i=0;i<8;i++)
        lineAt(ctx,textStyle(top[i],13,YES,.85),i*120+5,14,112);
    NSString *pages = [NSString stringWithFormat:@"Tasks %ld/%ld · Projects %ld/%ld",
        (long)[frame[@"bank"] integerValue]+1, (long)MAX(1,[frame[@"banks"] integerValue]),
        (long)[frame[@"page"] integerValue]+1, (long)MAX(1,[frame[@"pages"] integerValue])];
    NSMutableArray *position = [NSMutableArray array];
    BOOL unavailable = [frame[@"chatgptActivityUnavailable"] boolValue];
    NSString *refresh=observationTime(frame[@"lastRefreshAt"],NO);
    if (frame[@"lastRefreshAt"])
        [position addObject:refresh.length ? [@"Refresh " stringByAppendingString:refresh] : @"Awaiting refresh"];
    NSString *status=stringField(item[@"status"]);
    NSDictionary *prLabels = @{@"action": @"My queue · Needs attention", @"draft": @"My queue · Draft",
        @"request": @"My queue · Request review", @"merge": @"My queue · Ready to merge",
        @"waiting": @"Other’s queue · Awaiting review", @"running": @"Checks running", @"stale": @"PR status unavailable"};
    NSString *prLabel = prLabels[stringField(item[@"prState"])];
    if (prLabel) [position addObject:prLabel];
    else if (status.length) {
        [position addObject:[status isEqual:@"running"] ? @"Working" : status.capitalizedString];
        if ([item[@"attention"] isEqual:@"human"])
            [position addObject:[item[@"priority"] isEqual:@"high"] ? @"High priority request" : @"Regular request"];
    }
    if (viewLabel.length) {
        [position addObject:[NSString stringWithFormat:@"%ld active",(long)[frame[@"activeChatCount"] integerValue]]];
        if (unavailable) [position addObject:@"ChatGPT activity unavailable"];
    }
    [position addObject:pages];
    if (stringField(item[@"project"]).length) [position addObject:item[@"project"]];
    CGFloat x = viewLabel.length ? 365 : 245;
    if (!customControlsAvailable(frame)) lineAt(ctx,textStyle([position componentsJoinedByString:@" · "],unavailable ? 11 : 13,NO,.85),x,14,715-x);
    bar(ctx,19,1,.13,.29,.34);
    NSString *title = draft ? (@{@"comment":@"Post comment", @"thread":@"Reply to thread"}[stringField(draft[@"mode"])] ?: @"Ask agent") : stringField(item[@"title"]);
    if (!title.length) title = @"Session matrix";
    if (![title hasSuffix:@":"]) title = [title stringByAppendingString:@":"];
    NSMutableAttributedString *text = [textStyle(title,17,YES,1) mutableCopy];
    if (customControlsAvailable(frame))
        [text insertAttributedString:textStyle([[position componentsJoinedByString:@" · "] stringByAppendingString:@"\n"],14,NO,.85) atIndex:0];
    NSString *body = stringField(item[@"text"]);
    if (draft) {
        NSString *destination = stringField(draft[@"destination"]);
        NSString *url = stringField(draft[@"url"]);
        NSString *target = destination.length ? destination : ([draft[@"mode"] isEqual:@"agent"] ? @"An assigned Paperclip agent is required." : @"Destination unavailable");
        if (![target isEqual:url]) target = [NSString stringWithFormat:@"%@\n%@",target,url];
        body = [NSString stringWithFormat:@"%@\n%@",target,stringField(draft[@"text"])];
    }
    NSString *notice = stringField(frame[@"notice"]);
    if ([notice isEqualToString:@"Choose a pad to inspect its task."] && item) notice = @"";
    if (!body.length && !item && !notice.length) body = @"Choose a lit pad to inspect its task.";
    if (body.length) [text appendAttributedString:textStyle([@" " stringByAppendingString:body],17,NO,.94)];
    if (pending) {
        NSString *answer = [@"\nSelected: " stringByAppendingString:stringField(pending[@"label"])];
        [text appendAttributedString:textStyle(answer,17,NO,.94)];
    }
    NSDictionary *receipt = [frame[@"receipt"] isKindOfClass:NSDictionary.class] ? frame[@"receipt"] : nil;
    if (!pending && stringField(receipt[@"label"]).length) {
        NSString *recorded = [NSString stringWithFormat:@"\nLast recorded: %@ — %@",
                              stringField(receipt[@"title"]),stringField(receipt[@"label"])];
        [text appendAttributedString:textStyle(recorded,17,NO,.94)];
    }
    NSString *delivery = stringField(item[@"deliveryStatus"]);
    if (delivery.length && ![notice isEqual:delivery])
        [text insertAttributedString:textStyle([delivery stringByAppendingString:@"\n"],17,YES,1) atIndex:0];
    if (notice.length) [text appendAttributedString:textStyle([@"\n" stringByAppendingString:notice],17,NO,.94)];
    NSString *feedback = stringField(frame[@"handsfreeStatus"]);
    if (feedback.length)
        [text insertAttributedString:textStyle([feedback stringByAppendingString:@"\n"],17,YES,1) atIndex:0];
    NSString *provider=[item[@"sourceKind"] isEqual:@"codex-thread"] ? @"codex" : stringField(item[@"inventorySource"]);
    NSDictionary *names=@{@"codex":@"Codex",@"chatgpt":@"ChatGPT",@"grok-bot":@"Grok Bot",
                          @"claude-code":@"Claude Code",@"claude-desktop":@"Claude Desktop"};
    if (names[provider]) {
        NSDictionary *sources=[frame[@"sourceObservations"] isKindOfClass:NSDictionary.class] ? frame[@"sourceObservations"] : nil;
        NSDictionary *obs=[sources[provider] isKindOfClass:NSDictionary.class] ? sources[provider] : nil;
        NSString *state=stringField(obs[@"status"]);
        if (![@[@"available",@"stale"] containsObject:state]) state=@"unavailable";
        NSString *when=observationTime(obs[@"observedAt"],YES);
        NSString *evidence=[NSString stringWithFormat:@"%@ activity %@%@%@\n",names[provider],state,
                            when.length ? @" · Observed " : @"",when];
        [text insertAttributedString:textStyle(evidence,15,NO,.9) atIndex:0];
    }
    NSArray *lines = wrappedLines(text);
    const NSInteger visibleRows = 6;
    *maxScroll = MAX(0,(NSInteger)lines.count-visibleRows);
    NSInteger offset = MIN(MAX(0,[frame[@"scroll"] integerValue]),*maxScroll);
    drawLines(ctx,lines,offset,visibleRows,34);
    if (*maxScroll) {
        CGContextSetRGBFillColor(ctx,.3,.8,.85,1);
        CGFloat track = 111;
        CGFloat h = MAX(5,track*visibleRows/(CGFloat)lines.count);
        CGContextFillRect(ctx,CGRectMake(952,Height-21-h-(track-h)*offset / *maxScroll,3,h));
    }
    NSArray *options = item[@"options"];
    NSUInteger base = [frame[@"optionPage"] unsignedIntegerValue]*6;
    bar(ctx,134,26,.08,.18,.22);
    for (NSUInteger slot=0;slot<8;slot++) {
        NSString *label = @"";
        if (slot == 6) label = [item[@"canFocus"] boolValue] ? @"Focus" : @"";
        else if (slot == 7) label = [frame[@"canNext"] boolValue] ? @"Next request" : @"";
        else if (draft) {
            if (slot < 2 && ![draft[@"mode"] isEqual:@"thread"]) {
                label = slot == 0 ? @"Ask agent" : @"Post comment";
                if ([draft[@"mode"] isEqual:(slot == 0 ? @"agent" : @"comment")]) {
                    CGContextSetRGBFillColor(ctx,.12,.43,.48,1);
                    CGContextFillRect(ctx,CGRectMake(slot*120,0,119,26));
                }
            }
        }
        else if (base+slot < options.count) {
            NSDictionary *option = options[base+slot];
            label = stringField(option[@"label"]);
            if ([option[@"id"] isEqual:pending[@"optionId"]]) {
                CGContextSetRGBFillColor(ctx,.12,.43,.48,1);
                CGContextFillRect(ctx,CGRectMake(slot*120,0,119,26));
            }
        }
        lineAt(ctx,textStyle(label,15,YES,1),slot*120+5,153,111);
    }
}

NSData *renderFrame(NSDictionary *frame, NSInteger *maxScroll) {
    NSMutableData *rgba = [NSMutableData dataWithLength:Width*Height*4];
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(rgba.mutableBytes,Width,Height,8,Width*4,space,
                                             kCGBitmapByteOrder32Big | kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!ctx) return nil;
    bar(ctx,0,Height,0.025,0.04,0.06);
    *maxScroll=0;
    if (frame[@"deviceOverlay"]) drawOverlay(ctx,frame);
    else drawBoard(ctx,frame,maxScroll);
    CGContextRelease(ctx);
    NSMutableData *wire = [NSMutableData dataWithLength:FrameBytes];
    const uint8_t *rgb = rgba.bytes;
    uint8_t *out = wire.mutableBytes;
    const uint8_t pattern[] = {0xe7,0xf3,0xe7,0xff};
    for (unsigned y=0; y<Height; y++) {
        uint8_t *row = out+y*Stride;
        for (unsigned x=0;x<Width;x++) {
            const uint8_t *pixel = rgb+(y*Width+x)*4;
            uint16_t bgr = ((pixel[2]>>3)<<11) | ((pixel[1]>>2)<<5) | (pixel[0]>>3);
            row[2*x] = bgr & 0xff; row[2*x+1] = bgr >> 8;
        }
        for (unsigned b=0;b<Stride;b++) row[b] ^= pattern[b%4];
    }
    return wire;
}
