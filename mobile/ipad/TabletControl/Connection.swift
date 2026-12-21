import Foundation

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

struct Connection {
    enum Failure: Error { case wrongServer, invalidKey }

    let root: URL
    let url: URL
    private let key: String

    init?(_ address: String) {
        guard address.utf8.count <= 512,
              var parts = URLComponents(string: address, encodingInvalidCharacters: false),
              let scheme = parts.scheme, scheme == "http" || scheme == "https",
              let host = parts.encodedHost, Self.validHost(host, https: scheme == "https"),
              let fragment = parts.percentEncodedFragment,
              fragment.wholeMatch(of: #/key=[A-Za-z0-9_-]{43}/#) != nil else { return nil }
        if let port = parts.port, !(1...65535).contains(port) { return nil }

        // 사용자 정보, 경로, 쿼리, 이스케이프가 섞인 주소는 정규화하기 전에 거부한다.
        let port = parts.port.map { ":\($0)" } ?? ""
        guard address == "\(scheme)://\(host)\(port)/#\(fragment)" else { return nil }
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
            // URLSession과 WebKit이 선행 0이 있는 옥텟을 다르게 해석할 수 있다.
            guard !host.split(separator: ".").contains(where: { $0.count > 1 && $0.first == "0" })
            else { return false }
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

    func verify() async throws {
        struct Session: Decodable { let role: String }
        struct Status: Decodable {
            struct Participant: Decodable { let id, name: String }
            let sharing: Bool
            let participant: Participant?
        }

        let config = URLSessionConfiguration.ephemeral
        config.waitsForConnectivity = true
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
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

        // 관리자 포트에는 키를 보내지 않는다. 메인 태블릿 응답에는 participant가 없다.
        guard try await read("api/session", as: Session.self)?.role == "guest" else {
            throw Failure.wrongServer
        }
        try Task.checkCancellation()
        guard let status = try await read("api/status", as: Status.self, token: key), status.sharing else {
            throw Failure.invalidKey
        }
        if let person = status.participant, person.id.isEmpty || person.id == "main" || person.name.isEmpty {
            throw Failure.invalidKey
        }
    }
}
