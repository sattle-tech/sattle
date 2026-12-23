package com.chanakya.sattle.bill

import android.app.Activity
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import androidx.core.content.IntentCompat
import java.util.concurrent.atomic.AtomicReference

/** What src/widgets/links.ts knows a shared bill by. */
private const val LINK = "sattle://shared-bill"

/**
 * The app on the list that comes up when a photo or a PDF is shared from another app, for as long as JS has it there
 * (SharedBill.offer). It has no screen of its own. It has what was shared held open, opens the app, and is gone. The
 * app then asks which group the bill is for, and only after that is it read (SharedBill.take).
 *
 * The app's own screen isn't on the list itself, because Android remembers what that was opened with, and says it
 * again when it has closed the app in the background to make room: whoever came back to it from the icon, hours
 * later, would have the same bill read again. So it's opened as the icon does it, and is handed a link right after.
 * modules/home-widgets does the same for its widgets, and takes this link to where JavaScript looks for one.
 */
class SharedBillActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Another app can put anything in there. When there's nothing to read in it, JS says so.
    val shared = runCatching { shared() }.getOrDefault(emptyList())
    SharedBill.hold(BillFiles(this, shared))
    runCatching { open(shared) }
    finish()
  }

  private fun shared(): List<Uri> {
    val all =
      if (intent.action == Intent.ACTION_SEND_MULTIPLE) IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
      else listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    return fromOthers(all.orEmpty())
  }

  private fun open(shared: List<Uri>) {
    val icon = packageManager.getLaunchIntentForPackage(packageName) ?: return
    val link = Intent(Intent.ACTION_VIEW, Uri.parse(LINK)).setComponent(icon.component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // The permission to read what was shared is this screen's, and goes with it. The link takes it on to the app's
    // own, for when the other app is slow to open its file. Android opens nothing at all when there's one among them
    // that isn't this app's to pass on.
    val ours = shared.filter { checkCallingOrSelfUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED }
    if (ours.isNotEmpty()) {
      link.clipData = ClipData.newRawUri(null, ours.first()).apply { ours.drop(1).forEach { addItem(ClipData.Item(it)) } }
      link.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    startActivities(arrayOf(icon, link))
  }
}

internal object SharedBill {
  /** What was shared last, until it's taken. It's kept nowhere else, so an app that has been closed since knows nothing of it. */
  private val waiting = AtomicReference<BillFiles?>()

  /** With no files in it, something was shared that can't be read. */
  fun hold(files: BillFiles) {
    waiting.getAndSet(files)?.close()
  }

  fun take(): BillFiles? = waiting.getAndSet(null)

  /** Has the app on the share list, or takes it off. The manifest has it off, for a phone where JS never asks. */
  fun offer(context: Context, offered: Boolean) {
    val packages = context.packageManager
    val activity = ComponentName(context, SharedBillActivity::class.java)
    val isOffered = packages.getComponentEnabledSetting(activity) == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
    if (offered == isOffered) return
    packages.setComponentEnabledSetting(
      activity,
      if (offered) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DEFAULT,
      PackageManager.DONT_KILL_APP
    )
  }
}
