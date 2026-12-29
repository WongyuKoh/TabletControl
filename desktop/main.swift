import AppKit
import WebKit
import UniformTypeIdentifiers

// 웹 서버(4173/4174)와 별도로 실행한다. 포트를 고정해야 재실행해도 같은 IndexedDB를 연다.
private let host = 4175
private let guest = 4176
private let editor = URL(string: "http://127.0.0.1:\(host)/")!

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

struct Invitation {
    let root: URL
    let url: URL
    private let key: String

    init?(_ text: String) {
        guard text.utf8.count <= 512,
              var parts = URLComponents(string: text, encodingInvalidCharacters: false),
              let scheme = parts.scheme, scheme == "http" || scheme == "https",
              let host = parts.encodedHost, Self.validHost(host, https: scheme == "https"),
              let fragment = parts.percentEncodedFragment,
              fragment.wholeMatch(of: #/key=[A-Za-z0-9_-]{43}/#) != nil else { return nil }
        if let port = parts.port, !(1...65535).contains(port) { return nil }
        // 앱이 만든 주소 전체와 비교해 사용자 정보, 경로, 쿼리, 이스케이프 문자를 거부한다.
        let port = parts.port.map { ":\($0)" } ?? ""
        guard text == "\(scheme)://\(host)\(port)/#\(fragment)" else { return nil }
        parts.encodedHost = host.lowercased()
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
        guard let url = parts.url else { return nil }
        parts.fragment = nil
        guard let root = parts.url else { return nil }
        self.root = root
        self.url = url
        key = String(fragment.dropFirst(4))
    }

    private static func validHost(_ host: String, https: Bool) -> Bool {
        if host.lowercased() == "localhost" || host == "[::1]" { return true }
        var ip = in_addr()
        if inet_pton(AF_INET, host, &ip) == 1 {
            return https || host == "127.0.0.1" || host.hasPrefix("10.") || host.hasPrefix("192.168.")
                || host.starts(with: #/172\.(1[6-9]|2[0-9]|3[01])\./#)
        }
        guard https, host.utf8.count <= 253 else { return false }
        if host.hasPrefix("["), host.hasSuffix("]") {
            var address = in6_addr()
            return inet_pton(AF_INET6, String(host.dropFirst().dropLast()), &address) == 1
        }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        return labels.last?.starts(with: #/[a-zA-Z]/#) == true && labels.allSatisfy {
            $0.wholeMatch(of: #/[a-zA-Z0-9-]{1,63}/#) != nil && !$0.hasPrefix("-") && !$0.hasSuffix("-")
        }
    }

    func verify() async throws -> Bool {
        struct Session: Decodable { let role: String }
        struct Status: Decodable {
            struct Participant: Decodable { let id, name: String }
            let participant: Participant
        }

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 4
        config.timeoutIntervalForResource = 6
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.urlCache = nil
        let session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        func read<T: Decodable>(_ path: String, as type: T.Type, token: String? = nil) async throws -> T? {
            var request = URLRequest(url: root.appending(path: path))
            if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
            let (bytes, response) = try await session.bytes(for: request)
            guard response.url == request.url, (response as? HTTPURLResponse)?.statusCode == 200,
                  response.mimeType == "application/json" else { return nil }
            var data = Data()
            for try await byte in bytes {
                guard data.count < 4096 else { return nil }
                data.append(byte)
            }
            return try? JSONDecoder().decode(type, from: data)
        }

        // 관리자 포트에는 초대 키를 보내지 않는다. 메인 키로는 participant가 오지 않는다.
        guard try await read("api/session", as: Session.self)?.role == "guest",
              let person = try await read("api/status", as: Status.self, token: key)?.participant
        else { return false }
        return !person.id.isEmpty && person.id != "main" && !person.name.isEmpty
    }
}

private extension NSScreen {
    var displayID: CGDirectDisplayID? {
        deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
    }
}

private struct Display: Encodable {
    let id: CGDirectDisplayID
    let name: String
    let main: Bool
    let x, y, width, height: CGFloat

    @MainActor static func list() -> [Display] {
        let screens = NSScreen.screens
        guard let primary = screens.first else { return [] }
        return screens.compactMap { screen in
            guard let id = screen.displayID else { return nil }
            let frame = screen.frame
            // Monitor.swift와 같이 주 화면 왼쪽 위가 원점이다.
            return Display(id: id, name: screen.localizedName, main: screen === primary,
                           x: frame.minX, y: primary.frame.maxY - frame.maxY,
                           width: frame.width, height: frame.height)
        }
    }
}

private struct Move: Decodable {
    let request: String
    let id: CGDirectDisplayID?

    private enum CodingKeys: String, CodingKey { case request, id }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        request = try fields.decode(String.self, forKey: .request)
        // 요청을 식별할 수 있으면 잘못된 화면 번호에도 거절 응답을 보낸다.
        id = try? fields.decode(CGDirectDisplayID.self, forKey: .id)
    }

    static func parse(_ line: String) -> Move? {
        let prefix = "TabletControl Move "
        guard line.hasPrefix(prefix) else { return nil }
        return try? JSONDecoder().decode(Move.self, from: Data(line.dropFirst(prefix.count).utf8))
    }
}

private enum MoveError: String, Encodable {
    case missing, fullscreen, changed
}

private struct Snapshot: Encodable {
    let id: CGDirectDisplayID
    let displays: [Display]
    let request: String?
    let error: MoveError?
}

private final class EditorWindow: NSWindow {
    // 최소화한 창을 복원할 때 조작 중인 앱의 키보드 포커스를 가져오지 않는다.
    var movingToDisplay = false
    override var canBecomeKey: Bool { !movingToDisplay && super.canBecomeKey }
    override var canBecomeMain: Bool { !movingToDisplay && super.canBecomeMain }
}

@MainActor
enum EditorFilePicker {
    // WKOpenPanelParameters는 accept를 제공하지 않는다. 숨긴 입력의 click()도 포커스와 무관하게 기록한다.
    static let captureAccept = WKUserScript(source: """
        document.addEventListener('click', ({ target }) => {
          window.fileAccept = target instanceof HTMLInputElement && target.type === 'file' ? target.accept : ''
        }, true)
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient)
    // 관리 화면이 일반 브라우저가 아닌 Mac 앱 창임을 구분해 자동 업데이트를 표시한다.
    static let desktopPlatform = WKUserScript(source: "window.tabletControlPlatform = 'darwin'",
                                               injectionTime: .atDocumentStart, forMainFrameOnly: true)

    static func panel(for webView: WKWebView, parameters: WKOpenPanelParameters,
                      frame: WKFrameInfo) async -> NSOpenPanel {
        let accept = try? await webView.callAsyncJavaScript("""
            const accept = window.fileAccept
            delete window.fileAccept
            return accept
            """, arguments: [:], in: frame, contentWorld: .defaultClient) as? String
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = (accept ?? "").split(separator: ",").compactMap { entry in
            let type = entry.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            switch type {
            case "image/*": return .image
            case "audio/*": return .audio
            case "video/*": return .movie
            default:
                if type.hasPrefix(".") { return UTType(filenameExtension: String(type.dropFirst())) }
                // 확장자를 알 수 없는 MIME 형식만 있으면 일반 파일을 고를 수 있게 둔다.
                guard let mime = UTType(mimeType: type), !mime.isDynamic else { return nil }
                return mime
            }
        }
        return panel
    }
}

// 참여 창에는 관리자 메시지 핸들러와 파일 열기, 창 이동, 서버 종료 동작을 연결하지 않는다.
@MainActor
final class ParticipantWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
    private unowned let app: AppDelegate
    private let root: URL
    private var initialURL: URL?
    private var pending: CheckedContinuation<Bool, Never>?

    init(app: AppDelegate, invitation: Invitation) {
        self.app = app
        self.root = invitation.root
        self.initialURL = invitation.url
        super.init()
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.isRestorable = false
        window.title = "TabletControl · 참여자 · " + (root.host() ?? "")
        window.contentMinSize = NSSize(width: 760, height: 520)
        window.center()
    }

    // 탐색 정책이 다루지 않는 스크립트, 이미지, fetch 등도 초대 주소의 출처로 한정한다.
    private func resourceRules() async throws -> WKContentRuleList? {
        guard let store = WKContentRuleListStore.default() else { return nil }
        let allowed = "^(blob:)?" + NSRegularExpression.escapedPattern(for: root.absoluteString)
        let pattern = String(decoding: try JSONEncoder().encode(allowed), as: UTF8.self)
        let rules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
         {"trigger":{"url-filter":\(pattern)},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}]
        """
        let id = UUID().uuidString
        let list = try await store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: rules)
        try? await store.removeContentRuleList(forIdentifier: id)
        return list
    }

    func load() async throws -> Bool {
        guard let initialURL, let rules = try await resourceRules() else { return false }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(rules)
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window.contentView = web
        app.participants.insert(self)
        return await withCheckedContinuation { continuation in
            pending = continuation
            web.load(URLRequest(url: initialURL, timeoutInterval: 8))
            DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
                if self?.pending != nil { self?.window.close() }
            }
        }
    }

