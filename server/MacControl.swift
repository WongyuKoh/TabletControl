import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

enum Failure: String, Error {
    case screen, access, missing, focus, changed, input, navigation, capture
    case cancelled, invalidApp, store, launch, multiple, noWindow
}

struct Selection: Encodable {
    let id: CGWindowID
    let pid: pid_t
    let title: String
    let app: String
}

struct Reply: Encodable {
    let op: String
    var id: String?
    var name: String?
    var windows: [Selection]?
    var jpeg: Data?
    var error: String?

    // 각 응답을 한 번에 기록해 화면과 입력 결과가 섞이지 않도록 한다.
    @MainActor func write() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        var data = try encoder.encode(self)
        data.append(10)
        try FileHandle.standardOutput.write(contentsOf: data)
    }
}

struct Request: Decodable {
    let op: String
    let event: Input?
}

struct Input: Decodable {
    let type: String
    let x, y, dx, dy, toX, toY, duration: Double?
    let key, text: String?

    static let codes: [String: CGKeyCode] = [
        "Enter": 36, "Backspace": 51, "Tab": 48, "Escape": 53,
        "Home": 115, "PageUp": 116, "Delete": 117, "End": 119, "PageDown": 121,
        "ArrowLeft": 123, "ArrowRight": 124, "ArrowDown": 125, "ArrowUp": 126,
    ]

    // 보조키는 고정 조합만 허용하고 클립보드는 선택한 앱이 직접 처리한다.
    static let shortcuts: [String: (code: CGKeyCode, flags: CGEventFlags)] = [
        "copy": (.init(kVK_ANSI_C), .maskCommand),
        "paste": (.init(kVK_ANSI_V), .maskCommand),
        "cut": (.init(kVK_ANSI_X), .maskCommand),
        "selectAll": (.init(kVK_ANSI_A), .maskCommand),
        "undo": (.init(kVK_ANSI_Z), .maskCommand),
        "redo": (.init(kVK_ANSI_Z), [.maskCommand, .maskShift]),
    ]

    static func point(_ x: Double?, _ y: Double?, in rect: CGRect) throws -> CGPoint {
        guard let x, let y, (0...1).contains(x), (0...1).contains(y) else { throw Failure.input }
        // 오른쪽·아래쪽의 1.0도 창 안쪽 마지막 포인트를 가리킨다.
        return CGPoint(x: rect.minX + min(x * rect.width, rect.width - 1),
                       y: rect.minY + min(y * rect.height, rect.height - 1))
    }

    // 웹 wheel의 양수는 아래·오른쪽, CGEvent는 위·왼쪽이다.
    func wheel() throws -> (Int32, Int32) {
        guard let dy, let dx, abs(dy) <= 10_000, abs(dx) <= 10_000 else { throw Failure.input }
        return (Int32(-dy.rounded()), Int32(-dx.rounded()))
    }

    // 짧은 UTF-16 묶음으로 보내되 서로게이트 쌍은 나누지 않는다.
    func chunks() throws -> [[UniChar]] {
        guard let text, (1...1024).contains(text.utf16.count) else { throw Failure.input }
        var parts = [[UniChar]]()
        var part = [UniChar]()
        for scalar in text.unicodeScalars {
            guard scalar.properties.generalCategory != .control,
                  !(0x2028...0x2029).contains(scalar.value),
                  !(0xf700...0xf8ff).contains(scalar.value) else { throw Failure.input }
            if part.count + scalar.utf16.count > 20 {
                parts.append(part)
                part = []
            }
            part.append(contentsOf: scalar.utf16)
        }
        return parts + [part]
    }
}

func checkScreen() throws {
    guard CGPreflightScreenCaptureAccess() else { throw Failure.screen }
}

func checkAccess() throws {
    guard AXIsProcessTrusted(), CGPreflightPostEventAccess() else { throw Failure.access }
}

