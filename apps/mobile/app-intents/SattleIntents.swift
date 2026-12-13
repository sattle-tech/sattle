import AppIntents
internal import ExpoAppIntents
import Foundation
import SwiftUI

/**
 * What Siri can do in Sattle, on iOS 27 and later.
 *
 * Whatever is said in the speaker's own words (a spend, a payment, a new
 * group, a question) goes to one place on Sattle's server, POST
 * /assistant/ask, which works out what's wanted and does it, answers it, or
 * asks for the one thing it needs. These say its sentences, listen, and hand
 * the reply back (`converse`). So a request made at the wrong phrase still
 * lands: "how much do I owe Priya", said at "What did you spend?", is
 * answered. And nothing ends in "I didn't get that": the server says what it
 * can do and asks again.
 *
 * Anything that fits one group is done at once and said back with the
 * group's name, so the person hears where it went. A question comes only
 * when a group has to be picked, and a yes is asked for only before someone
 * is added to a group, a group is made, or a spend is removed. Paying needs
 * the app (UPI or a wallet), and so does opening a group: those open it.
 *
 * The intents that take a person or a group already picked (Someone Paid Me,
 * Check Balances, Pay Someone and the rest) ask their own routes, as before.
 *
 * Every intent asks for an unlocked phone: these are someone's debts.
 */

/** An intent that may have to ask which group. */
@available(iOS 27.0, *)
private protocol Choosing: AppIntent {}

@available(iOS 27.0, *)
extension Choosing {
  /**
   * Picks a group from those the server offers, and a new group when it
   * offers one. Returns what to answer with, or nil when the person chose
   * neither.
   */
  func choose(_ answer: AssistantAnswer) async throws -> [String: Any]? {
    let groups = Array((answer.options ?? []).prefix(8))
    var options = groups.map { g in
      IntentChoiceOption(title: asSaid(g.adds.isEmpty ? g.name : "\(g.name), adding \(and(g.adds))"))
    }
    if let newGroup = answer.newGroup { options.append(IntentChoiceOption(title: asSaid("A new group with \(newGroup)"))) }
    options.append(.cancel)
    let picked = try await requestChoice(between: options, dialog: "\(answer.say)")
    guard let index = options.firstIndex(of: picked), picked != .cancel else { return nil }
    return index < groups.count ? ["groupId": groups[index].id] : ["newGroup": true]
  }
}

/** An intent that talks with the server until it has done what was asked, or answered it. */
@available(iOS 27.0, *)
private protocol Conversation: Choosing {
  /** Says a question and hears the reply, as words. */
  func heard(_ question: String) async throws -> String
  /** Says a question and hears an amount. Nil where the intent has no amount to hear: the reply is then heard as words. */
  func heardAmount(_ question: String) async throws -> Double?
}

@available(iOS 27.0, *)
extension Conversation {
  func heardAmount(_ question: String) async throws -> Double? { nil }

  /**
   * The conversation. `first` is what's known at the start: the words, which
   * phrase started it (`hint`), a question that needs no words (`topic`).
   * Each answer either ends it, with a sentence to say, or asks something:
   * the reply goes back with `carry`, the half-finished request as the
   * server handed it over. Returns the last answer, for `told`.
   */
  @MainActor
  func converse(_ first: [String: Any]) async throws -> Said {
    var body = first
    for _ in 0..<12 {
      // With every turn: where "today" is, and whether the app can be opened from here.
      let canOpen = systemContext.currentMode.canContinueInForeground
      body["tz"] = TimeZone.current.identifier
      body["canOpen"] = canOpen
      let answer = try await SattleAPI.assistant("POST", "/assistant/ask", body: body)

      var reply: [String: Any] = [:]
      switch answer.kind {
      case "ask":
        if answer.expects == "amount", let amount = try await heardAmount(answer.say) {
          reply["amount"] = amount
        } else {
          reply["text"] = try await heard(answer.say)
        }
      case "choose_group":
        guard let picked = try await choose(answer) else { return Said(say: "Okay, nothing changed.") }
        reply = picked
      case "confirm":
        try await requestConfirmation(actionName: button(answer.action), dialog: "\(answer.say)")
        reply["confirmed"] = true
      case "open":
        if canOpen { try await continueInForeground(alwaysConfirm: false) }
        if answer.open == "pay", let name = answer.name {
          await AppIntentDispatcher.shared.dispatch(name: "pay", params: ["name": .string(name)])
        } else if answer.open == "group", let groupId = answer.groupId {
          await AppIntentDispatcher.shared.dispatch(name: "openGroup", params: ["groupId": .string(groupId)])
        }
        return Said(say: answer.say)
      default:
        return Said(answer)
      }
      // A question with nothing to hand back can't be answered: its sentence is all there is.
      guard let carry = answer.carry else { return Said(say: answer.say) }
      reply["carry"] = carry
      body = reply
    }
    throw SattleError.said("That took more steps than I can follow. Do it in Sattle.")
  }
}

