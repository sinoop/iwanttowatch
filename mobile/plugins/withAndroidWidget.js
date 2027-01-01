const fs = require('fs')
const path = require('path')
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('expo/config-plugins')

const WIDGET_KT = `package io.iwanttowatch.mobile

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import org.json.JSONArray

private const val WIDGET_PREFS = "iwanttowatch_widget"
private const val WIDGET_PICKS_KEY = "tonights_picks"

class IwtWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    for (widgetId in appWidgetIds) {
      updateWidget(context, appWidgetManager, widgetId)
    }
  }

  companion object {
    fun refreshAll(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val component = ComponentName(context, IwtWidgetProvider::class.java)
      val ids = manager.getAppWidgetIds(component)
      for (id in ids) {
        updateWidget(context, manager, id)
      }
    }

    private fun updateWidget(
      context: Context,
      manager: AppWidgetManager,
      widgetId: Int,
    ) {
      val views = RemoteViews(context.packageName, R.layout.widget_tonights_picks)
      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?: Intent(context, MainActivity::class.java)
      launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      val pending = PendingIntent.getActivity(
        context,
        0,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      views.setOnClickPendingIntent(R.id.widget_root, pending)

      val prefs = context.getSharedPreferences(WIDGET_PREFS, Context.MODE_PRIVATE)
      val raw = prefs.getString(WIDGET_PICKS_KEY, null)
      val rowIds = intArrayOf(R.id.widget_pick_1, R.id.widget_pick_2, R.id.widget_pick_3)

      var populated = 0
      if (!raw.isNullOrBlank()) {
        try {
          val arr = JSONArray(raw)
          for (i in 0 until minOf(arr.length(), rowIds.size)) {
            val obj = arr.getJSONObject(i)
            val title = obj.optString("title", "").trim()
            val matchVal = if (obj.isNull("match")) -1 else obj.optInt("match", -1)
            val provider = obj.optString("provider", "").trim()
            val suffix = buildString {
              if (matchVal >= 0) append("\${matchVal}%")
              if (provider.isNotEmpty()) {
                if (isNotEmpty()) append(" · ")
                append(provider)
              }
            }
            val line = if (suffix.isNotEmpty()) "$title  —  $suffix" else title
            views.setTextViewText(rowIds[i], line)
            populated++
          }
        } catch (_: Throwable) {
          // Keep default placeholder text on malformed cache
        }
      }

      if (populated == 0) {
        views.setTextViewText(R.id.widget_pick_1, "Open iWantToWatch to load Tonight's Picks")
        views.setTextViewText(R.id.widget_pick_2, "")
        views.setTextViewText(R.id.widget_pick_3, "")
      } else {
        for (i in populated until rowIds.size) {
          views.setTextViewText(rowIds[i], "")
        }
      }

      manager.updateAppWidget(widgetId, views)
    }
  }
}

class IwtWidgetModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun updatePicks(jsonPayload: String) {
    try {
      val prefs = reactApplicationContext.getSharedPreferences(WIDGET_PREFS, Context.MODE_PRIVATE)
      prefs.edit().putString(WIDGET_PICKS_KEY, jsonPayload).apply()
      IwtWidgetProvider.refreshAll(reactApplicationContext)
    } catch (_: Throwable) {
      // Never crash JS if widget broadcast fails
    }
  }

  companion object {
    const val NAME = "IwtWidgetModule"
  }
}

class IwtWidgetPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return if (name == IwtWidgetModule.NAME) IwtWidgetModule(reactContext) else null
  }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    return ReactModuleInfoProvider {
      mapOf(
        IwtWidgetModule.NAME to ReactModuleInfo(
          IwtWidgetModule.NAME,
          IwtWidgetModule::class.java.name,
          false,
          false,
          false,
          false,
        ),
      )
    }
  }
}
`

const WIDGET_BG_XML = `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#11141B" />
    <stroke android:width="1dp" android:color="#2A2F3A" />
    <corners android:radius="16dp" />
</shape>
`