func shareableWindows() async throws -> [SCWindow] {
    try checkScreen()
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    return content.windows.filter { window in
        guard let app = window.owningApplication, app.processID > 0,
              window.isOnScreen, window.windowLayer == 0, !window.frame.isEmpty else { return false }
        return NSRunningApplication(processIdentifier: app.processID)?.activationPolicy == .regular
    }
}

// 사용자가 고른 로컬 앱 번들만 허용한다. 등록 후 경로나 앱이 바뀌면 다시 선택해야 한다.
struct LocalApp: Codable, Equatable {
    let path: String
    let bundleID: String
    let fileNumber: UInt64

    init(_ selection: URL) throws {
        let url = selection.resolvingSymlinksInPath()
        let files = FileManager.default
        guard selection.isFileURL, selection.pathExtension.lowercased() == "app",
              url.pathExtension.lowercased() == "app",
              try url.resourceValues(forKeys: [.volumeIsLocalKey]).volumeIsLocal == true,
              let number = try files.attributesOfItem(atPath: url.path)[.systemFileNumber] as? UInt64,
              let bundle = Bundle(url: url), let id = bundle.bundleIdentifier, !id.isEmpty,
              bundle.infoDictionary?["CFBundlePackageType"] as? String == "APPL",
              let executable = bundle.executableURL?.resolvingSymlinksInPath(),
              executable.path.hasPrefix(url.path + "/"), files.isExecutableFile(atPath: executable.path),
              try executable.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
        else { throw Failure.invalidApp }
        path = url.path
        bundleID = id
        fileNumber = number
    }

    func matches(_ url: URL?, _ identifier: String?) -> Bool {
        identifier == bundleID && url?.resolvingSymlinksInPath().path == path
    }
}

struct AppRegistry {
    let directory: URL
    init(directory: URL = .applicationSupportDirectory.appending(path: "TabletControl/Apps")) {
        self.directory = directory
    }

    private func isPrivate(_ url: URL, type: FileAttributeType) -> Bool {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              attrs[.type] as? FileAttributeType == type,
              attrs[.ownerAccountID] as? UInt32 == geteuid(),
              let permissions = attrs[.posixPermissions] as? Int else { return false }
        return permissions & 0o077 == 0
    }

    func save(_ selection: URL) throws -> String {
        guard let app = try? LocalApp(selection) else { throw Failure.invalidApp }
        let files = FileManager.default
        let id = UUID().uuidString.lowercased()
        do {
            try files.createDirectory(at: directory, withIntermediateDirectories: true,
                                      attributes: [.posixPermissions: 0o700])
            let file = directory.appending(path: id)
            guard isPrivate(directory, type: .typeDirectory),
                  files.createFile(atPath: file.path, contents: try JSONEncoder().encode(app),
                                   attributes: [.posixPermissions: 0o600]) else { throw Failure.store }
        } catch { throw Failure.store }
        return id
    }

    func load(_ id: String) throws -> LocalApp {
        guard UUID(uuidString: id)?.uuidString.lowercased() == id,
              isPrivate(directory, type: .typeDirectory) else { throw Failure.invalidApp }
        let file = directory.appending(path: id)
        guard isPrivate(file, type: .typeRegular), let data = try? Data(contentsOf: file),
              let app = try? JSONDecoder().decode(LocalApp.self, from: data),
              (try? LocalApp(URL(fileURLWithPath: app.path))) == app else { throw Failure.invalidApp }
        return app
    }
}

@MainActor
func chooseApp() throws -> Reply {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.applicationBundle]
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = false
    panel.directoryURL = URL(fileURLWithPath: "/Applications")
    panel.message = "연결할 Mac 앱을 선택하세요."
    panel.prompt = "선택"
    app.activate()
    guard panel.runModal() == .OK, let url = panel.url else { throw Failure.cancelled }
    let id = try AppRegistry().save(url)
    return Reply(op: "choose", id: id, name: url.deletingPathExtension().lastPathComponent)
}

// 실행 직후의 임시 창이나 뒤늦게 복원되는 다른 창에 연결하지 않도록 연속 두 번 확인한다.
struct AppWindowPicker {
    let pid: pid_t
    let bundleID: String
    var previous: CGWindowID?

