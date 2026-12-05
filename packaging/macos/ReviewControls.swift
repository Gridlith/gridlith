// SPDX-License-Identifier: Apache-2.0
import AppKit
import ApplicationServices

struct GitHubReview: Equatable {
    let url: URL
    init?(_ input: String) {
        guard let c = URLComponents(string: input), c.scheme == "https", c.host?.lowercased() == "github.com",
              c.port == nil, c.user == nil, c.password == nil else { return nil }
        let parts = c.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count >= 5, parts[0].isEmpty,
              parts[1...2].allSatisfy({ $0 != "." && $0 != ".." && $0.range(of: #"^[A-Za-z0-9_.-]{1,100}\z"#, options: .regularExpression) != nil }),
              ["pull", "issues"].contains(String(parts[3])),
              parts[4].range(of: #"^[1-9][0-9]{0,15}\z"#, options: .regularExpression) != nil,
              let value = URL(string: "https://github.com/" + parts[1...4].joined(separator: "/").lowercased()) else { return nil }
        url = value
    }
}

// Codex thread links have no query, fragment, credentials or secondary path.
func codexThreadURL(_ raw: String) -> URL? {
    let prefix = "codex://threads/"
    guard raw.hasPrefix(prefix), let id = UUID(uuidString: String(raw.dropFirst(prefix.count))),
          raw == prefix + id.uuidString.lowercased() else { return nil }
    return URL(string: raw)
}

// A draft address identifies a local Claude session; it is never opened as a URL.
func matchesClaudeDraft(_ raw: String, itemID: String) -> Bool {
    let prefix = "claude-code://sessions/"
    guard raw.hasPrefix(prefix), let uuid = UUID(uuidString: String(raw.dropFirst(prefix.count))) else { return false }
    let id = uuid.uuidString.lowercased()
    return raw == prefix + id && itemID == "claude-code:" + id
}

func chatWebURL(_ raw: String) -> URL? {
    let pattern = #"^https://(?:(?:chatgpt\.com/c|claude\.ai/chat)/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|claude\.ai/cowork/cse_[a-zA-Z0-9]+)\z"#
    guard raw.range(of: pattern, options: .regularExpression) != nil else { return nil }
    return URL(string: raw)
}

// Retain the exact window AX object obtained after the app opens a registered chat.
// Desktop windows can host several chats, so the operator confirms the current
// window title before the window's own close button is pressed.
final class ChatFocusWindow {
    private var target: (URL, NSRunningApplication, AXUIElement)?
    private var confirmation: (String, TimeInterval)?
    private var generation = 0
    var report: (String) -> Void = { _ in }

    private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }

    private func element(_ parent: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = attribute(parent, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    func reset() { generation += 1; target = nil; confirmation = nil }

    func focus(_ url: URL) {
        reset()
        let request = generation
        guard let location = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.openai.codex") else {
            report("Install the Codex desktop app to focus this chat."); return
        }
        NSWorkspace.shared.open([url], withApplicationAt: location, configuration: NSWorkspace.OpenConfiguration()) { app, error in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                guard request == self.generation else { return }
                guard error == nil, let app, !app.isTerminated else { self.report("Could not focus the selected chat."); return }
                guard AXIsProcessTrusted(), app.isActive,
                      let window = self.element(AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute) else {
                    self.report("To enable Close window, allow Gridlith in Accessibility and press Focus again."); return
                }
                self.target = (url, app, window)
            }
        }
    }

    func close(_ url: URL) {
        guard let (expected, app, window) = target, expected == url, !app.isTerminated,
              let title = attribute(window, kAXTitleAttribute) as? String,
              let button = element(window, kAXCloseButtonAttribute),
              attribute(button, kAXEnabledAttribute) as? Bool == true else {
            report("Press Focus on this chat first so Gridlith can identify its window."); return
        }
        let now = ProcessInfo.processInfo.systemUptime
        guard confirmation?.0 == title, now <= (confirmation?.1 ?? 0) else {
            confirmation = (title, now + 8)
            report("Press Close again to close the window “" + String(title.prefix(72)) + "”.")
            return
        }
        confirmation = nil
        guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
            report("The chat window declined Close."); return
        }
        reset()
        report("Requested window close. Check the app for any save prompt.")
    }
}

func paperclipIssueURL(_ raw: String, origin: String?) -> URL? {
    guard let origin, let base = URLComponents(string: origin), var c = URLComponents(string: raw),
          let host = c.host, host.lowercased() == base.host?.lowercased(),
          let scheme = c.scheme, scheme == base.scheme, scheme == "https" || (scheme == "http" && isLoopbackHost(host)),
          (c.port ?? (scheme == "https" ? 443 : 80)) == (base.port ?? (scheme == "https" ? 443 : 80)),
          c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
          c.percentEncodedPath.range(of: #"^/[A-Za-z0-9][A-Za-z0-9_-]{0,127}/issues/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\z"#,
                                     options: .regularExpression) != nil else { return nil }
    c.host = host.lowercased()
    return c.url
}

struct ChromeTab {
    let url: URL
    let window: String
    let tab: String
    let instance: String?
}

final class ReviewBrowser {
    typealias Command = ([String], @escaping (String?) -> Void) -> Void
    private static let automationQueue = DispatchQueue(label: "dev.gridlith.operator.chrome", qos: .userInitiated)
    private let command: Command
    private let front: () -> pid_t?
    private let checkPermission: () -> Bool
    private let requestPermission: () -> Bool
    private var askedForScrollPermission = false
    private let scroll: (pid_t, Int, CGRect) -> Bool
    private var current: ChromeTab?
    private var focusedTabs: [URL:ChromeTab] = [:]
    private let instance: () -> String?
    private var closing = false
    private var revision = 0
    private var pending = 0
    private var checking = false
    var report: (String) -> Void = { _ in }

    static func runningInstance() -> String? {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome")
        guard apps.count == 1, let app = apps.first, let start = app.launchDate else { return nil }
        return "\(app.processIdentifier):\(start.timeIntervalSince1970)"
    }

    init(instance: @escaping () -> String? = ReviewBrowser.runningInstance,
         command: @escaping Command = ReviewBrowser.chrome, front: @escaping () -> pid_t? = {
        guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == "com.google.Chrome" else { return nil }
        return app.processIdentifier
    }, checkPermission: @escaping () -> Bool = CGPreflightPostEventAccess,
       requestPermission: @escaping () -> Bool = CGRequestPostEventAccess,
       scroll: @escaping (pid_t, Int, CGRect) -> Bool = { pid, lines, frame in
        let location = CGPoint(x: frame.midX, y: frame.minY + (frame.height + 100) * 0.5)
        // Chrome consumes hardware-style wheel events in the renderer under the pointer.
        // Never post one through an overlapping app, menu, sheet or floating panel.
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String:Any]],
              let hit = list.first(where: { info in
                  guard let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                        let rect = CGRect(dictionaryRepresentation: bounds) else { return false }
                  return (info[kCGWindowAlpha as String] as? Double ?? 1) > 0 && rect.contains(location)
              }),
              (hit[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
              (hit[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
              let hitBounds = hit[kCGWindowBounds as String] as? NSDictionary,
              let hitFrame = CGRect(dictionaryRepresentation: hitBounds),
              abs(hitFrame.minX - frame.minX) <= 3, abs(hitFrame.minY - frame.minY) <= 3,
              abs(hitFrame.width - frame.width) <= 3, abs(hitFrame.height - frame.height) <= 3 else { return false }
        guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: Int32(-lines), wheel2: 0, wheel3: 0) else { return false }
        event.location = location
        event.post(tap: .cghidEventTap)
        return true
    }) {
        self.instance = instance; self.command = command; self.front = front; self.scroll = scroll
        self.checkPermission = checkPermission; self.requestPermission = requestPermission
    }

    static func chrome(_ args: [String], completion: @escaping (String?) -> Void) {
        guard let script = Bundle.main.url(forResource: "ChromeReview", withExtension: "js") else { completion(nil); return }
        automationQueue.async {
            func run(_ arguments: [String]) -> String? {
                let proc = Process(), out = Pipe()
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
                proc.arguments = ["-l", "JavaScript", script.path] + arguments
                proc.standardOutput = out; proc.standardError = FileHandle.nullDevice
                do {
                    try proc.run()
                    let data = out.fileHandleForReading.readDataToEndOfFile()
                    proc.waitUntilExit()
                    guard proc.terminationStatus == 0 else { return nil }
                    return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                } catch { return nil }
            }
            let value: String?
            if args.first == "focus" {
                value = focusReviewWindow(args[1], perform: run)
            } else if args.first == "close" {
                value = closeReviewWindow(args[1], trackedTab: args.count == 4 ? args[3] : nil) { command in
                    guard runningInstance() == args[2] else { return nil }
                    return run(command)
                }
            } else { value = run(args) }
            DispatchQueue.main.async { completion(value) }
        }
    }

    private func invalidate() { current = nil; revision += 1; pending = 0; checking = false; closing = false }
    func reset() { invalidate(); focusedTabs.removeAll() }

    func focus(_ url: URL) {
        invalidate()
        let request = revision
        command(["focus", url.absoluteString]) { result in
            guard self.revision == request else { return }
            let parts = result?.split(separator: ":") ?? []
            guard parts.count == 2, parts.allSatisfy({ Int($0) != nil }) else {
                self.report("Use a regular Google Chrome window and allow Gridlith under Privacy & Security → Automation.")
                return
            }
            let tab = ChromeTab(url: url, window: String(parts[0]), tab: String(parts[1]), instance: self.instance())
            self.current = tab
            self.focusedTabs[url] = tab
        }
    }

    func close(_ url: URL) {
        guard !closing else { return }
        guard let process = instance() else { report("Chrome is not running. No tab closed."); return }
        var args = ["close", url.absoluteString, process]
        if let tab = focusedTabs[url] {
            guard tab.instance == process else { report("Chrome restarted. Press Focus before closing this tab."); return }
            args.append(tab.tab)
        }
        closing = true
        let request = revision
        command(args) { result in
            guard self.revision == request else { return }
            self.closing = false
            if result == "pending" {
                self.report("Chrome still shows the tab. Check the browser for a close prompt.")
                return
            }
            guard result == "closed" else {
                self.report("No verified matching Chrome tab closed. Press Focus to select the destination.")
                return
            }
            self.focusedTabs.removeValue(forKey: url)
            if self.current?.url == url { self.invalidate() }
            self.report("Closed the matching Chrome tab.")
        }
    }

    func move(_ review: GitHubReview, delta: Int) {
        guard delta != 0 else { return }
        guard let tab = current, tab.url == review.url, front() != nil else {
            report("Press Focus to bring this review to the front before scrolling.")
            return
        }
        pending = min(30, max(-30, pending + min(12, max(-12, delta))))
        guard !checking else { return }
        checking = true
        let request = revision, started = ProcessInfo.processInfo.systemUptime
        command(["check", review.url.absoluteString, tab.window, tab.tab]) { result in
            guard self.revision == request else { return }
            let lines = self.pending
            self.checking = false; self.pending = 0
            guard let data = result?.data(using: .utf8),
                  let bounds = try? JSONDecoder().decode([String: Double].self, from: data),
                  let x = bounds["x"], let y = bounds["y"], let w = bounds["width"], let h = bounds["height"],
                  w >= 150, h >= 220, let pid = self.front(), lines != 0,
                  ProcessInfo.processInfo.systemUptime - started < 2 else {
                self.report("Scroll target changed or Chrome is busy. Press Focus, then turn Master.")
                return
            }
            if !self.checkPermission() {
                let prompt = !self.askedForScrollPermission
                self.askedForScrollPermission = true
                if !prompt || !self.requestPermission() {
                    self.report("Scrolling needs Gridlith in System Settings → Privacy & Security → Accessibility. Return to Chrome and turn the encoder again.")
                    return
                }
            }
            guard self.front() == pid,
                  self.scroll(pid, lines * 3, CGRect(x: x, y: y, width: w, height: h)) else {
                self.report("Bring the review window to the front and close any overlay before scrolling.")
                return
            }
        }
    }
}

final class ReplyComposer: NSObject, NSTextViewDelegate, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 245),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    let field = NSTextView()
    var report: (String) -> Void = { _ in }
    var changed: (String, String, String, String) -> Void = { _,_,_,_ in }
    private var activeID: String?
    private var activeKey: String?
    private var wireURL: String?
    private let guide = NSTextField(wrappingLabelWithString: "")
    private var drafts: [String:String] = [:]
    private var held = false
    private var locked = false
    private var startTimer: Timer?
    private var lastTap: TimeInterval?
    private var down = false
    private var ignoreRelease = false
    var canDictate: () -> String? = {
        guard !NSRunningApplication.runningApplications(withBundleIdentifier: "com.electron.wispr-flow").isEmpty else {
            return "Open Wispr Flow to dictate. You can type in the reply draft."
        }
        guard CGPreflightPostEventAccess() || CGRequestPostEventAccess() else {
            return "Allow Gridlith in Accessibility to use Wispr. You can type in the reply draft."
        }
        return nil
    }
    var present: (NSWindow, NSTextView) -> Void = { window, field in
        window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless(); window.makeFirstResponder(field)
    }
    var editorFocused: (NSWindow, NSTextView) -> Bool = { window, field in
        NSApp.isActive && window.isKeyWindow && window.firstResponder === field
    }
    var sendModifier: (Bool) -> Void = ReplyComposer.pushToTalk
    var discardRecording: () -> Void = {
        // Flow listens globally for Escape while its shortcut is held.
        for pressed in [true, false] {
            CGEvent(keyboardEventSource: nil, virtualKey: 53, keyDown: pressed)?.post(tap: .cghidEventTap)
        }
    }


    override init() {
        super.init()
        window.isReleasedWhenClosed = false; window.delegate = self
        let container = NSView()
        let scroller = NSScrollView()
        scroller.hasVerticalScroller = true
        guide.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        guide.textColor = .secondaryLabelColor
        for view in [scroller, guide] {
            view.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(view)
        }
        window.contentView = container
        window.minSize = NSSize(width: 355, height: 170)
        NSLayoutConstraint.activate([
            scroller.topAnchor.constraint(equalTo: container.topAnchor),
            scroller.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            scroller.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            scroller.bottomAnchor.constraint(equalTo: guide.topAnchor, constant: -8),
            guide.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 14),
            guide.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -14),
            guide.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -8)
        ])
        container.layoutSubtreeIfNeeded()
        field.isRichText = false; field.allowsUndo = true
        field.font = .systemFont(ofSize: 16); field.textContainerInset = NSSize(width: 14, height: 12)
        field.isVerticallyResizable = true; field.autoresizingMask = [.width]
        field.textContainer?.widthTracksTextView = true; field.frame = scroller.contentView.bounds
        field.delegate = self; scroller.documentView = field; window.center()
    }

    static func pushToTalk(_ pressed: Bool) {
        if UserDefaults.standard.bool(forKey: "wisprControlOption") {
            let keys: [(CGKeyCode, CGEventFlags)] = pressed
                ? [(59, .maskControl), (58, [.maskControl, .maskAlternate])]
                : [(58, .maskControl), (59, [])]
            for (key, flags) in keys {
                guard let event = CGEvent(keyboardEventSource: nil, virtualKey: key, keyDown: pressed) else { continue }
                event.type = .flagsChanged; event.flags = flags; event.post(tap: .cghidEventTap)
            }
            return
        }
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 63, keyDown: pressed) else { return }
        event.type = .flagsChanged
        event.flags = pressed ? [.maskSecondaryFn] : []
        event.post(tap: .cghidEventTap)
    }
    private var focused: Bool { editorFocused(window, field) }
    func stop() {
        if held || locked { discardRecording() }
        startTimer?.invalidate(); startTimer = nil
        if held || locked { sendModifier(false) }
        held = false; locked = false; down = false; ignoreRelease = false; lastTap = nil
    }
    func reset() {
        stop(); window.orderOut(nil); drafts.removeAll(); activeID = nil; activeKey = nil; wireURL = nil; field.string = ""
    }
    func windowWillClose(_ notification: Notification) { stop() }
    func windowDidResignKey(_ notification: Notification) { stop() }
    func textDidChange(_ notification: Notification) {
        guard let id = activeID, let key = activeKey, let url = wireURL else { return }
        let value = field.string
        guard value.utf8.count <= 12 * 1024 else {
            window.title = "Reply draft exceeds 12 KiB · Shorten it to preview on Push"
            changed(id, url, key, "")
            report("Reply draft exceeds 12 KiB. Shorten it to preview on Push.")
            return
        }
        window.title = "Message draft · " + (GitHubReview(url)?.url.path ?? url)
        drafts[id + " " + url] = value
        changed(id, url, key, value)
    }
    func record(id: String, url: String, key: String, pressed: Bool, cancelled: Bool, clearDraft: Bool = false) {
        let github = GitHubReview(url)
        guard github != nil || codexThreadURL(url) != nil || matchesClaudeDraft(url, itemID: id) else { return }
        if cancelled {
            if activeID == id && wireURL == url && activeKey == key {
                stop(); activeKey = nil; window.orderOut(nil)
                if clearDraft { drafts.removeValue(forKey: id + " " + url); field.string = "" }
            }
            return
        }
        if !pressed {
            guard activeID == id, wireURL == url, activeKey == key, down else { return }
            down = false; startTimer?.invalidate(); startTimer = nil
            if ignoreRelease { ignoreRelease = false; return }
            if held {
                sendModifier(false); held = false; lastTap = nil
                report("Record released. Waiting for Wispr to insert the reply draft.")
            }
            else { lastTap = ProcessInfo.processInfo.systemUptime }
            return
        }
        guard !down else { return }
        if activeID != id || activeKey != key || wireURL != url {
            stop(); activeID = id; activeKey = key; wireURL = url
            field.string = drafts[id + " " + url] ?? ""
            if !field.string.isEmpty { changed(id, url, key, field.string) }
        }
        window.title = "Message draft · " + (github?.url.path ?? url)
        guide.stringValue = github == nil
            ? "Review the thread destination and exact wording on Push or in Session matrix, then press Confirm to reply."
            : "On Push or in Session matrix, choose Ask agent or Post comment. Check the destination and wording, then press Confirm."
        present(window, field)
        if let error = canDictate() { report(error); return }
        report("Reply draft open. Hold Record to dictate or double-tap to lock.")
        down = true
        if locked {
            sendModifier(false); locked = false; ignoreRelease = true; lastTap = nil
            report("Recording stopped. Waiting for Wispr to insert the reply draft."); return
        }
        if let first = lastTap, ProcessInfo.processInfo.systemUptime - first <= 0.4, focused {
            sendModifier(true); locked = true; ignoreRelease = true; lastTap = nil
            report("Record locked. Tap Record once to stop."); return
        }
        lastTap = nil
        startTimer = Timer.scheduledTimer(withTimeInterval: 0.22, repeats: false) { [weak self] _ in
            guard let self, self.down else { return }
            guard self.focused else { self.report("Click the reply draft, then hold Record again."); return }
            self.sendModifier(true); self.held = true
            self.report("Record held. Speak, then release to preview the draft.")
        }
    }
}
