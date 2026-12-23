import ExpoModulesCore

/**
 * What another app has shared with this one, photos or a PDF of a bill, until it's read.
 *
 * iOS puts a copy of each file in a folder of the app's, tells the app where it is, and leaves it
 * there for good. So each is taken into memory, and its copy deleted, as soon as the app is told,
 * whatever comes of it after. JS is told by the same link, and asks for it (BillPictures.receive) once
 * it's known which group it's for. That can be minutes later, or never.
 */
public final class SharedBill: ExpoAppDelegateSubscriber {
  private static let home = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath()

  private static var waiting: Result<[(name: String, data: Data)], Error>?
  /// When the last file came, in seconds.
  private static var last = -Double.infinity

  /// Clears what's left from a time the app was closed before it was told of a copy.
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
    // A copy that has only just come is what the app is being started for.
    clear("Documents/Inbox", olderThan: 60)
    clear("tmp/\(Bundle.main.bundleIdentifier ?? "")-Inbox", olderThan: 60)
    return true
  }

  private func clear(_ folder: String, olderThan seconds: TimeInterval) {
    let files = try? FileManager.default.contentsOfDirectory(at: Self.home.appendingPathComponent(folder), includingPropertiesForKeys: nil)
    for file in files ?? [] {
      let came = (try? file.resourceValues(forKeys: [.addedToDirectoryDateKey]))?.addedToDirectoryDate ?? .distantPast
      if -came.timeIntervalSinceNow >= seconds { try? FileManager.default.removeItem(at: file) }
    }
  }

  public func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
    guard url.isFileURL else { return false }
    // Several shared at once come one at a time. A later share takes the place of one that was never read.
    let now = ProcessInfo.processInfo.systemUptime
    let before = now - Self.last < 2 ? Self.waiting : nil
    Self.last = now
    Self.waiting = Result {
      let files = try before?.get() ?? []
      return files + [(url.lastPathComponent, try BillFile.open(url, with: files.map(\.data)))]
    }
    // Only a copy: one that's outside the app's own folders would be somebody's original.
    if url.resolvingSymlinksInPath().path.hasPrefix(Self.home.path + "/") { try? FileManager.default.removeItem(at: url) }
    return true
  }

  /// What waits, which then no longer does, or nil when nothing does.
  static func receive() throws -> [Data]? {
    defer { waiting = nil }
    // iOS gives them in no order. The names that phones give their photos count up.
    return try waiting?.get().sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.map(\.data)
  }
}