    mutating func select(_ windows: [(id: CGWindowID, pid: pid_t, bundleID: String)]) throws -> CGWindowID? {
        let matches = windows.filter { $0.pid == pid }
        guard matches.allSatisfy({ $0.bundleID == bundleID }) else { throw Failure.invalidApp }
        guard matches.count <= 1 else { throw Failure.multiple }
        let id = matches.first?.id
        defer { previous = id }
        return id == previous ? id : nil
    }
}

@MainActor
func launchApp(_ id: String) async throws -> Session {
    let app = try AppRegistry().load(id)
    try checkScreen()
    try checkAccess()
    let url = URL(fileURLWithPath: app.path)
    guard let owner = try? await NSWorkspace.shared.openApplication(at: url, configuration: .init()),
          owner.processIdentifier > 0, app.matches(owner.bundleURL, owner.bundleIdentifier)
    else { throw Failure.launch }

    var picker = AppWindowPicker(pid: owner.processIdentifier, bundleID: app.bundleID)
    let deadline = ContinuousClock.now + .seconds(12)
    while .now < deadline {
        let windows = try await shareableWindows()
        guard !owner.isTerminated else { throw Failure.noWindow }
        let selected = try picker.select(windows.compactMap { window in
            guard let process = window.owningApplication else { return nil }
            return (window.windowID, process.processID, process.bundleIdentifier)
        })
        if let window = windows.first(where: { $0.windowID == selected }) {
            let session = try Session(window: window, pid: owner.processIdentifier)
            guard session.owner == owner else { throw Failure.invalidApp }
            return session
        }
        try await Task.sleep(for: .milliseconds(400))
    }
    throw Failure.noWindow
}

// CG의 창 번호와 AX 포커스 창을 연결할 때 비공개 AX API를 쓰지 않는다.
struct Window {
    let id: CGWindowID
    let pid: pid_t
    let frame: CGRect
    let layer: Int

    static func visible(only target: CGWindowID? = nil) throws -> [Window] {
        // 캡처 때는 대상 하나만 조회한다. 가림을 검사할 때만 앞뒤 순서가 필요하다.
        let options: CGWindowListOption = target == nil
            ? [.optionOnScreenOnly, .excludeDesktopElements] : .optionIncludingWindow
        guard let rows = CGWindowListCopyWindowInfo(options, target ?? kCGNullWindowID) as? [[String: Any]]
        else { throw Failure.missing }
        return rows.compactMap { row in
            guard row[kCGWindowIsOnscreen as String] as? Bool == true,
                  let id = row[kCGWindowNumber as String] as? CGWindowID,
                  let pid = row[kCGWindowOwnerPID as String] as? pid_t,
                  let layer = row[kCGWindowLayer as String] as? Int,
                  let alpha = row[kCGWindowAlpha as String] as? Double, alpha > 0,
                  let bounds = row[kCGWindowBounds as String] as? [String: Any],
                  let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary),
                  frame.width >= 1, frame.height >= 1 else { return nil }
            return Window(id: id, pid: pid, frame: frame, layer: layer)
        }
    }

    func matches(_ rect: CGRect) -> Bool {
        abs(frame.minX - rect.minX) <= 1 && abs(frame.minY - rect.minY) <= 1 &&
        abs(frame.width - rect.width) <= 1 && abs(frame.height - rect.height) <= 1
    }

    func validate(stack: [Window], focused: CGRect, front: pid_t, hit: Int) throws {
        guard let index = stack.firstIndex(where: { $0.id == id && $0.pid == pid && $0.layer == 0 })
        else { throw Failure.missing }
        guard stack[index].frame == frame else { throw Failure.changed }
        // 같은 앱에 위치·크기가 같은 창이 여럿이면 AX만으로 식별할 수 없다.
        guard front == pid, hit == Int(id), matches(focused),
              !stack.contains(where: { $0.pid == pid && $0.id != id && $0.matches(focused) }),
              !stack[..<index].contains(where: {
                  ($0.layer == 0 && $0.frame.intersects(frame)) ||
                  ($0.pid == pid && $0.layer == CGWindowLevelForKey(.popUpMenuWindow))
              })
        else { throw Failure.focus }
    }
}

