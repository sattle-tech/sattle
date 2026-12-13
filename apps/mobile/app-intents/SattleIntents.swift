import AppIntents
internal import ExpoAppIntents
import Foundation

/**
 * What Siri can do in Sattle, on iOS 27 and later.
 *
 * Each intent hands what was said to Sattle's server (SattleAPI), which does
 * it, or asks the one thing it needs, and these say its answer. Anything that
 * fits one group is done at once and said back with the group's name, so the
 * person hears where it went; a question comes only when a group has to be
 * picked, or someone added to one, or one made. Paying needs the app (UPI or
 * a wallet), and so does opening a group: those two open it.
 *
 * Every intent asks for an unlocked phone: these are someone's debts.
 */

/** Asks the server again, with what it asked for added, until it has done it or can't. */
@available(iOS 27.0, *)
private protocol Conversation: AppIntent {}

@available(iOS 27.0, *)
extension Conversation {
  /**
   * Picks a group from those the server offers, and a new group when it
   * offers one. Returns the body to ask again with, or nil when the person
   * chose neither.
   */
  func choose(_ answer: AssistantAnswer, in body: [String: Any]) async throws -> [String: Any]? {
    let groups = Array((answer.options ?? []).prefix(8))
    var options = groups.map { g in
      IntentChoiceOption(title: g.adds.isEmpty ? "\(g.name)" : "\(g.name), adding \(and(g.adds))")
    }
    if let newGroup = answer.newGroup { options.append(IntentChoiceOption(title: "A new group with \(newGroup)")) }
    options.append(.cancel)
    let picked = try await requestChoice(between: options, dialog: "\(answer.say)")
    guard let index = options.firstIndex(of: picked), picked != .cancel else { return nil }
    var next = body
    if index < groups.count {
      next["groupId"] = groups[index].id
    } else {
      next["newGroup"] = true
    }
    return next
  }
}

/** "Priya", "Priya and Aman", "Priya, Aman and Om". */
private func and(_ names: [String]) -> String {
  guard names.count > 1 else { return names.first ?? "" }
  return names.dropLast().joined(separator: ", ") + " and " + names.last!
}

// MARK: - Adding a spend

@available(iOS 27.0, *)
struct AddSpendIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Add a Spend"
  static let description = IntentDescription(
    "Adds a spend, split equally, to the group it fits: the one everyone you name is in, or your default group. Sattle says what it added, and where."
  )
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(
    title: "Spend",
    description: "What it was for, how much, and who it’s split with. For example: dinner, 2400, with Priya and Aman.",
    requestValueDialog: "What did you spend, and who’s it split with?"
  )
  var spend: String

  @Parameter(title: "Group", description: "Leave it empty for the group that fits.")
  var group: GroupEntity?

  @Parameter(title: "Amount", description: "When it isn’t in what you said.", requestValueDialog: "How much was it?")
  var amount: Double?

  @Parameter(title: "For", description: "What it was for, when it isn’t in what you said.", requestValueDialog: "What was it for?")
  var forWhat: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Add \(\.$spend) to \(\.$group)") {
      \.$amount
      \.$forWhat
    }
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var body: [String: Any] = ["text": spend]
    if let group { body["groupId"] = group.id }
    if let amount { body["amount"] = amount }
    if let forWhat { body["description"] = forWhat }

    for _ in 0..<6 {
      let answer = try await SattleAPI.assistant("POST", "/assistant/spend", body: body)
      switch answer.kind {
      case "ask" where answer.field == "amount":
        body["amount"] = try await $amount.requestValue("\(answer.say)")
      case "ask":
        body["description"] = try await $forWhat.requestValue("\(answer.say)")
      case "choose_group":
        guard let next = try await choose(answer, in: body) else { return .result(dialog: "Okay, I didn’t add it.") }
        body = next
      case "confirm":
        try await requestConfirmation(actionName: .add, dialog: "\(answer.say)")
        body["confirmed"] = true
      default:
        return .result(dialog: "\(answer.say)")
      }
    }
    throw SattleError.said("I couldn’t add that. Add it in Sattle.")
  }
}