/**
 * How an answer ends: a sentence, all of it said. Or, where it's a total
 * and what the total is made of ("You're owed ₹970", then who owes what),
 * the total to say and the rest to show.
 */
struct Said: Sendable {
  let say: String
  var head: String? = nil
  var more: [String] = []

  init(say: String) { self.say = say }

  init(_ answer: AssistantAnswer) {
    say = answer.say
    head = answer.head
    more = answer.more ?? []
  }
}

/** What a total is made of, a line each: read on the screen, under the sentence Siri says, and not read out. */
@available(iOS 27.0, *)
private struct Lines: View {
  let lines: [String]

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
        Text(line)
          .font(.body)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    // In line with the sentence above, which the system insets a little more than its views.
    .padding(.horizontal, 27)
    .padding(.vertical, 16)
  }
}

/**
 * The end of an intent. With something to show, Siri says only the total
 * and the lines are on the screen; where there's no screen (AirPods,
 * CarPlay) it says all of it, which is `say`.
 */
@available(iOS 27.0, *)
@MainActor
private func told(_ said: Said) -> some IntentResult & ProvidesDialog & ShowsSnippetView {
  // Nothing to show: no view, as when an intent gives none.
  guard let head = said.head, !said.more.isEmpty else { return .result(dialog: "\(said.say)", view: EmptyView()) }
  return .result(dialog: IntentDialog(full: asSaid(said.say), supporting: asSaid(head)), view: Lines(lines: said.more))
}

/** The button a yes is asked with: Add, Create, or Remove against Keep. */
@available(iOS 27.0, *)
private func button(_ action: String?) -> ConfirmationActionName {
  switch action {
  case "make": return .create
  case "remove": return removeOrKeep
  default: return .add
  }
}

@available(iOS 27.0, *)
private let removeOrKeep = ConfirmationActionName.custom(
  acceptLabel: "Remove", acceptAlternatives: ["Delete it", "Take it back"],
  denyLabel: "Keep", denyAlternatives: ["Keep it"], destructive: true)

/** "Priya", "Priya and Aman", "Priya, Aman and Om". */
private func and(_ names: [String]) -> String {
  guard names.count > 1 else { return names.first ?? "" }
  return names.dropLast().joined(separator: ", ") + " and " + names.last!
}

// MARK: - Anything, in the speaker's own words

/**
 * A question, or something to do, that needs no words after it: "My groups
 * in Sattle", "Remove my last spend in Sattle". The raw value is the
 * server's name for it.
 */
@available(iOS 27.0, *)
enum AskTopic: String, AppEnum, CaseIterable {
  case groups
  case lastSpend = "last_spend"
  case recentSpends = "recent_spends"
  case spentToday = "spent_today"
  case spentThisWeek = "spent_this_week"
  case spentThisMonth = "spent_this_month"
  case spentLastMonth = "spent_last_month"
  case payments
  case defaultGroup = "default_group"
  case setDefaultGroup = "set_default_group"
  case undoLastSpend = "undo_last_spend"
  case help

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Question"

