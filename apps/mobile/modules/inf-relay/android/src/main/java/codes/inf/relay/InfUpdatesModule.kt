package codes.inf.relay

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.provider.Settings
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class InfUpdatesModule : Module() {
  private val androidContext get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val updates by lazy { AndroidUpdates(androidContext.applicationContext) }
  private val lock = Mutex()
  private var observing: ConnectivityManager? = null
  private val networks = object : ConnectivityManager.NetworkCallback() {
    override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
      if (caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) &&
        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) {
        sendEvent("onUnmetered", emptyMap<String, Any>())
      }
    }
  }

  private fun stopNetworkWatch() {
    observing?.unregisterNetworkCallback(networks)
    observing = null
  }

  override fun definition() = ModuleDefinition {
    Name("InfUpdates")
    Events("onProgress", "onUnmetered")

    OnStartObserving("onUnmetered") {
      val manager = androidContext.getSystemService(ConnectivityManager::class.java)
      if (manager != null && observing == null) {
        manager.registerDefaultNetworkCallback(networks)
        observing = manager
      }
    }
    OnStopObserving("onUnmetered") { stopNetworkWatch() }
    OnDestroy { stopNetworkWatch() }

    AsyncFunction("info") Coroutine { ->
      withContext(Dispatchers.IO) { lock.withLock { updates.info() } }
    }

    Function("automatic") { enabled: Boolean -> updates.automatic(enabled) }

    AsyncFunction("check") Coroutine { automatic: Boolean, requested: String ->
      withContext(Dispatchers.IO) {
        lock.withLock {
          updates.checkUpdate(automatic, requested) { percent ->
            sendEvent("onProgress", mapOf("percent" to percent))
          }
        }
      }
    }

    AsyncFunction("install") Coroutine { version: String, requestAccess: Boolean ->
      lock.withLock {
        val intent = try {
          withContext(Dispatchers.IO) { updates.installation(version, requestAccess) }
        } catch (_: IllegalArgumentException) {
          return@withLock "invalid"
        }
        if (intent == null) return@withLock "permission"
        withContext(Dispatchers.Main) {
          val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
          check(activity.hasWindowFocus() && !activity.isFinishing && !activity.isDestroyed)
          activity.startActivity(intent)
          if (intent.action == Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES) "settings" else "installer"
        }
      }
    }
  }
}
