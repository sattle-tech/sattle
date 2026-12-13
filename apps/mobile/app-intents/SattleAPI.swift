import AppIntents
import Foundation

/**
 * Sattle's server, asked with the account's sign-in key (SattleSession). The
 * /assistant routes (apps/api/src/routes/assistant.ts) read what was said and
 * answer with a sentence to say: these only pass words along and say the
 * answer, so what Siri can do is decided, and tested, on the server. A new
 * way of asking for something is a change there, not a new build of the app.
 */
struct AssistantAnswer: Decodable, Sendable {
  struct Choice: Decodable, Sendable {
    let id: String
    let name: String
    /** Who'd be added to it for this. */
    let adds: [String]
  }

  /** done, ask, choose_group, confirm, unclear or open. */
  let kind: String
  let say: String
  /** For an answer that's a total and what it's made of: the total, which is what's said aloud. */
  let head: String?
  /** With `head`: the rest, a line each, shown and not said. */
  let more: [String]?
  /** For `ask`: amount, description or person. */
  let field: String?
  /** For `ask` from /assistant/ask: whether the reply is an amount, or words. */
  let expects: String?
  let options: [Choice]?
  /** For `choose_group`: the name a new group of the people named would have, when one is offered. */
  let newGroup: String?
  let groupId: String?
  let expenseId: String?
  /** For a balance with one person: whether there's anything to pay them. */
  let youOwe: Bool?
  /** For `confirm`: add, make or remove, which names the button. */
  let action: String?
  /** For `open`: pay (what's owed to `name`), group (`groupId`) or app. */
  let open: String?
  let name: String?
  /** From /assistant/ask, with a question: handed back, as it came, with the reply. */
  let carry: String?
}

/**
 * Text made at run time, as a label Siri shows as it is. An interpolated
 * LocalizedStringResource ("\(name), adding \(who)") reached Siri on a
 * phone as its format, "%@, adding %@", without the values; one whose key is
 * the text itself has nothing left to fill in.
 */
func asSaid(_ text: String) -> LocalizedStringResource {
  LocalizedStringResource(stringLiteral: text)
}

/** Said to the person when something stops an intent. */
enum SattleError: Error, CustomLocalizedStringResourceConvertible {
  case signedOut
  case unreachable
  case said(String)

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .signedOut: return "Open Sattle and sign in first."
    case .unreachable: return "I couldn’t reach Sattle. Try again in a moment."
    case let .said(message): return asSaid(message)
    }
  }
}

enum SattleAPI {
  private struct Refusal: Decodable {
    let message: String
  }

  /** One request. Its answer as `T`, or the server's own words for why not. */
  static func send<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil) async throws -> T {
    guard let session = SattleSession.read(), var url = URLComponents(string: session.apiUrl + path) else {
      throw SattleError.signedOut
    }
    if !query.isEmpty { url.queryItems = query }
    guard let address = url.url else { throw SattleError.signedOut }

    var request = URLRequest(url: address, timeoutInterval: 15)
    request.httpMethod = method
    request.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }

    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await URLSession.shared.data(for: request)
    } catch {
      throw SattleError.unreachable
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 401 { throw SattleError.signedOut }
    guard (200..<300).contains(status) else {
      if let refusal = try? JSONDecoder().decode(Refusal.self, from: data) { throw SattleError.said(refusal.message) }
      throw SattleError.unreachable
    }
    do {
      return try JSONDecoder().decode(T.self, from: data)
    } catch {
      throw SattleError.unreachable
    }
  }

  static func assistant(_ method: String, _ path: String, query: [URLQueryItem] = [], body: [String: Any]? = nil) async throws -> AssistantAnswer {
    try await send(method, path, query: query, body: body)
  }
}
