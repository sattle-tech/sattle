import Foundation

/// Why there's no bill. The codes are the ones src/bill/scanning.ts knows; it takes any other for "that didn't work".
enum BillStop: Error {
  /// They said no to the camera, now or some time ago. Only Settings can change that.
  case cameraOff
  /// Not theirs to allow: Screen Time, or whoever manages the phone.
  case cameraRestricted
  case noCamera
  case cameraFailed
  case noScreen
  /// A file or a photo that can't be opened: locked, damaged, too large, or in iCloud and won't come down.
  case file
  case failed(Error)
  case tooSlow

  init(_ error: Error) { self = error as? BillStop ?? .failed(error) }

  var code: String {
    switch self {
    case .cameraOff: return "ERR_CAMERA_OFF"
    case .cameraRestricted: return "ERR_CAMERA_RESTRICTED"
    case .noCamera: return "ERR_NO_CAMERA"
    case .cameraFailed: return "ERR_CAMERA_FAILED"
    case .noScreen: return "ERR_SCAN_NO_SCREEN"
    case .file: return "ERR_BILL_FILE"
    case .failed: return "ERR_SCAN_FAILED"
    case .tooSlow: return "ERR_SCAN_TOO_SLOW"
    }
  }

  var message: String {
    switch self {
    case .cameraOff: return "The camera is off for this app"
    case .cameraRestricted: return "This phone doesn't let the app use the camera"
    case .noCamera: return "There is no camera"
    case .cameraFailed: return "The camera isn't running"
    case .noScreen: return "There is no screen to open that over"
    case .file: return "The file couldn't be opened"
    case .failed(let error): return "\((error as NSError).domain) \((error as NSError).code)"
    case .tooSlow: return "The text reader didn't answer"
    }
  }
}
