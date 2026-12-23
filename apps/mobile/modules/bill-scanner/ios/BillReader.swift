import CoreGraphics
import Foundation
import ImageIO
import Vision

/**
 * Reads the words on one picture of a bill, and any QR code, on the phone. It says what they are and
 * where, and nothing more: which is a dish and which is GST is for src/bill/readBill.ts.
 *
 * Everything here blocks for as long as it takes, so never call it on the main queue.
 */
enum BillReader {
  /// A word and where it is, in pixels of the picture the right way up, from its top left.
  struct Word {
    var text: String
    let box: CGRect
  }

  /// Words in a row with no wide gap between them. A dish's name, how many and what it costs are
  /// mostly three of these.
  struct Run {
    var words: [Word]
    var box: CGRect { words.reduce(.null) { $0.union($1.box) } }
  }

  struct Page {
    var runs: [Run] = []
    /// What each QR code says.
    var codes: [String] = []
  }

  /// `printed` is the text that a page of a PDF has of its own, and `picture` is then that page, drawn.
  static func read(_ picture: CGImage, orientation: CGImagePropertyOrientation = .up, printed: [Run] = []) throws -> Page {
    var page = Page(codes: codes(on: picture, orientation))
    // An invite is its code, and doesn't need the words around it.
    do { page.runs = try words(on: picture, orientation, printed) } catch where !page.codes.isEmpty {}
    return page
  }

  /// None if looking for them fails. A bill is as good without.
  private static func codes(on picture: CGImage, _ orientation: CGImagePropertyOrientation) -> [String] {
    // The first reader iOS had for them is the only one that works in the simulator.
    for revision in [VNDetectBarcodesRequest.defaultRevision, VNDetectBarcodesRequestRevision1] {
      let request = VNDetectBarcodesRequest()
      request.revision = revision
      request.symbologies = [.qr]
      do { try VNImageRequestHandler(cgImage: picture, orientation: orientation).perform([request]) } catch { continue }
      return (request.results ?? []).compactMap(\.payloadStringValue)
    }
    return []
  }

  private static func words(on picture: CGImage, _ orientation: CGImagePropertyOrientation, _ printed: [Run]) throws -> [Run] {
    var orientation = orientation
    var runs: [Run] = []
    var failure: Error?
    do { runs = try look(at: picture, orientation) } catch { failure = error }
    if runs.isEmpty {
      if !printed.isEmpty { return printed }
      // Not always an empty page. The accurate reader of iOS 27 can fail, or find nothing and not
      // say so. The fast one is another model, and rough, but it's better than nothing.
      do { return try look(at: picture, orientation, level: .fast) } catch { throw failure ?? error }
    }
    // A PDF's own text has every letter right, and the rupee sign. Where it's printed sideways, though,
    // it has no rows to find, and the page does better read as a photo.
    if turns(for: printed) == 0, says(printed, runs) { return printed }

    // A bill photographed flat on a table can come out on its side or upside down, whatever the
    // picture says about itself. It's read like that too, but for its lone digits, and it has no rows
    // to find. So it's looked at again the way its text runs. That counts only if it then runs from
    // left to right: now and then a page that's upright is taken for one that's upside down.
    let clockwise: [CGImagePropertyOrientation] = [.up, .right, .down, .left]
    if let turns = turns(for: runs), turns > 0, let now = clockwise.firstIndex(of: orientation) {
      let turned = clockwise[(now + turns) % 4]
      if let again = try? look(at: picture, turned), self.turns(for: again) == 0 { (orientation, runs) = (turned, again) }
    }

    // Again at half the size, with the reader of iOS 14 where there still is one. It finds most of the
    // lone digits the first look misses, which is the whole of the quantity column, and on a grainy
    // photo it's the better of the two. Failing at this, or at the next, costs what it would have added
    // and not the bill.
    let older = VNRecognizeTextRequest.supportedRevisions.contains(VNRecognizeTextRequestRevision2) ? VNRecognizeTextRequestRevision2 : VNRecognizeTextRequestRevision3
    if let half = halved(picture), let small = try? look(at: half, orientation, revision: older, size: size(of: picture, orientation)) {
      let (main, other) = letters(small) > letters(runs) * 1.03 ? (small, runs) : (runs, small)
      runs = main + other.filter { run in !main.contains { shared($0.box, run.box) > 0.2 } }
    }
    // And in Hindi, which came with iOS 27. It's the worse reader of the two but for two things the
    // English one gets wrong, and is sure of: the rupee sign, and there the end of an amount. Asked
    // for a language it hasn't got, iOS doesn't say so but reads it as English again.
    if knows("hi-IN"), let hindi = try? look(at: picture, orientation, language: "hi-IN") {
      putBackRupees(in: &runs, from: hindi)
      putBackPaise(in: &runs, from: hindi)
    }
    return runs
  }