@available(iOS 27.0, *)
struct UndoLastSpendIntent: AppIntent {
  static let title: LocalizedStringResource = "Remove My Last Spend"
  static let description = IntentDescription("Takes back the last spend you added, in any group, once you say yes.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let answer = try await SattleAPI.assistant("POST", "/assistant/undo-spend", body: [:])
    guard answer.kind == "confirm", let expenseId = answer.expenseId else { return .result(dialog: "\(answer.say)") }
    let remove = ConfirmationActionName.custom(
      acceptLabel: "Remove", acceptAlternatives: ["Delete it", "Take it back"],
      denyLabel: "Keep", denyAlternatives: ["Keep it"], destructive: true)
    try await requestConfirmation(actionName: remove, dialog: "\(answer.say)")
    let done = try await SattleAPI.assistant("POST", "/assistant/undo-spend", body: ["expenseId": expenseId, "confirmed": true])
    return .result(dialog: "\(done.say)")
  }
}

// MARK: - Balances

@available(iOS 27.0, *)
struct BalanceIntent: AppIntent {
  static let title: LocalizedStringResource = "Check Balances"
  static let description = IntentDescription("Who owes you, and whom you owe: overall, with one person, or in one group.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Person", description: "Leave it empty for everyone.")
  var person: PersonEntity?

  @Parameter(title: "Group", description: "Leave it empty for all your groups.")
  var group: GroupEntity?

  static var parameterSummary: some ParameterSummary {
    Summary("Check balances with \(\.$person) in \(\.$group)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var query: [URLQueryItem] = []
    if let person { query.append(URLQueryItem(name: "with", value: person.name)) }
    if let group { query.append(URLQueryItem(name: "group", value: group.id)) }
    let answer = try await SattleAPI.assistant("GET", "/assistant/balance", query: query)
    return .result(dialog: "\(answer.say)")
  }
}

// MARK: - Marking a debt paid

/**
 * Marks it at once, as Mark as settled does in the app. Asks which group only
 * when it has to, and, through `fill`, for whom or how much when that wasn't said.
 */
@available(iOS 27.0, *)
private func markPaid<I: Conversation>(
  _ intent: I,
  _ first: [String: Any],
  fill: (AssistantAnswer) async throws -> [String: Any]?
) async throws -> String {
  var body = first
  for _ in 0..<4 {
    let answer = try await SattleAPI.assistant("POST", "/assistant/settle", body: body)
    switch answer.kind {
    case "choose_group":
      guard let next = try await intent.choose(answer, in: body) else { return "Okay, I didn’t mark anything." }
      body = next
    case "ask":
      guard let more = try await fill(answer) else { return answer.say }
      body.merge(more) { _, new in new }
    default:
      return answer.say
    }
  }
  throw SattleError.said("I couldn’t mark that. Do it in Sattle.")
}

/** Asks for the amount, when the server asks for one. */
@available(iOS 27.0, *)
private func amountAsked(_ answer: AssistantAnswer, _ ask: (String) async throws -> Double) async throws -> [String: Any]? {
  guard answer.field == "amount" else { return nil }
  return ["amount": try await ask(answer.say)]
}

@available(iOS 27.0, *)
struct RecordPaymentIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Mark a Payment"
  static let description = IntentDescription(
    "Marks a debt paid, all of it or part: “Priya paid me 500”, or “I paid Aman”. It can be undone in Sattle."
  )
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(
    title: "Payment",
    description: "Who paid whom, and how much. Leave out the amount for all of it.",
    requestValueDialog: "Who paid whom, and how much?"
  )
  var payment: String

  @Parameter(title: "Who", description: "Who with, when it isn’t in what you said.", requestValueDialog: "Who with?")
  var who: String?

  @Parameter(title: "Amount", description: "When it isn’t in what you said.", requestValueDialog: "How much?")
  var amount: Double?

  static var parameterSummary: some ParameterSummary {
    Summary("Mark \(\.$payment)") {
      \.$who
      \.$amount
    }
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var body: [String: Any] = ["text": payment]
    if let who { body["person"] = who }
    if let amount { body["amount"] = amount }
    let said = try await markPaid(self, body) { answer in
      if answer.field == "person" { return ["person": try await $who.requestValue("\(answer.say)")] }
      return try await amountAsked(answer) { try await $amount.requestValue("\($0)") }
    }
    return .result(dialog: "\(said)")
  }
}