  /** Each with the other ways it's said: Siri matches a phrase by these. */
  static let caseDisplayRepresentations: [AskTopic: DisplayRepresentation] = [
    .groups: DisplayRepresentation(
      title: "My groups", synonyms: ["What groups am I in", "Which groups am I in", "List my groups", "Show my groups"]),
    .lastSpend: DisplayRepresentation(
      title: "My last expense", synonyms: ["My last spend", "What was my last expense", "What did I add last", "The last expense"]),
    .recentSpends: DisplayRepresentation(
      title: "Recent expenses", synonyms: ["My recent expenses", "Recent spends", "Latest expenses", "Show my expenses"]),
    .spentToday: DisplayRepresentation(
      title: "What I spent today", synonyms: ["What did I spend today", "How much did I spend today", "Today’s expenses", "Spending today"]),
    .spentThisWeek: DisplayRepresentation(
      title: "What I spent this week",
      synonyms: ["What did I spend this week", "How much did I spend this week", "This week’s expenses", "Spending this week"]),
    .spentThisMonth: DisplayRepresentation(
      title: "What I spent this month",
      synonyms: ["What did I spend this month", "How much did I spend this month", "This month’s expenses", "Spending this month"]),
    .spentLastMonth: DisplayRepresentation(
      title: "What I spent last month",
      synonyms: ["What did I spend last month", "How much did I spend last month", "Last month’s expenses", "Spending last month"]),
    .payments: DisplayRepresentation(
      title: "Recent payments", synonyms: ["My payments", "My recent payments", "Payment history", "Show my payments"]),
    .defaultGroup: DisplayRepresentation(
      title: "My default group", synonyms: ["What’s my default group", "Which is my default group", "What is my default group"]),
    .setDefaultGroup: DisplayRepresentation(
      title: "Set my default group", synonyms: ["Change my default group", "Pick my default group", "Choose my default group"]),
    .undoLastSpend: DisplayRepresentation(
      title: "Remove my last spend",
      synonyms: [
        "Undo my last spend", "Remove my last expense", "Undo my last expense", "Delete my last expense", "Delete my last spend",
      ]),
    .help: DisplayRepresentation(
      title: "What can you do", synonyms: ["Help", "What can I say", "What can I ask", "What can I do"]),
  ]
}

@available(iOS 27.0, *)
struct AskIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Ask Sattle"
  static let description = IntentDescription(
    "Say it in your own words: a spend, a payment, a new group, or a question about who owes what, what was spent, and who’s in a group. Sattle does it or answers, and asks for whatever is missing."
  )
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  /** Starts out of sight, and opens Sattle only for what needs the app. */
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

  @Parameter(title: "Question", description: "One that needs no words: your groups, what you spent this month, or removing your last spend.")
  var topic: AskTopic?

  @Parameter(
    title: "Request",
    description: "What to do or to tell you. For example: dinner 2400 with Priya, or how much do I owe Aman."
  )
  var request: String?

  @Parameter(title: "Amount", description: "For when Sattle asks how much.")
  var amount: Double?

  static var parameterSummary: some ParameterSummary {
    Summary("Ask Sattle \(\.$request)") {
      \.$topic
      \.$amount
    }
  }

  func heard(_ question: String) async throws -> String { try await $request.requestValue("\(question)") }
  func heardAmount(_ question: String) async throws -> Double? { try await $amount.requestValue("\(question)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
    // With neither a question nor a request, the server asks what's wanted.
    var first: [String: Any] = [:]
    if let topic {
      first["topic"] = topic.rawValue
    } else if let request {
      first["text"] = request
      if let amount { first["amount"] = amount }
    }
    return told(try await converse(first))
  }
}

// MARK: - Adding a spend

