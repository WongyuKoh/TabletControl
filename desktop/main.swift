import AppKit
import WebKit
import UniformTypeIdentifiers

// 웹 서버(4173/4174)와 별도로 실행한다. 포트를 고정해야 재실행해도 같은 IndexedDB를 연다.
private let host = 4175
private let guest = 4176
private let editor = URL(string: "http://127.0.0.1:\(host)/")!

@MainActor
@main
final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    private let server = Process()
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
        styleMask: [.titled, .closable, .miniaturizable, .resizable],
        backing: .buffered, defer: false)
    private var ready = false
    private var closing = false
    private var downloads: [WKDownload: (file: URL, name: String)] = [:]

    func applicationDidFinishLaunching(_ notification: Notification) {
        makeMenu()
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
        env["NODE_OPTIONS"] = nil
        env["NODE_PATH"] = nil
        server.environment = env
        server.standardInput = Pipe()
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
                    if line == "TabletControl Mac  http://localhost:\(host)", server.isRunning, !closing, !ready {
                        ready = true
                        window.title = "TabletControl"
                        let web = WKWebView()
                        web.navigationDelegate = self
                        web.uiDelegate = self
                        window.contentView = web
                        web.load(URLRequest(url: editor))
                    }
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
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = ["png", "jpeg", "webp", "avif"].compactMap { UTType(filenameExtension: $0) }
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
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
