// SPDX-License-Identifier: Apache-2.0
#import "frame.h"

NSString *stringField(id value) { return [value isKindOfClass:NSString.class] ? value : @""; }

NSDictionary *selectedItem(NSDictionary *frame) {
    for (NSDictionary *item in frame[@"items"])
        if ([item[@"id"] isEqual:frame[@"selectedId"]]) return item;
    return nil;
}

NSDictionary *selectedDraft(NSDictionary *frame) {
    NSDictionary *draft = [frame[@"draft"] isKindOfClass:NSDictionary.class] ? frame[@"draft"] : nil;
    return [draft[@"id"] isEqual:frame[@"selectedId"]] ? draft : nil;
}

static NSDictionary *cellForNote(NSDictionary *frame, uint8_t note) {
    NSInteger row = 7-(note-36)/8, column = (note-36)%8;
    for (NSDictionary *cell in frame[@"cells"])
        if ([cell[@"row"] integerValue]==row && [cell[@"column"] integerValue]==column) return cell;
    return nil;
}

uint16_t padLight(NSDictionary *frame, uint8_t note, uint8_t regularRed) {
    NSDictionary *cell = cellForNote(frame,note);
    if (cell) {
        if ([cell[@"completing"] boolValue]) {
            // Host advances the confirmed receipt every 150 ms. Late frames keep their phase.
            NSInteger phase=[cell[@"completionPhase"] integerValue];
            return phase>=0 && phase<6 && phase%2==0 ? 23 : 0;
        }
        id attention = cell[@"attention"];
        if (attention && ![attention isEqual:@"none"] && ![attention isEqual:@NO]) {
            bool high = [cell[@"priority"] isEqual:@"high"];
            uint16_t color = high ? 127 : regularRed;
            return [cell[@"unread"] boolValue] ? (high ? HighBlink : RegularBlink) | color : color;
        }
        if ([cell[@"status"] isEqual:@"running"]) return RunningBlue;
        if ([cell[@"status"] isEqual:@"idle"]) return 126;
        if ([cell[@"status"] isEqual:@"stale"]) return 124;
        if ([cell[@"id"] isEqual:frame[@"selectedId"]]) return 122;
        NSDictionary *colors = @{@"blocked":@127, @"failed":@127, @"done":@126, @"review":@123};
        return (uint8_t)[(colors[cell[@"status"] ?: @""] ?: @124) intValue];
    }
    return 0;
}

uint8_t buttonColor(NSDictionary *frame, uint8_t cc) {
    if ([frame[@"submitting"] boolValue]) return 0;
    NSDictionary *item = selectedItem(frame);
    NSArray *options = item[@"options"];
    NSUInteger page = [frame[@"optionPage"] unsignedIntegerValue];
    NSDictionary *pending = [frame[@"pending"] isKindOfClass:NSDictionary.class] ? frame[@"pending"] : nil;
    NSDictionary *draft = selectedDraft(frame);
    if (draft && cc >= 20 && cc <= 25) {
        if (cc > 21 || [draft[@"mode"] isEqual:@"thread"] || ![draft[@"canChangeMode"] isEqual:@YES]) return 0;
        return [draft[@"mode"] isEqual:(cc == 20 ? @"agent" : @"comment")] ? 126 : 123;
    }
    if (cc >= 20 && cc <= 25) {
        NSUInteger index = page*6 + cc-20;
        if (index >= options.count) return 0;
        return [options[index][@"id"] isEqual:pending[@"optionId"]] ? 126 : 123;
    }
    if (cc>=36 && cc<=43) {
        for (NSDictionary *project in frame[@"rows"])
            if ([project[@"row"] integerValue]==43-cc)
                return [project[@"id"] isEqual:frame[@"focusedProjectId"]] ? 126 : 123;
        return 0;
    }
    switch (cc) {
        case RecordCC: return [item[@"canRecord"] boolValue] ? 127 : 0;
        case 26: return [item[@"canFocus"] boolValue] ? 122 : 0;
        case 108: return [item[@"canCloseTab"] boolValue] ? 122 : 0;
        case 103: return [item[@"canDocs"] boolValue] ? 122 : 0;
        case 44: return [frame[@"bank"] integerValue] > 0 ? 127 : 0;
        case 45: return [frame[@"bank"] integerValue]+1 < [frame[@"banks"] integerValue] ? 127 : 0;
        case 46: return [frame[@"page"] integerValue] > 0 ? 127 : 0;
        case 47: return [frame[@"page"] integerValue]+1 < [frame[@"pages"] integerValue] ? 127 : 0;
        case 62: return !draft && page > 0 ? 127 : 0;
        case 63: return !draft && (page+1)*6 < options.count ? 127 : 0;
        case ChatViewCC:
            if (!frame[@"activeChatsOnly"]) return 0;
            return [frame[@"activeChatsOnly"] boolValue] ? 126 : 123;
        case 102: return [frame[@"attentionOnly"] boolValue] ? 126 : 123;
        case 27: return [frame[@"canNext"] boolValue] ? 122 : 0;
        case 109:
            if (draft) return [draft[@"canConfirm"] isEqual:@YES] && stringField(draft[@"destination"]).length && stringField(draft[@"nonce"]).length ? 126 : 0;
            return stringField(pending[@"nonce"]).length ? 126 : 0;
        default: return 0;
    }
}

