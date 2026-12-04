// SPDX-License-Identifier: Apache-2.0
import AppKit
import Foundation

func verifyLocalViewerStorage() throws {
    var wake = WakeRefresh()
    let periodic = wake.pending
    precondition(wake.finish(periodic) == .none)
    wake.request()
    precondition(wake.finish(periodic) == .collectAgain)
    let firstWake = wake.pending
    wake.request()
    precondition(wake.finish(firstWake) == .collectAgain)
    let latestWake = wake.pending
    precondition(wake.finish(latestWake) == .notifyHost)
    precondition(wake.finish(latestWake) == .none)

    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let suite = "gridlith-key-test-" + UUID().uuidString
    let prefs = UserDefaults(suiteName: suite)!
    let fm = FileManager.default
    try fm.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? fm.removeItem(at: root); prefs.removePersistentDomain(forName: suite) }
    func store(_ origin: String = "https://example.org", _ company: String = "company",
               _ project: String = "one", _ user: String = "viewer") throws -> LocalViewerKey {
        try LocalViewerKey(Settings(origin: origin, companyId: company, projectId: project,
            issueId: "issue", userId: user, docsUrl: nil, companyPrefix: nil, interactionId: nil), home: root)
    }
    let local = try store()
    let equivalents = try store("https://EXAMPLE.org:443")
    precondition(local.name == equivalents.name)
    _ = try store("http://[::1]:3100")
    for other in try [store("https://other.example.org"), store("https://example.org:3000"),
                      store("https://example.org", "other"), store("https://example.org", "company", "two"),
                      store("https://example.org", "company", "one", "other")] {
        precondition(local.name != other.name)
    }
    var reads = 0, saves = 0
    var vaultKey = "synthetic-one"
    func resolve(_ requested: Bool, _ entered: String = "") throws -> String {
        try local.resolve(useLocal: requested, entered: entered, defaults: prefs,
            readKeychain: { reads += 1; return vaultKey },
            saveKeychain: { saves += 1; vaultKey = $0 })
    }
    func rejects(_ block: () throws -> Void) {
        do { try block(); preconditionFailure("Unsafe or missing input accepted") } catch {}
    }
    let dir = root.appendingPathComponent(LocalViewerKey.directory)
    let file = dir.appendingPathComponent(local.name)
    let other = root.appendingPathComponent("unrelated")
    try Data("untouched".utf8).write(to: other)
    func verify(_ expected: String, _ block: () throws -> String) throws {
        let actual = try block()
        precondition(actual == expected)
    }
    try verify(vaultKey) { try resolve(false) }
    precondition(!fm.fileExists(atPath: dir.path))
    try verify(vaultKey) { try resolve(true) }
    try verify(vaultKey) { try resolve(true) }
    precondition(reads == 2 && saves == 0 && prefs.bool(forKey: local.preference))
    let folderMode = try fm.attributesOfItem(atPath: dir.path)[.posixPermissions] as? Int
    let fileMode = try fm.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int
    precondition(folderMode == 0o700 && fileMode == 0o600)
    try verify("synthetic-two") { try resolve(true, "synthetic-two") }
    try verify("synthetic-two") { try resolve(false) }
    precondition(reads == 2 && saves == 1 && !prefs.bool(forKey: local.preference) && !fm.fileExists(atPath: file.path))
    try verify("synthetic-three") { try resolve(true, "synthetic-three") }
    precondition(reads == 2 && saves == 1)
    try fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
    rejects { _ = try resolve(true) }
    rejects { _ = try resolve(true, "synthetic-four") }
    try fm.removeItem(at: file)
    rejects { _ = try resolve(true) }
    try verify("replacement") { try resolve(false, "replacement") }
    try verify("synthetic-three") { try resolve(true, "synthetic-three") }
    try Data("broken key".utf8).write(to: file)
    rejects { _ = try resolve(true) }
    try fm.removeItem(at: file)
    try fm.createSymbolicLink(at: file, withDestinationURL: other)
    rejects { _ = try resolve(true) }
    rejects { _ = try resolve(true, "synthetic-four") }
    try fm.removeItem(at: file)
    try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dir.path)
    rejects { _ = try resolve(true, "synthetic-four") }
    try fm.removeItem(at: dir)
    try verify("replacement") { try resolve(false, "replacement") }
    try fm.createSymbolicLink(at: dir, withDestinationURL: root)
    rejects { _ = try resolve(true, "synthetic-four") }
    let unchanged = try String(contentsOf: other, encoding: .utf8)
    precondition(unchanged == "untouched" && reads == 2 && saves == 3)
    _ = NSApplication.shared
    let launcher = Launcher()
    let form = Settings(origin: "https://example.org", companyId: UUID().uuidString, projectId: "form",
                        issueId: "issue", userId: "viewer", docsUrl: nil, companyPrefix: nil, interactionId: nil)
    launcher.populate(form)
    precondition(launcher.localKey.state == .off)
    launcher.localKey.performClick(nil)
    precondition(launcher.localKey.state == .on)
    launcher.viewer.stringValue = ""
    let edit = Notification(name: NSControl.textDidChangeNotification, object: launcher.viewer)
    launcher.controlTextDidChange(edit)
    launcher.viewer.stringValue = "updated"
    launcher.controlTextDidChange(edit)
    precondition(launcher.localKey.state == .on)
    launcher.populate(form)
    precondition(launcher.localKey.state == .off)
    precondition(launcher.projectQueue.state == .off && launcher.issue.isEnabled)
    launcher.projectQueue.performClick(nil)
    let queue = try launcher.settings()
    precondition(!launcher.issue.isEnabled && queue.scope == "project" && queue.issueId == nil && queue.interactionId == nil)
    let encodedQueue = try JSONEncoder().encode(queue)
    let record = try JSONSerialization.jsonObject(with: encodedQueue) as? [String: Any]
    precondition(record?["scope"] as? String == "project" && record?["issueId"] == nil && record?["interactionId"] == nil)
    launcher.populate(queue)
    precondition(launcher.projectQueue.state == .on && launcher.issue.stringValue.isEmpty)
    launcher.projectQueue.performClick(nil)
    rejects { _ = try launcher.settings() }
    launcher.populate(form)
    let pinned = try launcher.settings()
    precondition(pinned.scope == nil && pinned.issueId == form.issueId)
    var mixed = form
    mixed.scope = "project"
    rejects { try mixed.validate() }
    mixed.scope = "unknown"
    rejects { try mixed.validate() }
    try verifyReviewControls()
    verifyChromeProfileRouting()
    print("Private local storage, project scope and Mac review controls passed.")
}

