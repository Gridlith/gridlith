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

bool usb_open(void) {
    io_iterator_t interfaces = IO_OBJECT_NULL;
    // Match only the display interface; never seize the composite device or change configuration.
    CFMutableDictionaryRef match = IOServiceMatching("IOUSBHostInterface");
    if (!match) return false;
    int vid = 0x2982, pid = 0x1967, number = 0;
    CFNumberRef vendor = CFNumberCreate(NULL, kCFNumberIntType, &vid);
    CFNumberRef product = CFNumberCreate(NULL, kCFNumberIntType, &pid);
    CFNumberRef interface = CFNumberCreate(NULL, kCFNumberIntType, &number);
    CFDictionarySetValue(match, CFSTR(kUSBVendorID), vendor);
    CFDictionarySetValue(match, CFSTR(kUSBProductID), product);
    CFDictionarySetValue(match, CFSTR(kUSBInterfaceNumber), interface);
    CFRelease(vendor); CFRelease(product); CFRelease(interface);
    if (IOServiceGetMatchingServices(kIOMainPortDefault, match, &interfaces)) return false;
    unsigned matches = 0;
    io_service_t service;
    while ((service = IOIteratorNext(interfaces))) {
        matches++;
        if (matches == 1) display = candidate(service);
        IOObjectRelease(service);
    }
    IOObjectRelease(interfaces);
    if (!display) return false;
    if (matches != 1 || (*display)->USBInterfaceOpen(display)) {
        (*display)->Release(display); display = NULL;
        return false;
    }
    UInt8 count = 0;
    (*display)->GetNumEndpoints(display, &count);
    for (UInt8 i = 1; i <= count; ++i) {
        UInt8 dir, endpoint, type, interval;
        UInt16 packet;
        if (!(*display)->GetPipeProperties(display, i, &dir, &endpoint, &type, &packet, &interval)
            && dir == kUSBOut && endpoint == 1 && type == kUSBBulk && packet == 512) {
            pipeRef = i;
            return true;
        }
    }
    usb_close();
    return false;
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