func attribute(_ element: AXUIElement, _ name: String) throws -> CFTypeRef {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success, let value
    else { throw Failure.focus }
    return value
}

func element(_ parent: AXUIElement, _ name: String) throws -> AXUIElement {
    let value = try attribute(parent, name)
    guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw Failure.focus }
    return value as! AXUIElement
}

func focusedFrame(_ app: AXUIElement, keyboard: Bool) throws -> CGRect {
    guard try attribute(app, kAXFrontmostAttribute) as? Bool == true else { throw Failure.focus }
    let window = try element(app, kAXFocusedWindowAttribute)
    if keyboard {
        let field = try element(app, kAXFocusedUIElementAttribute)
        if !CFEqual(field, window) {
            guard try CFEqual(element(field, kAXWindowAttribute), window) else { throw Failure.focus }
        }
    }
    let position = try attribute(window, kAXPositionAttribute)
    let size = try attribute(window, kAXSizeAttribute)
    var rect = CGRect.zero
    guard CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID(),
          AXValueGetValue(position as! AXValue, .cgPoint, &rect.origin),
          AXValueGetValue(size as! AXValue, .cgSize, &rect.size) else { throw Failure.focus }
    return rect
}

protocol MenuElement {
    var pid: pid_t? { get }
    var title: String? { get }
    var role: String? { get }
    var children: [any MenuElement] { get throws }
    var enabled: Bool { get }
    var hasShortcut: Bool { get }
    func press() -> Bool
}

extension AXUIElement: MenuElement {
    var pid: pid_t? {
        var owner: pid_t = 0
        return AXUIElementGetPid(self, &owner) == .success ? owner : nil
    }
    var title: String? { try? attribute(self, kAXTitleAttribute) as? String }
    var role: String? { try? attribute(self, kAXRoleAttribute) as? String }
    var children: [any MenuElement] {
        get throws {
            var value: CFTypeRef?
            switch AXUIElementCopyAttributeValue(self, kAXChildrenAttribute as CFString, &value) {
            case .success:
                guard let items = value as? [AXUIElement] else { throw Failure.navigation }
                return items
            case .attributeUnsupported, .noValue: return []
            default: throw Failure.navigation
            }
        }
    }
    var enabled: Bool { (try? attribute(self, kAXEnabledAttribute) as? Bool) == true }
    var hasShortcut: Bool {
        (try? attribute(self, kAXMenuItemCmdCharAttribute) as? String)?.isEmpty == false ||
        ((try? attribute(self, kAXMenuItemCmdVirtualKeyAttribute) as? Int) ?? 0) > 0
    }
    func press() -> Bool { AXUIElementPerformAction(self, kAXPressAction as CFString) == .success }
}

enum Navigation: String {
    case back, forward, reload

    func matches(_ item: any MenuElement) -> Bool {
        guard let title = item.title?.lowercased() else { return false }
        switch self {
        case .back: return ["back", "go back", "뒤로", "뒤로 가기", "뒤로가기"].contains(title)
        case .forward: return ["forward", "go forward", "앞으로", "앞으로 가기", "앞으로가기"].contains(title)
        case .reload:
            return ["reload", "reload page", "reload this page", "refresh", "refresh page", "refresh this page",
                    "다시 로드", "페이지 다시 로드", "이 페이지 다시 로드", "새로고침", "새로 고침",
                    "페이지 새로고침", "페이지 새로 고침", "이 페이지 새로고침", "이 페이지 새로 고침"].contains(title)
        }
    }

