import WebKit

@MainActor
enum WebConfiguration {
    static func make(for root: URL) async throws -> WKWebViewConfiguration? {
        // 탐색 정책만으로는 이미지, 스크립트, fetch 등 하위 요청을 막을 수 없다.
        guard let store = WKContentRuleListStore.default() else { return nil }
        let allowed = "^(blob:)?" + NSRegularExpression.escapedPattern(for: root.absoluteString)
        let pattern = String(decoding: try JSONEncoder().encode(allowed), as: UTF8.self)
        let rules = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
         {"trigger":{"url-filter":\(pattern)},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^tabletcontrol://connect$"},"action":{"type":"ignore-previous-rules"}}]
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
        config.applicationNameForUserAgent = [config.applicationNameForUserAgent, "TabletControlTablet/1.0"]
            .compactMap { $0 }.joined(separator: " ")
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(list)
        return config
    }
}