@available(iOS 27.0, *)
struct AddSpendIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Add a Spend"
  static let description = IntentDescription(
    "Adds a spend, split equally, to the group it fits: the one everyone you name is in, or your default group. Sattle says what it added, and where."
  )
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  /** Starts out of sight, and opens Sattle only if what's said turns out to need the app. */
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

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

  func heard(_ question: String) async throws -> String { try await $spend.requestValue("\(question)") }
  func heardAmount(_ question: String) async throws -> Double? { try await $amount.requestValue("\(question)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
    var first: [String: Any] = ["text": spend, "hint": "spend"]
    if let group { first["groupId"] = group.id }
    if let amount { first["amount"] = amount }
    if let forWhat { first["description"] = forWhat }
    return told(try await converse(first))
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
    try await requestConfirmation(actionName: removeOrKeep, dialog: "\(answer.say)")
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

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
    var query: [URLQueryItem] = []
    if let person { query.append(URLQueryItem(name: "with", value: person.name)) }
    if let group { query.append(URLQueryItem(name: "group", value: group.id)) }
    return told(Said(try await SattleAPI.assistant("GET", "/assistant/balance", query: query)))
  }
}

// MARK: - Marking a debt paid

/**
 * For the two that are given the person and which way it went: marks it at
 * once, as Mark as settled does in the app. Asks which group only when it
 * has to, and, through `fill`, how much when the server asks.
 */
@available(iOS 27.0, *)
private func markPaid<I: Choosing>(
  _ intent: I,
  _ first: [String: Any],
  fill: (AssistantAnswer) async throws -> [String: Any]?
) async throws -> String {
  var body = first
  for _ in 0..<4 {
    let answer = try await SattleAPI.assistant("POST", "/assistant/settle", body: body)
    switch answer.kind {
    case "choose_group":
      guard let picked = try await intent.choose(answer) else { return "Okay, I didn’t mark anything." }
      body.merge(picked) { _, new in new }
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
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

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

  func heard(_ question: String) async throws -> String { try await $payment.requestValue("\(question)") }
  func heardAmount(_ question: String) async throws -> Double? { try await $amount.requestValue("\(question)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
    var first: [String: Any] = ["text": payment, "hint": "settle"]
    if let who { first["person"] = who }
    if let amount { first["amount"] = amount }
    return told(try await converse(first))
  }
}

@available(iOS 27.0, *)
struct TheyPaidMeIntent: AppIntent, Choosing {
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
struct IPaidIntent: AppIntent, Choosing {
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
struct NewGroupIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Make a Group"
  static let description = IntentDescription("Makes a group, with the people you name in it, once you say yes to its name and who’s in it.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

  @Parameter(
    title: "Group",
    description: "Its name, and who’s in it. For example: Goa trip with Priya and Aman.",
    requestValueDialog: "What’s the group called, and who’s in it?"
  )
  var group: String

  func heard(_ question: String) async throws -> String { try await $group.requestValue("\(question)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
    told(try await converse(["text": group, "hint": "group"]))
  }
}

/**
 * Someone added to a group, by name: "Add someone to United in Sattle", then
 * "Tanish". The phrase can carry the group, or someone already in another
 * group; a new person's name can't be in a phrase, so it's asked for. The
 * server asks for whatever is missing, and for a yes before it adds anyone.
 */
@available(iOS 27.0, *)
struct AddMemberIntent: AppIntent, Conversation {
  static let title: LocalizedStringResource = "Add Someone to a Group"
  static let description = IntentDescription("Adds people to one of your groups, by name, once you say yes to who and where.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
  static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

  @Parameter(title: "Who", description: "Their names. For example: Tanish, or Priya and Aman.", requestValueDialog: "Who should I add?")
  var who: String?

  @Parameter(title: "Group", description: "Leave it empty to be asked which.")
  var group: GroupEntity?

  @Parameter(title: "Someone You Know", description: "Someone from another of your groups, in place of a name.")
  var person: PersonEntity?

  static var parameterSummary: some ParameterSummary {
    Summary("Add \(\.$who) to \(\.$group)") {
      \.$person
    }
  }

  func heard(_ question: String) async throws -> String { try await $who.requestValue("\(question)") }

  @MainActor
  func perform() async throws -> some IntentResult & ProvidesDialog & ShowsSnippetView {
    var first: [String: Any] = ["hint": "member"]
    let names = [person?.name, who].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    if !names.isEmpty { first["text"] = names.joined(separator: " and ") }
    if let group { first["groupId"] = group.id }
    return told(try await converse(first))
  }
}
