import Foundation
import Security

/**
 * Where Siri finds the account: the API's address and the account's sign-in
 * key. The app puts them here whenever it opens an account, and takes them
 * away when it's signed out or deleted (src/siri/siri.ts), so the intents can
 * ask Sattle's server themselves and say its answer without opening the app.
 *
 * In the keychain, for this device only, readable once it has been unlocked
 * since it started: the intents ask for an unlocked phone anyway.
 */
enum SattleSession {
  struct Stored: Codable {
    let apiUrl: String
    let token: String
  }

  private static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "tech.sattle.siri",
    kSecAttrAccount as String: "session",
  ]

  static func read() -> Stored? {
    var q = query
    q[kSecReturnData as String] = true
    q[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
    return try? JSONDecoder().decode(Stored.self, from: data)
  }

  static func write(_ stored: Stored) {
    guard let data = try? JSONEncoder().encode(stored) else { return }
    clear()
    var q = query
    q[kSecValueData as String] = data
    q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    SecItemAdd(q as CFDictionary, nil)
  }

  static func clear() {
    SecItemDelete(query as CFDictionary)
  }
}