  /// `size` is what the boxes are measured in: the picture's own, unless it's said.
  private static func look(at picture: CGImage, _ orientation: CGImagePropertyOrientation, level: VNRequestTextRecognitionLevel = .accurate, language: String = "en-US", revision: Int = VNRecognizeTextRequestRevision3, size: CGSize? = nil) throws -> [Run] {
    let size = size ?? self.size(of: picture, orientation)
    // Vision makes a picture smaller to look at it, by its longer side. On a till roll, or a screenshot
    // of a whole page, the letters are then too small for it. So what's more than four times as long as
    // it's wide is looked at in pieces, each starting a little before the last one ends.
    let (tall, over) = (max(size.width * 4, size.height / 10), size.width / 2)
    let pieces = stride(from: 0, to: max(size.height - over, 1), by: tall - over).map { top in
      CGRect(x: 0, y: top, width: size.width, height: min(tall, size.height - top))
    }
    let requests = pieces.map { piece in
      let request = VNRecognizeTextRequest()
      request.revision = revision
      request.recognitionLevel = level
      request.recognitionLanguages = [language]
      // It corrects towards English words, and there are few on a bill.
      request.usesLanguageCorrection = false
      // Of the picture's height. A floor would lose the small print of a long bill, which is its GST.
      request.minimumTextHeight = 0
      let bottom = max(0, 1 - piece.maxY / size.height)
      request.regionOfInterest = CGRect(x: 0, y: bottom, width: 1, height: min(piece.height / size.height, 1 - bottom))
      return request
    }
    try VNImageRequestHandler(cgImage: picture, orientation: orientation).perform(requests)

    var runs: [Run] = []
    for (piece, request) in zip(pieces, requests) {
      let before = runs
      for found in request.results ?? [] {
        // The other candidates are no help: they spell the same mistakes.
        guard let line = found.topCandidates(1).first else { continue }
        let run = Run(words: line.string.split(separator: " ").map { word in
          let box = (try? line.boundingBox(for: word.startIndex..<word.endIndex))?.boundingBox ?? found.boundingBox
          return Word(text: String(word), box: fromTopLeft(box, piece))
        })
        // One that's cut through where its piece ends is whole in the next, and one in both counts once.
        let cut = piece.maxY < size.height && run.box.maxY > piece.maxY - 5
        if run.words.isEmpty || cut || before.contains(where: { shared($0.box, run.box) > 0.2 }) { continue }
        runs.append(run)
      }
    }
    return runs
  }

  /// How many quarter turns clockwise it takes for the text to run from left to right, or nil when that
  /// can't be told. Each run says which way it goes from its first word to its last, and what most of
  /// the letters say is so: there can be an advertisement down the side of the paper.
  private static func turns(for runs: [Run]) -> Int? {
    var letters = [0, 0, 0, 0]
    for run in runs where run.words.count > 1 {
      let (first, last) = (run.words[0].box, run.words[run.words.count - 1].box)
      let (across, down) = (last.midX - first.midX, last.midY - first.midY)
      letters[abs(across) >= abs(down) ? (across >= 0 ? 0 : 2) : (down < 0 ? 1 : 3)] += run.words.reduce(0) { $0 + $1.text.count }
    }
    return letters.indices.first { letters[$0] * 2 > letters.reduce(0, +) }
  }

  /// Whether the text a PDF has of its own is what's seen on the page. It needn't be: its font can have
  /// the wrong letters behind the right shapes, the bill can be a picture with a line of text under it,
  /// and a scan can come with what another reader made of it. Numbers are counted on their own as well,
  /// as they're what matters.
  private static func says(_ printed: [Run], _ seen: [Run]) -> Bool {
    let own = printed.flatMap(\.words)
    var (words, numbers): ([Bool], [Bool]) = ([], [])
    for word in seen.flatMap(\.words) {
      let there = own.filter { shared($0.box, word.box) > 0.4 }.map(\.text).joined()
      let (text, said) = (plain(word.text), plain(there))
      // A lone letter is a mark as often as not, and in English Hindi comes out as anything.
      if text.count < 2 || there.contains(where: { $0.isLetter && !$0.isASCII }) { continue }
      // Some print a word twice, a hair apart, to make it bold. That would be every dish twice.
      let same = !said.isEmpty && said != text + text && (said.contains(text) || text.contains(said))
      words.append(same)
      if text.contains(where: isDigit) { numbers.append(same) }
    }
    // One in twenty can be a mistake in the looking.
    return [words, numbers].allSatisfy { !$0.isEmpty && $0.filter { !$0 }.count * 20 <= $0.count }
  }