const WIDGET_LAYOUT_XML = `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/widget_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_tonights_picks_bg"
    android:orientation="vertical"
    android:padding="14dp">

    <TextView
        android:id="@+id/widget_header"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:text="iWantToWatch · Tonight's Picks"
        android:textColor="#F5A524"
        android:textSize="12sp"
        android:textStyle="bold" />

    <TextView
        android:id="@+id/widget_pick_1"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="8dp"
        android:ellipsize="end"
        android:maxLines="1"
        android:text="Open iWantToWatch to load Tonight's Picks"
        android:textColor="#E7E9EE"
        android:textSize="14sp"
        android:textStyle="bold" />

    <TextView
        android:id="@+id/widget_pick_2"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="4dp"
        android:ellipsize="end"
        android:maxLines="1"
        android:text=""
        android:textColor="#C4C8D4"
        android:textSize="13sp" />

    <TextView
        android:id="@+id/widget_pick_3"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="4dp"
        android:ellipsize="end"
        android:maxLines="1"
        android:text=""
        android:textColor="#9AA0B2"
        android:textSize="13sp" />
</LinearLayout>
`

const WIDGET_INFO_XML = `<?xml version="1.0" encoding="utf-8"?>
<appwidget-provider xmlns:android="http://schemas.android.com/apk/res/android"
    android:initialLayout="@layout/widget_tonights_picks"
    android:minWidth="250dp"
    android:minHeight="110dp"
    android:resizeMode="horizontal|vertical"
    android:targetCellWidth="4"
    android:targetCellHeight="2"
    android:updatePeriodMillis="1800000"
    android:widgetCategory="home_screen" />
`

/**
 * Expo config plugin adding the Android "Tonight's Picks" home-screen widget
 * and its SharedPreferences React Native bridge (`IwtWidgetModule`).
 */
module.exports = function withAndroidWidget(config) {
  config = withAndroidManifest(config, (mod) => {
    const application = mod.modResults.manifest.application?.[0]
    if (!application) return mod

    if (!Array.isArray(application.receiver)) {
      application.receiver = []
    }
    const exists = application.receiver.some(
      (r) => r.$?.['android:name'] === '.IwtWidgetProvider',
    )
    if (!exists) {
      application.receiver.push({
        $: {
          'android:name': '.IwtWidgetProvider',
          'android:exported': 'true',
          'android:label': "Tonight's Picks",
        },
        'intent-filter': [
          {
            action: [
              {
                $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' },
              },
            ],
          },
        ],
        'meta-data': [
          {
            $: {
              'android:name': 'android.appwidget.provider',
              'android:resource': '@xml/widget_tonights_picks_info',
            },
          },
        ],
      })
    }
    return mod
  })

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents
    if (!contents.includes('IwtWidgetPackage()')) {
      contents = contents.replace(
        /PackageList\(this\)\.packages\.apply\s*\{/,
        'PackageList(this).packages.apply {\n          add(IwtWidgetPackage())',
      )
      mod.modResults.contents = contents
    }
    return mod
  })

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const mainRoot = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main')
      const ktDir = path.join(mainRoot, 'java', 'io', 'iwanttowatch', 'mobile')
      const layoutDir = path.join(mainRoot, 'res', 'layout')
      const drawableDir = path.join(mainRoot, 'res', 'drawable')
      const xmlDir = path.join(mainRoot, 'res', 'xml')

      fs.mkdirSync(ktDir, { recursive: true })
      fs.mkdirSync(layoutDir, { recursive: true })
      fs.mkdirSync(drawableDir, { recursive: true })
      fs.mkdirSync(xmlDir, { recursive: true })

      fs.writeFileSync(path.join(ktDir, 'IwtWidgetModule.kt'), WIDGET_KT, 'utf8')
      fs.writeFileSync(path.join(layoutDir, 'widget_tonights_picks.xml'), WIDGET_LAYOUT_XML, 'utf8')
      fs.writeFileSync(path.join(drawableDir, 'widget_tonights_picks_bg.xml'), WIDGET_BG_XML, 'utf8')
      fs.writeFileSync(path.join(xmlDir, 'widget_tonights_picks_info.xml'), WIDGET_INFO_XML, 'utf8')
      return mod
    },
  ])

  return config
}
