import WebKit

@MainActor
enum WebConfiguration {
    static func isUpdateRequest(_ action: WKNavigationAction, in web: WKWebView, for root: URL) async -> Bool {
        let frame = action.sourceFrame
        let origin = frame.securityOrigin
        let defaultPort = root.scheme == "https" ? 443 : 80
        guard action.request.url?.absoluteString == "tabletcontrol://update",
              action.request.httpMethod == "GET", action.navigationType == .other, !action.shouldPerformDownload,
              action.targetFrame?.isMainFrame == true, frame.isMainFrame, frame.webView === web,
              web.url?.absoluteString.hasPrefix(root.absoluteString) == true,
              origin.protocol == root.scheme, origin.host == root.host(),
              (origin.port == 0 ? defaultPort : origin.port) == (root.port ?? defaultPort) else { return false }

        // iframe에서 top.location을 바꿔도 WebKit이 메인 프레임을 출처로 보고할 수 있다.
        let mainOnly = try? await web.callAsyncJavaScript("return window.length === 0", arguments: [:],
                                                         in: nil, contentWorld: .defaultClient)
        return mainOnly as? Bool == true
    }

    static func make(for root: URL) async throws -> WKWebViewConfiguration? {
        // 탐색 정책만으로는 이미지, 스크립트, fetch 등 하위 요청을 막을 수 없다.
        guard let store = WKContentRuleListStore.default() else { return nil }
        let allowed = "^(blob:)?" + NSRegularExpression.escapedPattern(for: root.absoluteString)
        let pattern = String(decoding: try JSONEncoder().encode(allowed), as: UTF8.self)
        let rules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
         {"trigger":{"url-filter":\(pattern)},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^tabletcontrol://connect$"},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^tabletcontrol://update$"},"action":{"type":"ignore-previous-rules"}}]
        """
        let id = UUID().uuidString
        let list = try await store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: rules)
        try? await store.removeContentRuleList(forIdentifier: id)
        guard let list else { return nil }

        let config = WKWebViewConfiguration()
        // Keep per-participant drafts in IndexedDB across launches. Older Mac editors
        // wrote the connection key to localStorage instead of sessionStorage.
        let sessionOnly = """
        (() => {
          localStorage.removeItem('paired')
          const setItem = Storage.prototype.setItem
          Storage.prototype.setItem = function (key, value) {
            if (this !== localStorage || key !== 'paired') setItem.call(this, key, value)
          }
        })()
        """
        config.userContentController.addUserScript(WKUserScript(
            source: sessionOnly, injectionTime: .atDocumentStart, forMainFrameOnly: true
        ))
        let version = AppUpdate.installed.map { "TabletControlIPad/\($0.code)/\($0.name)" }
        config.applicationNameForUserAgent = [config.applicationNameForUserAgent, "TabletControlTablet/1.0", version]
            .compactMap { $0 }.joined(separator: " ")
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(list)
        return config
    }
}
