import AppIntents

/**
 * What can be said to Siri without setting anything up: each phrase names the
 * app, as Siri requires. Phrases with a group or a person in them are learned
 * from the catalogs the app publishes. Ten is as many as Apple allows.
 *
 * Until iOS 27.3, Siri finds an app's actions only through these phrases (no
 * schema domain fits splitting bills), said nearly word for word: "create a
 * group" doesn't reach "Make a group". So each has the ways people say it.
 * Most have no group or person in them: those multiply by every name in the
 * catalogs, against Apple's cap on an app's phrases.
 */
@available(iOS 27.0, *)
struct SattleShortcuts: AppShortcutsProvider {
  static let shortcutTileColor: ShortcutTileColor = .teal

  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AddSpendIntent(),
      phrases: [
        "Add a spend in \(.applicationName)",
        "Add an expense in \(.applicationName)",
        "Split a bill in \(.applicationName)",
        "Add expense in \(.applicationName)",
        "Add a new expense in \(.applicationName)",
        "Log an expense in \(.applicationName)",
        "Record an expense in \(.applicationName)",
        "Split an expense in \(.applicationName)",
        "Split the bill in \(.applicationName)",
        "Add a spend to \(\.$group) in \(.applicationName)",
      ],
      shortTitle: "Add a Spend",
      systemImageName: "plus.circle"
    )
    AppShortcut(
      intent: BalanceIntent(),
      phrases: [
        "Check my balance in \(.applicationName)",
        "Who owes me in \(.applicationName)",
        "What do I owe in \(.applicationName)",
        "Show my balance in \(.applicationName)",
        "What’s my balance in \(.applicationName)",
        "How much do I owe in \(.applicationName)",
        "Who owes me money in \(.applicationName)",
        "What do I owe \(\.$person) in \(.applicationName)",
        "How much does \(\.$person) owe me in \(.applicationName)",
      ],
      shortTitle: "Balances",
      systemImageName: "indianrupeesign.circle"
    )
    AppShortcut(
      intent: RecordPaymentIntent(),
      phrases: [
        "Mark a payment in \(.applicationName)",
        "Record a payment in \(.applicationName)",
        "Settle up in \(.applicationName)",
        "Mark as paid in \(.applicationName)",
        "Mark as settled in \(.applicationName)",
        "Settle a debt in \(.applicationName)",
      ],
      shortTitle: "Mark a Payment",
      systemImageName: "checkmark.circle"
    )
    AppShortcut(
      intent: TheyPaidMeIntent(),
      phrases: [
        "\(\.$person) paid me in \(.applicationName)",
        "\(\.$person) paid me back in \(.applicationName)",
        "Someone paid me in \(.applicationName)",
      ],
      shortTitle: "Someone Paid Me",
      systemImageName: "arrow.down.circle"
    )
    AppShortcut(
      intent: IPaidIntent(),
      phrases: [
        "I paid \(\.$person) in \(.applicationName)",
        "I paid back \(\.$person) in \(.applicationName)",
        "I paid someone in \(.applicationName)",
      ],
      shortTitle: "I Paid Someone",
      systemImageName: "arrow.up.circle"
    )
    AppShortcut(
      intent: PayIntent(),
      phrases: [
        "Pay \(\.$person) in \(.applicationName)",
        "Pay someone back in \(.applicationName)",
        "Pay someone in \(.applicationName)",
      ],
      shortTitle: "Pay Someone",
      systemImageName: "paperplane"
    )
    AppShortcut(
      intent: UndoLastSpendIntent(),
      phrases: [
        "Remove my last spend in \(.applicationName)",
        "Undo my last spend in \(.applicationName)",
        "Remove my last expense in \(.applicationName)",
        "Undo my last expense in \(.applicationName)",
        "Delete my last expense in \(.applicationName)",
        "Delete my last spend in \(.applicationName)",
      ],
      shortTitle: "Remove Last Spend",
      systemImageName: "arrow.uturn.backward.circle"
    )
    AppShortcut(
      intent: OpenGroupIntent(),
      phrases: [
        "Open \(\.$group) in \(.applicationName)",
        "Show \(\.$group) in \(.applicationName)",
        "Open a group in \(.applicationName)",
      ],
      shortTitle: "Open a Group",
      systemImageName: "person.3"
    )
    AppShortcut(
      intent: SetDefaultGroupIntent(),
      phrases: [
        "Make \(\.$group) my default group in \(.applicationName)",
        "Set my default group in \(.applicationName)",
        "Change my default group in \(.applicationName)",
      ],
      shortTitle: "Default Group",
      systemImageName: "star.circle"
    )
    AppShortcut(
      intent: NewGroupIntent(),
      phrases: [
        "Make a group in \(.applicationName)",
        "Start a new group in \(.applicationName)",
        "Create a group in \(.applicationName)",
        "Create a new group in \(.applicationName)",
        "Make a new group in \(.applicationName)",
        "Start a group in \(.applicationName)",
        "Add a group in \(.applicationName)",
        "New group in \(.applicationName)",
      ],
      shortTitle: "Make a Group",
      systemImageName: "person.3.sequence"
    )
  }
}
