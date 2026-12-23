import AVFoundation
import AVKit
import ExpoModulesCore

/**
 * What the camera sees, as big as JS makes it, with nothing drawn on it: the buttons and the words are
 * src/bill/ScanCamera.tsx's. JS puts one up once the camera may be used, and another one for each time after.
 */
final class BillCameraView: ExpoView {
  /// What a photo is of, and how big the view was: what it didn't show isn't read.
  typealias Shot = (photo: Data, shown: CGSize)

  let onReady = EventDispatcher()
  let onCode = EventDispatcher()
  let onStop = EventDispatcher()
  let onShutter = EventDispatcher()

  var torch = false { didSet { light() } }

  /// How long a QR code has to be out of view to count as a new one. Now and then a frame misses it.
  private static let secondsAway = 2.0

  private let camera = BillCamera()
  private var watch: NSKeyValueObservation?
  private var isReady = false
  /// From when a photo is asked for, for as long as the view shows it.
  private var isStill = false
  private var waiting: [(Result<Shot?, BillStop>) -> Void] = []
  /// When each QR code was last in view.
  private var seen: [String: TimeInterval] = [:]

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    accessibilityElementsHidden = true
    layer.addSublayer(camera.preview)
    camera.onCodes = { [weak self] in self?.found($0) }
    camera.onStop = { [weak self] in self?.onStop(["code": $0.code]) }
    watch = camera.preview.observe(\.isPreviewing) { [weak self] _, _ in
      DispatchQueue.main.async { self?.looked() }
    }
    if #available(iOS 17.2, *) {
      // Camera Control, and the volume buttons.
      addInteraction(AVCaptureEventInteraction { [weak self] event in
        if event.phase == .ended { self?.onShutter() }
      })
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { camera.stop() } else { camera.start() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    camera.preview.frame = bounds
    CATransaction.commit()
  }

  /// Takes what's in view, and stops there. Asked again it's the same photo, and nothing once that has been given.
  func take(_ answer: @escaping (Result<Shot?, BillStop>) -> Void) {
    if isStill, waiting.isEmpty { return answer(.success(nil)) }
    waiting.append(answer)
    guard !isStill else { return }
    isStill = true
    let shown = bounds.size
    camera.take { [weak self] photo in
      guard let self else { return }
      let answers = waiting
      waiting = []
      isStill = photo != nil
      light()
      answers.forEach { $0(photo.map { .success(($0, shown)) } ?? .failure(.cameraFailed)) }
    }
  }

  private func looked() {
    guard camera.preview.isPreviewing else { return }
    // It goes off by itself whenever the camera does.
    light()
    if !isReady { onReady(["torch": camera.hasTorch]) }
    isReady = true
  }

  /// It stays on until the photo is taken, whatever JS has said by then, and is off after.
  private func light() {
    if waiting.isEmpty { camera.light(torch && !isStill) }
  }

  private func found(_ codes: [AVMetadataObject]) {
    guard !isStill else { return }
    let now = ProcessInfo.processInfo.systemUptime
    for code in codes {
      // The camera sees more than the view shows.
      guard let text = (code as? AVMetadataMachineReadableCodeObject)?.stringValue,
        let place = camera.preview.transformedMetadataObject(for: code)?.bounds, bounds.intersects(place) else { continue }
      if now - (seen[text] ?? -.infinity) > Self.secondsAway { onCode(["text": text]) }
      seen[text] = now
    }
  }
}
