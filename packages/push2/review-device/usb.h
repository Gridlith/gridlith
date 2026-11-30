// SPDX-License-Identifier: Apache-2.0
#pragma once
#include <stdbool.h>
#include <stdint.h>

enum { Width = 960, Height = 160, Stride = 2048, FrameBytes = Height * Stride };
typedef bool (*BulkWrite)(void *context, const uint8_t *bytes, uint32_t length);
bool transfer_frame(const uint8_t *pixels, BulkWrite write, void *context);
bool usb_open(void);
void usb_close(void);
bool usb_write(void *unused, const uint8_t *bytes, uint32_t length);
