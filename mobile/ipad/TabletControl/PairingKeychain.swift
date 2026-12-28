import Foundation
import Security

protocol PairingStore: Actor {
    func load() throws -> [Connection.Pairing]
    func save(_ pairings: [Connection.Pairing]) throws
}

actor PairingKeychain: PairingStore {
    private struct Failure: Error { let status: OSStatus }

    private var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword,
         kSecAttrService: Bundle.main.bundleIdentifier ?? "local.tabletcontrol.ipad",
         kSecAttrAccount: "last-main-mac",
         kSecAttrSynchronizable: false]
    }

    func load() throws -> [Connection.Pairing] {
        var lookup = query
        lookup[kSecReturnData] = true
        var value: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &value)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = value as? Data else { throw Failure(status: status) }
        return try Self.decode(data)
    }

    // 기존 계정을 유지하고 단일 등록도 첫 항목으로 읽는다.
    static func decode(_ data: Data) throws -> [Connection.Pairing] {
        let decoder = JSONDecoder()
        if let legacy = try? decoder.decode(Connection.Pairing.self, from: data) {
            return [legacy]
        }
        return try decoder.decode([Connection.Pairing].self, from: data)
    }

    func save(_ pairings: [Connection.Pairing]) throws {
        if pairings.isEmpty { return try remove() }
        let values: [CFString: Any] = [
            kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData: try JSONEncoder().encode(pairings),
        ]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(values) { _, value in value } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    private func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}