  private static func plain(_ text: String) -> String { text.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) } }

  // MARK: What only the Hindi reader gets right

  /**
   * The English reader has no rupee sign among its letters, and gives "₹450.00" as "2450.00",
   * "7450.00" or "X450.00". So where the Hindi one saw the sign, an English number with one digit
   * more than the Hindi one starts with it, and one with as many is missing it. Paise don't count
   * for that, being what comes out wrong most.
   */
  private static func putBackRupees(in runs: inout [Run], from hindi: [Run]) {
    for amount in hindi.compactMap(rupees) {
      for r in runs.indices {
        let here = runs[r].words.indices.filter { shared(runs[r].words[$0].box, amount.box) > 0.4 }
        guard let first = here.first else { continue }
        let digits = rupeeDigits(here.map { runs[r].words[$0].text }.joined())
        let word = runs[r].words[first].text
        guard digits == amount.digits || digits == amount.digits + 1, !word.contains("₹") else { continue }
        let instead = digits > amount.digits || word.first.map(isDigit) == false
        runs[r].words[first].text = "₹" + (instead ? String(word.dropFirst()) : word)
      }
    }
  }

  /// The English reader of iOS 27 ends some amounts in letters from other alphabets: "160.0îŚ" for
  /// 160.00, "41.2šŚ" for 41.25. The Hindi one doesn't have those letters, so it gives the digits.
  /// Only the ones that are missing: in "654.50ł" they're both there.
  private static func putBackPaise(in runs: inout [Run], from hindi: [Run]) {
    let amounts = hindi.flatMap(\.words).filter { word in
      word.text.suffix(2).allSatisfy(isDigit) && word.text.dropLast(2).last.map(isPoint) == true
    }
    for r in runs.indices {
      for w in runs[r].words.indices {
        let (text, box) = (runs[r].words[w].text, runs[r].words[w].box)
        guard text.last?.isASCII == false, let point = text.lastIndex(where: isPoint) else { continue }
        let paise = text[text.index(after: point)...].prefix(while: isDigit)
        if paise.count == 2 {
          runs[r].words[w].text = String(text[..<paise.endIndex])
        } else if let same = amounts.first(where: { shared($0.box, box) > 0.5 && rupeeDigits($0.text) == rupeeDigits(text) && $0.text.suffix(2).hasPrefix(paise) }) {
          runs[r].words[w].text = String(text[...point] + same.text.suffix(2))
        }
      }
    }
  }

  /// The amount after a rupee sign, which can be in pieces: "₹286", ".", "00".
  private static func rupees(in run: Run) -> (digits: Int, box: CGRect)? {
    guard let start = run.words.firstIndex(where: { $0.text.contains("₹") }) else { return nil }
    let words = run.words[start...].prefix { word in word.text.contains("₹") || !word.text.contains(where: \.isLetter) }
    let digits = rupeeDigits(words.map(\.text).joined())
    return digits == 0 ? nil : (digits, words.reduce(CGRect.null) { $0.union($1.box) })
  }

  /// How many digits there are before the paise.
  private static func rupeeDigits(_ text: String) -> Int {
    func count(_ part: Substring) -> Int { part.filter(isDigit).count }
    if let point = text.lastIndex(where: isPoint), count(text[point...]) <= 2 { return count(text[..<point]) }
    return count(text[...])
  }

  private static func isDigit(_ letter: Character) -> Bool { letter.isASCII && letter.isNumber }
  private static func isPoint(_ letter: Character) -> Bool { letter == "." || letter == "," }

  // MARK: Measuring

  private static func letters(_ runs: [Run]) -> Double {
    Double(runs.reduce(0) { $0 + $1.words.reduce(0) { $0 + $1.text.filter { $0.isLetter || $0.isNumber }.count } })
  }

  /// How much of the smaller box is in the other, from 0 to 1.
  private static func shared(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let both = a.intersection(b)
    let smaller = min(a.width * a.height, b.width * b.height)
    return both.isNull || smaller <= 0 ? 0 : both.width * both.height / smaller
  }

  /// A picture's, once it's the right way up.
  private static func size(of picture: CGImage, _ orientation: CGImagePropertyOrientation) -> CGSize {
    // From .leftMirrored on, it's on its side.
    let turned = orientation.rawValue >= CGImagePropertyOrientation.leftMirrored.rawValue
    return CGSize(width: turned ? picture.height : picture.width, height: turned ? picture.width : picture.height)
  }

  /// Vision measures in parts of the piece it looked at, up from its bottom left.
  private static func fromTopLeft(_ box: CGRect, _ piece: CGRect) -> CGRect {
    CGRect(x: box.minX * piece.width, y: piece.minY + (1 - box.maxY) * piece.height, width: box.width * piece.width, height: box.height * piece.height)
  }

  private static func halved(_ picture: CGImage) -> CGImage? {
    let (width, height) = (picture.width / 2, picture.height / 2)
    guard width > 0, height > 0, let colours = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: colours, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { return nil }
    context.interpolationQuality = .high
    context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
  }

  private static func knows(_ language: String) -> Bool {
    let request = VNRecognizeTextRequest()
    request.revision = VNRecognizeTextRequestRevision3
    return ((try? request.supportedRecognitionLanguages()) ?? []).contains(language)
  }
}
