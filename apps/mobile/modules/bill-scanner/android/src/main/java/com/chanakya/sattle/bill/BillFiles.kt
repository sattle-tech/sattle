package com.chanakya.sattle.bill

import android.content.ContentResolver
import android.content.Context
import android.content.res.AssetFileDescriptor
import android.net.Uri
import expo.modules.kotlin.exception.CodedException
import java.io.Closeable
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** No bill is anywhere near this, and nor is any photo a phone takes. */
private const val MOST_BYTES = 100L * 1024 * 1024

class BillFileException(cause: Throwable) : CodedException("ERR_BILL_FILE", "That file can't be opened.", cause)

/**
 * Opens a file or a page of one, and says so when that's what fails. It can be locked, damaged, gone, or too large for
 * the memory there is.
 */
internal inline fun <T> opening(job: () -> T): T = try {
  job()
} catch (e: CancellationException) {
  throw e
} catch (e: Throwable) {
  throw BillFileException(e)
}

/**
 * Photos and PDFs from another app: shared with this one, or picked from the phone's photos or files.
 *
 * They're opened straight away, off the main thread, and held open until they're read. It can be minutes before
 * that, and by then the app they came from may have been closed, on some phones along with everything it had
 * allowed. What's open already can still be read. And if they never are, there's no copy to clear away.
 */
internal class BillFiles(context: Context, uris: List<Uri>) : Closeable {
  private val files = uris.map { CoroutineScope(Dispatchers.IO).async { open(context.applicationContext, it) } }

  /**
   * It can still be in the cloud, and then the app it came from fetches it first.
   *
   * Android ties an app that has another's file open to that other one: when that's closed, so are both. A duplicate
   * is only the open file, and this app's own.
   */
  private fun open(context: Context, uri: Uri): AssetFileDescriptor =
    context.contentResolver.openAssetFileDescriptor(uri, "r")?.use {
      AssetFileDescriptor(it.parcelFileDescriptor.dup(), it.startOffset, it.declaredLength)
    } ?: throw IOException("The file can't be opened")

  /** Closes each of them, once it's open. */
  override fun close() = files.forEach { CoroutineScope(Dispatchers.IO).launch { runCatching { it.await().close() } } }

  /** Copies them into `folder`, a file for each, in order. A PDF can't be read from what's only streamed. */
  suspend fun copyTo(folder: File): List<File> {
    folder.mkdirs()
    return opening { withinAMinute { files.mapIndexed { n, file -> copy(file.await(), File(folder, "$n")) } } }
  }

  private fun CoroutineScope.copy(file: AssetFileDescriptor, copy: File): File {
    // It can have taken so long to open that nobody's waiting any more, and then there mustn't be a copy.
    ensureActive()
    val source = file.createInputStream()
    copy.outputStream().use { target ->
      val some = ByteArray(64 * 1024)
      while (true) {
        val count = source.read(some)
        if (count < 0) break
        ensureActive()
        target.write(some, 0, count)
        if (copy.length() > MOST_BYTES) throw IOException("The file is too big for a bill")
      }
    }
    return copy
  }
}

/**
 * Those of them that are another app's, and no more than are read. A file of this app's own is one that another app
 * can't open, but could have this one open for it. The name of who keeps it can have a user's number and an @ before it.
 */
internal fun Context.fromOthers(uris: List<Uri>): List<Uri> = uris.filter {
  it.scheme == ContentResolver.SCHEME_CONTENT &&
    packageManager.resolveContentProvider(it.authority.orEmpty().substringAfterLast('@'), 0)?.packageName != packageName
}.take(MOST_PAGES)
