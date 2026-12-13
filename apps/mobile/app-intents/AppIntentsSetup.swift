internal import ExpoAppIntents
internal import ExpoModulesCore

/**
 * Starts the App Intents bridge with the app. Siri's phrases that name a group
 * or a person ("Open Goa trip in Sattle") are learned from the catalogs the
 * app publishes (src/siri/siri.ts); this lets each new catalog retrain them.
 */
final class AppIntentsSetup: Module {
  public func definition() -> ExpoModulesCore.ModuleDefinition {
    Name("AppIntentsSetup")

    OnCreate {
      if #available(iOS 27.0, *) {
        Task {
          await AppIntentDispatcher.shared.setShortcutsRefreshHandler {
            SattleShortcuts.updateAppShortcutParameters()
          }
          SattleShortcuts.updateAppShortcutParameters()
        }
      }
    }
  }
}
