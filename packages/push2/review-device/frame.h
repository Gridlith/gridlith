// SPDX-License-Identifier: Apache-2.0
#import <Foundation/Foundation.h>
#import "usb.h"

NSData *renderFrame(NSDictionary *frame, NSInteger *maxScroll);
NSDictionary *actionFor(NSDictionary *frame, NSInteger maxScroll, uint8_t status, uint8_t key, uint8_t value);
uint8_t padColor(NSDictionary *frame, uint8_t note);
NSDictionary *selectedItem(NSDictionary *frame);
NSString *stringField(id value);

enum { ReviewScrollCC = 78 };
