import Foundation
import ObjectiveC
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/**
 * The pictures of a bill that were taken last, until they're read: by the camera, from the phone's
 * photos or its files, or by another app sharing them. The pickers for photos and files are iOS's own.
 *
 * Every opening of a picker is answered once, whatever becomes of it: true for a picture, false for
 * none, or why not. Only the newest one counts: open one while there's one up and that call takes over
 * what's on the screen, and the one before is told there was no picture.
 *
 * All of this is on the main queue but the reading.
 */
@MainActor
final class BillPictures: NSObject {
  typealias Presenter = @MainActor () -> UIViewController?

  /// Only ever in one place at a time: here, and then with what reads it.
  enum Taken: @unchecked Sendable {
    case shot(BillCameraView.Shot)
    case photos([NSItemProvider])
    case files([URL])
    case shared([Data])
  }

  /// For each picture. Reading one takes a second or so. The limit is for a reader that never comes
  /// back, which there are reports of on macOS 27, and which nothing can stop once it's happened.
  private static let secondsAPage = 30.0
  private static var goneKey: UInt8 = 0

  var taken: Taken?
  private var answer: ((Result<Bool, BillStop>) -> Void)?
  private weak var screen: UIViewController?
  /// Counts the openings. A picker is let go of a moment after it closes, and by then the next one can
  /// be up, which it mustn't answer for.
  private var opening = 0

  /// The phone's photos. They run outside the app and give it only the ones chosen, so that needs no permission.
  func choose(over presenter: @escaping Presenter, answer: @escaping (Result<Bool, BillStop>) -> Void) {
    guard begin(answer) else { return }
    var wanted = PHPickerConfiguration()
    wanted.filter = .images
    wanted.selectionLimit = BillFile.mostPages
    wanted.selection = .ordered
    // As they are, and not made into JPEGs first.
    wanted.preferredAssetRepresentationMode = .current
    let picker = PHPickerViewController(configuration: wanted)
    picker.delegate = self
    // It's a sheet, and swiping one down isn't something its own delegate is promised to hear of.
    picker.presentationController?.delegate = self
    show(picker, over: presenter)
  }

