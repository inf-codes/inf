package codes.inf.relay

import java.io.InputStream
import java.io.OutputStream
import java.net.URI
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

internal const val PACKAGE = "codes.inf.mobile"
private const val RELEASES = "https://github.com/inf-codes/inf/releases"
private const val MANIFEST = "$RELEASES/latest/download/latest.json"
private const val MAX_APK = 256L * 1024 * 1024
private const val MAX_MANIFEST = 64 * 1024
private val stable = Regex("""(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})""")

// Mirror the monotonically increasing versionCode in app.config.ts without Int overflow.
internal fun versionCode(version: String): Long {
  val match = requireNotNull(stable.matchEntire(version))
  val (major, minor, patch) = match.destructured
  val code = major.toLong() * 1_000_000 + minor.toLong() * 1000 + patch.toLong()
  require(code in 1L..2_100_000_000L)
  return code
}

internal fun checkHost(uri: URI) {
  require(uri.scheme == "https" && uri.port == -1 && uri.userInfo == null && uri.fragment == null)
  require(uri.host in setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"))
}

// GitHub redirects the stable URL to a tag and then to a signed asset URL.
// Check each hop before opening the connection. Never follow a downgrade.
private fun <T> readAsset(url: String, read: (InputStream) -> T): T {
  var uri = URI(url)
  repeat(5) {
    checkHost(uri)
    val connection = uri.toURL().openConnection() as HttpsURLConnection
    try {
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 12_000
      connection.readTimeout = 30_000
      connection.useCaches = false
      connection.setRequestProperty("Accept-Encoding", "identity")
      connection.setRequestProperty("User-Agent", "inf.codes Android updater")
      when (connection.responseCode) {
        200 -> return connection.inputStream.use(read)
        301, 302, 303, 307, 308 -> uri = uri.resolve(requireNotNull(connection.getHeaderField("Location")))
        else -> error("Update request failed")
      }
    } finally {
      connection.disconnect()
    }
  }
  error("Too many redirects")
}

internal data class ApkRelease(val version: String, val size: Long, val sha256: String) {
  val code = versionCode(version)
  val url = "$RELEASES/download/v$version/inf-codes-$version-android.apk"

  init {
    require(size in 1L..MAX_APK && sha256.matches(Regex("[0-9a-f]{64}")))
  }

  companion object {
    fun latest(current: Long): ApkRelease? = readAsset(MANIFEST) { input ->
      val buffer = ByteArray(MAX_MANIFEST + 1)
      var count = 0
      while (count <= MAX_MANIFEST) {
        val n = input.read(buffer, count, buffer.size - count)
        if (n < 0) break
        count += n
      }
      require(count <= MAX_MANIFEST)
      parse(JSONObject(String(buffer, 0, count, Charsets.UTF_8)), current)
    }

    fun parse(manifest: JSONObject, current: Long): ApkRelease? {
      val version = manifest.get("version") as String
      // Earlier stable releases have only the desktop entries.
      if (versionCode(version) <= current) return null
      val apk = manifest.getJSONObject("android")
      val size = apk.get("size")
      require(size is Int || size is Long)
      val item = ApkRelease(version, (size as Number).toLong(), apk.get("sha256") as String)
      require(apk.get("url") == item.url)
      return item
    }
  }

  fun <T : Any> accepts(
    packageName: String?,
    versionName: String?,
    versionCode: Long,
    installedSigner: T?,
    candidateSigner: T?
  ): Boolean =
    packageName == PACKAGE && versionName == version && versionCode == code &&
      installedSigner != null && candidateSigner == installedSigner

  // Cellular consent is one-off and bound to the version shown to the user.
  fun canDownload(automatic: Boolean, requested: String, enabled: Boolean, metered: Boolean): Boolean =
    if (requested.isNotEmpty()) !automatic && requested == version
    else (!automatic || enabled) && !metered

  fun download(output: OutputStream, progress: (Int) -> Unit): Boolean =
    readAsset(url) { input -> verify(input, output, progress) }

  // Never write past the declared size. The installer will only see a complete,
  // verified APK, even if the request times out or is interrupted by the OS.
  fun verify(input: InputStream, output: OutputStream? = null, progress: (Int) -> Unit = {}): Boolean {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    var count = 0L
    var last = -1
    while (true) {
      val n = input.read(buffer)
      if (n < 0) break
      count += n
      if (count > size) return false
      digest.update(buffer, 0, n)
      output?.write(buffer, 0, n)
      val percent = (100 * count / size).toInt()
      if (percent > last) {
        progress(percent)
        last = percent
      }
    }
    return count == size && digest.digest().joinToString("") { "%02x".format(it) } == sha256
  }
}
