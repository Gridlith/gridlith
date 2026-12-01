// SPDX-License-Identifier: Apache-2.0
#import <Foundation/Foundation.h>
#import "usb.h"

NSData *renderFrame(NSDictionary *frame, NSInteger *maxScroll);
NSDictionary *actionFor(NSDictionary *frame, NSInteger maxScroll, uint8_t status, uint8_t key, uint8_t value);
// Outside the seven-bit device palette. The LED timer renders this marker with blue and black.
enum { RunningBlue = 129 };
enum { HighBlink = 0xE00, RegularBlink = 0xF00 };
uint8_t buttonColor(NSDictionary *frame, uint8_t cc);
uint16_t padLight(NSDictionary *frame, uint8_t note, uint8_t regularRed);
NSDictionary *selectedDraft(NSDictionary *frame);
NSDictionary *selectedItem(NSDictionary *frame);
NSString *stringField(id value);

enum { ChatViewCC = 104, ReviewScrollCC = 78, MasterScrollCC = 79, RecordCC = 86 };
