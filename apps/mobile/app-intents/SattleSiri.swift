internal import ExpoModulesCore

/**
 * What the app's JavaScript calls (src/siri/siri.ts), as
 * `requireOptionalNativeModule('SattleSiri')`. An inline module: Expo
 * registers it by this file's name, which must stay the class's.
 */
final class SattleSiri: Module {
  public func definition() -> ModuleDefinition {
    Name("SattleSiri")

    Function("setSession") { (apiUrl: String, token: String) in
      SattleSession.write(.init(apiUrl: apiUrl, token: token))
    }

    Function("clearSession") {
      SattleSession.clear()
    }
  }
}
