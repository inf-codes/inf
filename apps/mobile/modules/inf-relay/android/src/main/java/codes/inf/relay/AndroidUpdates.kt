package codes.inf.relay

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

class UpdateProvider : FileProvider()

@Suppress("DEPRECATION")
private val signingFlags =
  if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
  else PackageManager.GET_SIGNATURES

@Suppress("DEPRECATION")
internal fun PackageInfo.code(): Long =
  if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()

@Suppress("DEPRECATION")
private fun PackageInfo.signer(): Signature? =
  if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners?.singleOrNull()
  else signatures?.singleOrNull()

// All file and network work is serialized off the UI thread by InfUpdatesModule.
internal class AndroidUpdates(private val context: Context) {
  private val manager = context.packageManager
  private val network = context.getSystemService(ConnectivityManager::class.java)
  private val store = context.getSharedPreferences("inf.codes.updates", Context.MODE_PRIVATE)
  private val folder = File(context.cacheDir, "inf-codes-apk")
  private val staged = File(folder, "update.apk")
  private val incoming = File(context.cacheDir, "inf-codes-incoming.apk")
  private val installed = manager.getPackageInfo(context.packageName, signingFlags or PackageManager.GET_PERMISSIONS)
  private val signer = installed.signer()
  private val current = installed.code()

  private fun supported(): Boolean {
    val version = installed.versionName ?: return false
    return installed.packageName == PACKAGE && signer != null &&
      (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0 &&
      installed.requestedPermissions?.contains(Manifest.permission.REQUEST_INSTALL_PACKAGES) == true &&
      runCatching { versionCode(version) == current }.getOrDefault(false)
  }

  private fun matches(file: File, release: ApkRelease): Boolean {
    if (release.code <= current || file.length() != release.size) return false
    val apk = manager.getPackageArchiveInfo(file.absolutePath, signingFlags) ?: return false
    return release.accepts(apk.packageName, apk.versionName, apk.code(), signer, apk.signer())
  }

  private fun ready(): ApkRelease? = runCatching {
    val version = store.getString("version", null) ?: return null
    val release = ApkRelease(version, store.getLong("size", 0), store.getString("hash", null) ?: return null)
    if (!matches(staged, release) || !staged.inputStream().use { release.verify(it) }) return null
    release
  }.getOrNull()

  fun info(): Map<String, Any?>? {
    if (!supported()) return null
    return mapOf(
      "current" to installed.versionName,
      "automatic" to store.getBoolean("automatic", true),
      "ready" to ready()?.version
    )
  }

  fun automatic(enabled: Boolean) {
    check(supported())
    store.edit().putBoolean("automatic", enabled).apply()
  }

  fun checkUpdate(automatic: Boolean, requested: String, progress: (Int) -> Unit): Map<String, Any> {
    check(supported())
    val release = try {
      ApkRelease.latest(current) ?: return mapOf("status" to "current")
    } catch (_: Exception) {
      return mapOf("status" to "checkFailed")
    }
    if (ready() == release) return mapOf("status" to "ready", "version" to release.version)
    fun canDownload() = release.canDownload(
      automatic, requested, store.getBoolean("automatic", true), network?.isActiveNetworkMetered != false
    )
    if (!canDownload()) {
      return mapOf("status" to "available", "version" to release.version, "size" to release.size)
    }

    return try {
      progress(-1)
      val valid = incoming.outputStream().use { output ->
        release.download(output) { percent ->
          if (!canDownload()) throw InterruptedException()
          progress(percent)
        }
      }
      if (!valid || !matches(incoming, release)) {
        mapOf("status" to "signatureFailed")
      } else {
        check(folder.isDirectory || folder.mkdirs())
        check(incoming.renameTo(staged))
        check(store.edit()
          .putString("version", release.version)
          .putString("hash", release.sha256)
          .putLong("size", release.size)
          .commit())
        mapOf("status" to "ready", "version" to release.version)
      }
    } catch (_: InterruptedException) {
      mapOf("status" to "available", "version" to release.version, "size" to release.size)
    } catch (_: Exception) {
      mapOf("status" to "downloadFailed")
    }
  }

  // Reopen the private file and verify it again immediately before handing it
  // to Android. The WebView cannot choose the package, file or intent.
  fun installation(version: String, requestAccess: Boolean): Intent? {
    require(supported() && ready()?.version == version)
    if (requestAccess) {
      require(Build.VERSION.SDK_INT >= 26)
      return Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$PACKAGE"))
    }
    if (Build.VERSION.SDK_INT >= 26 && !manager.canRequestPackageInstalls()) return null
    val uri = FileProvider.getUriForFile(context, "$PACKAGE.updates", staged)
    return Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }
}
