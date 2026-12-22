import Foundation

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}

struct Connection {
    enum Failure: Error { case wrongServer, invalidKey, revoked }

    struct Pairing: Codable, Equatable {
        let origin, key, serverId: String
    }

    let root: URL
    let url: URL
    private let key: String
    private(set) var pairing: Pairing?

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

    init?(pairing: Pairing) {
        guard pairing.serverId.utf8.count == 43, pairing.key.utf8.count == 43,
              pairing.serverId.wholeMatch(of: #/[A-Za-z0-9_-]{43}/#) != nil,
              pairing.serverId != pairing.key else { return nil }
        self.init(pairing.origin + "/#key=" + pairing.key)
        guard pairing.origin + "/" == root.absoluteString else { return nil }
        self.pairing = pairing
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

    // QR과 초대는 한 번만 사용한다. 등록에 실패해도 이미 확인한 연결은 유효하다.
    func verify() async throws -> Connection {
        struct Status: Decodable {
            struct Participant: Decodable { let id, name: String }
            enum Field: CodingKey { case sharing, participant, pairable }
            let sharing, pairable: Bool
            let participant: Participant?

            init(from decoder: Decoder) throws {
                let fields = try decoder.container(keyedBy: Field.self)
                sharing = try fields.decode(Bool.self, forKey: .sharing)
                participant = try fields.decodeIfPresent(Participant.self, forKey: .participant)
                pairable = !fields.contains(.participant) && (try? fields.decode(Bool.self, forKey: .pairable)) == true
            }
        }
        struct Registration: Decodable { let key, serverId: String }

        let session = makeSession()
        defer { session.invalidateAndCancel() }
        try await checkServer(in: session)
        guard let data = try await request("api/status", in: session, authenticated: true),
              let status = try? JSONDecoder().decode(Status.self, from: data), status.sharing else {
            throw Failure.invalidKey
        }
        if let person = status.participant {
            guard pairing == nil, !person.id.isEmpty, person.id != "main", !person.name.isEmpty else {
                throw Failure.invalidKey
            }
            return self
        }
        guard pairing == nil, status.pairable,
              let result = try? await request("api/pairing", in: session, method: "POST", authenticated: true),
              let registration = try? JSONDecoder().decode(Registration.self, from: result),
              registration.key != key, registration.serverId != key else { return self }
        let saved = Pairing(origin: String(root.absoluteString.dropLast()), key: registration.key,
                            serverId: registration.serverId)
        return Connection(pairing: saved) ?? self
    }

    func revoke() async throws {
        guard pairing != nil else { return }
        let session = makeSession()
        defer { session.invalidateAndCancel() }
        try await checkServer(in: session)
        _ = try await request("api/pairing", in: session, method: "DELETE", authenticated: true)
    }

    func checkForUpdate() async throws -> AppUpdate? {
        let session = makeSession()
        defer { session.invalidateAndCancel() }
        try await checkServer(in: session)
        guard let data = try await request("api/updates", in: session, authenticated: true) else { return nil }
        try Task.checkCancellation()
        return AppUpdate(manifest: data)
    }

    // 같은 IP가 다른 Mac에 할당될 수 있으므로 기기 키를 보내기 전에 서버를 확인한다.
    private func checkServer(in session: URLSession) async throws {
        struct Session: Decodable { let role: String }
        struct Identity: Decodable { let serverId: String }

        guard let data = try await request("api/session", in: session),
              (try? JSONDecoder().decode(Session.self, from: data))?.role == "guest" else {
            throw Failure.wrongServer
        }
        if let pairing {
            guard let data = try await request("api/pairing", in: session),
                  let identity = try? JSONDecoder().decode(Identity.self, from: data),
                  identity.serverId.utf8.elementsEqual(pairing.serverId.utf8) else {
                throw Failure.wrongServer
            }
        }
    }

    private func makeSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.waitsForConnectivity = true
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }

    private func request(_ path: String, in session: URLSession, method: String = "GET",
                         authenticated: Bool = false) async throws -> Data? {
        try Task.checkCancellation()
        var request = URLRequest(url: root.appending(path: path))
        request.httpMethod = method
        if authenticated { request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization") }
        let (bytes, response) = try await session.bytes(for: request)
        guard response.url == request.url, let http = response as? HTTPURLResponse else { return nil }
        if authenticated, pairing != nil, [401, 403].contains(http.statusCode) { throw Failure.revoked }
        if [408, 429].contains(http.statusCode) || http.statusCode >= 500 { throw URLError(.badServerResponse) }
        guard http.statusCode == 200, http.mimeType == "application/json" else { return nil }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 4096 else { return nil }
            data.append(byte)
        }
        return data
    }
}
