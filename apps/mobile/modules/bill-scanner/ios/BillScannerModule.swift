import AVFoundation
import ExpoModulesCore

/**
 * The iPhone's half of scanning a bill: the camera, iOS's pickers for photos and files, and its text
 * reader. All of it is in iOS, so there's nothing to download, and nothing leaves the phone.
 * SharedBill has what comes from other apps. src/bill/scanner.native.ts is the JS side of it.
 */
public final class BillScannerModule: Module {
  @MainActor private lazy var pictures = BillPictures()

  public func definition() -> ModuleDefinition {
    Name("SattleBillScanner")

    // Android's: there the scanner is fetched the first time.
    Events("onDownload")

    // Every iPhone the app runs on.
    Constant("supported") { true }

    AsyncFunction("prepare") {}

    AsyncFunction("allow") { (promise: Promise) in
      switch AVCaptureDevice.authorizationStatus(for: .video) {
      case .authorized: promise.resolve()
      case .restricted: promise.reject(.cameraRestricted)
      case .notDetermined:
        AVCaptureDevice.requestAccess(for: .video) { allowed in
          if allowed { promise.resolve() } else { promise.reject(.cameraOff) }
        }
      default: promise.reject(.cameraOff)
      }
    }

    AsyncFunction("choose") { [weak self] (promise: Promise) in
      MainActor.assumeIsolated {
        guard let self else { return promise.resolve(false) }
        self.pictures.choose(over: self.top) { promise.settle($0) }
      }
    }.runOnQueue(.main)

    AsyncFunction("browse") { [weak self] (promise: Promise) in
      MainActor.assumeIsolated {
        guard let self else { return promise.resolve(false) }
        self.pictures.browse(over: self.top) { promise.settle($0) }
      }
    }.runOnQueue(.main)

    AsyncFunction("receive") { [weak self] (promise: Promise) in
      MainActor.assumeIsolated {
        guard let self else { return promise.resolve(false) }
        promise.settle(Result { try self.pictures.receive() }.mapError(BillStop.init))
      }
    }.runOnQueue(.main)

    AsyncFunction("read") { [weak self] (promise: Promise) in
      MainActor.assumeIsolated {
        guard let self else { return promise.resolve([[String: Any]]()) }
        self.pictures.read { result in
          promise.settle(result.map { pages in pages.map { page in ["lines": page.runs.map(\.forJS), "codes": page.codes] as [String: Any] } })
        }
      }
    }.runOnQueue(.main)

    View(BillCameraView.self) { [self] in
      Events("onReady", "onCode", "onStop", "onShutter")

      Prop("torch") { (view: BillCameraView, on: Bool) in view.torch = on }

      AsyncFunction("take") { [weak self] (view: BillCameraView, promise: Promise) in
        MainActor.assumeIsolated {
          view.take { result in
            if case .success(let shot?) = result { self?.pictures.taken = .shot(shot) }
            promise.settle(result.map { _ in })
          }
        }
      }.runOnQueue(.main)
    }

    OnDestroy { [weak self] in
      guard let self else { return }
      DispatchQueue.main.async { self.pictures.close() }
    }
  }

  @MainActor private func top() -> UIViewController? { appContext?.utilities?.currentViewController() }
}

private extension Promise {
  func settle<T>(_ result: Result<T, BillStop>) {
    switch result {
    case .success(let value): resolve(value)
    case .failure(let stop): reject(stop)
    }
  }

  func reject(_ stop: BillStop) { reject(stop.code, stop.message) }
}

private extension BillReader.Run {
  var forJS: [String: Any] {
    ["words": words.map { word in
      [
        "text": word.text,
        "x": Double(word.box.minX), "y": Double(word.box.minY),
        "width": Double(word.box.width), "height": Double(word.box.height),
      ] as [String: Any]
    }]
  }
}
