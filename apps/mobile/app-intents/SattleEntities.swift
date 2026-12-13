import AppIntents
internal import ExpoAppIntents
import Foundation

/**
 * The account's groups and the people in them, for Siri to pick from and to
 * learn phrases with ("Open Goa trip in Sattle", "Priya paid me in Sattle").
 * The app publishes both catalogs whenever what it knows of them changes
 * (src/siri/siri.ts), and empties them on signing out; these read them
 * without the app running.
 */

/** Matches what was said to a title or one of its other names: case and accents aside. */
private func matches(_ search: String, _ terms: [String]) -> Bool {
  let said = search.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !said.isEmpty else { return false }
  return terms.contains { $0.range(of: said, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
}

@available(iOS 27.0, *)
struct GroupEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Group"
  static let defaultQuery = GroupQuery()

  /** The group's id on the server. */
  var id: String
  @Property(title: "Name") var name: String
  /** "Priya, Aman and Om", and whether it's the default group. */
  var subtitle: String?

  var displayRepresentation: DisplayRepresentation {
    if let subtitle { return DisplayRepresentation(title: asSaid(name), subtitle: asSaid(subtitle)) }
    return DisplayRepresentation(title: asSaid(name))
  }

  init(record: AppIntentEntityRecord) {
    id = record.id
    name = record.title
    subtitle = record.subtitle
  }
}

@available(iOS 27.0, *)
struct GroupQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [GroupEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "group", matching: identifiers).map(GroupEntity.init(record:))
  }

  func suggestedEntities() async throws -> [GroupEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "group").map(GroupEntity.init(record:))
  }

  func entities(matching string: String) async throws -> [GroupEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "group")
      .filter { matches(string, [$0.title] + $0.synonyms) }
      .map(GroupEntity.init(record:))
  }
}

/**
 * Someone in one or more of the account's groups, by name: Priya in Goa trip
 * and Priya in Flat 4B are the one Priya to Siri, as they are to the person
 * speaking. The server finds them by name in each group.
 */
@available(iOS 27.0, *)
struct PersonEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Person"
  static let defaultQuery = PersonQuery()

  /** Their name, folded: the same person across groups. */
  var id: String
  @Property(title: "Name") var name: String
  /** The groups they're in with you. */
  var subtitle: String?

  var displayRepresentation: DisplayRepresentation {
    if let subtitle { return DisplayRepresentation(title: asSaid(name), subtitle: asSaid(subtitle)) }
    return DisplayRepresentation(title: asSaid(name))
  }

  init(record: AppIntentEntityRecord) {
    id = record.id
    name = record.title
    subtitle = record.subtitle
  }
}

@available(iOS 27.0, *)
struct PersonQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [PersonEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "person", matching: identifiers).map(PersonEntity.init(record:))
  }

  func suggestedEntities() async throws -> [PersonEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "person").map(PersonEntity.init(record:))
  }

  func entities(matching string: String) async throws -> [PersonEntity] {
    try await AppIntentEntityStore.shared.entities(ofKind: "person")
      .filter { matches(string, [$0.title] + $0.synonyms) }
      .map(PersonEntity.init(record:))
  }
}
