package com.chanakya.sattle.bill

import android.content.Context
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.os.SystemClock
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.OptionalModuleApi
import com.google.android.gms.common.api.Status
import com.google.android.gms.common.moduleinstall.InstallStatusListener
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.android.gms.common.moduleinstall.ModuleInstallStatusCodes
import com.google.android.gms.common.moduleinstall.ModuleInstallStatusUpdate.InstallState
import com.google.android.gms.tasks.Task
import com.google.mlkit.common.MlKit
import com.google.mlkit.common.MlKitException
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognizer
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull

/** How long a download may go without a word before it's given up on. It goes on without us, and the next try finds it done. */
private const val QUIET_MS = 45_000L
/** Longer than a bill takes on a slow phone, and as long as anyone waits for one. */
private const val LONGEST_MS = 60_000L

/**
 * ML Kit, started the first time it's needed. Left alone it starts with the app, from a provider that the
 * manifest takes out. Starting it a second time throws, so this is the only place that does.
 */
internal object MlKitOnce {
  private var started = false

  @Synchronized
  fun start(context: Context) {
    if (started) return
    MlKit.initialize(context.applicationContext)
    started = true
  }
}

/**
 * Has Play services fetch what isn't on the phone yet, and waits for it, saying how much of it is here as it
 * comes. They're Play services' to keep: no part of this app, and fetched once. True when there was nothing to
 * fetch.
 */
internal suspend fun fetch(context: Context, parts: List<OptionalModuleApi>, onProgress: (Double) -> Unit): Boolean {
  val client = ModuleInstall.getClient(context)
  val over = CompletableDeferred<Unit>()
  var heard = SystemClock.elapsedRealtime()
  val listener = InstallStatusListener { update ->
    heard = SystemClock.elapsedRealtime()
    update.progressInfo?.takeIf { it.totalBytesToDownload > 0 }?.let {
      onProgress(it.bytesDownloaded.toDouble() / it.totalBytesToDownload)
    }
    when (update.installState) {
      InstallState.STATE_COMPLETED -> over.complete(Unit)
      InstallState.STATE_FAILED -> over.completeExceptionally(failure(update.errorCode))
      InstallState.STATE_CANCELED -> over.completeExceptionally(failure(CommonStatusCodes.CANCELED))
    }
  }
  try {
    val request = ModuleInstallRequest.newBuilder().apply { parts.forEach(::addApi) }.setListener(listener).build()
    val answer = withTimeoutOrNull(QUIET_MS) { client.installModules(request).await() } ?: throw failure(CommonStatusCodes.TIMEOUT)
    if (answer.areModulesAlreadyInstalled()) return true
    // With no network there's nothing to wait for.
    if (context.getSystemService(ConnectivityManager::class.java).activeNetwork == null) throw failure(CommonStatusCodes.NETWORK_ERROR)
    while (withTimeoutOrNull(QUIET_MS) { over.await() } == null) {
      if (SystemClock.elapsedRealtime() - heard >= QUIET_MS) throw failure(CommonStatusCodes.TIMEOUT)
    }
    return false
  } finally {
    client.unregisterListener(listener)
  }
}

/** Why a download stopped: no network is 7, no room for it 46003. ModuleInstallStatusCodes lists them. */
private fun failure(code: Int) = ApiException(Status(code, ModuleInstallStatusCodes.getStatusCodeString(code)))

/**
 * Whether the reader reads, from giving it a blank picture, the smallest it takes. Play services has been seen to
 * say that the reader is there, and to go on saying so, on a phone where it won't load. This finds that out before
 * someone waits for their bill. One that has only just been fetched can take a moment, so it's asked again.
 */
internal suspend fun TextRecognizer.answers(): Boolean {
  val blank = InputImage.fromBitmap(Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888), 0)
  repeat(3) { before ->
    if (before > 0) delay(1_000)
    try {
      process(blank).await()
      return true
    } catch (e: MlKitException) {
      if (e.errorCode != MlKitException.UNAVAILABLE) throw e
    }
  }
  return false
}

/**
 * Does something that can't be stopped, like having another app hand over a file, or drawing a PDF that's made to
 * take for ever. When it takes longer than a minute it's left to itself, and nothing here waits on it from then on.
 */
internal suspend fun <T : Any> withinAMinute(job: suspend CoroutineScope.() -> T): T {
  val doing = CoroutineScope(Dispatchers.IO).async(block = job)
  try {
    return withTimeoutOrNull(LONGEST_MS) { doing.await() } ?: throw IOException("It took too long")
  } finally {
    doing.cancel()
  }
}

/** Waits for one of Play services' tasks. */
internal suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { waiting ->
  addOnCompleteListener { task ->
    val problem = task.exception
    when {
      task.isCanceled -> waiting.cancel()
      problem != null -> waiting.resumeWithException(problem)
      else -> waiting.resume(task.result)
    }
  }
}
