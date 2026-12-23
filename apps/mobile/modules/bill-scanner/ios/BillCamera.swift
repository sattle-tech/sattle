@preconcurrency import AVFoundation

/**
 * The phone's back camera: a picture to look at, a photo of it, and the QR codes in it.
 *
 * Starting and stopping it each block for a good part of a second, so all that touches it is on a queue
 * of its own. What it has to say comes on the main one.
 *
 * iOS takes the camera away by itself while the app is in the background, or while a call or another
 * app has it, and gives it back after. So there's nothing here for that.
 */
final class BillCamera: NSObject, @unchecked Sendable {
  /// The same one for every camera there is, so that the last one has stopped before the next one starts.
  private static let queue = DispatchQueue(label: "bill-camera", qos: .userInitiated)

  let preview: AVCaptureVideoPreviewLayer
  /// Known once there's something to see.
  private(set) var hasTorch = false
  var onCodes: (@MainActor @Sendable ([AVMetadataObject]) -> Void)?
  var onStop: (@MainActor @Sendable (BillStop) -> Void)?

  private let session = AVCaptureSession()
  private let photos = AVCapturePhotoOutput()
  private var lens: AVCaptureDevice?
  private var wanted = false
  private var photo: Data?
  private var answer: (@MainActor @Sendable (Data?) -> Void)?

  override init() {
    // It has its picture from here on. Given one while the camera is starting, it would hold up the main queue.
    preview = AVCaptureVideoPreviewLayer(session: session)
    preview.videoGravity = .resizeAspectFill
    super.init()
    NotificationCenter.default.addObserver(self, selector: #selector(failed), name: .AVCaptureSessionRuntimeError, object: session)
  }

  func start() {
    Self.queue.async { [self] in
      wanted = true
      do {
        if lens == nil { lens = try setUp() }
        session.startRunning()
      } catch { stopped(error as? BillStop ?? .cameraFailed) }
    }
  }

  func stop() {
    light(false)
    Self.queue.async { [self] in
      wanted = false
      session.stopRunning()
      // Let go of only now, and there: to let go of the picture is to wait for the camera, on the main queue.
      DispatchQueue.main.async { _ = self }
    }
  }

  /// The torch.
  func light(_ on: Bool) {
    Self.queue.async { [self] in
      let mode: AVCaptureDevice.TorchMode = on ? .on : .off
      // There may be none, or it's off for a while because the phone is hot.
      guard let lens, lens.isTorchModeSupported(mode), lens.isTorchAvailable, (try? lens.lockForConfiguration()) != nil else { return }
      lens.torchMode = mode
      lens.unlockForConfiguration()
    }
  }

  /// Takes a photo, a JPEG, and stops the picture there. Or gives nothing, and carries on.
  func take(_ answer: @escaping @MainActor @Sendable (Data?) -> Void) {
    Self.queue.async { [self] in
      // Asked while the camera isn't there, iOS doesn't say so but crashes.
      guard session.isRunning, photos.connection(with: .video)?.isActive == true else { return DispatchQueue.main.async { answer(nil) } }
      (self.photo, self.answer) = (nil, answer)
      // Left as they come, these are for 12 megapixels, and for the moment it was asked for, not the one it's ready.
      photos.capturePhoto(with: AVCapturePhotoSettings(), delegate: self)
    }
  }

  private func setUp() throws -> AVCaptureDevice {
    // With two or three lenses, iOS goes to the close-up one by itself for what's too near for the main one.
    let kinds: [AVCaptureDevice.DeviceType] = [.builtInTripleCamera, .builtInDualWideCamera, .builtInWideAngleCamera]
    guard let lens = kinds.lazy.compactMap({ AVCaptureDevice.default($0, for: .video, position: .back) }).first else { throw BillStop.noCamera }
    let input = try AVCaptureDeviceInput(device: lens)
    let codes = AVCaptureMetadataOutput()

    session.beginConfiguration()
    session.sessionPreset = .photo
    let fits = session.canAddInput(input) && session.canAddOutput(photos) && session.canAddOutput(codes)
    if fits {
      session.addInput(input)
      session.addOutput(photos)
      session.addOutput(codes)
      codes.setMetadataObjectsDelegate(self, queue: .main)
      if codes.availableMetadataObjectTypes.contains(.qr) { codes.metadataObjectTypes = [.qr] }
      // As the app is, and so as the bill is on the screen. Which way the phone is held says little when
      // it's flat over a table, and a bill that's on its side is for BillReader to turn.
      if let line = photos.connection(with: .video), line.isVideoOrientationSupported { line.videoOrientation = .portrait }
    }
    session.commitConfiguration()
    guard fits else { throw BillStop.cameraFailed }

    try lens.lockForConfiguration()
    // Of several lenses, the widest is what they start at, and the first change is to the main one.
    if let main = lens.virtualDeviceSwitchOverVideoZoomFactors.first { lens.videoZoomFactor = CGFloat(truncating: main) }
    if lens.isFocusModeSupported(.continuousAutoFocus) { lens.focusMode = .continuousAutoFocus }
    if lens.isExposureModeSupported(.continuousAutoExposure) { lens.exposureMode = .continuousAutoExposure }
    lens.unlockForConfiguration()
    hasTorch = lens.hasTorch
    return lens
  }

  @objc private func failed(_ notice: Notification) {
    let error = notice.userInfo?[AVCaptureSessionErrorKey] as? AVError
    Self.queue.async { [self] in
      // The simulator has one of these before it says that it has no camera. And what's running all the same is fine.
      guard wanted, lens != nil, !session.isRunning else { return }
      // That's iOS's own camera service starting again, and it has only to be asked once more.
      if error?.code == .mediaServicesWereReset { session.startRunning() } else { stopped(.cameraFailed) }
    }
  }

  private func stopped(_ why: BillStop) {
    DispatchQueue.main.async { [self] in onStop?(why) }
  }
}

extension BillCamera: AVCapturePhotoCaptureDelegate {
  /// It's taken now, and what's left to do doesn't need the camera. In the dark that's a while after it was asked for.
  func photoOutput(_ output: AVCapturePhotoOutput, didCapturePhotoFor settings: AVCaptureResolvedPhotoSettings) {
    preview.connection?.isEnabled = false
  }

  func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
    self.photo = error == nil ? photo.fileDataRepresentation() : nil
  }

  /// The last that's heard of every photo, whether there is one or not.
  func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor settings: AVCaptureResolvedPhotoSettings, error: Error?) {
    if photo == nil { preview.connection?.isEnabled = true }
    DispatchQueue.main.async { [answer, photo] in answer?(photo) }
    (answer, photo) = (nil, nil)
  }
}

extension BillCamera: AVCaptureMetadataOutputObjectsDelegate {
  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput codes: [AVMetadataObject], from connection: AVCaptureConnection) {
    MainActor.assumeIsolated { onCodes?(codes) }
  }
}
