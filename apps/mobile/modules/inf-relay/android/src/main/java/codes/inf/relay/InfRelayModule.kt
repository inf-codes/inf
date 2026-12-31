package codes.inf.relay

import com.sun.jna.Library
import com.sun.jna.Native
import com.sun.jna.Pointer
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONObject

private interface Transport : Library {
  fun inf_transport_call(request: String): Pointer
  fun inf_transport_free(response: Pointer)
}

class InfRelayModule : Module() {
  private val transport by lazy { Native.load("inf_transport", Transport::class.java) }
  private val executor = Executors.newFixedThreadPool(4)
  override fun definition() = ModuleDefinition {
    Name("InfRelay")
    Function("installedVersion") {
      val context = requireNotNull(appContext.reactContext)
      @Suppress("DEPRECATION")
      val installed = context.packageManager.getPackageInfo(context.packageName, 0)
      mapOf(
        "platform" to "android",
        "current" to installed.versionName.orEmpty(),
        "build" to installed.code().toString()
      )
    }
    AsyncFunction("call") { request: String, promise: Promise ->
      val directory = File(requireNotNull(appContext.reactContext).noBackupFilesDir, "inf-relay")
      executor.execute {
        try {
          val frame = JSONObject(request)
          frame.getJSONObject("params").put("profile", directory.absolutePath)
          val result = transport.inf_transport_call(frame.toString())
          try { promise.resolve(result.getString(0, "UTF-8")) }
          finally { transport.inf_transport_free(result) }
        } catch (_: Exception) {
          promise.reject("transport_error", "Device transport failed", null)
        }
      }
    }
    OnDestroy { executor.shutdown() }
  }
}
