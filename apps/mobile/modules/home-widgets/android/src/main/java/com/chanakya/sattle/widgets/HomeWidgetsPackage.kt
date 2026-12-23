package com.chanakya.sattle.widgets

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/** Autolinking finds it by the end of this file's name and the import of Package. */
class HomeWidgetsPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOfNotNull((activityContext as? Activity)?.let(::WidgetLinks))
}

/**
 * Puts a widget's link where JavaScript looks for it.
 *
 * React Native tells JavaScript about a link that comes while it's running. For the one that the app was opened
 * with, Linking.getInitialURL() looks at the intent the app's screen was started with, and that's the icon's, as
 * the widget's link comes just after it (LinkWidget.tap). So the link's intent is put in its place.
 *
 * Android makes the screen anew when something it was drawn for changes, like the size of the phone's text, and
 * gives it the same intent. By then the link has been followed, so it's taken off.
 */
private class WidgetLinks(private val activity: Activity) : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    // Left by the screen that this one is made in place of.
    val again = activity.lastNonConfigurationInstance != null
    if (again && isWidgets(activity.intent)) activity.intent = Intent(Intent.ACTION_MAIN)
  }

  override fun onNewIntent(intent: Intent?): Boolean {
    if (isWidgets(intent)) activity.intent = intent
    return false
  }

  private fun isWidgets(intent: Intent?) = intent?.data?.scheme == "sattle"
}