    // 단축키는 앱마다 의미가 다르므로 탐색 메뉴 바로 아래의 명령만 직접 누른다.
    func item(in bar: any MenuElement) throws -> any MenuElement {
        let history = ["history", "방문 기록", "방문기록", "기록"]
        let menus = self == .reload ? ["view", "보기"] : ["go", "navigate", "이동", "탐색"] + history
        var match: (any MenuElement)?
        for heading in try bar.children {
            guard let name = heading.title?.lowercased(), menus.contains(name),
                  heading.role == kAXMenuBarItemRole, heading.enabled,
                  let menu = try heading.children.first, menu.role == kAXMenuRole else { continue }
            for item in try menu.children {
                guard matches(item), item.role == kAXMenuItemRole, try item.children.isEmpty else { continue }
                // 방문 기록에는 같은 제목의 웹 페이지가 섞일 수 있다.
                if history.contains(name) && !item.hasShortcut { continue }
                guard match == nil else { throw Failure.navigation }
                match = item
            }
        }
        guard let match else { throw Failure.navigation }
        return match
    }
}

// 테스트에서는 실제 창 조회·이벤트 전송을 구현하지 않는 대역을 쓴다.
@MainActor
protocol WindowControl {
    var id: CGWindowID { get }
    var viewOnly: Bool { get }
    var menuBar: (any MenuElement)? { get }
    var lastSize: CGSize? { get }
    func current() throws -> Window
    func frame() async throws -> Data
    func verify(_ window: Window, at point: CGPoint?) throws
    func deliver(_ event: CGEvent)
}

@MainActor
final class Session: WindowControl {
    let id: CGWindowID
    let pid: pid_t
    let owner: NSRunningApplication
    let app: AXUIElement?
    var viewOnly: Bool { app == nil }
    var menuBar: (any MenuElement)? { app.flatMap { try? element($0, kAXMenuBarAttribute) } }
    let filter: SCContentFilter
    var lastSize: CGSize?

    init(window: SCWindow, pid: pid_t, viewOnly: Bool = false) throws {
        guard let owner = NSRunningApplication(processIdentifier: pid),
              window.owningApplication?.processID == pid else { throw Failure.missing }
        self.id = window.windowID
        self.pid = pid
        self.owner = owner
        if viewOnly {
            app = nil
        } else {
            try checkAccess()
            let app = AXUIElementCreateApplication(pid)
            AXUIElementSetMessagingTimeout(app, 0.3)
            self.app = app
        }
        filter = SCContentFilter(desktopIndependentWindow: window)
    }

    func current() throws -> Window {
        try checkScreen()
        guard !owner.isTerminated,
              let window = try Window.visible(only: id).first(where: { $0.id == id && $0.pid == pid && $0.layer == 0 })
        else { throw Failure.missing }
        return window
    }

    static func configuration(_ size: CGSize, pixelScale: CGFloat) -> SCStreamConfiguration {
        let scale = min(pixelScale, 1920 / max(size.width, size.height))
        let config = SCStreamConfiguration()
        config.width = max(1, Int((size.width * scale).rounded()))
        config.height = max(1, Int((size.height * scale).rounded()))
        config.showsCursor = false
        config.includeChildWindows = false
        config.ignoreShadowsSingleWindow = true
        config.ignoreGlobalClipSingleWindow = true
        config.scalesToFit = true
        return config
    }

    // 인코딩 중에도 메인 액터가 드래그와 포커스 검사를 계속할 수 있다.
    nonisolated static func jpeg(_ image: CGImage) async throws -> Data {
        let data = NSMutableData()
        guard let output = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil)
        else { throw Failure.capture }
        CGImageDestinationAddImage(output, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        guard CGImageDestinationFinalize(output) else { throw Failure.capture }
        return data as Data
    }

    func frame() async throws -> Data {
        let size = try current().frame.size
        let config = Self.configuration(size, pixelScale: CGFloat(filter.pointPixelScale))
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let data = try await Self.jpeg(image)
        guard try current().frame.size == size else { throw Failure.changed }
        lastSize = size
        return data
    }

