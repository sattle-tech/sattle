package com.chanakya.sattle.bill

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.RectF
import android.os.SystemClock
import android.util.Rational
import android.util.Size
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.UseCaseGroup
import androidx.camera.core.ViewPort
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.core.graphics.drawable.toDrawable
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.Observer
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.common.InputImage
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

private const val NO_CAMERA = "ERR_NO_CAMERA"
private const val CAMERA_FAILED = "ERR_CAMERA_FAILED"
/** The most a picture is, 12 megapixels: small print can be read off it, and it's quick to take. */
private val STILL = Size(4032, 3024)
/** Enough to make out a QR code across a table, and no more, as it's done all the time. */
private val LOOK = Size(1280, 960)
/** How often a QR code is looked for, and how soon again when there's nothing to look with yet. */
private const val LOOK_MS = 250L
private const val LATER_MS = 2_000L
/** How long a code has to have been out of view to be said again. */
private const val AWAY_MS = 2_000L

class CameraFailedException(cause: Throwable?) : CodedException(CAMERA_FAILED, "The camera isn't running.", cause)

/** A picture as the camera gave it. It's in memory and nowhere else. */
internal class BillPhoto(val jpeg: ByteArray, val shown: Rect, val degrees: Int)

/**
 * What the camera sees, edge to edge. Everything drawn over it is JS's (src/bill). It runs for as long as it's on the
 * screen and the app is in front, and is the app's only use of the camera.
 */
