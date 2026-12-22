import SwiftUI
import WebKit

struct Editor: UIViewControllerRepresentable {
    let connection: Connection
    let close: (EditorExit) -> Void

    func makeUIViewController(context: Context) -> EditorController {
        EditorController(connection: connection, close: close)
    }

    func updateUIViewController(_ controller: EditorController, context: Context) {}

    static func dismantleUIViewController(_ controller: EditorController, coordinator: ()) {
        controller.stop()
    }
}

final class EditorController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let connection: Connection
    private var root: URL { connection.root }
    private var initialURL: URL?
    private var editorLoaded = false
    private var close: ((EditorExit) -> Void)?
    private var web: WKWebView?
    private var timeout: Task<Void, Never>?
    private var updateCheck: Task<Void, Never>?
    private weak var updateAlert: UIAlertController?
    private let spinner = UIActivityIndicatorView(style: .large)
    private lazy var exporter = PNGExporter(presenter: self)

    init(connection: Connection, close: @escaping (EditorExit) -> Void) {
        self.connection = connection
        initialURL = connection.url
        self.close = close
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Background")
        spinner.center = CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        spinner.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        spinner.startAnimating()
        view.addSubview(spinner)

        // 이전 서버에서도 펜과 편집 영역을 가리지 않고 연결 화면으로 돌아갈 수 있다.
        let edge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(swiped))
        edge.edges = .left
        edge.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        view.addGestureRecognizer(edge)
        let command = UIKeyCommand(input: "k", modifierFlags: [.command, .shift], action: #selector(confirmExit))
        command.discoverabilityTitle = "다른 Mac에 연결"
        addKeyCommand(command)

        timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            if !Task.isCancelled { self?.failed() }
        }
        Task {
            do {
                guard let config = try await WebConfiguration.make(for: root),
                      close != nil, let initialURL else { return failed() }
                let web = WKWebView(frame: view.bounds, configuration: config)
                self.web = web
                web.navigationDelegate = self
                web.uiDelegate = self
                web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                web.isOpaque = false
                web.allowsLinkPreview = false
                web.scrollView.contentInsetAdjustmentBehavior = .never
                web.scrollView.bounces = false
                view.insertSubview(web, belowSubview: spinner)
                web.scrollView.panGestureRecognizer.require(toFail: edge)
                web.load(URLRequest(url: initialURL, timeoutInterval: 12))
            } catch {
                failed()
            }
        }
    }

    @objc private func swiped(_ gesture: UIScreenEdgePanGestureRecognizer) {
        if gesture.state == .ended, gesture.translation(in: view).x > 72 { confirmExit() }
    }

    override func accessibilityPerformEscape() -> Bool {
        confirmExit()
        return true
    }

    @objc private func confirmExit() {
        guard presentedViewController == nil else { return }
        let alert = UIAlertController(title: "다른 Mac에 연결할까요?",
                                      message: "현재 편집기가 닫힙니다. 필요한 수정안은 먼저 저장하세요.",
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "취소", style: .cancel))
        alert.addAction(UIAlertAction(title: "연결 화면으로", style: .default) { [weak self] _ in
            self?.finish(.back)
        })
        present(alert, animated: true)
    }

    func stop() {
        close = nil
        timeout?.cancel()
        updateCheck?.cancel()
        updateAlert?.dismiss(animated: false)
        web?.stopLoading()
        exporter.cancel()
    }

    private func finish(_ reason: EditorExit) {
        guard let close else { return }
        stop()
        close(reason)
    }

    private func failed() {
        finish(.failed)
    }

    private var canUpdate: Bool {
        close != nil && editorLoaded && timeout == nil
            && viewIfLoaded?.window?.windowScene?.activationState == .foregroundActive
            && web?.url?.absoluteString.hasPrefix(root.absoluteString) == true
    }

    private func checkForUpdate() {
        guard canUpdate, updateCheck == nil, presentedViewController == nil else { return }
        spinner.startAnimating()
        updateCheck = Task { [weak self, connection] in
            let update = try? await connection.checkForUpdate()
            guard let self, !Task.isCancelled else { return }
            self.updateCheck = nil
            spinner.stopAnimating()
            guard canUpdate, presentedViewController == nil else { return }
            guard let update else {
                return updateFailed("Mac에 연결되어 있는지, 더 높은 빌드와 배포 링크가 있는지 확인하세요.")
            }
            confirmUpdate(update)
        }
    }

    private func confirmUpdate(_ update: AppUpdate) {
        let store = update.url.host() == "testflight.apple.com" ? "TestFlight" : "App Store"
        let alert = UIAlertController(title: "\(store) 링크를 열까요?",
                                      message: "TabletControl \(update.name) (빌드 \(update.code))\n\(update.url.absoluteString)\n\n필요한 수정안은 설치 전에 저장하세요.",
                                      preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "취소", style: .cancel))
        alert.addAction(UIAlertAction(title: "열기", style: .default) { [weak self] _ in
            guard let self, canUpdate else { return }
            UIApplication.shared.open(update.url) { [weak self] opened in
                if !opened { self?.updateFailed("링크를 열 수 없습니다. Mac에서 배포 주소를 확인하세요.") }
            }
        })
        updateAlert = alert
        present(alert, animated: true)
    }

    private func updateFailed(_ message: String) {
        guard canUpdate, presentedViewController == nil else { return }
        let alert = UIAlertController(title: "업데이트할 수 없습니다", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "확인", style: .default))
        updateAlert = alert
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame == true, let url = action.request.url else { return .cancel }
        if webView === web, canUpdate, await WebConfiguration.isUpdateRequest(action, in: webView, for: root) {
            checkForUpdate()
            return .cancel
        }
        if editorLoaded, action.sourceFrame.isMainFrame, url.absoluteString == "tabletcontrol://connect" {
            finish(.forget)
            return .cancel
        }
        if action.shouldPerformDownload, url.absoluteString.hasPrefix("blob:" + root.absoluteString) {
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
            failed()
            return .cancel
        }
        return .allow
    }

    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        failed()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if timeout != nil { failed() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if timeout != nil { failed() }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        editorLoaded = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        timeout?.cancel()
        timeout = nil
        spinner.stopAnimating()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed() }

    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }

    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo,
                 decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    @available(iOS 27.0, *)
    func webView(_ webView: WKWebView, requestGeolocationPermissionFor origin: WKSecurityOrigin,
                 initiatedBy frame: WKFrameInfo) async -> WKPermissionDecision { .deny }

    // iPadOS의 기본 파일 선택기를 사용하고, 편집기가 만든 PNG 다운로드만 별도로 처리한다.
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = exporter
    }
}
