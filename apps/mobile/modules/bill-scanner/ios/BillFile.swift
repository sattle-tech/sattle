import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import PDFKit

/// Opens photos and PDFs of a bill that come as files, and has BillReader read them. It blocks, as that does.
enum BillFile {
  /// What's read at most, of all the files together.
  static let mostPages = 5
  /// What a photo is made smaller to, and a page of a PDF drawn at: as many as the camera's own photos have.
  private static let mostPixels = 4032.0 * 3024
  /// Of all the files together, since they're held in memory. A photo is mostly a few megabytes.
  private static let mostBytes = 100_000_000

  /// Its size is checked first: there are files that are bigger than the memory.
  static func open(_ file: URL, with others: [Data]) throws -> Data {
    let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize
    guard fits(size ?? 0, with: others), let data = try? Data(contentsOf: file) else { throw BillStop.file }
    return data
  }

  static func fits(_ bytes: Int, with others: [Data]) -> Bool { others.reduce(bytes) { $0 + $1.count } <= mostBytes }

  /// A photo that the camera took, of which the view showed the middle, in its own shape.
  static func read(_ photo: Data, shown: CGSize) throws -> [BillReader.Page] {
    let picture = try picture(photo)
    let seen = AVMakeRect(aspectRatio: shown, insideRect: CGRect(x: 0, y: 0, width: picture.width, height: picture.height))
    return [try BillReader.read(picture.cropping(to: seen) ?? picture)]
  }

  static func read(_ files: [Data]) throws -> [BillReader.Page] {
    var pages: [BillReader.Page] = []
    for file in files where pages.count < mostPages {
      if file.prefix(1024).range(of: Data("%PDF".utf8)) == nil {
        try autoreleasepool { pages.append(try BillReader.read(try picture(file))) }
        continue
      }
      guard let document = PDFDocument(data: file), !document.isLocked, document.pageCount > 0 else { throw BillStop.file }
      for number in 0..<min(document.pageCount, mostPages - pages.count) {
        // One at a time: drawn, each is tens of megabytes.
        try autoreleasepool {
          guard let page = document.page(at: number), let (picture, printed) = draw(page) else { throw BillStop.file }
          pages.append(try BillReader.read(picture, printed: printed))
        }
      }
    }
    return pages
  }

  /// The right way up. It's by its pixels that it's made smaller, and not by its longer side: that would
  /// leave a long screenshot too narrow to read.
  private static func picture(_ file: Data) throws -> CGImage {
    guard let source = CGImageSourceCreateWithData(file as CFData, nil),
      let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = facts[kCGImagePropertyPixelWidth] as? Double, let height = facts[kCGImagePropertyPixelHeight] as? Double,
      let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: max(width, height) * min(1, (mostPixels / (width * height)).squareRoot()),
      ] as CFDictionary)
    else { throw BillStop.file }
    return picture
  }

  /// A page as it's shown, and the text it has of its own, where that is on the picture.
  static func draw(_ page: PDFPage) -> (CGImage, [BillReader.Run])? {
    let box = page.bounds(for: .cropBox)
    let size = page.rotation % 180 == 0 ? box.size : CGSize(width: box.height, height: box.width)
    // Four pixels to a point is 288 to the inch, as sharp as a good scan.
    let scale = min(4, (mostPixels / (size.width * size.height)).squareRoot())
    guard let width = Int(exactly: (size.width * scale).rounded(.up)), let height = Int(exactly: (size.height * scale).rounded(.up)),
      let colours = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: colours, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { return nil }
    let paper = CGRect(x: 0, y: 0, width: width, height: height)
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(paper)
    context.scaleBy(x: scale, y: scale)
    page.draw(with: .cropBox, to: context)
    guard let picture = context.makeImage() else { return nil }
    // From where things are on the page to where they are on the picture, which counts from its top.
    let place = page.transform(for: .cropBox).concatenating(CGAffineTransform(a: scale, b: 0, c: 0, d: -scale, tx: 0, ty: CGFloat(height)))
    return (picture, words(on: page, place).filter { paper.intersects($0.box) })
  }

  /// In runs, as BillReader has them: each word with the one before it, where it follows on from that.
  private static func words(on page: PDFPage, _ place: CGAffineTransform) -> [BillReader.Run] {
    let text = page.string ?? ""
    var runs: [BillReader.Run] = []
    for line in text.split(whereSeparator: \.isNewline) {
      var before = CGRect.null
      for word in line.split(whereSeparator: \.isWhitespace) {
        // Letters that the font has no names for come as nothing, or as ones of no alphabet.
        let letters = String(word.unicodeScalars.filter { ![.control, .privateUse].contains($0.properties.generalCategory) })
        // characterBounds(at:) won't do: it counts line breaks differently, so it's a letter off after each.
        guard !letters.isEmpty, let box = page.selection(for: NSRange(word.startIndex..<word.endIndex, in: text))?.bounds(for: page).applying(place) else { continue }
        let follows = abs(box.midY - before.midY) < box.height * 0.3 && abs(box.minX - before.maxX) < box.height
        if !follows { runs.append(BillReader.Run(words: [])) }
        runs[runs.count - 1].words.append(BillReader.Word(text: letters, box: box))
        before = box
      }
    }
    return runs
  }
}
