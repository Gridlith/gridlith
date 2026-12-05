// SPDX-License-Identifier: Apache-2.0
#import <Foundation/Foundation.h>
#import "usb.h"

NSData *renderFrame(NSDictionary *frame, NSInteger *maxScroll);
NSDictionary *actionFor(NSDictionary *frame, NSInteger maxScroll, uint8_t status, uint8_t key, uint8_t value);
// High byte selects the zero-based firmware animation channel. Low byte selects the palette slot.
enum { SelectedCyan = 46, RunningBlue = 0xA00 | 125 };
enum { HighBlink = 0xE00, RegularBlink = 0xF00 };
uint8_t buttonColor(NSDictionary *frame, uint8_t cc);
uint16_t padLight(NSDictionary *frame, uint8_t note);
NSDictionary *selectedDraft(NSDictionary *frame);
NSDictionary *selectedItem(NSDictionary *frame);
NSString *stringField(id value);

enum { ChatViewCC = 104, ReviewScrollCC = 78, MasterScrollCC = 79, RecordCC = 86 };

enum { ShiftCC=49, DismissedCC=105, UndoCC=106, DismissCC=109, RestorePageSize=4 };
BOOL customControlsAvailable(NSDictionary *frame);
BOOL colorToken(id value);
@interface GridGestures : NSObject
@property (nonatomic,copy) NSDictionary *overlay;
- (void)reset;
- (NSDictionary *)presentation:(NSDictionary *)base;
- (BOOL)consume:(NSDictionary *)frame status:(uint8_t)status key:(uint8_t)key value:(uint8_t)value
         action:(NSDictionary **)action;
@end