    func windowWillClose(_ notification: Notification) {
        app.participants.remove(self)
        pending?.resume(returning: false)
        pending = nil
        (window.contentView as? WKWebView)?.stopLoading()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame == true, let url = action.request.url else { return .cancel }
        if action.shouldPerformDownload && url.absoluteString.hasPrefix("blob:" + root.absoluteString) {
            return .download
        }
        guard url == initialURL, action.request.httpMethod == "GET" else { return .cancel }
        initialURL = nil
        return .allow
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async
        -> WKNavigationResponsePolicy {
        guard response.isForMainFrame, let http = response.response as? HTTPURLResponse,
              http.url?.absoluteString.components(separatedBy: "#").first == root.absoluteString,
              http.statusCode == 200, http.mimeType == "text/html" else {
            window.close()
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        window.close()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if pending != nil { window.close() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if pending != nil { window.close() }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pending?.resume(returning: true)
        pending = nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { window.close() }

    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = app
    }
}

#if !OFFLINE_TEST
@main
#endif
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                         WKDownloadDelegate, WKScriptMessageHandlerWithReply {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    private let server = Process()
    private let input = Pipe()
    private let writer = DispatchQueue(label: "TabletControl.serverInput")
    private let window = EditorWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
        styleMask: [.titled, .closable, .miniaturizable, .resizable],
        backing: .buffered, defer: false)
    private var ready = false
    private var closing = false
    private var waitingForSave = false
    private var fullScreen = false
    private var recentRequests: [String] = []
    private var downloads: [WKDownload: (file: URL, name: String)] = [:]
    fileprivate var participants = Set<ParticipantWindow>()

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenu()
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.title = "TabletControl · 서버 시작 중…"
        window.contentMinSize = NSSize(width: 760, height: 520)
        window.center()
        window.setFrameAutosaveName("TabletControl")
        window.makeKeyAndOrderFront(nil)
        do {
            try startServer()
        } catch {
            fail("앱에 포함된 서버를 실행하지 못했습니다. 앱을 다시 빌드해 주세요.")
        }
    }

    private func startServer() throws {
        let contents = Bundle.main.bundleURL.appendingPathComponent("Contents")
        server.executableURL = contents.appendingPathComponent("Helpers/node")
        server.currentDirectoryURL = contents.appendingPathComponent("Resources")
        server.arguments = ["--import", "./watch-parent.mjs", "server/start.mjs"]
        var env = ProcessInfo.processInfo.environment
        env["PORT"] = String(host)
        env["TABLET_PORT"] = String(guest)
        env["TABLET_DESKTOP"] = "1"
        env["TABLET_DESKTOP_UPDATE"] = "1"
        env["NODE_OPTIONS"] = nil
        env["NODE_PATH"] = nil
        server.environment = env
        // 서버가 먼저 종료되더라도 앱 전체에 SIGPIPE가 전달되지 않게 한다.
        guard fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
            throw POSIXError(.EIO)
        }
        server.standardInput = input
        let output = Pipe()
        server.standardOutput = output
        server.terminationHandler = { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.closing else { return }
                self.fail(self.ready
                    ? "앱 서버가 종료되었습니다. TabletControl을 다시 열어 주세요."
                    : "앱 서버를 시작하지 못했습니다. 포트 \(host)와 \(guest)가 사용 중인지 확인해 주세요.")
            }
        }
        try server.run()

