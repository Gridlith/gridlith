// SPDX-License-Identifier: Apache-2.0
#import "frame.h"

NSString *stringField(id value) { return [value isKindOfClass:NSString.class] ? value : @""; }

NSDictionary *selectedItem(NSDictionary *frame) {
    for (NSDictionary *item in frame[@"items"])
        if ([item[@"id"] isEqual:frame[@"selectedId"]]) return item;
    return nil;
}

uint8_t padColor(NSDictionary *frame, uint8_t note) {
    for (NSDictionary *cell in frame[@"cells"]) {
        if ([cell[@"row"] integerValue] != 7 - (note - 36) / 8 || [cell[@"column"] integerValue] != (note - 36) % 8) continue;
        if ([cell[@"id"] isEqual:frame[@"selectedId"]]) return 122;
        id attention = cell[@"attention"];
        if (attention && ![attention isEqual:@"none"] && ![attention isEqual:@NO]) return 127;
        NSDictionary *colors = @{@"blocked":@127, @"failed":@127, @"running":@125, @"done":@126, @"review":@123};
        return (uint8_t)[(colors[cell[@"status"] ?: @""] ?: @124) intValue];
    }
    return 0;
}

NSDictionary *actionFor(NSDictionary *frame, NSInteger maximum, uint8_t status, uint8_t key, uint8_t value) {
    NSString *frameKey = stringField(frame[@"frameKey"]);
    if (!frameKey.length || !value) return nil;
    NSMutableDictionary *out = [@{@"frameKey":frameKey} mutableCopy];
    if (status == 0x90 && key >= 36 && key <= 99) {
        if (!padColor(frame,key)) return nil;
        out[@"type"] = @"pad";
        out[@"row"] = @(7 - (key - 36) / 8);
        out[@"column"] = @((key - 36) % 8);
    } else if (status != 0xb0) return nil;
    else if (key == 71) {
        NSInteger before = [frame[@"scroll"] integerValue], delta = value <= 63 ? value : value - 128;
        NSInteger offset = MAX(0, MIN(before,maximum));
        NSInteger after = MAX(0, MIN(offset + delta,maximum));
        if (after == before) return nil;
        out[@"type"] = @"scroll"; out[@"delta"] = @(after-before);
    } else if (value != 127) return nil;
    else if (key >= 20 && key <= 25) {
        NSUInteger index = key-20, page = [frame[@"optionPage"] unsignedIntegerValue];
        if (page * 6 + index >= [selectedItem(frame)[@"options"] count]) return nil;
        out[@"type"] = @"option"; out[@"index"] = @(index);
    } else if (key == 109) {
        id pending = frame[@"pending"];
        if (![pending isKindOfClass:NSDictionary.class] || !stringField(pending[@"nonce"]).length) return nil;
        out[@"type"] = @"confirm"; out[@"nonce"] = pending[@"nonce"];
    } else {
        switch (key) {
            case 26: out[@"type"] = @"focus"; break;
            case 27: out[@"type"] = @"docs"; break;
            case 102: out[@"type"] = @"attention"; break;
            case 103: out[@"type"] = @"next"; break;
            case 108: out[@"type"] = @"cancel"; break;
            case 44: case 45: out[@"type"] = @"bank"; out[@"delta"] = @(key==44 ? -1 : 1); break;
            case 46: case 47: out[@"type"] = @"page"; out[@"delta"] = @(key==46 ? -1 : 1); break;
            case 62: case 63: out[@"type"] = @"options"; out[@"delta"] = @(key==62 ? -1 : 1); break;
            default: return nil;
        }
    }
    return out;
}
