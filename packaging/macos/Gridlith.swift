// SPDX-License-Identifier: Apache-2.0
import AppKit
import OSLog
import Security
import CryptoKit

// URLComponents can expose an IPv6 literal with or without URI brackets.
func isLoopbackHost(_ host: String) -> Bool {
    host == "127.0.0.1" || host == "[::1]" || host == "::1"
}

struct Settings: Codable {
    let origin: String
    let companyId: String
    let projectId: String
    let issueId: String?
    let userId: String
    let docsUrl: String?
    let companyPrefix: String?
    let interactionId: String?
    var scope: String? = nil

    func validate() throws {
        switch scope {
        case nil where issueId != nil: break
        case "project" where issueId == nil && interactionId == nil: break
        default: throw LauncherError.message("Choose a single issue or the project review queue.")
        }
        guard let u = URLComponents(string: origin), let name = u.host, !name.isEmpty,
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil,
              u.path.isEmpty, u.scheme == "https" || (u.scheme == "http" && isLoopbackHost(name)),
              ([companyId, projectId] + [issueId, companyPrefix, interactionId].compactMap { $0 }).allSatisfy({
                  $0.range(of: #"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}\z"#, options: .regularExpression) != nil
              }),
              !userId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, userId.utf16.count <= 256,
              userId.unicodeScalars.allSatisfy({ !CharacterSet.controlCharacters.contains($0) }) else {
            throw LauncherError.message("Enter a Paperclip origin and valid source identifiers. Use HTTPS or literal loopback HTTP.")
        }
        if let url = docsUrl {
            guard let d = URLComponents(string: url), d.scheme == "https", d.host != nil,
                  d.user == nil, d.password == nil else {
                throw LauncherError.message("The project document needs a valid HTTPS URL.")
            }
        }
    }

    static var file: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Gridlith/project.json")
    }

    func save() throws {
        try FileManager.default.createDirectory(at: Self.file.deletingLastPathComponent(),
            withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(self).write(to: Self.file, options: .atomic)
    }

    var account: String {
        [origin, companyId, userId].map { "\($0.utf8.count):\($0)" }.joined()
    }
}

enum LauncherError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        switch self { case .message(let text): return text }
    }
}

