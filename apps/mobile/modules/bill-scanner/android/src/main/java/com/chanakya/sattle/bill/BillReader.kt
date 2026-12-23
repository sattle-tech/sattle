package com.chanakya.sattle.bill

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.exifinterface.media.ExifInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.Closeable
import java.io.File
import java.io.IOException
import kotlin.math.sqrt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** A bill is a page, and a long one two. What comes after these isn't read. */
internal const val MOST_PAGES = 5
/** A photo is halved for as long as it keeps this many pixels. The reader wants letters 16 to 24 pixels tall. */
private const val ENOUGH_PIXELS = 6_000_000
/** How finely a page of a PDF is drawn: small print, 6 points tall, comes to 20 pixels. */
private const val DOTS_PER_POINT = 250 / 72f
/** The most that's drawn of one, for a page as large as a poster. */
private const val MOST_PIXELS = 12_000_000f

/** Words that are read as one, which way they run, in degrees clockwise, and where they are in pixels from the top left of the picture. */
private class Run(val box: Rect, val angle: Float, val words: List<Pair<String, Rect>>) {
  /** Whether the middle of another is on it: they're the same words, looked at twice. */
  fun isAt(other: Run) = box.contains(other.box.centerX(), other.box.centerY())
}

/**
 * Reads the words on pictures of a bill and on the pages of a PDF, on the phone, with Google Play services' text
 * recognition. It says what they are and where, and nothing more: which of them is a dish, a price or GST is
 * worked out in JS (src/bill/readBill.ts). QR codes are read off them too, as one can be a group's invite, and JS
 * says which (src/bill/invite.ts).
 */
internal class BillReader : Closeable {
  /** The two that do the work. Play services has to have fetched both. */
  val words = TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
  val finder = qrFinder()

  /** What's on a picture just taken, of what was in view then. */
  suspend fun read(photo: BillPhoto): List<Map<String, Any>> = withContext(Dispatchers.IO) {
    val picture = BitmapFactory.decodeByteArray(photo.jpeg, 0, photo.jpeg.size) ?: throw IOException("The picture can't be opened")
    listOf(page(turned(picture, photo.degrees, photo.shown)))
  }

  /**
   * What's on each page, in order. A file is a picture or a PDF, whichever it can be opened as: what its name or
   * the app it came from says it is can be wrong.
   */
  suspend fun read(files: List<File>): List<Map<String, Any>> = withContext(Dispatchers.IO) {
    // One page at a time: each is tens of megabytes once it's opened.
    buildList {
      for (file in files) {
        if (size == MOST_PAGES) break
        val photo = opening { photo(file) }
        if (photo != null) {
          add(page(photo))
          continue
        }
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { open ->
          opening { PdfRenderer(open) }.use { pdf ->
            repeat(minOf(pdf.pageCount, MOST_PAGES - size)) { add(page(opening { pdf.openPage(it).use(::draw) })) }
          }
        }
      }
    }
  }

  override fun close() {
    words.close()
    finder.close()
  }

  /**
   * What's on a picture: its words, each with where it is on the picture once that's the right way up, and what its QR
   * codes say.
   *
   * A bill photographed over a table can be on its side, or upside down, whatever the photo says about itself. It's
   * read like that too, but no rows can be found on it. So when most of its text runs another way, the picture is
   * turned and looked at again, and then it's read word for word as it would have been the right way up. To turn only
   * the places of the words would be quicker, but on a page that isn't upright the reader misses more of the digits
   * that stand by themselves, as quantities do.
   */
  private suspend fun page(picture: Bitmap): Map<String, Any> {
    val first = runs(picture)
    val turn = turnFor(first)
    val upright = turned(picture, turn)
    val runs = if (turn == 0) first else runs(upright)
    val page = mapOf(
      "lines" to runs.map { run -> mapOf("words" to run.words.map { (text, box) -> place(text, box) }) },
      "codes" to finder.codes(upright)
    )
    upright.recycle()
    return page
  }

