// SPDX-License-Identifier: Apache-2.0
#import <Foundation/Foundation.h>
#import "usb.h"

NSData *renderFrame(NSDictionary *frame, NSInteger *maxScroll);
NSDictionary *actionFor(NSDictionary *frame, NSInteger maxScroll, uint8_t status, uint8_t key, uint8_t value);
enum { BlinkRed = 0xF7F }; // Channel 15, half-note blink to red 127.
uint8_t buttonColor(NSDictionary *frame, uint8_t cc);
uint16_t padLight(NSDictionary *frame, uint8_t note);
NSDictionary *selectedItem(NSDictionary *frame);
NSString *stringField(id value);

enum { ReviewScrollCC = 78 };