@SuppressLint("ViewConstructor")
internal class BillCameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  /** The preview puts a view of its own in when it starts, which React Native wouldn't lay out. */
  override val shouldUseAndroidLayout = true

  private val onReady by EventDispatcher()
  private val onCode by EventDispatcher()
  private val onStop by EventDispatcher()

  // Drawn like any other view, so that what's over it can fade and move, and so that its last picture can be had.
  private val preview = PreviewView(context).apply { implementationMode = PreviewView.ImplementationMode.COMPATIBLE }
  private var scope = MainScope()
  /** Lets go of the camera. Null while it isn't in use. */
  private var letGo: (() -> Unit)? = null
  private var camera: Camera? = null
  private var still: ImageCapture? = null
  private var shot: Deferred<BillPhoto>? = null
  private var isReady = false
  /** It has failed once since there was last something to see. */
  private var hasFailed = false

  @Volatile private var nextLook = 0L
  private val seen = HashMap<String, Long>()

  var torch = false
    set(on) {
      field = on
      camera?.cameraControl?.enableTorch(on)
    }

  init {
    addView(preview, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    // JS says what's here.
    importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    // The app going to the back closes the camera, and coming back opens it again, with the torch off.
    preview.previewStreamState.observeForever {
      if (it != PreviewView.StreamState.STREAMING) return@observeForever
      hasFailed = false
      val camera = camera ?: return@observeForever
      if (torch) camera.cameraControl.enableTorch(true)
      if (!isReady) onReady(mapOf("torch" to camera.cameraInfo.hasFlashUnit()))
      isReady = true
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    start()
  }

  override fun onDetachedFromWindow() {
    stop()
    super.onDetachedFromWindow()
  }

  /** The picture is cut to what's shown, so another size is another start: a phone that's unfolded, or a split screen. */
  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    if (shot == null) {
      stop()
      start()
    }
  }

  private fun start() {
    if (!isAttachedToWindow || width == 0 || height == 0 || shot != null) return
    scope.cancel()
    scope = MainScope()
    scope.launch {
      try {
        if (!context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) return@launch onStop(mapOf("code" to NO_CAMERA))
        open()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        fail()
      }
    }
  }

  /** A phone that's busy can take too long to open the camera, and does it the second time. So it's tried twice. */
  private fun fail() {
    stop()
    if (hasFailed) return onStop(mapOf("code" to CAMERA_FAILED))
    hasFailed = true
    start()
  }

  private fun stop() {
    scope.cancel()
    letGo?.invoke()
    letGo = null
    camera = null
    still = null
  }

  private suspend fun open() {
    val cameras = ProcessCameraProvider.awaitInstance(context)
    val back = CameraSelector.DEFAULT_BACK_CAMERA
    val which = if (cameras.hasCamera(back)) back else CameraSelector.Builder().build()
    val shows = Preview.Builder().build().apply { surfaceProvider = preview.surfaceProvider }
    val takes = ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).setResolutionSelector(about(STILL)).build()
    val looks = ImageAnalysis.Builder().setResolutionSelector(about(LOOK)).build()
    // One view port for the three, so that what's read is what's seen, and nothing beside it.
    val group = UseCaseGroup.Builder().setViewPort(ViewPort.Builder(Rational(width, height), display.rotation).build())
      .addUseCase(shows).addUseCase(takes).addUseCase(looks).build()
    val opened = cameras.bindToLifecycle(appContext.throwingActivity as LifecycleOwner, which, group)
    // One that another app has, or a call, comes back by itself. This is for one that won't. What it says until it
    // begins to open is about the last time.
    val state = opened.cameraInfo.cameraState
    var hasBegun = false
    val watch = Observer<CameraState> {
      if (it.type == CameraState.Type.OPENING) hasBegun = true
      if (hasBegun && it.error?.type == CameraState.ErrorType.CRITICAL) fail()
    }
    camera = opened
    still = takes
    letGo = {
      state.removeObserver(watch)
      looks.clearAnalyzer()
      cameras.unbind(shows, takes, looks)
    }
    state.observeForever(watch)
    withContext(Dispatchers.IO) { MlKitOnce.start(context) }
    val finder = qrFinder()
    letGo = letGo.let { before -> { before?.invoke(); finder.close() } }
    looks.setAnalyzer(Dispatchers.Default.asExecutor()) { look(it, finder) }
  }

  private fun about(size: Size) = ResolutionSelector.Builder()
    .setResolutionStrategy(ResolutionStrategy(size, ResolutionStrategy.FALLBACK_RULE_CLOSEST_LOWER_THEN_HIGHER)).build()

  /** Looks for QR codes, a few times a second. The finder can still be on its way to the phone, and then it's tried again. */
  @OptIn(ExperimentalGetImage::class)
  private fun look(image: ImageProxy, finder: BarcodeScanner) {
    val now = SystemClock.elapsedRealtime()
    val picture = image.image
    if (now < nextLook || picture == null) return image.close()
    nextLook = now + LOOK_MS
    val degrees = image.imageInfo.rotationDegrees
    // What it's given is wider than the screen. Only a code that's in view counts.
    val turn = Matrix().apply { setRotate(degrees.toFloat()) }
    val all = RectF(0f, 0f, image.width.toFloat(), image.height.toFloat()).also(turn::mapRect)
    val shown = RectF(image.cropRect).also(turn::mapRect).apply { offset(-all.left, -all.top) }
    finder.process(InputImage.fromMediaImage(picture, degrees)).addOnCompleteListener { task ->
      image.close()
      if (task.isSuccessful) {
        found(task.result.mapNotNull { code -> code.rawValue?.takeIf { code.boundingBox?.let { shown.contains(it.exactCenterX(), it.exactCenterY()) } == true } })
      } else {
        nextLook = now + LATER_MS
      }
    }
  }

  private fun found(codes: List<String>) {
    if (shot != null) return
    val now = SystemClock.elapsedRealtime()
    seen.values.removeAll { now - it > AWAY_MS }
    for (code in codes) if (seen.put(code, now) == null) onCode(mapOf("text" to code))
  }

  /** Takes the picture that's in view, and stops on it. A second call while there's one is the same picture. */
  suspend fun take(): BillPhoto = withContext(Dispatchers.Main) { (shot ?: scope.async { shoot() }.also { shot = it }).await() }

  private suspend fun shoot(): BillPhoto {
    try {
      val takes = still?.takeIf { preview.previewStreamState.value == PreviewView.StreamState.STREAMING } ?: throw CameraFailedException(null)
      preview.foreground = preview.bitmap?.toDrawable(resources)
      val photo = takes.photo()
      post(::stop)
      return photo
    } catch (e: Exception) {
      preview.foreground = null
      shot = null
      throw e
    }
  }

  private suspend fun ImageCapture.photo(): BillPhoto = suspendCancellableCoroutine { waiting ->
    takePicture(Dispatchers.IO.asExecutor(), object : ImageCapture.OnImageCapturedCallback() {
      override fun onCaptureSuccess(image: ImageProxy) = image.use {
        val bytes = it.planes[0].buffer
        waiting.resume(BillPhoto(ByteArray(bytes.remaining()).also(bytes::get), Rect(it.cropRect), it.imageInfo.rotationDegrees))
      }

      override fun onError(problem: ImageCaptureException) = waiting.resumeWithException(CameraFailedException(problem))
    })
  }
}
