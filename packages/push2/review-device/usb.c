// SPDX-License-Identifier: Apache-2.0
#include "usb.h"
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/IOCFPlugIn.h>
#include <IOKit/usb/IOUSBLib.h>

static IOUSBInterfaceInterface300 **display;
static UInt8 pipeRef;

bool transfer_frame(const uint8_t *pixels, BulkWrite write, void *context) {
    const uint8_t header[16] = {0xff, 0xcc, 0xaa, 0x88};
    if (!write(context, header, sizeof header)) return false;
    for (unsigned offset = 0; offset < FrameBytes; offset += 16384) {
        if (!write(context, pixels + offset, 16384)) return false;
    }
    return true;
}

static IOUSBInterfaceInterface300 **candidate(io_service_t service) {
    IOCFPlugInInterface **plugin = NULL;
    SInt32 score = 0;
    if (IOCreatePlugInInterfaceForService(service, kIOUSBInterfaceUserClientTypeID,
        kIOCFPlugInInterfaceID, &plugin, &score) != kIOReturnSuccess || !plugin) return NULL;
    IOUSBInterfaceInterface300 **iface = NULL;
    (*plugin)->QueryInterface(plugin, CFUUIDGetUUIDBytes(kIOUSBInterfaceInterfaceID300), (void **)&iface);
    (*plugin)->Release(plugin);
    if (!iface) return NULL;
    UInt16 vendor = 0, product = 0;
    UInt8 number = 0xff;
    if (!(*iface)->GetDeviceVendor(iface, &vendor) && !(*iface)->GetDeviceProduct(iface, &product)
        && !(*iface)->GetInterfaceNumber(iface, &number) && vendor == 0x2982 && product == 0x1967 && number == 0)
        return iface;
    (*iface)->Release(iface);
    return NULL;
}

CFMutableDictionaryRef display_matching(void) {
    CFMutableDictionaryRef match = IOServiceMatching("IOUSBHostInterface");
    if (!match) return NULL;
    const int values[] = {0x2982, 0x1967, 0};
    const void *keys[] = {CFSTR(kUSBVendorID), CFSTR(kUSBProductID), CFSTR(kUSBInterfaceNumber)};
    CFNumberRef numbers[3];
    for (unsigned i = 0; i < 3; i++) numbers[i] = CFNumberCreate(NULL, kCFNumberIntType, &values[i]);
    CFDictionaryRef properties = CFDictionaryCreate(NULL, keys, (const void **)numbers, 3,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    // IOUSBHostInterface publishes descriptor fields as registry properties.
    // IOKit matches these via IOPropertyMatch, not top-level personality keys.
    CFDictionarySetValue(match, CFSTR(kIOPropertyMatchKey), properties);
    CFRelease(properties);
    for (unsigned i = 0; i < 3; i++) CFRelease(numbers[i]);
    return match;
}

const char *usb_open(void) {
    io_iterator_t interfaces = IO_OBJECT_NULL;
    CFMutableDictionaryRef match = display_matching();
    if (!match || IOServiceGetMatchingServices(kIOMainPortDefault, match, &interfaces)) return "display_open";
    unsigned matches = 0;
    io_service_t service;
    while ((service = IOIteratorNext(interfaces))) {
        matches++;
        if (matches == 1) display = candidate(service);
        IOObjectRelease(service);
    }
    IOObjectRelease(interfaces);
    if (matches != 1) {
        if (display) { (*display)->Release(display); display = NULL; }
        return matches ? "display_multiple" : "display_missing";
    }
    if (!display) return "display_open";
    IOReturn opened = (*display)->USBInterfaceOpen(display);
    if (opened != kIOReturnSuccess) {
        (*display)->Release(display); display = NULL;
        return opened == kIOReturnExclusiveAccess || opened == kIOReturnBusy ? "display_busy" : "display_open";
    }
    UInt8 count = 0;
    (*display)->GetNumEndpoints(display, &count);
    for (UInt8 i = 1; i <= count; ++i) {
        UInt8 dir, endpoint, type, interval;
        UInt16 packet;
        if (!(*display)->GetPipeProperties(display, i, &dir, &endpoint, &type, &packet, &interval)
            && dir == kUSBOut && endpoint == 1 && type == kUSBBulk && packet == 512) {
            pipeRef = i;
            return NULL;
        }
    }
    usb_close();
    return "display_endpoint";
}

void usb_close(void) {
    if (!display) return;
    (*display)->USBInterfaceClose(display);
    (*display)->Release(display);
    display = NULL;
    pipeRef = 0;
}

bool usb_write(void *unused, const uint8_t *bytes, uint32_t length) {
    (void)unused;
    return display && !(*display)->WritePipeTO(display, pipeRef, (void *)bytes, length, 200, 300);
}