  /**
   * The runs of words on a picture. The reader shrinks what it's given to a size of its own, so on a picture that's
   * much longer than it's wide, like a long screenshot, the letters get too small for it, and in the end it finds none.
   * It's given one of those a piece at a time. The pieces overlap, so that a row cut through by the end of one is whole
   * on the next.
   */
  private suspend fun runs(picture: Bitmap): List<Run> {
    val isTall = picture.height > picture.width
    val length = maxOf(picture.width, picture.height)
    val across = minOf(picture.width, picture.height)
    if (length <= across * 3) return look(picture, 0, 0)
    val overlap = across / 4
    val runs = mutableListOf<Run>()
    var start = 0
    while (true) {
      val end = minOf(start + across * 2, length)
      val piece =
        if (isTall) Bitmap.createBitmap(picture, 0, start, across, end - start)
        else Bitmap.createBitmap(picture, start, 0, end - start, across)
      runs += look(piece, if (isTall) 0 else start, if (isTall) start else 0).filter { run ->
        val isCut = end < length && (if (isTall) run.box.bottom else run.box.right) > end - overlap / 2
        !isCut && runs.none { it.isAt(run) || run.isAt(it) }
      }
      piece.recycle()
      if (end == length) return runs
      start = end - overlap
    }
  }

  /** Reads a picture that starts here on the whole of it. */
  private suspend fun look(picture: Bitmap, left: Int, top: Int): List<Run> {
    fun here(box: Rect?) = box?.let { Rect(it).apply { offset(left, top) } }
    return words.process(InputImage.fromBitmap(picture, 0)).await().textBlocks.flatMap { it.lines }.mapNotNull { line ->
      here(line.boundingBox)?.let { box -> Run(box, line.angle, line.elements.mapNotNull { word -> here(word.boundingBox)?.let { word.text to it } }) }
    }
  }

  /** How far to turn a picture, in degrees clockwise, for most of its text to run from left to right. Each run votes with its letters. */
  private fun turnFor(runs: List<Run>): Int {
    val votes = IntArray(4)
    for (run in runs) votes[Math.floorMod(Math.round(-run.angle / 90), 4)] += run.words.sumOf { (text) -> text.length }
    return votes.indices.maxBy { votes[it] } * 90
  }

  /** The picture, or a part of it, turned clockwise by this many degrees. */
  private fun turned(picture: Bitmap, degrees: Int, part: Rect = Rect(0, 0, picture.width, picture.height)): Bitmap {
    if (degrees == 0 && part.width() == picture.width && part.height() == picture.height) return picture
    val turn = Matrix().apply { setRotate(degrees.toFloat()) }
    return Bitmap.createBitmap(picture, part.left, part.top, part.width(), part.height(), turn, false).also { picture.recycle() }
  }

  private fun place(text: String, box: Rect): Map<String, Any> =
    mapOf("text" to text, "x" to box.left, "y" to box.top, "width" to box.width(), "height" to box.height())

  /** A picture, no bigger than it needs to be: a 50 megapixel photo opened whole is 200 MB. Null when it isn't one. */
  private fun photo(file: File): Bitmap? {
    val size = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, size)
    if (size.outWidth <= 0 || size.outHeight <= 0) return null
    val pixels = size.outWidth.toLong() * size.outHeight
    var step = 1
    while (pixels / (4L * step * step) >= ENOUGH_PIXELS) step *= 2
    val picture = BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = step })
      ?: throw IOException("The picture can't be opened")
    // A phone keeps a photo as its camera saw it, which is often on its side, and says in the file how to turn it.
    return turned(picture, ExifInterface(file.path).rotationDegrees)
  }

  /** A page of a PDF as a picture. It says itself how it's turned, and has no paper of its own, so that's put under it. */
  private fun draw(page: PdfRenderer.Page): Bitmap {
    val scale = minOf(DOTS_PER_POINT, sqrt(MOST_PIXELS / (page.width.toFloat() * page.height)))
    val picture = Bitmap.createBitmap((page.width * scale).toInt(), (page.height * scale).toInt(), Bitmap.Config.ARGB_8888)
    picture.eraseColor(Color.WHITE)
    page.render(picture, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
    return picture
  }
}
