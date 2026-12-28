import AppKit
import WebKit

private let suffix = "/#key=" + String(repeating: "a", count: 41) + "_-"

private func checkAddresses() {
    for base in ["http://localhost:4176", "http://127.0.0.1:4174", "http://[::1]:1234", "http://10.0.0.1",
                 "http://172.16.0.1:1", "http://172.31.2.1:65535", "http://192.168.1.2",
                 "https://mac.example.ts.net", "https://example.com:8443", "https://[2001:db8::1]"] {
        let connection = Connection(base + suffix)
        precondition(connection?.root.absoluteString == base + "/")
        precondition(connection?.url.absoluteString == base + suffix)
    }
    precondition(Connection("https://Mac.Example.com:443" + suffix)?.root.absoluteString == "https://mac.example.com/")
    for base in ["file://localhost", "https://", "http://example.com", "http://172.15.1.1", "http://172.32.0.1",
                 "http://192.169.1.1", "http://%6cocalhost", "http://10.0.0.256", "http://10.01.2.3",
                 "http://127.1", "https://a@b", "https://a:b@host", "https://a:65536", "https://a:0",
                 "https://a:", "https://a/..", "https://a/path", "https://a?", "https://a/?key=x",
                 "https://.a", "https://-a.com", "https://a%2Eb", "http://[fe80::1]"] {
        precondition(Connection(base + suffix) == nil)
    }
    let key = String(repeating: "d", count: 43)
    let id = String(repeating: "s", count: 43)
    let origin = "http://127.0.0.1:4176"
    for invalid in [origin + "/", origin + "/path", origin + "?query", origin + "#fragment", "http://example.com"] {
        precondition(Connection(pairing: .init(origin: invalid, key: key, serverId: id)) == nil)
    }
    for invalid in ["", key + "a", String(key.dropLast()) + "+", String(key.dropLast()) + "한"] {
        precondition(Connection(pairing: .init(origin: origin, key: invalid, serverId: id)) == nil)
        precondition(Connection(pairing: .init(origin: origin, key: key, serverId: invalid)) == nil)
    }
    for tail in ["", String(suffix.dropLast()), suffix + "b", suffix + "&x", suffix + "#", suffix + "\n",
                 String(suffix.dropLast()) + "+", String(suffix.dropFirst()), "/?key=" + String(suffix.dropFirst(6))] {
        precondition(Connection("http://localhost:4176" + tail) == nil)
    }
}

private actor MemoryStore: PairingStore {
    var value: [Connection.Pairing]
    init(_ initial: [Connection.Pairing]) { value = initial }
    func load() -> [Connection.Pairing] { value }
    func save(_ pairings: [Connection.Pairing]) { value = pairings }
}

@MainActor
private func exerciseModel(_ link: Connection, mode: String) async throws {
    let pairing = Connection.Pairing(origin: String(link.root.absoluteString.dropLast()),
                                     key: String(repeating: "d", count: 43),
                                     serverId: String(repeating: "s", count: 43))
    let legacy = try PairingKeychain.decode(JSONEncoder().encode(pairing))
    precondition(legacy == [pairing])
    var initial = mode == "initial" ? [] : legacy
    if mode == "switch" || mode == "add" {
        let other = Connection.Pairing(origin: CommandLine.arguments[2], key: pairing.key, serverId: pairing.serverId)
        initial = mode == "switch" ? [other, pairing] : [other]
    }
    let store = MemoryStore(initial)
    let model = ConnectionModel(store: store)
    func waitForIdle() async throws {
        while model.phase != .idle { try await Task.sleep(for: .milliseconds(5)) }
    }

    await model.start()
    switch mode {
    case "add":
        model.cancel()
        for _ in 0..<2 {
            model.connect(link)
            try await waitForIdle()
            precondition(model.connection?.pairing == pairing)
            model.close(.back)
            let entries = await store.load()
            precondition(entries == [pairing] + initial)
        }
        return print("added")
    case "switch":
        let other = initial[0]
        while model.message == nil { try await Task.sleep(for: .milliseconds(5)) }
        model.select(pairing)
        try await waitForIdle()
        let entries = await store.load()
        let decoded = try PairingKeychain.decode(JSONEncoder().encode(entries))
        precondition(decoded == [pairing, other])
        model.close(.back)
        let restarted = ConnectionModel(store: store)
        await restarted.start()
        while restarted.phase != .idle { try await Task.sleep(for: .milliseconds(5)) }
        precondition(restarted.connection?.pairing == pairing && restarted.saved == decoded)
        restarted.close(.back)
        await restarted.forget(other)?.value
        let remaining = await store.load()
        precondition(remaining == [pairing])
        return print("switched")
    case "initial":
        model.connect(link)
    case "delete":
        await model.forget(pairing)?.value
    case "cancel":
        while model.message == nil { try await Task.sleep(for: .milliseconds(5)) }
        model.cancel()
        model.connect(link)
        try await Task.sleep(for: .milliseconds(1100))
    default: break
    }
    try await waitForIdle()
    let editor = model.connection
    if let editor {
        if mode == "cancelUpdate" {
            let task = Task { try await editor.checkForUpdate() }
            task.cancel()
            do {
                _ = try await task.value
                preconditionFailure("취소한 업데이트 요청이 완료됨")
            } catch is CancellationError { return print("cancelled") }
        }
        if mode == "update" {
            guard let update = try? await editor.checkForUpdate() else { return print("blocked") }
            return print(update.code, update.name, update.url.absoluteString)
        }
        if let saved = editor.pairing {
            precondition(saved == pairing)
            precondition(editor.url.absoluteString == pairing.origin + "/#key=" + pairing.key)
        } else {
            precondition(editor.url == link.url)
        }
        model.close(.back)
        try await waitForIdle()
        await model.start()
        precondition(model.connection == nil && model.phase == .idle)
    }
    let stored = await store.load()
    precondition(stored == model.saved)
    precondition(stored.isEmpty || stored == [pairing])
    print(editor == nil ? "closed" : editor?.pairing == nil ? "temporary" : "device",
          stored.isEmpty ? "empty" : "saved")
}

