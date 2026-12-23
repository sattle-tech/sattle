package com.chanakya.sattle.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.widget.RemoteViews

class AddExpenseWidget : LinkWidget(
  "sattle://add-expense",
  small = R.layout.sattle_widget_add_small,
  usual = R.layout.sattle_widget_add,
  large = R.layout.sattle_widget_add_large
)

class ScanBillWidget : LinkWidget(
  "sattle://scan-bill",
  small = R.layout.sattle_widget_scan_small,
  usual = R.layout.sattle_widget_scan,
  large = R.layout.sattle_widget_scan_large
)

/** A layout, and the least room it's drawn in, in dp. */
private class Fit(val width: Int, val height: Int, val layout: Int)

/**
 * A home screen widget that is one button, an icon and its label. A tap opens the app on `link`, which says which
 * widget it was: src/widgets/links.ts knows what each is for.
 *
 * It shows nothing of anyone's, so there's nothing to fetch and nothing goes out of date. Android has the app draw
 * it when it's put on the home screen, when the phone has been restarted and when the app has been updated. The
 * rest is the launcher's: it keeps the drawing, and looks the colours, the words and the size of the text up again
 * when the phone's theme or text size changes. No code of the app's runs in between.
 */
abstract class LinkWidget(private val link: String, small: Int, usual: Int, large: Int) : AppWidgetProvider() {
  private val fits = listOf(Fit(0, 0, small), Fit(110, 0, usual), Fit(110, 160, large))

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    for (id in ids) draw(context, manager, id, manager.getAppWidgetOptions(id))
  }

  // Made larger or smaller. Android 12 and later have every size already, and change over by themselves.
  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) draw(context, manager, id, options)
  }

  private fun draw(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
    val tap = tap(context)
    fun views(fit: Fit) = RemoteViews(context.packageName, fit.layout).apply {
      setOnClickPendingIntent(android.R.id.background, tap)
    }

    /** Before Android 12, from the room the launcher says there is. One that hasn't said gets the usual layout. */
    fun views(width: String, height: String): RemoteViews {
      val w = options.getInt(width)
      val h = options.getInt(height)
      return views(if (w == 0) fits[1] else fits.last { w >= it.width && h >= it.height })
    }

    manager.updateAppWidget(
      id,
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        RemoteViews(fits.associate { SizeF(it.width.toFloat(), it.height.toFloat()) to views(it) })
      } else {
        // On its side, and upright. The launcher gives the size of each as the most of one and the least of the other.
        RemoteViews(
          views(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT),
          views(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
        )
      }
    )
  }

  /**
   * Opens the app as its icon does, then hands it the link.
   *
   * With the link alone it would open too. But Android remembers what an app was opened with, and says it again
   * when it has closed the app in the background to make room: whoever came back to it from the icon, hours later,
   * would be in another new expense. This way what it remembers is the icon.
   *
   * It names the app's own screen, so no scheme is registered for the link, and nothing else on the phone, nor any
   * web page, is told that the app takes one.
   */
  private fun tap(context: Context): PendingIntent {
    val icon = checkNotNull(context.packageManager.getLaunchIntentForPackage(context.packageName)) { "The app has no icon to open it by" }
    val open = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setComponent(icon.component).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivities(context, 0, arrayOf(icon, open), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