    func verify(_ window: Window, at point: CGPoint?) throws {
        guard let app else { throw Failure.input }
        try checkAccess()
        try checkScreen()
        guard !owner.isTerminated, NSWorkspace.shared.frontmostApplication == owner else { throw Failure.focus }
        let focused = try focusedFrame(app, keyboard: point == nil)
        let stack = try Window.visible()
        // AppKit의 원점은 주 디스플레이 왼쪽 아래, CG와 AX의 원점은 왼쪽 위다.
        let p = point ?? CGPoint(x: window.frame.midX, y: window.frame.midY)
        let screenPoint = NSPoint(x: p.x, y: CGDisplayBounds(CGMainDisplayID()).height - p.y)
        let hit = NSWindow.windowNumber(at: screenPoint, belowWindowWithWindowNumber: 0)
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
        try window.validate(stack: stack, focused: focused, front: front, hit: hit)
    }

    // 시스템 이벤트 큐와 전역 커서는 사용하지 않는다.
    func deliver(_ event: CGEvent) {
        event.postToPid(pid)
    }
}

extension WindowControl {
    func post(_ event: CGEvent, flags: CGEventFlags = []) {
        event.flags = flags
        // 스크롤은 창 번호 필드를 지원하지 않으므로 확인한 화면 좌표와 PID를 사용한다.
        if event.type != .scrollWheel && event.type != .keyDown && event.type != .keyUp {
            event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(id))
            event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(id))
        }
        deliver(event)
    }

    func key(_ code: CGKeyCode, flags: CGEventFlags = [], text: [UniChar]? = nil, in window: Window) throws {
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) else { throw Failure.input }
        if let text {
            down.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text)
            up.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text)
        }
        try verify(window, at: nil)
        post(down, flags: flags)
        post(up, flags: flags)
    }

    func mouse(_ type: CGEventType, at point: CGPoint, button: CGMouseButton = .left,
               count: Int64 = 1) throws -> CGEvent {
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point,
                                  mouseButton: button) else { throw Failure.input }
        event.setIntegerValueField(.mouseEventClickState, value: count)
        return event
    }

    func drag(_ input: Input, from start: CGPoint, in window: Window) async throws {
        let end = try Input.point(input.toX, input.toY, in: window.frame)
        guard let duration = input.duration, (0...5000).contains(duration) else { throw Failure.input }
        let down = try mouse(.leftMouseDown, at: start)
        let up = try mouse(.leftMouseUp, at: start)
        try verify(window, at: end)
        try verify(window, at: start)
        post(down)
        var last = start
        let clock = ContinuousClock()
        let begin = clock.now
        let steps = max(1, Int(ceil(duration / 16)))
        do {
            for i in 1...steps {
                let t = Double(i) / Double(steps)
                try await clock.sleep(until: begin + .milliseconds(duration * t))
                let point = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
                let move = try mouse(.leftMouseDragged, at: point)
                move.setDoubleValueField(.mouseEventDeltaX, value: point.x - last.x)
                move.setDoubleValueField(.mouseEventDeltaY, value: point.y - last.y)
                try verify(window, at: point)
                post(move)
                last = point
            }
        } catch {
            // 중단된 드래그도 같은 창에서 안전하게 놓을 수 있는 경우에만 마무리한다.
            if (try? verify(window, at: last)) != nil {
                up.location = last
                post(up)
            }
            throw error
        }
        try verify(window, at: last)
        up.location = last
        post(up)
    }

    func input(_ event: Input) async throws {
        guard !viewOnly else { throw Failure.input }
        let window = try current()
        guard window.frame.size == lastSize else { throw Failure.changed }
        if let navigation = Navigation(rawValue: event.type) {
            try verify(window, at: nil)
            guard let menuBar, menuBar.role == kAXMenuBarRole else { throw Failure.navigation }
            let item = try navigation.item(in: menuBar)
            try verify(window, at: nil)
            guard item.pid == window.pid, navigation.matches(item), item.enabled, item.press()
            else { throw Failure.navigation }
            return
        }
        if event.type == "key" {
            guard let name = event.key, let code = Input.codes[name] else { throw Failure.input }
            return try key(code, in: window)
        }
        if event.type == "shortcut" {
            guard let name = event.key, let shortcut = Input.shortcuts[name] else { throw Failure.input }
            return try key(shortcut.code, flags: shortcut.flags, in: window)
        }
        if event.type == "text" {
            for part in try event.chunks() {
                try Task.checkCancellation()
                try key(0, text: part, in: window)
                await Task.yield()
            }
            return
        }

        let point = try Input.point(event.x, event.y, in: window.frame)
        switch event.type {
        case "scroll":
            let (y, x) = try event.wheel()
            guard let scroll = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                                       wheel1: y, wheel2: x, wheel3: 0) else { throw Failure.input }
            scroll.location = point
            try verify(window, at: point)
            post(scroll)
        case "drag":
            try await drag(event, from: point, in: window)
        case "tap", "double", "secondary":
            let right = event.type == "secondary"
            let button: CGMouseButton = right ? .right : .left
            for count: Int64 in 1...(event.type == "double" ? 2 : 1) {
                if count == 2 { try await Task.sleep(for: .milliseconds(45)) }
                let down = try mouse(right ? .rightMouseDown : .leftMouseDown, at: point, button: button, count: count)
                let up = try mouse(right ? .rightMouseUp : .leftMouseUp, at: point, button: button, count: count)
                try verify(window, at: point)
                post(down)
                post(up)
            }
        default: throw Failure.input
        }
    }
}

