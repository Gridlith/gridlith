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

static NSArray *wrappedLines(NSString *text, BOOL strong) {
    NSAttributedString *styled = textStyle(text,17,strong,.94);
    CTTypesetterRef setter = CTTypesetterCreateWithAttributedString((__bridge CFAttributedStringRef)styled);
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

NSData *renderFrame(NSDictionary *frame, NSInteger *maxScroll) {
    NSMutableData *rgba = [NSMutableData dataWithLength:Width*Height*4];
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef ctx = CGBitmapContextCreate(rgba.mutableBytes,Width,Height,8,Width*4,space,
                                             kCGBitmapByteOrder32Big | kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!ctx) return nil;
    bar(ctx,0,Height,0.025,0.04,0.06);
    NSDictionary *item = selectedItem(frame);
    NSDictionary *pending = [frame[@"pending"] isKindOfClass:NSDictionary.class] ? frame[@"pending"] : nil;
    NSArray *top = @[@"Attention", @"Next request", @"", @"", @"", @"", @"", pending ? @"Confirm" : @""];
    for (NSUInteger i=0;i<8;i++)
        lineAt(ctx,textStyle(top[i],13,YES,.85),i*120+5,14,112);
    NSString *position = [NSString stringWithFormat:@"%@  ·  Bank %ld/%ld  ·  Page %ld/%ld",
        stringField(item[@"project"]), (long)[frame[@"bank"] integerValue]+1,
        (long)MAX(1,[frame[@"banks"] integerValue]), (long)[frame[@"page"] integerValue]+1,
        (long)MAX(1,[frame[@"pages"] integerValue])];
    lineAt(ctx,textStyle(position,13,NO,.8),245,14,458);
    bar(ctx,19,1,.13,.29,.34);
    NSString *title = stringField(item[@"title"]);
    if (!title.length) title = @"Session matrix";
    lineAt(ctx,textStyle(title,21,YES,1),6,42,942);
    NSString *body = stringField(item[@"text"]);
    NSString *notice = stringField(frame[@"notice"]);
    if (title.length > 68) body = [NSString stringWithFormat:@"%@\n%@",title,body];
    NSDictionary *receipt = [frame[@"receipt"] isKindOfClass:NSDictionary.class] ? frame[@"receipt"] : nil;
    if (!pending && stringField(receipt[@"label"]).length)
        body = [NSString stringWithFormat:@"%@\nLast recorded: %@ — %@",body,
                stringField(receipt[@"title"]),stringField(receipt[@"label"])];
    if ([notice isEqualToString:@"Choose a pad to inspect its task."] && item) notice = @"";
    if (notice.length) body = body.length ? [NSString stringWithFormat:@"%@\n%@",notice,body] : notice;
    if (!body.length) body = @"Choose a lit pad to inspect its task.";
    NSArray *question = wrappedLines(body,NO);
    NSArray *answer = pending ? wrappedLines([@"Selected: " stringByAppendingString:stringField(pending[@"label"])],YES) : @[];
    NSInteger questionRows = pending ? 2 : 4;
    NSInteger questionOverflow = MAX(0,(NSInteger)question.count-questionRows);
    NSInteger answerOverflow = MAX(0,(NSInteger)answer.count-2);
    *maxScroll = questionOverflow + answerOverflow;
    NSInteger offset = MIN(MAX(0,[frame[@"scroll"] integerValue]),*maxScroll);
    drawLines(ctx,question,MIN(offset,questionOverflow),questionRows,62);
    drawLines(ctx,answer,MAX(0,offset-questionOverflow),2,100);
    if (*maxScroll) {
        CGContextSetRGBFillColor(ctx,.3,.8,.85,1);
        CGFloat h=MAX(5,76*4/(CGFloat)(4+*maxScroll));
        CGContextFillRect(ctx,CGRectMake(952,Height-48-h-(76-h)*offset / *maxScroll,3,h));
    }
    NSArray *options = item[@"options"];
    NSUInteger base = [frame[@"optionPage"] unsignedIntegerValue]*6;
    bar(ctx,134,26,.08,.18,.22);
    for (NSUInteger slot=0;slot<8;slot++) {
        NSString *label = @"";
        if (slot == 6) label = [item[@"canFocus"] boolValue] ? @"Focus" : @"";
        else if (slot == 7) label = [item[@"canDocs"] boolValue] ? @"Docs" : @"";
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