// iPad와 동일한 WebKit 구성을 macOS에서 창을 띄우지 않고 시험한다.
@MainActor
private final class Navigation: NSObject, WKNavigationDelegate, WKDownloadDelegate {
    let root: URL
    var loaded: CheckedContinuation<Void, Never>?
    var downloaded: CheckedContinuation<Void, Never>?
    var update: CheckedContinuation<Bool, Never>?
    var returned: CheckedContinuation<Void, Never>?

    init(root: URL) { self.root = root }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded?.resume()
        loaded = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        let isUpdate = await WebConfiguration.isUpdateRequest(action, in: webView, for: root)
        if action.request.url?.scheme == "tabletcontrol", action.request.url?.host() == "update" {
            let otherRoot = URL(string: "http://127.0.0.1/")!
            let other = await WebConfiguration.isUpdateRequest(action, in: webView, for: otherRoot)
            precondition(!other)
            update?.resume(returning: isUpdate)
            update = nil
            return .cancel
        }
        precondition(!isUpdate)
        if action.shouldPerformDownload {
            precondition(action.request.url?.absoluteString.hasPrefix("blob:http://127.0.0.1:") == true)
            precondition(action.targetFrame?.isMainFrame == true)
            return .download
        }
        if action.request.url?.absoluteString == "tabletcontrol://connect" {
            precondition(action.sourceFrame.isMainFrame && action.targetFrame?.isMainFrame == true)
            returned?.resume()
            returned = nil
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String) async -> URL? {
        precondition(response.mimeType == "image/png")
        downloaded?.resume()
        downloaded = nil
        return nil
    }
}

@main
struct ConnectionTests {
    @MainActor static func main() async throws {
        if CommandLine.arguments.contains("--addresses") { return checkAddresses() }
        guard let address = readLine(), let connection = Connection(address) else { fatalError("잘못된 테스트 주소") }
        if CommandLine.arguments.contains("--model"), let mode = CommandLine.arguments.last {
            return try await exerciseModel(connection, mode: mode)
        }
        do {
            _ = try await connection.verify()
        } catch Connection.Failure.wrongServer {
            return print("wrongServer")
        } catch Connection.Failure.invalidKey {
            return print("invalidKey")
        }
        if CommandLine.arguments.contains("--web") {
            NSApplication.shared.setActivationPolicy(.prohibited)
            let config = try await WebConfiguration.make(for: connection.root)!
            let web = WKWebView(frame: .zero, configuration: config)
            precondition(web.configuration.websiteDataStore.isPersistent)
            let navigation = Navigation(root: connection.root)
            web.navigationDelegate = navigation
            await withCheckedContinuation {
                navigation.loaded = $0
                web.load(URLRequest(url: connection.url))
            }
            let check = try await web.callAsyncJavaScript("""
                localStorage.setItem("test", "1")
                localStorage.setItem("paired", "legacy")
                sessionStorage.setItem("paired", "current")
                const crossOrigin = await fetch(location.origin.replace("127.0.0.1", "localhost") + "/other",
                    {mode:"no-cors"}).then(() => false, () => true)
                return navigator.userAgent.endsWith(" TabletControlTablet/1.0 TabletControlIPad/12/3.2.1") &&
                    !localStorage.getItem("paired") && sessionStorage.getItem("paired") === "current" &&
                    localStorage.getItem("test") === "1" && received && !location.hash && crossOrigin &&
                    (await fetch("/same")).ok && window.open("/popup") === null
                """, arguments: [:], in: nil, contentWorld: .page)
            precondition(check as? Bool == true)
            await withCheckedContinuation {
                navigation.downloaded = $0
                web.evaluateJavaScript("""
                    document.createElement("canvas").toBlob(png => {
                        const a = document.createElement("a")
                        a.href = URL.createObjectURL(png)
                        a.download = "수정안.png"
                        a.click()
                    }, "image/png")
                    """)
            }
            func checkUpdate(_ script: String, allowed: Bool) async {
                let result = await withCheckedContinuation {
                    navigation.update = $0
                    web.evaluateJavaScript(script)
                }
                precondition(result == allowed, script)
            }
            await checkUpdate("window.location.assign('tabletcontrol://update?url=https://example.com')", allowed: false)
            await checkUpdate("""
                const frame = document.createElement("iframe")
                frame.src = "tabletcontrol://update"
                document.body.appendChild(frame)
                """, allowed: false)
            await checkUpdate("""
                frame.remove()
                const child = document.createElement("iframe")
                child.srcdoc = "<script>top.location.assign('tabletcontrol://update')</script>"
                document.body.appendChild(child)
                """, allowed: false)
            await checkUpdate("child.remove(); window.location.assign('tabletcontrol://update')", allowed: true)
            await withCheckedContinuation {
                navigation.returned = $0
                web.evaluateJavaScript("location.href = 'tabletcontrol://connect'")
            }
        }
        print("accepted")
    }
}
