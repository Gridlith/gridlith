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

static const uint8_t paletteSlots[28] = {
    1,25,3,37,38,8,7,40,9,10,11,13,43,44,15,14,48,47,16,17,19,22,34,50,51,26,52,122
};

BOOL colorToken(id value) {
    return [value isKindOfClass:NSNumber.class] && CFGetTypeID((__bridge CFTypeRef)value)!=CFBooleanGetTypeID()
        && [value doubleValue]==[value integerValue] && [value integerValue]>=0 && [value integerValue]<28;
}

static NSInteger perimeter(uint8_t note) {
    NSInteger row=7-(note-36)/8, col=(note-36)%8;
    if (!row) return col;
    if (col==7) return 7+row;
    if (row==7) return 21-col;
    return col==0 ? 28-row : -1;
}

BOOL customControlsAvailable(NSDictionary *frame) {
    return [frame[@"dismissed"] isKindOfClass:NSArray.class] && ![frame[@"submitting"] boolValue]
        && ![frame[@"pending"] isKindOfClass:NSDictionary.class] && !selectedDraft(frame);
}

static NSDictionary *scene(NSDictionary *frame,uint8_t cc) {
    for (NSDictionary *row in frame[@"rows"])
        if ([row[@"row"] integerValue]==43-cc) return row;
    return nil;
}

uint16_t padLight(NSDictionary *frame, uint8_t note) {
    NSDictionary *overlay=frame[@"deviceOverlay"];
    if (overlay) {
        NSInteger index=perimeter(note);
        return [overlay[@"kind"] isEqual:@"palette"] && index>=0 ? paletteSlots[index] : 0;
    }
    NSDictionary *cell = cellForNote(frame,note);
    if (cell) {
        if ([cell[@"completing"] boolValue]) {
            // Host advances the confirmed receipt every 150 ms. Late frames keep their phase.
            NSInteger phase=[cell[@"completionPhase"] integerValue];
            return phase>=0 && phase<6 && phase%2==0 ? 23 : 0;
        }
        if ([cell[@"id"] isEqual:frame[@"selectedId"]]) return SelectedCyan;
        id attention = cell[@"attention"];
        if (attention && ![attention isEqual:@"none"] && ![attention isEqual:@NO]) {
            bool high = [cell[@"priority"] isEqual:@"high"];
            const uint16_t color = 127;
            return [cell[@"unread"] boolValue] ? (high ? HighBlink : RegularBlink) | color : color;
        }
        NSString *prState = stringField(cell[@"prState"]);
        if (prState.length) {
            NSDictionary *lights = @{@"action": @127, @"draft": @8, @"request": @8, @"merge": @126,
                                     @"waiting": @125, @"running": @(RunningBlue), @"stale": @124};
            NSNumber *light = lights[prState];
            if (light) return light.unsignedShortValue;
        }
        if ([cell[@"status"] isEqual:@"running"]) return RunningBlue;
        if (colorToken(cell[@"color"]) && ![@[@"blocked",@"failed",@"done"] containsObject:cell[@"status"] ?: @""])
            return paletteSlots[[cell[@"color"] integerValue]];
        if ([cell[@"status"] isEqual:@"idle"]) return 126;
        if ([cell[@"status"] isEqual:@"stale"]) return 124;
        NSDictionary *colors = @{@"blocked":@127, @"failed":@127, @"done":@126, @"review":@123};
        return (uint8_t)[(colors[cell[@"status"] ?: @""] ?: @124) intValue];
    }
    return 0;
}

