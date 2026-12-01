// SPDX-License-Identifier: Apache-2.0
import AppKit
import ApplicationServices

struct ChromeProfileMarker {
    let label: String
    let window: AnyObject

    static func current() -> ChromeProfileMarker? {
        guard AXIsProcessTrusted(), let chrome = NSWorkspace.shared.frontmostApplication,
              chrome.bundleIdentifier == "com.google.Chrome" else { return nil }
        let app = AXUIElementCreateApplication(chrome.processIdentifier)
        // A non-responsive browser must not block later review controls.
        AXUIElementSetMessagingTimeout(app, 0.3)
        func attribute(_ e: AXUIElement, _ name: String) -> AnyObject? {
            var value: CFTypeRef?
            return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
        }
        func element(_ e: AXUIElement, _ name: String) -> AXUIElement? {
            guard let raw = attribute(e, name), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
            return (raw as! AXUIElement)
        }
        func children(_ e: AXUIElement) -> [AXUIElement] {
            attribute(e, kAXChildrenAttribute) as? [AXUIElement] ?? []
        }
        guard let window = element(app, kAXFocusedWindowAttribute), let menuBar = element(app, kAXMenuBarAttribute),
              let profiles = children(menuBar).first(where: { attribute($0, kAXTitleAttribute) as? String == "Profiles" }),
              let menu = children(profiles).first(where: { attribute($0, kAXRoleAttribute) as? String == kAXMenuRole }) else {
            return nil
        }
        let entries = children(menu).filter { attribute($0, kAXRoleAttribute) as? String == kAXMenuItemRole }
        let marked = entries.filter { ["✓", "✔"].contains(attribute($0, kAXMenuItemMarkCharAttribute) as? String ?? "") }
        guard marked.count == 1, let title = attribute(marked[0], kAXTitleAttribute) as? String, !title.isEmpty,
              entries.filter({ attribute($0, kAXTitleAttribute) as? String == title }).count == 1 else { return nil }
        return ChromeProfileMarker(label: title, window: window)
    }
}

struct ChromeWindowCandidates: Decodable {
    let original: String
    let matches: [String]
}

// Chrome updates the checked profile menu item asynchronously after a window switch.
private func switchedToSameProfile(as original: ChromeProfileMarker, marker: () -> ChromeProfileMarker?,
                                   pause: () -> Void) -> Bool {
    var previous: ChromeProfileMarker?
    for _ in 0..<8 {
        pause()
        guard let current = marker(), !CFEqual(current.window, original.window) else { previous = nil; continue }
        if let first = previous, CFEqual(first.window, current.window), first.label == current.label {
            return current.label == original.label
        }
        previous = current
    }
    return false
}

private func restoredWindow(_ original: ChromeProfileMarker, marker: () -> ChromeProfileMarker?,
                            pause: () -> Void) -> Bool {
    for _ in 0..<8 {
        pause()
        if let current = marker(), CFEqual(current.window, original.window), current.label == original.label { return true }
    }
    return false
}

// Profile names exist only within a single focus operation. Only a unique checked
// Chrome menu item is used, never a page title, document body, or account cookie.
func focusReviewWindow(_ address: String,
                       perform: ([String]) -> String?,
                       marker: () -> ChromeProfileMarker? = ChromeProfileMarker.current,
                       pause: () -> Void = { Thread.sleep(forTimeInterval: 0.05) }) -> String? {
    guard let initialID = perform(["prepare", address]), !initialID.isEmpty else { return perform(["focus", address]) }
    guard let original = marker(),
          let data = perform(["candidates", address])?.data(using: .utf8),
          let candidates = try? JSONDecoder().decode(ChromeWindowCandidates.self, from: data),
          candidates.original == initialID, !candidates.matches.isEmpty else { return perform(["fallback", address, initialID]) }
    for candidate in candidates.matches {
        guard perform(["raise", address, candidates.original, candidate]) == "raised" else { continue }
        if switchedToSameProfile(as: original, marker: marker, pause: pause),
           let result = perform(["select", address, candidate]), !result.isEmpty { return result }
        // A concurrent manual window switch must win over this request.
        guard perform(["restore", address, candidate, candidates.original]) == "raised" else { return nil }
        if !restoredWindow(original, marker: marker, pause: pause) { break }
    }
    return perform(["fallback", address, candidates.original])
}

private struct CloseCandidate: Decodable {
    let original: String
    let window: String
    let tab: String
}

// Only close an untracked destination when Chrome reports a unique candidate. A
// background window must prove the same profile and restore the original window first.
func closeReviewWindow(_ address: String, trackedTab: String?, perform: ([String]) -> String?,
                       marker: () -> ChromeProfileMarker? = ChromeProfileMarker.current,
                       pause: () -> Void = { Thread.sleep(forTimeInterval: 0.05) }) -> String? {
    if let id = trackedTab { return perform(["closeKnown", address, "", id]) }
    guard let data = perform(["closeProbe", address])?.data(using: .utf8),
          let candidate = try? JSONDecoder().decode(CloseCandidate.self, from: data) else { return nil }
    if candidate.window != candidate.original {
        guard let original = marker(),
              perform(["raise", address, candidate.original, candidate.window]) == "raised" else { return nil }
        let matched = switchedToSameProfile(as: original, marker: marker, pause: pause)
        guard perform(["restore", address, candidate.window, candidate.original]) == "raised", matched,
              restoredWindow(original, marker: marker, pause: pause) else { return nil }
    }
    return perform(["closeUnique", address, candidate.original, candidate.tab, candidate.window])
}
