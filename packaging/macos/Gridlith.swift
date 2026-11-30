// SPDX-License-Identifier: Apache-2.0
import AppKit
import Security

// URLComponents can expose an IPv6 literal with or without URI brackets.
func isLoopbackHost(_ host: String) -> Bool {
    host == "127.0.0.1" || host == "[::1]" || host == "::1"
}

struct Settings: Codable {
    let origin: String
    let companyId: String
    let projectId: String
    let issueId: String
    let userId: String
    let docsUrl: String?
    let companyPrefix: String?
    let interactionId: String?

    func validate() throws {
        guard let u = URLComponents(string: origin), let name = u.host, !name.isEmpty,
              u.user == nil, u.password == nil, u.query == nil, u.fragment == nil,
              u.path.isEmpty, u.scheme == "https" || (u.scheme == "http" && isLoopbackHost(name)),
              ([companyId, projectId, issueId] + [companyPrefix, interactionId].compactMap { $0 }).allSatisfy({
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

final class Launcher: NSObject, NSApplicationDelegate {
    let status = NSTextField(wrappingLabelWithString: "Starting…")
    let deviceMessage = NSTextField(wrappingLabelWithString: "")
    lazy var deviceButton = button("Connect Push 2", #selector(toggleDevice))
    lazy var deviceMenuItem = NSMenuItem(title: deviceButton.title, action: #selector(toggleDevice), keyEquivalent: "")
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 540, height: 550),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
    let origin = NSTextField(string: "http://127.0.0.1:3100")
    let company = NSTextField()
    let project = NSTextField()
    let issue = NSTextField()
    let viewer = NSTextField()
    var imported: Settings?
    let document = NSTextField()
    let key = NSSecureTextField()
    var menuItem: NSStatusItem!
    var host: Process?
    var nextStart: (() -> Void)?
    var exiting = false
    var pairingRequests = 0
    func button(_ title: String, _ action: Selector) -> NSButton {
        NSButton(title: title, target: self, action: action)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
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
        let controls = NSStackView(views: [button("Open matrix", #selector(openMatrix)),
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
        document.placeholderString = "Optional HTTPS link"
        key.placeholderString = "Leave blank to use this project’s saved key"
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
        menuItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        menuItem.button?.title = "Gridlith"
        let menu = NSMenu()
        menu.autoenablesItems = false
        for (title, action) in [("Open matrix",#selector(openMatrix)),("Settings",#selector(show)),
                                ("Quit Gridlith",#selector(NSApplication.terminate(_:)))] {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = title == "Quit Gridlith" ? NSApp : self
        }
        deviceMenuItem.target = self
        menu.insertItem(deviceMenuItem, at: 2)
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

    func settings() throws -> Settings {
        var normalized = origin.stringValue
        if normalized.hasSuffix("/") { normalized.removeLast() }
        let sameProject = imported?.origin == normalized && imported?.companyId == company.stringValue
            && imported?.projectId == project.stringValue
        let s = Settings(origin: normalized, companyId: company.stringValue, projectId: project.stringValue,
                         issueId: issue.stringValue, userId: viewer.stringValue,
                         docsUrl: document.stringValue.isEmpty ? nil : document.stringValue,
                         companyPrefix: sameProject ? imported?.companyPrefix : nil,
                         interactionId: sameProject && imported?.issueId == issue.stringValue ? imported?.interactionId : nil)
        try s.validate()
        return s
    }

    func populate(_ s: Settings) {
        imported = s
        origin.stringValue = s.origin; company.stringValue = s.companyId
        project.stringValue = s.projectId; issue.stringValue = s.issueId; viewer.stringValue = s.userId
        document.stringValue = s.docsUrl ?? ""; key.stringValue = ""
    }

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
            populate(s)
            _ = try settings()
            status.stringValue = "Check the imported settings, then open the project."
        } catch { status.stringValue = "Could not import project settings. Check the origin and source identifiers." }
    }

    @objc func real() {
        do {
            let s = try settings()
            let token = key.stringValue.isEmpty ? try Vault.load(s.account) : key.stringValue
            if !key.stringValue.isEmpty { try Vault.save(token, account: s.account); key.stringValue = "" }
            try s.save()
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
    @objc func openMatrix() {
        guard let p = host, p.isRunning, pairingRequests >= 0 else { return }
        pairingRequests += 1
        kill(p.processIdentifier, SIGUSR1)
    }
    func start(settings: Settings?, token: String?) {
        guard let resources = Bundle.main.resourceURL else { return }
        let proc = Process()
        let pipe = Pipe()
        let runtime = resources.appendingPathComponent("runtime")
        proc.executableURL = resources.appendingPathComponent("bin/node")
        proc.arguments = ["packages/reference-ui/review/server.mjs"]
        proc.currentDirectoryURL = runtime
        var env = ["PATH":"/usr/bin:/bin:/usr/sbin:/sbin", "HOME":NSHomeDirectory(),
                   "TMPDIR":NSTemporaryDirectory(), "GRIDLITH_DEVICE_HELPER":resources.appendingPathComponent("bin/gridlith-push2-device").path]
        if settings != nil { env["GRIDLITH_REVIEW_CONFIG"] = Settings.file.path }
        if let token { env["PAPERCLIP_READ_TOKEN"] = token }
        proc.environment = env
        proc.standardOutput = pipe
        proc.standardInput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        pairingRequests = -1
        updateDevice(state: nil, message: "")
        status.stringValue = "Starting " + (settings == nil ? "demo…" : "Paperclip project…")
        proc.terminationHandler = { p in DispatchQueue.main.async {
            guard self.host === p else { return }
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
        DispatchQueue.global(qos: .utility).async {
            var pending = Data()
            while true {
                let chunk = pipe.fileHandleForReading.availableData
                if chunk.isEmpty { break }
                pending.append(chunk)
                while let end = pending.firstIndex(of: 10) {
                    let line = Data(pending[..<end])
                    pending.removeSubrange(...end)
                    DispatchQueue.main.async { self.receive(line, from: proc, demo: settings == nil) }
                }
                if pending.count > 65536 { return }
            }
        }
    }

    func receive(_ line: Data, from proc: Process, demo: Bool) {
        guard host === proc, proc.isRunning,
              let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { return }
        if let url = object["url"] as? String, let address = URL(string: url),
           address.scheme == "http", address.host == "127.0.0.1", address.port != nil,
           address.user == nil, address.password == nil {
            if pairingRequests == 0 { return }
            pairingRequests = max(0, pairingRequests - 1)
            status.stringValue = demo ? "Demo running" : "Paperclip project running"
            NSWorkspace.shared.open(address)
        }
        if let message = object["deviceStatus"] as? String {
            updateDevice(state: object["deviceState"] as? String, message: message)
        }
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let p = host, p.isRunning else { return .terminateNow }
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
    try Vault.save(token, account: settings.account)
    try settings.save()
    UserDefaults.standard.set(true, forKey: "startPaperclip")
    UserDefaults.standard.synchronize()
}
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