NSDictionary *actionFor(NSDictionary *frame, NSInteger maximum, uint8_t status, uint8_t key, uint8_t value) {
    NSString *frameKey = stringField(frame[@"frameKey"]);
    if (!frameKey.length) return nil;
    if (status==0xb0 && key==RecordCC && (value==0 || value==127) && buttonColor(frame,key))
        return @{@"type":@"record", @"pressed":value ? @YES : @NO, @"frameKey":frameKey};
    if (!value) return nil;
    NSMutableDictionary *out = [@{@"frameKey":frameKey} mutableCopy];
    if (status == 0x90 && key >= 36 && key <= 99) {
        NSDictionary *cell=cellForNote(frame,key);
        if (!cell || [cell[@"completing"] boolValue]) return nil;
        out[@"type"] = @"pad";
        out[@"row"] = @(7 - (key - 36) / 8);
        out[@"column"] = @((key - 36) % 8);
    } else if (status != 0xb0) return nil;
    else if (key == MasterScrollCC) {
        if ([selectedItem(frame)[@"sourceKind"] isEqual:@"codex-thread"] || ![selectedItem(frame)[@"canRecord"] boolValue] || [frame[@"submitting"] boolValue]) return nil;
        out[@"type"] = @"pageScroll"; out[@"delta"] = @(value <= 63 ? value : value-128);
    } else if (key == ReviewScrollCC) {
        NSInteger before = [frame[@"scroll"] integerValue], delta = value <= 63 ? value : value - 128;
        NSInteger offset = MAX(0, MIN(before,maximum));
        NSInteger after = MAX(0, MIN(offset + delta,maximum));
        if (after == before) return nil;
        out[@"type"] = @"scroll"; out[@"delta"] = @(after-before);
    } else if (value != 127 || !buttonColor(frame,key)) return nil;
    else if (selectedDraft(frame) && (key == 20 || key == 21)) {
        out[@"type"] = @"draftMode"; out[@"mode"] = key == 20 ? @"agent" : @"comment";
    } else if (key >= 20 && key <= 25) {
        NSUInteger index = key-20, page = [frame[@"optionPage"] unsignedIntegerValue];
        if (page * 6 + index >= [selectedItem(frame)[@"options"] count]) return nil;
        out[@"type"] = @"option"; out[@"index"] = @(index);
    } else if (key>=36 && key<=43) {
        out[@"type"]=@"project"; out[@"row"]=@(43-key);
    } else if (key == 109) {
        NSDictionary *draft = selectedDraft(frame);
        if (draft) return @{@"type":@"draftConfirm", @"nonce":draft[@"nonce"], @"frameKey":frameKey};
        id pending = frame[@"pending"];
        if (![pending isKindOfClass:NSDictionary.class] || !stringField(pending[@"nonce"]).length) return nil;
        out[@"type"] = @"confirm"; out[@"nonce"] = pending[@"nonce"];
    } else {
        switch (key) {
            case 26: out[@"type"] = @"focus"; break;
            case 108: out[@"type"] = @"closeTab"; break;
            case 103: out[@"type"] = @"docs"; break;
            case ChatViewCC: out[@"type"] = @"toggleChatView"; break;
            case 102: out[@"type"] = @"attention"; break;
            case 27: out[@"type"] = @"next"; break;
            case 44: case 45: out[@"type"] = @"bank"; out[@"delta"] = @(key==44 ? -1 : 1); break;
            case 46: case 47: out[@"type"] = @"page"; out[@"delta"] = @(key==46 ? -1 : 1); break;
            case 62: case 63: out[@"type"] = @"options"; out[@"delta"] = @(key==62 ? -1 : 1); break;
            default: return nil;
        }
    }
    return out;
}