  /// The phone's files, and the ones in iCloud and other places like it. They're read where they are.
  func browse(over presenter: @escaping Presenter, answer: @escaping (Result<Bool, BillStop>) -> Void) {
    guard begin(answer) else { return }
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.pdf, .image])
    picker.allowsMultipleSelection = true
    picker.delegate = self
    show(picker, over: presenter)
  }

  /// Takes what another app has shared. Each file of a share is a link of its own to JS, which asks for
  /// each, so the answer stays yes until it's read.
  func receive() throws -> Bool {
    if let files = try SharedBill.receive() { taken = .shared(files) }
    if case .shared = taken { return true }
    return false
  }

  /// JS has gone, and with it whoever would be told.
  func close() {
    answer = nil
    taken = nil
    screen?.presentingViewController?.dismiss(animated: false)
  }

  private func show(_ next: UIViewController, over presenter: @escaping Presenter, tries: Int = 20) {
    guard answer != nil else { return }
    let under = presenter()
    // Over a screen that's still coming up, or has something of ours still going down, UIKit puts
    // nothing, and only says so in the log. Wait for either, a second at most.
    let unsettled = under.map { $0.isBeingPresented || $0.presentedViewController?.isBeingDismissed == true } ?? true
    if unsettled, tries > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.show(next, over: presenter, tries: tries - 1) }
      return
    }
    guard let under else { return end(.failure(.noScreen)) }
    // Nobody hears of it when one goes some other way: closed along with the screen under it, or
    // never shown at all. Then this goes with it, and says so.
    let gone = WhenReleased { [weak self, opening] in
      if let self, self.opening == opening { self.end(.success(false)) }
    }
    objc_setAssociatedObject(next, &Self.goneKey, gone, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    screen = next
    under.present(next, animated: true)
  }

  /// False when there's one up already, or on its way, which now answers to this.
  private func begin(_ newest: @escaping (Result<Bool, BillStop>) -> Void) -> Bool {
    let before = answer
    answer = newest
    before?(.success(false))
    // Not one that's off the screen and never said so, or there'd be no scanning again until the app restarts.
    if before != nil, screen == nil || screen?.presentingViewController != nil { return false }
    opening += 1
    screen = nil
    return true
  }

  private func end(_ result: Result<Bool, BillStop>) {
    let waiting = answer
    answer = nil
    waiting?(result)
  }

  /// Answers once it's off the screen, so nothing the app puts up next meets it on its way down.
  private func leave(_ screen: UIViewController, with picked: Taken?) {
    if let picked { taken = picked }
    let result = Result<Bool, BillStop>.success(picked != nil)
    // Closed from the screen under it: told to close itself, it would only close an alert of its own.
    guard let under = screen.presentingViewController else { return end(result) }
    under.dismiss(animated: true) { self.end(result) }
  }

  // MARK: Reading

  /// Reads what was taken, once: it's let go of here.
  func read(_ answer: @escaping (Result<[BillReader.Page], BillStop>) -> Void) {
    guard let taken else { return answer(.success([])) }
    self.taken = nil
    var waiting: ((Result<[BillReader.Page], BillStop>) -> Void)? = answer
    let once: @MainActor (Result<[BillReader.Page], BillStop>) -> Void = { result in
      waiting?(result)
      waiting = nil
    }
    var pages = BillFile.mostPages
    if case .shot = taken { pages = 1 }
    // A queue for each reading, so one that never ends isn't in the way of the next.
    DispatchQueue(label: "bill-reader", qos: .userInitiated).async {
      let read = Result { () throws -> [BillReader.Page] in
        switch taken {
        case .shot(let shot): return try BillFile.read(shot.photo, shown: shot.shown)
        case .photos(let photos): return try BillFile.read(Self.open(photos))
        case .files(let files): return try BillFile.read(Self.open(files))
        case .shared(let files): return try BillFile.read(files)
        }
      }
      DispatchQueue.main.async { once(read.mapError(BillStop.init)) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.secondsAPage * Double(pages)) { once(.failure(.tooSlow)) }
  }

  // Either can be in iCloud, and come down first.

  private nonisolated static func open(_ photos: [NSItemProvider]) throws -> [Data] {
    try photos.reduce(into: []) { opened, photo in
      let loaded = DispatchSemaphore(value: 0)
      nonisolated(unsafe) var file: Data?
      photo.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
        file = data
        loaded.signal()
      }
      loaded.wait()
      guard let file, BillFile.fits(file.count, with: opened) else { throw BillStop.file }
      opened.append(file)
    }
  }

  private nonisolated static func open(_ files: [URL]) throws -> [Data] {
    try files.reduce(into: []) { opened, url in
      let locked = url.startAccessingSecurityScopedResource()
      defer { if locked { url.stopAccessingSecurityScopedResource() } }
      var file: Data?
      NSFileCoordinator().coordinate(readingItemAt: url, error: nil) { file = try? BillFile.open($0, with: opened) }
      guard let file else { throw BillStop.file }
      opened.append(file)
    }
  }
}

extension BillPictures: PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    leave(picker, with: results.isEmpty ? nil : .photos(results.map(\.itemProvider)))
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    end(.success(false))
  }
}

extension BillPictures: UIDocumentPickerDelegate {
  func documentPicker(_ picker: UIDocumentPickerViewController, didPickDocumentsAt files: [URL]) {
    leave(picker, with: files.isEmpty ? nil : .files(Array(files.prefix(BillFile.mostPages))))
  }

  func documentPickerWasCancelled(_ picker: UIDocumentPickerViewController) {
    leave(picker, with: nil)
  }
}

/// Does something on the main queue once nothing holds it any more.
private final class WhenReleased {
  private let then: @MainActor @Sendable () -> Void
  init(_ then: @escaping @MainActor @Sendable () -> Void) { self.then = then }
  deinit {
    let then = then
    DispatchQueue.main.async { then() }
  }
}