uint8_t buttonColor(NSDictionary *frame, uint8_t cc) {
    if ([frame[@"submitting"] boolValue]) return 0;
    NSDictionary *overlay=frame[@"deviceOverlay"];
    if (overlay) {
        if (cc==DismissCC) return 122;
        if ([overlay[@"kind"] isEqual:@"palette"]) return cc==108 ? 122 : 0;
        NSUInteger page=[overlay[@"page"] unsignedIntegerValue], count=[frame[@"dismissed"] count];
        if (cc==62) return page>0 ? 122 : 0;
        if (cc==63) return (page+1)*RestorePageSize<count ? 122 : 0;
        return cc>=20 && cc<20+RestorePageSize && page*RestorePageSize+cc-20<count ? 122 : 0;
    }
    if (customControlsAvailable(frame)) {
        if (cc==DismissedCC) return [frame[@"dismissed"] count] ? 122 : 0;
        if (cc==UndoCC) return [frame[@"canUndo"] boolValue] ? 122 : 0;
        if (cc==DismissCC || cc==ShiftCC) return [frame[@"rows"] count] || selectedItem(frame) ? 122 : 0;
    }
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
                return colorToken(project[@"color"]) ? paletteSlots[[project[@"color"] integerValue]] :
                    ([project[@"id"] isEqual:frame[@"focusedProjectId"]] ? 126 : 123);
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

@implementation GridGestures {
    BOOL _shift, _dismissHeld;
    NSString *_dismissItem, *_dismissFrame;
}

- (void)reset {
    _shift=NO; _dismissHeld=NO; _dismissItem=nil; _dismissFrame=nil; self.overlay=nil;
}

- (NSDictionary *)presentation:(NSDictionary *)base {
    if (!base || !self.overlay) return base;
    NSDictionary *overlay=self.overlay;
    if (!customControlsAvailable(base)) { self.overlay=nil; return base; }
    if ([overlay[@"kind"] isEqual:@"palette"]) {
        NSArray *entries=[overlay[@"target"] isEqual:@"item"] ? base[@"cells"] : base[@"rows"];
        BOOL exists=NO;
        for (NSDictionary *entry in entries)
            if ([entry[@"id"] isEqual:overlay[@"id"]] && ![entry[@"completing"] boolValue]) { exists=YES; break; }
        if (!exists) { self.overlay=nil; return base; }
    } else {
        NSUInteger count=[base[@"dismissed"] count];
        if (!count) { self.overlay=nil; return base; }
        NSUInteger page=MIN([overlay[@"page"] unsignedIntegerValue],(count-1)/RestorePageSize);
        if (page!=[overlay[@"page"] unsignedIntegerValue]) self.overlay=@{@"kind":@"dismissed",@"page":@(page)};
    }
    NSMutableDictionary *result=[base mutableCopy];
    result[@"deviceOverlay"]=self.overlay;
    return result;
}

- (BOOL)consume:(NSDictionary *)frame status:(uint8_t)status key:(uint8_t)key value:(uint8_t)value
         action:(NSDictionary **)action {
    BOOL cc=status==0xb0, pad=status==0x90 && key>=36 && key<=99 && value;
    BOOL sceneKey=cc && key>=36 && key<=43 && value==127;
    if (cc && key==ShiftCC) { _shift=value==127 && (!frame || customControlsAvailable(frame)); return YES; }
    if (cc && key==DismissCC && !value && _dismissHeld) {
        // A repaint temporarily clears the displayed frame. The host validates the saved
        // press identity and frame key before changing any local preference.
        BOOL sameSelection=!frame || (customControlsAvailable(frame) &&
            [_dismissItem isEqual:frame[@"selectedId"]] && [_dismissFrame isEqual:frame[@"frameKey"]]);
        if (_dismissItem && sameSelection && !self.overlay)
            *action=@{@"type":@"dismiss",@"target":@"item",@"id":_dismissItem,@"frameKey":_dismissFrame};
        _dismissHeld=NO; _dismissItem=nil; _dismissFrame=nil;
        return YES;
    }
    if (_dismissHeld && sceneKey) {
        _dismissItem=nil; // The chord consumes its release even on a blank scene or during refresh.
        NSDictionary *row=scene(frame,key);
        if (row && customControlsAvailable(frame) && [_dismissFrame isEqual:frame[@"frameKey"]] && !self.overlay)
            *action=@{@"type":@"dismiss",@"target":@"project",@"id":row[@"id"],@"frameKey":_dismissFrame};
        _dismissFrame=nil;
        return YES;
    }
    NSDictionary *overlay=frame[@"deviceOverlay"];
    if (self.overlay || overlay) {
        if (!overlay || ![self.overlay isEqual:overlay]) return YES;
        if (cc && key==DismissCC && value==127) { self.overlay=nil; return YES; }
        if ([overlay[@"kind"] isEqual:@"palette"]) {
            NSInteger color=pad ? perimeter(key) : -1;
            if (color>=0 || (cc && key==108 && value==127)) {
                *action=@{@"type":@"setColor",@"target":overlay[@"target"],@"id":overlay[@"id"],
                          @"color":color>=0 ? @(color) : NSNull.null,@"frameKey":frame[@"frameKey"]};
                self.overlay=nil;
            }
        } else if (cc && value==127 && buttonColor(frame,key)) {
            NSInteger page=[overlay[@"page"] integerValue];
            if (key==62 || key==63) self.overlay=@{@"kind":@"dismissed",@"page":@(page+(key==62 ? -1 : 1))};
            if (key>=20 && key<20+RestorePageSize) {
                NSDictionary *entry=frame[@"dismissed"][page*RestorePageSize+key-20];
                *action=@{@"type":@"restore",@"target":entry[@"target"],@"id":entry[@"id"],@"frameKey":frame[@"frameKey"]};
                self.overlay=nil;
            }
        }
        return YES;
    }
    if (!customControlsAvailable(frame)) return NO;
    if (_shift && (pad || sceneKey)) {
        NSDictionary *entry=pad ? cellForNote(frame,key) : scene(frame,key);
        if (stringField(entry[@"id"]).length && ![entry[@"completing"] boolValue]) {
            NSString *label=stringField(entry[@"name"]);
            if (pad) for (NSDictionary *item in frame[@"items"])
                if ([entry[@"id"] isEqual:item[@"id"]]) { label=stringField(item[@"title"]); break; }
            self.overlay=@{@"kind":@"palette",@"target":pad ? @"item" : @"project",@"id":entry[@"id"],
                           @"label":label.length ? label : entry[@"id"]};
        }
        return YES;
    }
    if (cc && value==127 && buttonColor(frame,key)) {
        if (key==DismissCC) {
            _dismissHeld=YES; _dismissFrame=frame[@"frameKey"]; _dismissItem=selectedItem(frame)[@"id"];
            return YES;
        }
        if (key==DismissedCC) { self.overlay=@{@"kind":@"dismissed",@"page":@0}; return YES; }
        if (key==UndoCC) { *action=@{@"type":@"undo",@"frameKey":frame[@"frameKey"]}; return YES; }
    }
    return NO;
}
@end