        // 두 포트를 모두 연 자식 프로세스의 출력만 신뢰한다. 기존 HTTP 응답으로 준비 여부를 판단하지 않는다.
        Task {
            do {
                for try await line in output.fileHandleForReading.bytes.lines {
                    guard !closing, server.isRunning else { return }
                    if line == "TabletControl Mac  http://localhost:\(host)", !ready {
                        ready = true
                        sendSnapshot { self.openEditor() }
                    } else if ready, line == "TabletControl QuitForUpdate" {
                        DispatchQueue.main.async { NSApp.terminate(nil) }
                    } else if ready, let move = Move.parse(line) {
                        sendSnapshot(request: move.request, error: moveWindow(move))
                    }
                }
                if ready, server.isRunning {
                    fail("앱 서버와 연결이 끊어졌습니다. TabletControl을 다시 열어 주세요.")
                }
            } catch {
                fail("앱 서버와 통신하지 못했습니다. TabletControl을 다시 열어 주세요.")
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            guard let self, !self.ready, !self.closing else { return }
            self.fail("앱 서버의 응답이 없습니다. TabletControl을 다시 열어 주세요.")
        }
    }

    private func openEditor() {
        guard !closing, server.isRunning else { return }
        window.title = "TabletControl"
        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(EditorFilePicker.captureAccept)
        config.userContentController.addUserScript(EditorFilePicker.desktopPlatform)
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "joinInvitation")
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        window.contentView = web
        web.load(URLRequest(url: editor))
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == "joinInvitation", message.frameInfo.isMainFrame,
              let web = message.webView, web === window.contentView, web.url == editor,
              origin.protocol == editor.scheme, origin.host == editor.host, origin.port == host,
              !closing, server.isRunning else {
            return replyHandler(nil, "Mac 앱의 관리 화면에서만 참여할 수 있습니다.")
        }
        guard let text = message.body as? String, let invitation = Invitation(text) else {
            return replyHandler(nil, "참여자 초대 링크 전체를 붙여넣어 주세요.")
        }
        Task {
            do {
                guard try await invitation.verify(), !closing, server.isRunning else {
                    return replyHandler(nil, "유효한 참여자 초대 링크가 아닙니다. 새 초대를 요청하세요.")
                }
                let participant = ParticipantWindow(app: self, invitation: invitation)
                guard try await participant.load(), !closing else {
                    return replyHandler(nil, "참여자 화면을 열지 못했습니다. 초대 링크와 연결 상태를 확인하세요.")
                }
                participant.window.makeKeyAndOrderFront(nil)
                replyHandler(true, nil)
            } catch {
                replyHandler(nil, "초대 링크에 연결할 수 없습니다. 네트워크와 공유 상태를 확인하세요.")
            }
        }
    }

    private func sendSnapshot(request: String? = nil, error: MoveError? = nil,
                              completion: (@MainActor @Sendable () -> Void)? = nil) {
        guard ready, !closing, server.isRunning else { return }
        let snapshot = Snapshot(id: window.screen?.displayID ?? kCGNullDirectDisplay,
                                displays: Display.list(), request: request, error: error)
        // 서버가 입력을 늦게 읽어도 메인 스레드를 막지 않고, 변경과 응답의 순서를 유지한다.
        let handle = input.fileHandleForWriting
        writer.async {
            do {
                var data = try JSONEncoder().encode(snapshot)
                data.append(10)
                try handle.write(contentsOf: data)
                if let completion { DispatchQueue.main.async(execute: completion) }
            } catch {
                DispatchQueue.main.async {
                    self.fail("앱 서버와 통신하지 못했습니다. TabletControl을 다시 열어 주세요.")
                }
            }
        }
    }

    private func moveWindow(_ move: Move) -> MoveError? {
        // 늦게 다시 도착한 요청으로 사용자가 옮긴 창을 되돌리지 않는다.
        guard !move.request.isEmpty, !recentRequests.contains(move.request) else { return .changed }
        recentRequests.append(move.request)
        if recentRequests.count > 32 { recentRequests.removeFirst() }
        guard let id = move.id, let screen = NSScreen.screens.first(where: { $0.displayID == id }) else { return .missing }
        guard !fullScreen, !window.styleMask.contains(.fullScreen) else { return .fullscreen }
        let area = screen.visibleFrame
        guard !area.isEmpty else { return .changed }
        window.movingToDisplay = true
        defer { window.movingToDisplay = false }
        if window.isMiniaturized { window.deminiaturize(nil) }
        let width = min(window.frame.width, area.width)
        let height = min(window.frame.height, area.height)
        let frame = NSRect(x: area.minX + floor((area.width - width) / 2),
                           y: area.minY + floor((area.height - height) / 2), width: width, height: height)
        window.setFrame(frame, display: true)
        guard let actual = NSScreen.screens.first(where: { $0.displayID == id }) else { return .missing }
        guard !window.isMiniaturized, window.screen?.displayID == id,
              actual.visibleFrame == area, window.frame == frame else { return .changed }
        return nil
    }

    func windowDidChangeScreen(_ notification: Notification) {
        if !window.movingToDisplay { sendSnapshot() }
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) { sendSnapshot() }
    func windowWillEnterFullScreen(_ notification: Notification) { fullScreen = true }
    func windowDidFailToEnterFullScreen(_ window: NSWindow) { fullScreen = false }
    func windowDidExitFullScreen(_ notification: Notification) { fullScreen = false }
    // Keep the editor alive until its last IndexedDB transaction has settled,
    // whether the user closes the main window or presses Command-Q.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === window, !closing, ready else { return true }
        NSApp.terminate(nil)
        return false
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard ready, !closing, let web = window.contentView as? WKWebView, web.url == editor else {
            return .terminateNow
        }
        if waitingForSave { return .terminateLater }
        waitingForSave = true
        let finish = { @MainActor [weak self] in
            guard let self, self.waitingForSave else { return }
            self.waitingForSave = false
            sender.reply(toApplicationShouldTerminate: true)
        }
        // Start before AppKit enters its modal termination loop. The main
        // dispatch queue may already be handling the request to quit.
        web.callAsyncJavaScript("await window.tabletControlFlush?.(); return true",
                                in: nil, in: .page, completionHandler: { _ in finish() })
        // A terminated web process or a blocked database must not trap the user.
        let timeout = Timer(timeInterval: 4, repeats: false) { _ in
            MainActor.assumeIsolated { finish() }
        }
        RunLoop.main.add(timeout, forMode: .common)
        return .terminateLater
    }

    func windowWillClose(_ notification: Notification) {
        closing = true
        if let web = window.contentView as? WKWebView {
            web.configuration.userContentController.removeScriptMessageHandler(forName: "joinInvitation")
        }
        for participant in participants { participant.window.close() }
    }

    private func fail(_ message: String) {
        guard !closing else { return }
        closing = true
        (window.contentView as? WKWebView)?.stopLoading()
        window.contentView = nil
        stopServer()
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        NSApp.terminate(nil)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        closing = true
        stopServer()
        for item in downloads.values { try? FileManager.default.removeItem(at: item.file) }
    }

    private func stopServer() {
        if server.isRunning {
            server.terminate()
            server.waitUntilExit()
        }
        let handle = input.fileHandleForWriting
        writer.async { try? handle.close() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard ready, !closing, server.isRunning, action.targetFrame?.isMainFrame == true,
              let url = action.request.url else { return .cancel }
        if action.shouldPerformDownload && url.absoluteString.hasPrefix("blob:" + editor.absoluteString) {
            return .download
        }
        return url == editor ? .allow : .cancel
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        fail("편집기를 열지 못했습니다. TabletControl을 다시 열어 주세요.")
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        guard frame.isMainFrame, webView === window.contentView, webView.url == editor else { return nil }
        let panel = await EditorFilePicker.panel(for: webView, parameters: parameters, frame: frame)
        guard !closing, webView.window === window else { return nil }
        return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        guard response.mimeType == "image/png" else { return nil }
        // WKDownload는 이미 존재하는 파일에 쓸 수 없으므로, 저장 대화상자는 다운로드가 끝난 뒤에 연다.
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        downloads[download] = (file, suggestedFilename)
        return file
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let item = downloads.removeValue(forKey: download) else { return }
        defer { try? FileManager.default.removeItem(at: item.file) }
        guard let window = download.webView?.window else { return }
        let png: Data
        do {
            png = try Data(contentsOf: item.file)
        } catch {
            NSAlert(error: error).runModal()
            return
        }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = item.name
        panel.allowedContentTypes = [.png]
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { return }
            do {
                try png.write(to: url, options: .atomic)
            } catch {
                NSAlert(error: error).runModal()
            }
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard let item = downloads.removeValue(forKey: download) else { return }
        try? FileManager.default.removeItem(at: item.file)
        NSAlert(error: error).runModal()
    }

    private func makeMenu() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let submenu = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = submenu
            return submenu
        }
        let app = menu("TabletControl")
        app.addItem(withTitle: "TabletControl 가리기", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "TabletControl 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = menu("편집")
        edit.addItem(withTitle: "오려두기", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "복사하기", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "붙여넣기", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "모두 선택", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let view = menu("윈도우")
        view.addItem(withTitle: "최소화", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        view.addItem(withTitle: "닫기", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.mainMenu = bar
    }
}