#if !OFFLINE_TEST
@main
#endif
@MainActor
struct MacControl {
    static func main() async {
        let args = CommandLine.arguments
        let op = args.count > 1 ? args[1] : ""
        do {
            if op == "choose", args.count == 2 {
                try chooseApp().write()
                return
            }
            if op == "list" {
                let windows = try await shareableWindows().compactMap { window -> Selection? in
                    guard let app = window.owningApplication else { return nil }
                    return Selection(id: window.windowID, pid: app.processID,
                                     title: window.title ?? "", app: app.applicationName)
                }
                try Reply(op: op, windows: windows).write()
                return
            }
            guard op == "open" else { throw Failure.missing }
            // 창 필터를 만들기 전에 AppKit의 디스플레이 연결을 초기화하고 대상 앱의 포커스를 유지한다.
            NSApplication.shared.setActivationPolicy(.prohibited)
            let session: Session
            if args.count == 4, args[2] == "app" {
                session = try await launchApp(args[3])
            } else {
                let viewOnly = args.count == 5 && args[4] == "--view-only"
                guard args.count == 4 || viewOnly,
                      let id = CGWindowID(args[2]), let pid = pid_t(args[3]),
                      let window = try await shareableWindows().first(where: { $0.windowID == id })
                else { throw Failure.missing }
                session = try Session(window: window, pid: pid, viewOnly: viewOnly)
            }
            try Reply(op: op).write()
            try await serve(session)
        } catch {
            try? Reply(op: op, error: ((error as? Failure) ?? .capture).rawValue).write()
        }
    }

    static func serve(_ session: any WindowControl) async throws {
        var tasks: [String: Task<Void, Never>] = [:]
        for try await line in FileHandle.standardInput.bytes.lines {
            let request = try JSONDecoder().decode(Request.self, from: Data(line.utf8))
            let op = request.op
            guard tasks[op] == nil else { throw Failure.input }
            tasks[op] = Task {
                defer { tasks[op] = nil }
                do {
                    try Task.checkCancellation()
                    if op == "frame" {
                        try await Reply(op: op, jpeg: session.frame()).write()
                    } else if op == "input", let event = request.event {
                        try await session.input(event)
                        try Reply(op: op).write()
                    } else {
                        throw Failure.input
                    }
                } catch {
                    try? Reply(op: op, error: ((error as? Failure) ?? .capture).rawValue).write()
                }
            }
        }
        for task in tasks.values { task.cancel() }
        await tasks["input"]?.value
    }
}
