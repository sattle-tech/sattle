package com.chanakya.sattle.widgets

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * What the app can do about its own widgets: have the launcher offer to put one on the home screen, and leave Scan
 * bill off the launcher's list on a phone that can't scan. When to do either is decided in JS
 * (src/widgets/homeWidgets.native.ts).
 *
 * Launchers do as they like with widgets, and some phones have none. So nothing here throws: what the phone can't
 * do is a no, with the reason in its log, and the app goes on without it.
 */
class HomeWidgetsModule : Module() {
  private val context: Context
    get() = checkNotNull(appContext.reactContext)

  /** Null on a phone with no widgets. */
  private val widgets: AppWidgetManager?
    get() = AppWidgetManager.getInstance(context)

  override fun definition() = ModuleDefinition {
    Name("SattleHomeWidgets")

    // Whether the launcher takes a widget from an app. None could before Android 8.
    Constant("canPin") {
      attempt { Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && widgets?.isRequestPinAppWidgetSupported == true }
    }

    // Has the launcher ask: add this widget? True once it's asking, whatever they then say.
    AsyncFunction("pin") { which: String ->
      attempt { Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && widgets?.requestPinAppWidget(widget(which), null, null) == true }
    }

    // Whether Scan bill is on the launcher's list. JS says at every launch, so only a change does anything.
    Function("offerScan") { offered: Boolean ->
      attempt { offerScan(offered) }
      Unit
    }
  }

  private fun widget(which: String): ComponentName = when (which) {
    "add" -> ComponentName(context, AddExpenseWidget::class.java)
    "scan" -> ComponentName(context, ScanBillWidget::class.java)
    else -> throw IllegalArgumentException("There is no widget called $which")
  }

  private fun offerScan(offered: Boolean): Boolean {
    val packages = context.packageManager
    val scan = widget("scan")
    val isOffered = packages.getComponentEnabledSetting(scan) != PackageManager.COMPONENT_ENABLED_STATE_DISABLED
    if (offered == isOffered) return true
    // Taken off the list, it's taken off the home screen as well. A phone can seem unable to scan for a minute,
    // while Google Play services is being updated, and that's no reason to lose the one they put there.
    if (!offered && widgets?.getAppWidgetIds(scan)?.isNotEmpty() == true) return false
    packages.setComponentEnabledSetting(
      scan,
      if (offered) PackageManager.COMPONENT_ENABLED_STATE_DEFAULT else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
      PackageManager.DONT_KILL_APP
    )
    return true
  }

  private inline fun attempt(what: () -> Boolean): Boolean =
    runCatching(what).onFailure { Log.w("SattleHomeWidgets", it) }.getOrDefault(false)
}