enum Vault {
    static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.gridlith.operator.paperclip",
         kSecAttrAccount as String: account]
    }

    static func load(_ account: String) throws -> String {
        var q = query(account)
        q[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        guard status == errSecSuccess, let bytes = item as? Data,
              let token = String(data: bytes, encoding: .utf8), !token.isEmpty else {
            throw LauncherError.message(status == errSecItemNotFound
                ? "Enter a viewer key for this Paperclip project."
                : "Keychain could not read the viewer key (\(status)).")
        }
        return token
    }

    static func save(_ value: String, account: String) throws {
        let q = query(account)
        let data = Data(value.utf8)
        var insert = q
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        var status = SecItemAdd(insert as CFDictionary, nil)
        if status == errSecDuplicateItem {
            status = SecItemUpdate(q as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        }
        guard status == errSecSuccess else {
            throw LauncherError.message("Keychain could not save the viewer key (\(status)).")
        }
    }
}

struct LocalViewerKey {
    let home: URL
    let name: String
    static let directory = ".gridlith-viewer-keys"
    static let failure = LauncherError.message("Cannot use the local viewer key. Check ~/.gridlith-viewer-keys (0700) and its owner-only key files (0600), or enter a replacement key.")
    static let maxBytes = 8192 * 4

    static func validToken(_ value: String) -> Bool {
        !value.isEmpty && value.utf16.count <= 8192 && !value.unicodeScalars.contains {
            CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0)
        }
    }

    init(_ settings: Settings, home: URL = FileManager.default.homeDirectoryForCurrentUser) throws {
        try settings.validate()
        guard var parts = URLComponents(string: settings.origin),
              let host = parts.host?.lowercased() else { throw Self.failure }
        parts.host = host
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) {
            parts.port = nil
        }
        guard let origin = parts.string else { throw Self.failure }
        let identity = [origin, settings.companyId, settings.projectId, settings.userId]
            .map { "\($0.utf8.count):\($0)" }.joined()
        name = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
        self.home = home
    }

    var preference: String { "localViewerKey." + name }

    private func withDirectory<T>(create: Bool, ifMissing: (() -> T)? = nil, _ body: (Int32) throws -> T) throws -> T {
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        let parent = open(home.path, flags)
        guard parent >= 0 else { throw Self.failure }
        defer { close(parent) }
        if create && mkdirat(parent, Self.directory, 0o700) != 0 && errno != EEXIST { throw Self.failure }
        let dir = openat(parent, Self.directory, flags)
        guard dir >= 0 else {
            if errno == ENOENT, let ifMissing { return ifMissing() }
            throw Self.failure
        }
        defer { close(dir) }
        var info = stat()
        guard fstat(dir, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o7777 == 0o700 else {
            throw Self.failure
        }
        return try body(dir)
    }

    private func validFile(_ info: stat) -> Bool {
        info.st_mode & S_IFMT == S_IFREG && info.st_uid == getuid() &&
            info.st_mode & 0o7777 == 0o600 && info.st_nlink == 1 &&
            info.st_size > 0 && info.st_size <= Self.maxBytes
    }

    private func inspect(_ dir: Int32, allowMissing: Bool = false) throws {
        var info = stat()
        if fstatat(dir, name, &info, AT_SYMLINK_NOFOLLOW) != 0 {
            if allowMissing && errno == ENOENT { return }
            throw Self.failure
        }
        guard validFile(info) else { throw Self.failure }
    }

    func load() throws -> String {
        try withDirectory(create: false) { dir in
            let fd = openat(dir, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
            guard fd >= 0 else { throw Self.failure }
            let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            defer { try? file.close() }
            var info = stat()
            guard fstat(fd, &info) == 0, validFile(info),
                  let data = try file.read(upToCount: Self.maxBytes + 1), data.count == info.st_size,
                  let value = String(data: data, encoding: .utf8), Self.validToken(value) else { throw Self.failure }
            return value
        }
    }

    func save(_ token: String) throws {
        let bytes = Data(token.utf8)
        guard Self.validToken(token), bytes.count <= Self.maxBytes else { throw Self.failure }
        try withDirectory(create: true) { dir in
            try inspect(dir, allowMissing: true)
            let temp = UUID().uuidString
            let fd = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
            guard fd >= 0 else { throw Self.failure }
            let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            defer { try? file.close(); unlinkat(dir, temp, 0) }
            try file.write(contentsOf: bytes)
            try file.synchronize()
            guard renameat(dir, temp, dir, name) == 0 else { throw Self.failure }
        }
    }

    func remove() throws {
        try withDirectory(create: false, ifMissing: {}) { dir in
            try inspect(dir, allowMissing: true)
            guard unlinkat(dir, name, 0) == 0 || errno == ENOENT else { throw Self.failure }
        }
    }

    func resolve(useLocal: Bool, entered: String, defaults: UserDefaults = .standard,
                 readKeychain: () throws -> String, saveKeychain: (String) throws -> Void) throws -> String {
        let wasLocal = defaults.bool(forKey: preference)
        let token: String
        if !entered.isEmpty { token = entered }
        else if wasLocal { token = try load() }
        else { token = try readKeychain() }
        guard Self.validToken(token) else { throw LauncherError.message("Enter a valid viewer key without whitespace.") }
        if useLocal {
            if !wasLocal || !entered.isEmpty { try save(token) }
            if !wasLocal { defaults.set(true, forKey: preference) }
        } else {
            if wasLocal || !entered.isEmpty { try saveKeychain(token) }
            if wasLocal {
                try remove()
                defaults.removeObject(forKey: preference)
            }
        }
        return token
    }
}

// A wake during an older metadata read needs a new read before notifying the host.
struct WakeRefresh {
    enum Action { case none, collectAgain, notifyHost }
    private(set) var pending: UUID?
    mutating func request() { pending = UUID() }
    mutating func finish(_ ticket: UUID?) -> Action {
        guard let pending else { return .none }
        guard pending == ticket else { return .collectAgain }
        self.pending = nil
        return .notifyHost
    }
}

final class Launcher: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    let status = NSTextField(wrappingLabelWithString: "Starting…")
    let controlHealth = NSTextField(labelWithString: "")
    let deviceMessage = NSTextField(wrappingLabelWithString: "")
    lazy var deviceButton = button("Connect Push 2", #selector(toggleDevice))
    lazy var deviceMenuItem = NSMenuItem(title: deviceButton.title, action: #selector(toggleDevice), keyEquivalent: "")
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 635),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    let origin = NSTextField(string: "http://127.0.0.1:3100")
    let company = NSTextField()
    let project = NSTextField()
    let issue = NSTextField()
    lazy var projectQueue = NSButton(checkboxWithTitle: "Open the project-wide review queue",
                                      target: self, action: #selector(scopeChanged))
    let viewer = NSTextField()
    var imported: Settings?
    let document = NSTextField()
    let key = NSSecureTextField()
    var hasPendingStorageChoice = false
    lazy var localKey = NSButton(checkboxWithTitle: "Store key as plaintext in a private file on this Mac", target: self, action: #selector(storageChoiceChanged))
    var menuItem: NSStatusItem!
    let reviewBrowser = ReviewBrowser()
    let chatWindow = ChatFocusWindow()
    lazy var replyComposer = ReplyComposer()
    let draftWrites = DispatchQueue(label: "dev.gridlith.operator.draft-writes")
    var hostInput: FileHandle?
    var host: Process?
    var activityTimer: Timer?
    var activityWorker: Process?
    var wakeRefresh = WakeRefresh()
    var nextStart: (() -> Void)?
    var exiting = false
    var pairingRequests = 0
    var openRowManager = false
    func button(_ title: String, _ action: Selector) -> NSButton {
        NSButton(title: title, target: self, action: action)
    }

    @objc func refreshAfterWake(_ notification: Notification) {
        guard let proc = host else { return }
        if let activityTimer {
            wakeRefresh.request()
            activityTimer.fire()
        } else {
            sendToHost(["refreshActivity": true], for: proc)
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(refreshAfterWake(_:)),
                                                         name: NSWorkspace.didWakeNotification, object: nil)
        updateControlHealth()
        window.title = "Gridlith"
        window.isReleasedWhenClosed = false
        let body = NSStackView()
        body.orientation = .vertical
        body.alignment = .leading
        body.spacing = 12
        body.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
        let heading = NSTextField(labelWithString: "Session matrix")
        heading.font = .boldSystemFont(ofSize: 23)
        body.addArrangedSubview(heading)
        body.addArrangedSubview(status)
        deviceMessage.preferredMaxLayoutWidth = 490
        deviceMessage.widthAnchor.constraint(equalToConstant: 490).isActive = true
        body.addArrangedSubview(deviceMessage)
        body.addArrangedSubview(NSStackView(views: [controlHealth, button("Accessibility settings…", #selector(accessibilitySettings))]))
        let controls = NSStackView(views: [button("Open matrix", #selector(openMatrix)), button("Manage rows…", #selector(manageRows)),
            deviceButton, button("Use demo", #selector(demo))])
        body.addArrangedSubview(controls)
        let fields: [(String,NSTextField)] = [("Paperclip origin",origin),("Company ID",company),
            ("Project ID",project),("Issue ID",issue),("Viewer user ID",viewer),("Project document URL",document),("Viewer key",key)]
        let grid = NSGridView(views: fields.map { [NSTextField(labelWithString: $0.0), $0.1] })
        grid.rowSpacing = 8
        grid.columnSpacing = 12
        grid.column(at: 0).xPlacement = .trailing
        origin.widthAnchor.constraint(equalToConstant: 295).isActive = true
        body.addArrangedSubview(grid)
        body.addArrangedSubview(projectQueue)
        for field in [origin, company, project, viewer] { field.delegate = self }
        document.placeholderString = "Optional HTTPS link"
        key.placeholderString = "Leave blank to use this project’s saved key"
        body.addArrangedSubview(localKey)
        body.addArrangedSubview(NSStackView(views: [button("Import project settings…", #selector(importSettings)),
            button("Open Paperclip project", #selector(real))]))
        window.contentView = body
        window.center()
        let appMenu = NSMenu()
        let appEntry = appMenu.addItem(withTitle: "Gridlith", action: nil, keyEquivalent: "")
        let commands = NSMenu()
        commands.addItem(withTitle: "Quit Gridlith", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appEntry.submenu = commands
        let edit = appMenu.addItem(withTitle: "Edit", action: nil, keyEquivalent: "")
        edit.submenu = NSMenu(title: "Edit")
        for (title, action, shortcut) in [("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")] {
            edit.submenu?.addItem(withTitle: title, action: Selector(action), keyEquivalent: shortcut)
        }
        NSApp.mainMenu = appMenu
        menuItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = menuItem.button {
            if let url = Bundle.main.url(forResource: "gridlith", withExtension: "svg",
                                         subdirectory: "runtime/packages/reference-ui/brand"),
               let mark = NSImage(contentsOf: url) {
                mark.size = NSSize(width: 18, height: 18)
                mark.isTemplate = true
                button.image = mark
            } else {
                button.title = "G"
            }
            button.setAccessibilityLabel("Gridlith")
            button.toolTip = "Gridlith"
        }
        let menu = NSMenu()
        menu.autoenablesItems = false
        for (title, action) in [("Open matrix",#selector(openMatrix)),("Manage rows…",#selector(manageRows)),("Settings",#selector(show)),
                                ("Quit Gridlith",#selector(NSApplication.terminate(_:)))] {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = title == "Quit Gridlith" ? NSApp : self
        }
        deviceMenuItem.target = self
        menu.insertItem(deviceMenuItem, at: 3)
        updateDevice(state: nil, message: "")
        menuItem.menu = menu
        if let data = try? Data(contentsOf: Settings.file),
           let s = try? JSONDecoder().decode(Settings.self, from: data) {
            populate(s)
        }
        show()
        if UserDefaults.standard.bool(forKey: "startPaperclip") { real() } else { demo() }
    }

    @objc func show() { NSApp.activate(ignoringOtherApps: true); window.makeKeyAndOrderFront(nil) }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        show(); return true
    }
    @objc func demo() {
        UserDefaults.standard.set(false, forKey: "startPaperclip")
        replace { self.start(settings: nil, token: nil) }
    }

    func settings(storageScopeOnly: Bool = false) throws -> Settings {
        var normalized = origin.stringValue
        if normalized.hasSuffix("/") { normalized.removeLast() }
        let sameProject = imported?.origin == normalized && imported?.companyId == company.stringValue
            && imported?.projectId == project.stringValue
        let queue = projectQueue.state == .on && !storageScopeOnly
        let s = Settings(origin: normalized, companyId: company.stringValue, projectId: project.stringValue,
                         issueId: queue ? nil : (storageScopeOnly ? "scope" : issue.stringValue), userId: viewer.stringValue,
                         docsUrl: storageScopeOnly || document.stringValue.isEmpty ? nil : document.stringValue,
                         companyPrefix: !storageScopeOnly && sameProject ? imported?.companyPrefix : nil,
                         interactionId: !storageScopeOnly && !queue && sameProject && imported?.issueId == issue.stringValue ? imported?.interactionId : nil,
                         scope: queue ? "project" : nil)
        try s.validate()
        return s
    }

    @objc func scopeChanged() { issue.isEnabled = projectQueue.state == .off }

    func populate(_ s: Settings) {
        imported = s
        origin.stringValue = s.origin; company.stringValue = s.companyId
        project.stringValue = s.projectId; issue.stringValue = s.issueId ?? ""; viewer.stringValue = s.userId
        projectQueue.state = s.scope == "project" ? .on : .off
        scopeChanged()
        document.stringValue = s.docsUrl ?? ""; key.stringValue = ""
        hasPendingStorageChoice = false
        updateStorageChoice()
    }

    @objc func storageChoiceChanged() { hasPendingStorageChoice = true }

    func updateStorageChoice() {
        guard !hasPendingStorageChoice else { return }
        localKey.state = (try? LocalViewerKey(settings(storageScopeOnly: true))).map { UserDefaults.standard.bool(forKey: $0.preference) } == true ? .on : .off
    }

    func controlTextDidChange(_ notification: Notification) { updateStorageChoice() }

    @objc func importSettings() {
        let panel = NSOpenPanel()
        panel.title = "Choose project settings JSON"
        panel.canChooseDirectories = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
            guard info.isRegularFile == true, let size = info.fileSize, size <= 65536 else {
                throw LauncherError.message("Choose a small project settings JSON file.")
            }
            let s = try JSONDecoder().decode(Settings.self, from: Data(contentsOf: url))
            try s.validate()
            populate(s)
            status.stringValue = "Check the imported settings, then open the project."
        } catch { status.stringValue = "Could not import project settings. Check the origin and source identifiers." }
    }

    @objc func real() {
        do {
            let s = try settings()
            let store = try LocalViewerKey(s)
            let token = try store.resolve(useLocal: localKey.state == .on, entered: key.stringValue,
                readKeychain: { try Vault.load(s.account) }, saveKeychain: { try Vault.save($0, account: s.account) })
            key.stringValue = ""
            try s.save()
            hasPendingStorageChoice = false
            UserDefaults.standard.set(true, forKey: "startPaperclip")
            replace { self.start(settings: s, token: token) }
        } catch { status.stringValue = error.localizedDescription }
    }

    func replace(_ launch: @escaping () -> Void) {
        if let proc = host {
            nextStart = launch
            if proc.isRunning { proc.terminate() }
        } else { launch() }
    }

    @objc func accessibilitySettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
    }

    func applicationDidBecomeActive(_ notification: Notification) { updateControlHealth() }

    func updateControlHealth() {
        let posted = CGPreflightPostEventAccess()
        let trusted = AXIsProcessTrusted()
        let wispr = !NSRunningApplication.runningApplications(withBundleIdentifier: "com.electron.wispr-flow").isEmpty
        let message = "Mac input: " + (posted ? "allowed" : "permission needed") + "  ·  Wispr: " + (wispr ? "running" : "closed")
        if controlHealth.stringValue != message {
            controlHealth.stringValue = message
            Logger(subsystem: "dev.gridlith.operator", category: "controls").notice(
                "postEvents=\(posted, privacy: .public) accessibility=\(trusted, privacy: .public) wisprRunning=\(wispr, privacy: .public)")
        }
    }

    func finishActivityRefresh(for proc: Process, ticket: UUID?) {
        guard host === proc, proc.isRunning else { return }
        switch wakeRefresh.finish(ticket) {
        case .none: break
        case .collectAgain: activityTimer?.fire()
        case .notifyHost: sendToHost(["refreshActivity": true], for: proc)
        }
    }

    func startActivityRefresh(for host: Process, settings: Settings, resources: URL) {
        let directory = Settings.file.deletingLastPathComponent()
        let scope = ["origin": settings.origin, "companyId": settings.companyId,
                     "projectId": settings.projectId, "userId": settings.userId]
        guard let data = try? JSONEncoder().encode(scope),
              let scopeJSON = String(data: data, encoding: .utf8) else { return }
        let timer = Timer(timeInterval: 15, repeats: true) { [weak self, weak host] _ in
            guard let self, let host, self.host === host, host.isRunning,
                  self.activityWorker == nil else { return }
            let ticket = self.wakeRefresh.pending
            guard FileManager.default.fileExists(atPath: directory.appendingPathComponent("external-chats.json").path) else {
                self.finishActivityRefresh(for: host, ticket: ticket)
                return
            }
            let worker = Process()
            worker.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
            worker.arguments = ["-B", resources.appendingPathComponent("chat-sources/refresh.py").path,
                                "--directory", directory.path, "--scope-json", scopeJSON]
            worker.environment = ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin", "PYTHONNOUSERSITE": "1"]
            worker.standardOutput = FileHandle.nullDevice
            worker.standardError = FileHandle.nullDevice
            worker.terminationHandler = { [weak self, weak host] finished in
                DispatchQueue.main.async {
                    guard let self, let host, self.activityWorker === finished else { return }
                    self.activityWorker = nil
                    self.finishActivityRefresh(for: host, ticket: ticket)
                }
            }
            self.activityWorker = worker
            do { try worker.run() }
            catch {
                self.activityWorker = nil
                self.finishActivityRefresh(for: host, ticket: ticket)
            }
        }
        activityTimer = timer
        RunLoop.main.add(timer, forMode: .common)
        timer.fire()
    }

    func sendToHost(_ object: [String:Any], for proc: Process) {
        guard host === proc, proc.isRunning, let input = hostInput,
              let data = try? JSONSerialization.data(withJSONObject: object) else { return }
        draftWrites.async { try? input.write(contentsOf: data + Data([10])) }
    }

    func updateDevice(state: String?, message: String) {
        let action: String
        switch state {
        case "connected": action = "Release Push 2"
        case "waiting": action = "Stop looking for Push 2"
        case "error": action = "Retry Push 2"
        case "released": action = "Connect Push 2"
        default:
            deviceMessage.stringValue = message
            deviceButton.isEnabled = false
            deviceMenuItem.isEnabled = false
            return
        }
        deviceMessage.stringValue = message
        deviceButton.title = action
        deviceMenuItem.title = action
        deviceButton.isEnabled = true
        deviceMenuItem.isEnabled = true
    }

    @objc func toggleDevice() {
        guard let p = host, p.isRunning, pairingRequests >= 0 else { return }
        kill(p.processIdentifier, SIGUSR2)
    }
    @objc func manageRows() {
        guard let p = host, p.isRunning, pairingRequests >= 0 else { return }
        openRowManager = true
        openMatrix()
    }
    @objc func openMatrix() {
        guard let p = host, p.isRunning, pairingRequests == 0 else { return }
        pairingRequests += 1
        kill(p.processIdentifier, SIGUSR1)
    }
    func start(settings: Settings?, token: String?) {
        guard let resources = Bundle.main.resourceURL else { return }
        let proc = Process()
        let pipe = Pipe(), input = Pipe()
        let runtime = resources.appendingPathComponent("runtime")
        proc.executableURL = resources.appendingPathComponent("bin/node")
        proc.arguments = ["packages/reference-ui/review/server.mjs"]
        proc.currentDirectoryURL = runtime
        var env = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "HOME":NSHomeDirectory(),
                   "TMPDIR":NSTemporaryDirectory(), "GRIDLITH_DEVICE_HELPER":resources.appendingPathComponent("bin/gridlith-push2-device").path]
        if settings != nil { env["GRIDLITH_REVIEW_CONFIG"] = Settings.file.path }
        if let token { env["PAPERCLIP_READ_TOKEN"] = token }
        env["GRIDLITH_MAC_CONTROLS"] = "1"
        proc.environment = env
        proc.standardOutput = pipe
        proc.standardInput = input
        proc.standardError = FileHandle.nullDevice
        openRowManager = false
        pairingRequests = -1
        updateDevice(state: nil, message: "")
        status.stringValue = "Starting " + (settings == nil ? "demo…" : "Paperclip project…")
        proc.terminationHandler = { p in DispatchQueue.main.async {
            guard self.host === p else { return }
            self.reviewBrowser.reset()
            self.chatWindow.reset()
            self.replyComposer.reset()
            if let input = self.hostInput { self.draftWrites.async { try? input.close() } }
            self.activityTimer?.invalidate()
            self.activityTimer = nil
            self.wakeRefresh = WakeRefresh()
            if self.activityWorker?.isRunning == true { self.activityWorker?.terminate() }
            self.activityWorker = nil
            self.hostInput = nil
            self.host = nil
            self.updateDevice(state: nil, message: "")
            if self.exiting { NSApp.reply(toApplicationShouldTerminate: true); return }
            self.status.stringValue = "Session stopped (\(p.terminationStatus)). Check source settings or select Use demo."
            let launch = self.nextStart
            self.nextStart = nil
            launch?()
        } }
        do { try proc.run() } catch { status.stringValue = "Could not launch bundled Gridlith runtime."; return }
        host = proc
        _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        hostInput = input.fileHandleForWriting
        if let settings, settings.scope == "project" {
            startActivityRefresh(for: proc, settings: settings, resources: resources)
        }
        let feedback: (String) -> Void = { [weak self, weak proc] message in
            guard let self, let proc, self.host === proc, proc.isRunning else { return }
            self.status.stringValue = message
            self.sendToHost(["handsfreeStatus": ["message": message]], for: proc)
        }
        reviewBrowser.report = feedback
        chatWindow.report = feedback
        replyComposer.report = feedback
        replyComposer.changed = { [weak self, weak proc] id, url, key, text in
            guard let self, let proc else { return }
            self.sendToHost(["draft": ["id":id, "url":url, "key":key, "text":text]], for: proc)
        }
        DispatchQueue.global(qos: .utility).async {
            var pending = Data()
            while true {
                let chunk = pipe.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                pending.append(chunk)
                while let end = pending.firstIndex(of: 10) {
                    let line = Data(pending[..<end])
                    pending.removeSubrange(...end)
                    DispatchQueue.main.async { self.receive(line, from: proc, settings: settings) }
                }
                if pending.count > 65536 { return }
            }
        }
    }

    private func chromeIsDefault(for url: URL) -> Bool {
        guard let app = NSWorkspace.shared.urlForApplication(toOpen: url) else { return false }
        return Bundle(url: app)?.bundleIdentifier == "com.google.Chrome"
    }

    func receive(_ line: Data, from proc: Process, settings: Settings?) {
        guard host === proc, proc.isRunning,
              let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { return }
        if let url = object["url"] as? String, let address = URL(string: url),
           address.scheme == "http", address.host == "127.0.0.1", address.port != nil,
           address.user == nil, address.password == nil {
            if pairingRequests == 0 { return }
            pairingRequests = max(0, pairingRequests - 1)
            status.stringValue = settings == nil ? "Demo running" : "Paperclip project running"
            var parts = URLComponents(url: address, resolvingAgainstBaseURL: false)
            if openRowManager { parts?.queryItems = [URLQueryItem(name: "manageRows", value: "1")] }
            openRowManager = false
            if let url = parts?.url { NSWorkspace.shared.open(url) }
        }
        if let raw = object["focusUrl"] as? String {
            if let thread = codexThreadURL(raw) {
                chatWindow.focus(thread)
            } else if let chat = chatWebURL(raw) { reviewBrowser.focus(chat) } else if let review = GitHubReview(raw) { reviewBrowser.focus(review.url) }
            else if let url = paperclipIssueURL(raw, origin: settings?.origin) {
                if chromeIsDefault(for: url) { reviewBrowser.focus(url) }
                else { reviewBrowser.reset(); NSWorkspace.shared.open(url) }
            }
        }
        if let raw = object["closeFocusUrl"] as? String {
            if let thread = codexThreadURL(raw) { chatWindow.close(thread) }
            else if let chat = chatWebURL(raw) { reviewBrowser.close(chat) }
            else if let review = GitHubReview(raw) { reviewBrowser.close(review.url) }
            else if let url = paperclipIssueURL(raw, origin: settings?.origin) {
                if chromeIsDefault(for: url) { reviewBrowser.close(url) }
                else { reviewBrowser.report("Close tab is available for Paperclip in Google Chrome.") }
            }
        }
        if let scroll = object["pageScroll"] as? [String: Any], let raw = scroll["url"] as? String,
           let review = GitHubReview(raw), let delta = scroll["delta"] as? Int {
            reviewBrowser.move(review, delta: delta)
        }
        if let record = object["record"] as? [String: Any], let id = record["id"] as? String,
           let key = record["key"] as? String, !id.isEmpty, !key.isEmpty, key.utf8.count <= 512,
           let raw = record["url"] as? String, let pressed = record["pressed"] as? Bool {
            replyComposer.record(id: id, url: raw, key: key, pressed: pressed, cancelled: record["cancelled"] as? Bool == true, clearDraft: record["clearDraft"] as? Bool == true)
        }
        if let message = object["deviceStatus"] as? String {
            updateDevice(state: object["deviceState"] as? String, message: message)
        }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let p = host, p.isRunning else { return .terminateNow }
        replyComposer.reset()
        exiting = true
        nextStart = nil
        p.terminate()
        return .terminateLater
    }
}

// Provision an operator-designated, local-only project without starting hardware or a provider request.
func provision(_ path: String) throws {
    let fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK)
    guard fd >= 0 else { throw LauncherError.message("Cannot open the local profile.") }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? file.close() }
    var attrs = stat()
    guard fstat(fd, &attrs) == 0, attrs.st_mode & S_IFMT == S_IFREG,
          attrs.st_uid == getuid(), attrs.st_mode & 0o777 == 0o600,
          attrs.st_size >= 0, attrs.st_size <= 65536,
          let data = try file.read(upToCount: 65537), data.count <= 65536 else {
        throw LauncherError.message("Choose an owner-only regular profile file (mode 0600).")
    }
    let settings = try JSONDecoder().decode(Settings.self, from: data)
    try settings.validate()
    guard let host = URLComponents(string: settings.origin)?.host, isLoopbackHost(host),
          let object = try JSONSerialization.jsonObject(with: data) as? [String:Any],
          let token = object["token"] as? String, !token.isEmpty else {
        throw LauncherError.message("Local provisioning requires a loopback origin and viewer key.")
    }
    SecKeychainSetUserInteractionAllowed(false)
    let store = try LocalViewerKey(settings)
    _ = try store.resolve(useLocal: false, entered: token,
        readKeychain: { try Vault.load(settings.account) }, saveKeychain: { try Vault.save($0, account: settings.account) })
    try settings.save()
    UserDefaults.standard.set(true, forKey: "startPaperclip")
    UserDefaults.standard.synchronize()
}
#if GRIDLITH_LOCAL_KEY_TESTS
try verifyLocalViewerStorage()
#else
if CommandLine.arguments.count == 3 {
    let command = CommandLine.arguments[1], path = CommandLine.arguments[2]
    if command == "--check-project-settings" || command == "--provision-local-profile" {
        do {
            if command == "--check-project-settings" {
                let data = try Data(contentsOf: URL(fileURLWithPath: path))
                try JSONDecoder().decode(Settings.self, from: data).validate()
                print("Project settings are valid.")
            } else {
                try provision(path)
                print("Local project configured.")
            }
            exit(0)
        } catch {
            let message = (error as? LauncherError)?.errorDescription ?? "Could not read or save project settings."
            fputs(message + "\n", stderr)
            exit(1)
        }
    }
}

let app = NSApplication.shared
let delegate = Launcher()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()

#endif
