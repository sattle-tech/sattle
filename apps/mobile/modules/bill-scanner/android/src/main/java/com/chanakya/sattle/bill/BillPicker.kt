package com.chanakya.sattle.bill

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.MediaStore
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import expo.modules.kotlin.events.OnActivityResultPayload
import expo.modules.kotlin.exception.Exceptions
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** UpiAppsModule has 7101. */
private const val REQUEST_CODE = 7102

/**
 * The phone's own screens for picking a photo or a file. Neither needs a permission: the app gets what's picked, and
 * sees nothing else.
 */
internal class BillPicker(private val activity: () -> Activity) {
  /** The one that's open over the app, until it's closed. */
  @Volatile private var open: CompletableDeferred<OnActivityResultPayload?>? = null

  /** Pictures from the phone's photos, in the order they were picked. On an older phone it's the files that open. */
  suspend fun photos(): List<Uri> {
    val pick = PickMultipleVisualMedia(MOST_PAGES)
    val intent = pick.createIntent(activity(), PickVisualMediaRequest(PickVisualMedia.ImageOnly))
    // A phone that doesn't know this passes over it.
    val result = show(intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_IN_ORDER, true))
    return pick.parseResult(result.first, result.second)
  }

  /** PDFs and pictures from the phone's files, and from what other apps keep there, like Drive. */
  suspend fun files(): List<Uri> {
    val pick = OpenMultipleDocuments()
    val intent = pick.createIntent(activity(), arrayOf("application/pdf", "image/*"))
    val result = show(intent.addCategory(Intent.CATEGORY_OPENABLE))
    return pick.parseResult(result.first, result.second)
  }

  fun onResult(result: OnActivityResultPayload) {
    if (result.requestCode == REQUEST_CODE) open?.complete(result)
  }

  /** What was over the app is gone, and there will be no result. */
  fun onGone() {
    open?.complete(null)
  }

  /** Puts a screen over the app, and waits for it to close. */
  private suspend fun show(intent: Intent): Pair<Int, Intent?> {
    // One that's still waited for is gone. With it over the app, nobody could have asked for this one.
    onGone()
    val closed = CompletableDeferred<OnActivityResultPayload?>()
    try {
      withContext(Dispatchers.Main) {
        val under = activity()
        if (under.isFinishing || under.isDestroyed) throw Exceptions.MissingActivity()
        open = closed
        under.startActivityForResult(intent, REQUEST_CODE)
      }
      return closed.await().let { (it?.resultCode ?: Activity.RESULT_CANCELED) to it?.data }
    } finally {
      if (open === closed) open = null
    }
  }
}
