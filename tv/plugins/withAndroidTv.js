const fs = require('fs')
const path = require('path')
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require('expo/config-plugins')

const TV_APP_LAUNCHER_KT = `package io.iwanttowatch.tv

import android.app.SearchManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class TvAppLauncherModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = NAME

  @ReactMethod
  fun launchJellyfin(itemId: String?, title: String?, promise: Promise) {
    try {
      val pm = reactApplicationContext.packageManager
      val candidates = listOf(
        "org.jellyfin.androidtv",
        "org.jellyfin.mobile",
        "tv.emby.embyatv",
      )
      val installedPkg = candidates.firstOrNull { isPackageInstalled(pm, it) }
        ?: findInstalledTvPackageByName(pm, "jellyfin")

      if (installedPkg == null) {
        val out = Arguments.createMap().apply {
          putBoolean("launched", false)
          putString("reason", "not_installed")
        }
        promise.resolve(out)
        return
      }

      if (installedPkg == "org.jellyfin.androidtv" && !itemId.isNullOrBlank()) {
        val formattedId = formatUuidIfHex32(itemId)
        val directIntent = Intent(Intent.ACTION_VIEW).apply {
          component = ComponentName(
            "org.jellyfin.androidtv",
            "org.jellyfin.androidtv.ui.startup.StartupActivity",
          )
          addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)
          putExtra("ItemId", formattedId)
          addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        if (startIntentSafely(directIntent)) {
          val out = Arguments.createMap().apply {
            putBoolean("launched", true)
            putString("packageName", installedPkg)
            putString("method", "item")
          }
          promise.resolve(out)
          return
        }
      }

      if (!title.isNullOrBlank()) {
        val searchIntent = Intent(Intent.ACTION_SEARCH).apply {
          setPackage(installedPkg)
          putExtra(SearchManager.QUERY, title)
          putExtra("query", title)
        }
        if (resolveAndStart(pm, searchIntent)) {
          val out = Arguments.createMap().apply {
            putBoolean("launched", true)
            putString("packageName", installedPkg)
            putString("method", "search")
          }
          promise.resolve(out)
          return
        }
      }

      if (launchPackageHome(pm, installedPkg)) {
        val out = Arguments.createMap().apply {
          putBoolean("launched", true)
          putString("packageName", installedPkg)
          putString("method", "app")
        }
        promise.resolve(out)
        return
      }

      val out = Arguments.createMap().apply {
        putBoolean("launched", false)
        putString("reason", "launch_failed")
      }
      promise.resolve(out)
    } catch (e: Throwable) {
      val out = Arguments.createMap().apply {
        putBoolean("launched", false)
        putString("reason", e.message ?: "error")
      }
      promise.resolve(out)
    }
  }

  @ReactMethod
  fun launchStreamingApp(
    packageCandidates: ReadableArray,
    deepLinks: ReadableArray,
    title: String?,
    providerName: String?,
    promise: Promise,
  ) {
    try {
      val pm = reactApplicationContext.packageManager
      val pkgs = readableArrayToStrings(packageCandidates)
      val urls = readableArrayToStrings(deepLinks)

      val targetPkg = pkgs.firstOrNull { isPackageInstalled(pm, it) }
        ?: providerName?.takeIf { it.isNotBlank() }?.let { findInstalledTvPackageByName(pm, it) }

      if (targetPkg == null) {
        val out = Arguments.createMap().apply {
          putBoolean("launched", false)
          putString("reason", "not_installed")
        }
        promise.resolve(out)
        return
      }

      for (url in urls) {
        if (url.isBlank()) continue
        val viewIntent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
          setPackage(targetPkg)
          if (targetPkg.startsWith("com.netflix.")) {
            putExtra("source", "30")
          }
        }
        if (resolveAndStart(pm, viewIntent)) {
          val out = Arguments.createMap().apply {
            putBoolean("launched", true)
            putString("packageName", targetPkg)
            putString("method", "deeplink")
          }
          promise.resolve(out)
          return
        }
      }

      if (!title.isNullOrBlank()) {
        val searchIntent = Intent(Intent.ACTION_SEARCH).apply {
          setPackage(targetPkg)
          putExtra(SearchManager.QUERY, title)
          putExtra("query", title)
        }
        if (resolveAndStart(pm, searchIntent)) {
          val out = Arguments.createMap().apply {
            putBoolean("launched", true)
            putString("packageName", targetPkg)
            putString("method", "search")
          }
          promise.resolve(out)
          return
        }
      }

      if (launchPackageHome(pm, targetPkg)) {
        val out = Arguments.createMap().apply {
          putBoolean("launched", true)
          putString("packageName", targetPkg)
          putString("method", "app")
        }
        promise.resolve(out)
        return
      }

      val out = Arguments.createMap().apply {
        putBoolean("launched", false)
        putString("reason", "launch_failed")
      }
      promise.resolve(out)
    } catch (e: Throwable) {
      val out = Arguments.createMap().apply {
        putBoolean("launched", false)
        putString("reason", e.message ?: "error")
      }
      promise.resolve(out)
    }
  }

  private fun readableArrayToStrings(arr: ReadableArray): List<String> {
    val result = mutableListOf<String>()
    for (i in 0 until arr.size()) {
      val v = arr.getString(i)
      if (!v.isNullOrBlank()) {
        result.add(v)
      }
    }
    return result
  }

  private fun isPackageInstalled(pm: PackageManager, pkg: String): Boolean {
    if (pkg.isBlank() || BROWSER_PACKAGES.contains(pkg)) return false
    return try {
      pm.getPackageInfo(pkg, 0)
      true
    } catch (_: Throwable) {
      pm.getLeanbackLaunchIntentForPackage(pkg) != null ||
        pm.getLaunchIntentForPackage(pkg) != null
    }
  }

  private fun findInstalledTvPackageByName(pm: PackageManager, providerName: String): String? {
    val normTarget = normalizeToken(providerName)
    if (normTarget.length < 3) return null

    val intents = listOf(
      Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LEANBACK_LAUNCHER),
      Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),
    )

    val selfPkg = reactApplicationContext.packageName
    for (queryIntent in intents) {
      val activities = pm.queryIntentActivities(queryIntent, 0)
      for (info in activities) {
        val pkg = info.activityInfo?.packageName ?: continue
        if (pkg == selfPkg || BROWSER_PACKAGES.contains(pkg)) continue
        val label = info.loadLabel(pm)?.toString().orEmpty()
        val normLabel = normalizeToken(label)
        if (normLabel.isEmpty()) continue
        if (normLabel == normTarget ||
          (normLabel.length >= 4 && normTarget.contains(normLabel)) ||
          (normTarget.length >= 4 && normLabel.contains(normTarget))
        ) {
          return pkg
        }
      }
    }
    return null
  }

  private fun normalizeToken(raw: String): String {
    return raw
      .lowercase()
      .replace("plus", "")
      .replace("video", "")
      .replace(Regex("[^a-z0-9]"), "")
  }

  private fun resolveAndStart(pm: PackageManager, intent: Intent): Boolean {
    val resolved = pm.resolveActivity(intent, 0) ?: return false
    val activityInfo = resolved.activityInfo ?: return false
    if (BROWSER_PACKAGES.contains(activityInfo.packageName)) return false
    intent.component = ComponentName(activityInfo.packageName, activityInfo.name)
    return startIntentSafely(intent)
  }

  private fun launchPackageHome(pm: PackageManager, pkg: String): Boolean {
    if (BROWSER_PACKAGES.contains(pkg)) return false
    val leanback = pm.getLeanbackLaunchIntentForPackage(pkg)
    if (leanback != null && startIntentSafely(leanback)) {
      return true
    }
    val standard = pm.getLaunchIntentForPackage(pkg)
    if (standard != null && startIntentSafely(standard)) {
      return true
    }
    return false
  }

  private fun startIntentSafely(intent: Intent): Boolean {
    return try {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val activity = reactApplicationContext.currentActivity
      if (activity != null) {
        activity.startActivity(intent)
      } else {
        reactApplicationContext.startActivity(intent)
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  private fun formatUuidIfHex32(raw: String): String {
    val clean = raw.trim()
    val hex = clean.replace("-", "")
    if (hex.length == 32 && hex.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }) {
      val lower = hex.lowercase()
      return "\${lower.substring(0, 8)}-\${lower.substring(8, 12)}-\${lower.substring(12, 16)}-\${lower.substring(16, 20)}-\${lower.substring(20, 32)}"
    }
    return clean
  }

  companion object {
    const val NAME = "TvAppLauncher"

    private val BROWSER_PACKAGES = setOf(
      "com.phlox.tvwebbrowser",
      "com.tcl.browser",
      "com.android.chrome",
      "com.chrome.beta",
      "com.chrome.dev",
      "org.mozilla.firefox",
      "org.mozilla.tv.firefox",
      "com.opera.browser",
      "com.brave.browser",
      "com.sec.android.app.sbrowser",
      "com.cloudmosa.puffinTV",
      "com.vewd.core.integration.dia",
      "com.amazon.cloud9",
      "com.google.android.webview",
    )
  }
}

class TvAppLauncherPackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return if (name == TvAppLauncherModule.NAME) TvAppLauncherModule(reactContext) else null
  }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    return ReactModuleInfoProvider {
      mapOf(
        TvAppLauncherModule.NAME to ReactModuleInfo(
          TvAppLauncherModule.NAME,
          TvAppLauncherModule::class.java.name,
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

/**
 * Expo config plugin that configures Android TV / Google TV support:
 * - Declares leanback and non-required touchscreen features
 * - Adds LEANBACK_LAUNCHER category to MainActivity
 * - Adds Android 11+ <queries> intent visibility for installed TV apps
 * - Injects TvAppLauncherModule so Jellyfin and streaming services open native
 *   Android TV apps directly rather than falling back to a web browser
 */
module.exports = function withAndroidTv(config) {
  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest

    if (!manifest['uses-feature']) {
      manifest['uses-feature'] = []
    }

    const ensureFeature = (name, required) => {
      const exists = manifest['uses-feature'].some(
        (f) => f.$ && f.$['android:name'] === name,
      )
      if (!exists) {
        manifest['uses-feature'].push({
          $: {
            'android:name': name,
            'android:required': String(required),
          },
        })
      }
    }

    ensureFeature('android.software.leanback', false)
    ensureFeature('android.hardware.touchscreen', false)

    // Ensure Android 11+ package visibility for all installed Leanback / TV apps
    if (!Array.isArray(manifest.queries) || manifest.queries.length === 0) {
      manifest.queries = [{ intent: [] }]
    }
    const queriesBlock = manifest.queries[0]
    if (!Array.isArray(queriesBlock.intent)) {
      queriesBlock.intent = []
    }
    if (!Array.isArray(queriesBlock.package)) {
      queriesBlock.package = []
    }

    const queriedPackages = [
      'org.jellyfin.androidtv',
      'org.jellyfin.mobile',
      'com.netflix.ninja',
      'com.netflix.mediaclient',
      'com.amazon.amazonvideo.livingroom',
      'com.amazon.avod.thirdpartyclient',
      'com.disney.disneyplus',
      'in.startv.hotstar',
      'in.startv.hotstar.dplus.tv',
      'com.hulu.livingroomplus',
      'com.apple.atve.sony.appletv',
      'com.apple.atve.androidtv.appletv',
      'com.wbd.stream',
      'com.peacocktv.peacockandroid',
      'com.cbs.ott',
      'com.google.android.youtube.tv',
      'com.google.android.youtube.tvunplugged',
      'com.plexapp.android',
      'com.tubitv',
      'com.mubi',
      'com.crunchyroll.crunchyroid',
      'com.kanopy.tvapp',
      'com.hoopladigital.android',
    ]

    for (const pkgName of queriedPackages) {
      const exists = queriesBlock.package.some(
        (p) => p.$?.['android:name'] === pkgName,
      )
      if (!exists) {
        queriesBlock.package.push({ $: { 'android:name': pkgName } })
      }
    }

    const extraQueryIntents = [
      {
        action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
        category: [{ $: { 'android:name': 'android.intent.category.LEANBACK_LAUNCHER' } }],
      },
      {
        action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
        category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
      },
      {
        action: [{ $: { 'android:name': 'android.intent.action.SEARCH' } }],
      },
      {
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        data: [{ $: { 'android:scheme': 'http' } }],
      },
    ]

    for (const candidate of extraQueryIntents) {
      const actionName = candidate.action[0].$['android:name']
      const catName = candidate.category?.[0]?.$['android:name'] ?? null
      const schemeName = candidate.data?.[0]?.$['android:scheme'] ?? null
      const alreadyPresent = queriesBlock.intent.some((existing) => {
        const exAction = existing.action?.[0]?.$?.['android:name'] ?? null
        const exCat = existing.category?.[0]?.$?.['android:name'] ?? null
        const exScheme = existing.data?.[0]?.$?.['android:scheme'] ?? null
        return exAction === actionName && exCat === catName && exScheme === schemeName
      })
      if (!alreadyPresent) {
        queriesBlock.intent.push(candidate)
      }
    }

    const application = manifest.application?.[0]
    if (application) {
      if (!application.$['android:banner']) {
        application.$['android:banner'] = '@mipmap/ic_launcher'
      }

      const mainActivity = application.activity?.find(
        (act) => act.$?.['android:name'] === '.MainActivity',
      )
      if (mainActivity && Array.isArray(mainActivity['intent-filter'])) {
        const launcherFilter = mainActivity['intent-filter'].find((filter) =>
          filter.category?.some(
            (cat) => cat.$?.['android:name'] === 'android.intent.category.LAUNCHER',
          ),
        )
        if (launcherFilter) {
          const hasLeanback = launcherFilter.category?.some(
            (cat) =>
              cat.$?.['android:name'] === 'android.intent.category.LEANBACK_LAUNCHER',
          )
          if (!hasLeanback) {
            launcherFilter.category.push({
              $: { 'android:name': 'android.intent.category.LEANBACK_LAUNCHER' },
            })
          }
        }
      }
    }

    return mod
  })

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents
    if (!contents.includes('TvAppLauncherPackage()')) {
      contents = contents.replace(
        /PackageList\(this\)\.packages\.apply\s*\{/,
        'PackageList(this).packages.apply {\n          add(TvAppLauncherPackage())',
      )
      mod.modResults.contents = contents
    }
    return mod
  })

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      const targetDir = path.join(
        mod.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'io',
        'iwanttowatch',
        'tv',
      )
      fs.mkdirSync(targetDir, { recursive: true })
      fs.writeFileSync(
        path.join(targetDir, 'TvAppLauncherModule.kt'),
        TV_APP_LAUNCHER_KT,
        'utf8',
      )
      return mod
    },
  ])

  return config
}