private func verifyReviewControls() throws {
    let raw = "https://github.com/Example/Project/pull/7/files#diff"
    let review = GitHubReview(raw)!
    precondition(review.url.absoluteString == "https://github.com/example/project/pull/7")
    for invalid in ["https://github.com.evil.test/a/b/pull/7", "https://user@github.com/a/b/issues/7",
                    "https://github.com/a/../pull/7", "https://github.com/a/b/pull/0"] {
        precondition(GitHubReview(invalid) == nil)
    }
    var commands: [[String]] = [], events: [Int] = []
    var reply: ((String?) -> Void)?
    var foreground: pid_t? = 42
    var permitted = true, permissionRequests = 0, overlay = false
    var instance = "fixture-process"
    let browser = ReviewBrowser(instance: { instance }, command: { args, fn in commands.append(args); reply = fn },
                                front: { foreground }, checkPermission: { permitted },
                                requestPermission: { permissionRequests += 1; return false }, scroll: { _, lines, _ in
                                    guard !overlay else { return false }; events.append(lines); return true
                                })
    browser.focus(review.url); reply?("1:2")
    browser.move(review, delta: 1); precondition(commands.last?.suffix(2) == ["1","2"])
    reply?(#"{"x":0,"y":0,"width":800,"height":600}"#)
    precondition(events == [3])
    browser.move(review, delta: 2); reply?(""); precondition(events == [3])
    browser.move(review, delta: 4); foreground = nil
    reply?(#"{"x":0,"y":0,"width":800,"height":600}"#)
    precondition(events == [3])

    foreground = 42; permitted = false
    var permissionNotice = ""
    browser.report = { permissionNotice = $0 }
    for _ in 0..<2 {
        browser.move(review, delta: 1)
        reply?(#"{"x":0,"y":0,"width":800,"height":600}"#)
    }
    precondition(events == [3] && permissionRequests == 1 && permissionNotice.contains("Accessibility"))
    permitted = true; overlay = true
    browser.move(review, delta: 1)
    reply?(#"{"x":0,"y":0,"width":800,"height":600}"#)
    precondition(events == [3] && permissionNotice.contains("overlay"))
    let source = "http://127.0.0.1:3100"
    let issue = paperclipIssueURL(source + "/ABC/issues/opaque-id", origin: source)!
    for invalid in [source + "/ABC/docs/opaque-id", source + "/ABC/issues/opaque-id/files",
                    source + "/ABC/issues/a%2Fb", "http://127.0.0.1:3101/ABC/issues/opaque-id",
                    "https://example.test/ABC/issues/opaque-id"] {
        precondition(paperclipIssueURL(invalid, origin: source) == nil)
    }
    browser.focus(issue); reply?("8:9")
    browser.close(review.url)
    precondition(commands.last == ["close", review.url.absoluteString, instance, "2"])
    reply?("pending")
    browser.close(review.url)
    precondition(commands.last == ["close", review.url.absoluteString, instance, "2"])
    reply?("closed"); precondition(permissionNotice.contains("Closed"))
    browser.close(review.url)
    precondition(commands.last == ["close", review.url.absoluteString, instance])
    reply?("")
    browser.close(issue)
    precondition(commands.last == ["close", issue.absoluteString, instance, "9"])
    reply?(""); precondition(permissionNotice.contains("No verified"))
    let countBeforeRelaunch = commands.count
    instance = "restarted-process"
    browser.close(issue)
    precondition(commands.count == countBeforeRelaunch && permissionNotice.contains("restarted"))
    browser.reset()
    browser.close(issue)
    precondition(commands.last == ["close", issue.absoluteString, instance])
    reply?("")
    let composer = ReplyComposer()
    var keys: [Bool] = [], drafts: [[String]] = [], messages: [String] = []
    composer.present = { _,_ in }; composer.editorFocused = { _,_ in true }
    composer.canDictate = { "Permission required" }
    composer.report = { messages.append($0) }
    composer.sendModifier = { keys.append($0) }
    composer.changed = { drafts.append([$0, $1, $2, $3]) }
    func record(_ pressed: Bool, _ key: String = "generation", cancelled: Bool = false) {
        composer.record(id: "issue", url: raw, key: key, pressed: pressed, cancelled: cancelled)
    }
    func waitForHold() {
        let deadline = ProcessInfo.processInfo.systemUptime + 5
        while keys.last != true && ProcessInfo.processInfo.systemUptime < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.05))
        }
        precondition(keys.last == true, "Timed out waiting for the Record hold event")
    }
    record(true); precondition(keys.isEmpty && messages == ["Permission required"])
    let threadURL = "codex://threads/12345678-abcd-1234-9876-123456789abc"
    let pilotID = "00000000-0000-4000-8000-000000000001"
    let draftAddress = "claude-code://sessions/" + pilotID
    precondition(matchesClaudeDraft(draftAddress, itemID: "claude-code:" + pilotID))
    precondition(!matchesClaudeDraft(draftAddress, itemID: "codex:" + pilotID))
    precondition(!matchesClaudeDraft(draftAddress + "?other=1", itemID: "claude-code:" + pilotID))
    precondition(codexThreadURL(threadURL)?.absoluteString == threadURL)
    for invalid in [threadURL + "?x", threadURL + "/", threadURL.uppercased(), threadURL + "\n"] {
        precondition(codexThreadURL(invalid) == nil)
    }
    let webChat = "https://chatgpt.com/c/12345678-abcd-1234-9876-123456789abc"
    precondition(chatWebURL(webChat)?.absoluteString == webChat)
    for invalid in [webChat + "?q", webChat + "/", webChat.replacingOccurrences(of: ".com/", with: ".com.example/")] {
        precondition(chatWebURL(invalid) == nil)
    }
    for url in ["https://claude.ai/cowork/cse_Example1", "https://claude.ai/chat/12345678-abcd-1234-9876-123456789abc"] {
        precondition(chatWebURL(url)?.absoluteString == url)
        precondition(chatWebURL(url + "/next") == nil)
        precondition(chatWebURL(url + "?redirect=test") == nil)
    }
    let neverFocused = ChatFocusWindow()
    var windowStatus = ""
    neverFocused.report = { windowStatus = $0 }
    neverFocused.close(URL(string: threadURL)!)
    precondition(windowStatus.contains("Press Focus"))
    let notification = Notification(name: NSText.didChangeNotification)
    composer.field.string = #"a quoted draft " & <script>"#
    composer.textDidChange(notification)
    precondition(drafts.last == ["issue", raw, "generation", composer.field.string])
    composer.field.string = String(repeating: "é", count: 6500)
    composer.textDidChange(notification); precondition(drafts.last?.last == "" && messages.last!.contains("12 KiB"))
    composer.canDictate = { nil }
    record(true); record(false); record(true); record(false)
    precondition(keys == [true])
    record(true); record(false); precondition(keys == [true,false])
    record(true)
    waitForHold()
    record(false); precondition(keys == [true,false,true,false])
    precondition(messages.contains(where: { $0.contains("Record held") }) && messages.last?.contains("Record released") == true)
    var discarded = false
    composer.discardRecording = { discarded = true }
    record(true)
    waitForHold()
    composer.editorFocused = { _,_ in false }
    composer.windowDidResignKey(Notification(name: NSWindow.didResignKeyNotification))
    precondition(discarded && keys.suffix(2) == [true, false])
    composer.record(id: "issue", url: raw, key: "generation", pressed: false, cancelled: true, clearDraft: true)
    precondition(composer.field.string.isEmpty)
    let count = drafts.count
    composer.field.string = "stale"; composer.textDidChange(notification)
    precondition(drafts.count == count)
    composer.record(id: "thread", url: threadURL, key: "thread-key", pressed: true, cancelled: false)
    composer.field.string = "Operator reply"
    composer.textDidChange(notification)
    precondition(drafts.last == ["thread", threadURL, "thread-key", "Operator reply"])
    composer.record(id: "thread", url: threadURL, key: "thread-key", pressed: false, cancelled: true, clearDraft: true)
    precondition(composer.field.string.isEmpty)
}

private func verifyChromeProfileRouting() {
    let url = "https://github.com/example/review/pull/1"
    func exercise(_ names: [String: String], drift: Bool = false) -> ([String], String?) {
        var current = "1", log: [String] = []
        let result = focusReviewWindow(url, perform: { args in
            log.append(args[0] + ":" + current)
            switch args[0] {
            case "prepare": return "1"
            case "candidates": return #"{"original":"1","matches":["2","3"]}"#
            case "raise", "restore":
                if drift && args[0] == "restore" { return "" }
                guard args[2] == current else { return "" }
                current = args[3]; return "raised"
            case "select": return current + ":7"
            case "fallback": return current + ":9"
            default: return nil
            }
        }, marker: {
            guard let label = names[current] else { return nil }
            return ChromeProfileMarker(label: label, window: current as NSString)
        }, pause: {})
        return (log, result)
    }
    func simulateClose(window: String = "2", sameProfile: Bool = true, restore: Bool = true) -> [String] {
        var current = "1", actions: [String] = []
        let result = closeReviewWindow(url, trackedTab: nil, perform: { args in
            actions.append(args[0])
            switch args[0] {
            case "closeProbe": return "{\"original\":\"1\",\"window\":\"\(window)\",\"tab\":\"9\"}"
            case "raise": current = window; return "raised"
            case "restore": current = "1"; return restore ? "raised" : ""
            case "closeUnique":
                precondition(current == "1" && args == ["closeUnique",url,"1","9",window])
                return "closed"
            default: preconditionFailure()
            }
        }, marker: {
            ChromeProfileMarker(label: sameProfile || current == "1" ? "Work" : "Other", window: current as NSString)
        }, pause: {})
        precondition((result == "closed") == actions.contains("closeUnique"))
        return actions
    }
    precondition(simulateClose() == ["closeProbe","raise","restore","closeUnique"])
    precondition(simulateClose(window: "1") == ["closeProbe","closeUnique"])
    precondition(!simulateClose(sameProfile: false).contains("closeUnique"))
    precondition(!simulateClose(restore: false).contains("closeUnique"))
    let reused = exercise(["1":"Operator", "2":"Other", "3":"Operator"])
    precondition(reused.1 == "3:7" && reused.0.contains("restore:2") && !reused.0.contains("select:2"))
    let ambiguous = exercise(["1":"Operator", "2":"Other"])
    precondition(ambiguous.1 == "1:9" && ambiguous.0.contains("restore:3") && !ambiguous.0.contains("select:3"))
    let denied = exercise([:])
    precondition(denied.0 == ["prepare:1", "fallback:1"])
    let interrupted = exercise(["1":"Operator", "2":"Other"], drift: true)
    precondition(interrupted.1 == nil && !interrupted.0.contains("fallback:2"))
}
