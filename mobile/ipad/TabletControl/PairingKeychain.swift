import Foundation
import Security

protocol PairingStore: Actor {
    func load() throws -> Connection.Pairing?
    func save(_ pairing: Connection.Pairing) throws
    func remove() throws
}

actor PairingKeychain: PairingStore {
    private struct Failure: Error { let status: OSStatus }

    private var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword,
         kSecAttrService: Bundle.main.bundleIdentifier ?? "local.tabletcontrol.ipad",
         kSecAttrAccount: "last-main-mac",
         kSecAttrSynchronizable: false]
    }

    func load() throws -> Connection.Pairing? {
        var lookup = query
        lookup[kSecReturnData] = true
        var value: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data else { throw Failure(status: status) }
        return try JSONDecoder().decode(Connection.Pairing.self, from: data)
    }

    func save(_ pairing: Connection.Pairing) throws {
        let values: [CFString: Any] = [
            kSecAttrAccessible: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData: try JSONEncoder().encode(pairing),
        ]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(values) { _, value in value } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }

    func remove() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
    }
}
