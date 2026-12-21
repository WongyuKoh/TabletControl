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
    for tail in ["", String(suffix.dropLast()), suffix + "b", suffix + "&x", suffix + "#", suffix + "\n",
                 String(suffix.dropLast()) + "+", String(suffix.dropFirst()), "/?key=" + String(suffix.dropFirst(6))] {
        precondition(Connection("http://localhost:4176" + tail) == nil)
    }
}

// iPad와 동일한 WebKit 구성을 macOS에서 창을 띄우지 않고 시험한다.
@MainActor
private final class Navigation: NSObject, WKNavigationDelegate, WKDownloadDelegate {
    var loaded: CheckedContinuation<Void, Never>?
    var downloaded: CheckedContinuation<Void, Never>?
    var returned: CheckedContinuation<Void, Never>?

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded?.resume()
        loaded = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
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
        do {
            try await connection.verify()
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
            let navigation = Navigation()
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
                return navigator.userAgent.endsWith(" TabletControlTablet/1.0") &&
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
            await withCheckedContinuation {
                navigation.returned = $0
                web.evaluateJavaScript("location.href = 'tabletcontrol://connect'")
            }
        }
        print("accepted")
    }
}
