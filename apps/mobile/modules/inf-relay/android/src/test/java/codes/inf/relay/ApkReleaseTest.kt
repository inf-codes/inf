package codes.inf.relay

import java.io.ByteArrayOutputStream
import java.net.URI
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ApkReleaseTest {
  private val hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  private val url = "https://github.com/inf-codes/inf/releases/download/v0.1.1/inf-codes-0.1.1-android.apk"
  private val manifest = JSONObject(
    """{"version":"0.1.1","android":{"url":"$url","size":3,"sha256":"$hash"}}"""
  )
  private val release = ApkRelease("0.1.1", 3, hash)

  @Test fun onlyStableUpgrades() {
    assertEquals(1_001L, release.code)
    assertEquals(2_100_000_000L, versionCode("2100.0.0"))
    for (bad in listOf("0.0.0", "0.1.1-rc", "00.1.1", "1.1000.0", "1.0.1000", "2100.0.1", "9999.1.0")) {
      assertThrows(IllegalArgumentException::class.java) { versionCode(bad) }
    }
    assertNull(ApkRelease.parse(JSONObject("""{"version":"0.1.0"}"""), 1_000))
    assertNull(ApkRelease.parse(manifest, release.code))
    assertNull(ApkRelease.parse(manifest, release.code + 1))
    assertEquals(release, ApkRelease.parse(manifest, release.code - 1))
  }

  @Test fun onlyExactVersionedUrlAndBoundedMetadata() {
    for ((field, value) in listOf(
      "url" to "$url?next=1", "url" to url.replace("v0.1.1", "v2.0.0"),
      "url" to url.replace("inf-codes/inf", "other/inf"),
      "sha256" to "abcd", "sha256" to "x".repeat(64),
      "size" to 0, "size" to 1.5, "size" to "3", "size" to 268435457L
    )) {
      val bad = JSONObject(manifest.toString())
      bad.getJSONObject("android").put(field, value)
      assertThrows(IllegalArgumentException::class.java) { ApkRelease.parse(bad, 1) }
    }
  }

  @Test fun redirectsCannotLeaveTrustedHttpsHosts() {
    checkHost(URI(url))
    checkHost(URI("https://release-assets.githubusercontent.com/asset?signature=test"))
    for (bad in listOf(
      "http://github.com/file", "https://github.com.example.com/file", "https://github.com:8080/file",
      "https://github.com@example.com/file", "https://user@github.com/file", "file:///data/example.apk"
    )) {
      assertThrows(IllegalArgumentException::class.java) { checkHost(URI(bad)) }
    }
  }

  @Test fun refusesTruncatedTamperedAndOversizedData() {
    val progress = mutableListOf<Int>()
    val out = ByteArrayOutputStream()
    assertTrue(release.verify("abc".byteInputStream(), out) { progress.add(it) })
    assertEquals("abc", out.toString("UTF-8"))
    assertEquals(100, progress.last())
    assertFalse(release.verify("ab".byteInputStream()))
    assertFalse(release.verify("abx".byteInputStream()))
    val overflow = ByteArrayOutputStream()
    assertFalse(release.verify("abcd".byteInputStream(), overflow))
    assertTrue(overflow.size() <= release.size)
  }

  @Test fun requiresTheExactPackageVersionAndSingleInstalledSigner() {
    assertTrue(release.accepts(PACKAGE, "0.1.1", release.code, "a", "a"))
    assertFalse(release.accepts("other", "0.1.1", release.code, "a", "a"))
    assertFalse(release.accepts(PACKAGE, "1.1.1", release.code, "a", "a"))
    assertFalse(release.accepts(PACKAGE, "0.1.1", release.code - 1, "a", "a"))
    assertFalse(release.accepts(PACKAGE, "0.1.1", release.code, "a", "b"))
    assertFalse(release.accepts(PACKAGE, "0.1.1", release.code, "a", null))
    assertFalse(release.accepts<String>(PACKAGE, "0.1.1", release.code, null, null))
  }

  @Test fun cellularConsentIsExplicitAndBoundToOneVersion() {
    assertTrue(release.canDownload(true, "", enabled = true, metered = false))
    assertFalse(release.canDownload(true, "", enabled = false, metered = false))
    assertFalse(release.canDownload(true, "", enabled = true, metered = true))
    assertTrue(release.canDownload(false, "", enabled = false, metered = false))
    assertFalse(release.canDownload(false, "", enabled = true, metered = true))
    assertFalse(release.canDownload(false, "0.1.0", enabled = true, metered = true))
    assertFalse(release.canDownload(true, release.version, enabled = true, metered = true))
    assertTrue(release.canDownload(false, release.version, enabled = false, metered = true))
  }
}
