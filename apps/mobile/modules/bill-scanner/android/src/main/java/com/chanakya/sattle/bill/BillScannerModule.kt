package com.chanakya.sattle.bill

import android.Manifest
import android.content.Context
import android.net.Uri
import android.util.Log
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.common.api.ApiException
import com.google.mlkit.common.MlKitException
import expo.modules.interfaces.permissions.PermissionsResponseListener
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

private const val EVENT = "onDownload"
private const val TAG = "SattleBillScanner"

class ScannerUnsupportedException(cause: Throwable?) : CodedException("ERR_SCANNER_UNSUPPORTED", "This phone can't read a bill.", cause)

class ScannerNotReadyException(cause: Throwable?) : CodedException(
  "ERR_SCANNER_NOT_READY",
  "The reader isn't on this phone yet, and needs the internet." + cause?.message?.let { " ($it)" }.orEmpty(),
  cause
)

class ScanFailedException(cause: Throwable) : CodedException("ERR_SCAN_FAILED", cause.message ?: "That bill couldn't be read.", cause)

class CameraOffException : CodedException("ERR_CAMERA_OFF", "The app isn't allowed to use the camera.", null)

/**
 * A bill, photographed and read on the phone. The picture comes from the app's own camera (BillCameraView), from the
 * phone's photos or files (BillPicker), or from another app that shared it (SharedBill). Google Play services' text
 * recognition says what is written where (BillReader). Neither the picture nor the words leave the phone.
 *
 * A bill that has been taken is a photo in memory, or files held open. Nothing is written down until it's read, so one
 * that never is leaves nothing behind.
 */
class BillScannerModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val picker = BillPicker { appContext.throwingActivity }

  /** What was photographed, picked or shared last, until it's read: a BillPhoto or a BillFiles. */
  private val taken = AtomicReference<Any?>()
  /** How many have been read since the app was opened. Each has a folder of its own, as one that was cancelled may still be going. */
  private val reads = AtomicInteger()
  /** Everything's on the phone, and the reader has read something since the app was opened. */
  @Volatile private var ready = false

  override fun definition() = ModuleDefinition {
    Name("SattleBillScanner")

    Events(EVENT)

    // JS is starting. If the app was closed while a bill was being read, its copy is still there.
    OnCreate { appContext.reactContext?.let { folder(it).deleteRecursively() } }

    // Whether a bill can be read here at all. Asks only what the phone already knows: nothing is fetched or started.
    Constant("supported") { GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS }

    // Has the readers on the phone, with an event as they come, and resolves once the text reader has read something.
    AsyncFunction("prepare") Coroutine { ->
      if (!ready) {
        coded {
          MlKitOnce.start(context)
          BillReader().use { reader ->
            val wasHere = fetch(context, listOf(reader.words, reader.finder)) { sendEvent(EVENT, mapOf("done" to it)) }
            // Said to be here and isn't: asking for it again gets the same answer.
            if (!reader.words.answers()) throw if (wasHere) ScannerUnsupportedException(null) else ScannerNotReadyException(null)
          }
        }
        ready = true
      }
    }

    // Asks for the camera. Android asks them once or twice, and from then on answers no by itself.
    AsyncFunction("allow") Coroutine { ->
      val permissions = appContext.permissions ?: throw CameraOffException()
      if (!permissions.hasGrantedPermissions(Manifest.permission.CAMERA)) {
        suspendCancellableCoroutine { waiting ->
          permissions.askForPermissions(PermissionsResponseListener { waiting.resume(Unit) }, Manifest.permission.CAMERA)
        }
        if (!permissions.hasGrantedPermissions(Manifest.permission.CAMERA)) throw CameraOffException()
      }
    }

    // A picture from the phone's photos, or a PDF or a picture from its files. False when nothing was picked, and then
    // what was taken before is still there.
    AsyncFunction("choose") Coroutine { -> picked(picker.photos()) }
    AsyncFunction("browse") Coroutine { -> picked(picker.files()) }

    // What another app has shared with this one. False when nothing's waiting.
    AsyncFunction("receive") Coroutine { -> SharedBill.take()?.let(::keep) ?: false }

    // Whether the app is on the phone's share list. JS says at every launch, so only a change does anything.
    Function("offerShare") { offered: Boolean ->
      runCatching { SharedBill.offer(context, offered) }.onFailure { Log.w(TAG, it) }
      Unit
    }

    // What's on each page of what was taken last. It's gone when it's over, whichever way it went.
    AsyncFunction("read") Coroutine { ->
      val bill = taken.getAndSet(null)
      val folder = File(folder(context), "${reads.incrementAndGet()}")
      try {
        coded {
          MlKitOnce.start(context)
          val files = (bill as? BillFiles)?.copyTo(folder)
          withinAMinute { BillReader().use { reader -> if (bill is BillPhoto) reader.read(bill) else reader.read(files.orEmpty()) } }
        }
      } finally {
        (bill as? BillFiles)?.close()
        folder.deleteRecursively()
      }
    }

    OnActivityResult { _, payload -> picker.onResult(payload) }

    // Swiped away, with whatever was over it, by someone whose phone keeps the app running all the same.
    OnActivityDestroys { if (appContext.currentActivity?.isFinishing == true) picker.onGone() }

    View(BillCameraView::class) {
      Events("onReady", "onCode", "onStop")

      Prop("torch") { view: BillCameraView, on: Boolean -> view.torch = on }

      // Takes the picture that's in view.
      AsyncFunction("take") Coroutine { view: BillCameraView ->
        keep(view.take())
        Unit
      }
    }

    // There's no OnDestroy: Expo cancels these functions when the module goes, and each cleans up on its way out.
  }

  /** Where files are copied to while they're read. */
  private fun folder(context: Context) = File(context.cacheDir, "bill")

  private fun picked(uris: List<Uri>): Boolean = uris.isNotEmpty() && keep(BillFiles(context, context.fromOthers(uris)))

  /** Has it as what was taken, in place of what there was. */
  private fun keep(bill: Any): Boolean {
    (taken.getAndSet(bill) as? BillFiles)?.close()
    return true
  }

  /** What ML Kit and Play services throw, under the codes JS knows (src/bill/scanning.ts). */
  private inline fun <T> coded(job: () -> T): T = try {
    job()
  } catch (e: MlKitException) {
    throw when (e.errorCode) {
      MlKitException.UNSUPPORTED -> ScannerUnsupportedException(e)
      // Its model has yet to come.
      MlKitException.UNAVAILABLE -> ScannerNotReadyException(e)
      else -> ScanFailedException(e)
    }
  } catch (e: ApiException) {
    // The download stopped, or Play services didn't answer: it's updating, or switched off.
    throw ScannerNotReadyException(e)
  }
}