@available(iOS 27.0, *)
struct TheyPaidMeIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Someone Paid Me"
  static let description = IntentDescription("Marks what someone owes you paid: all of it, or the amount given. It can be undone in Sattle.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Person", requestValueDialog: "Who paid you?")
  var person: PersonEntity

  @Parameter(title: "Amount", description: "Leave it empty for all of it.")
  var amount: Double?

  static var parameterSummary: some ParameterSummary {
    Summary("\(\.$person) paid me \(\.$amount)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var body: [String: Any] = ["person": person.name, "direction": "they_paid"]
    if let amount { body["amount"] = amount }
    let said = try await markPaid(self, body) { answer in
      try await amountAsked(answer) { try await $amount.requestValue("\($0)") }
    }
    return .result(dialog: "\(said)")
  }
}

@available(iOS 27.0, *)
struct IPaidIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "I Paid Someone"
  static let description = IntentDescription("Marks what you owe someone paid: all of it, or the amount given. It can be undone in Sattle.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Person", requestValueDialog: "Whom did you pay?")
  var person: PersonEntity

  @Parameter(title: "Amount", description: "Leave it empty for all of it.")
  var amount: Double?

  static var parameterSummary: some ParameterSummary {
    Summary("I paid \(\.$person) \(\.$amount)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var body: [String: Any] = ["person": person.name, "direction": "i_paid"]
    if let amount { body["amount"] = amount }
    let said = try await markPaid(self, body) { answer in
      try await amountAsked(answer) { try await $amount.requestValue("\($0)") }
    }
    return .result(dialog: "\(said)")
  }
}

// MARK: - Opening the app

@available(iOS 27.0, *)
struct PayIntent: AppIntent {
  static let title: LocalizedStringResource = "Pay Someone"
  static let description = IntentDescription("Opens Sattle on what you owe someone, to pay it with UPI or Lightning.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  /** Starts out of sight, and opens Sattle only when there's something to pay. */
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

  @Parameter(title: "Person", requestValueDialog: "Whom do you want to pay?")
  var person: PersonEntity

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    let answer = try await SattleAPI.assistant("GET", "/assistant/balance", query: [URLQueryItem(name: "with", value: person.name)])
    guard answer.kind == "done" else { return .result(dialog: "\(answer.say)") }
    guard answer.youOwe == true else { return .result(dialog: "Nothing to pay. \(answer.say)") }
    if systemContext.currentMode.canContinueInForeground {
      try await continueInForeground(alwaysConfirm: false)
    }
    await AppIntentDispatcher.shared.dispatch(name: "pay", params: ["name": .string(person.name)])
    return .result(dialog: "Opening what you owe \(person.name).")
  }
}

@available(iOS 27.0, *)
struct OpenGroupIntent: AppIntent {
  static let title: LocalizedStringResource = "Open a Group"
  static let description = IntentDescription("Opens one of your groups in Sattle.")
  static let openAppWhenRun = true

  @Parameter(title: "Group", requestValueDialog: "Which group?")
  var group: GroupEntity

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog {
    await AppIntentDispatcher.shared.dispatch(name: "openGroup", params: ["groupId": .string(group.id)])
    return .result(dialog: "Opening \(group.name).")
  }
}

// MARK: - Groups

@available(iOS 27.0, *)
struct SetDefaultGroupIntent: AppIntent {
  static let title: LocalizedStringResource = "Set the Default Group"
  static let description = IntentDescription(
    "The group a spend goes to when you don’t name one, or when the people you name are in more than one group."
  )
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Group", requestValueDialog: "Which group should be your default?")
  var group: GroupEntity

  private struct Answer: Decodable {
    let groupId: String?
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let _: Answer = try await SattleAPI.send("PUT", "/me/default-group", body: ["groupId": group.id])
    return .result(dialog: "\(group.name) is your default group now. A spend that doesn’t name a group goes there.")
  }
}

@available(iOS 27.0, *)
struct NewGroupIntent: AppIntent {
  static let title: LocalizedStringResource = "Make a Group"
  static let description = IntentDescription("Makes a group, with the people you name in it.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(
    title: "Group",
    description: "Its name, and who’s in it. For example: Goa trip with Priya and Aman.",
    requestValueDialog: "What’s the group called, and who’s in it?"
  )
  var group: String

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let answer = try await SattleAPI.assistant("POST", "/assistant/group", body: ["text": group])
    return .result(dialog: "\(answer.say)")
  }
}
