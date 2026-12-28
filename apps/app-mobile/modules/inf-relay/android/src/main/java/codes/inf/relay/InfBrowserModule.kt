package codes.inf.relay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class InfBrowserModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("InfBrowser")
    View(BrowserView::class) {
      Events("onHistory")
      Prop("source") { view, source: Map<String, String>? ->
        if (source != null) view.open(source)
      }
      AsyncFunction("navigate") { view: BrowserView, command: String -> view.navigate(command) }
      OnViewDestroys { view -> view.close() }
    }
  }
}

// A different random *.localhost origin per launch isolates cookies across
// ports without clearing the workspace's WebView data. No JS interface.
@SuppressLint("SetJavaScriptEnabled")
class BrowserView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val page = WebView(context)
  private val onHistory by EventDispatcher()
  @Volatile private var authority: String? = null
  private var failed = false
  private var lastHistory: Map<String, Boolean>? = null

  init {
    page.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(true)
      setGeolocationEnabled(false)
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(page, false)
    // The default client denies new windows, file pickers and media access.
    page.webChromeClient = WebChromeClient()
    page.setDownloadListener { _, _, _, _, _ -> }
    page.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
        !request.isForMainFrame || !allows(request.url)

      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        if (allows(request.url)) null else WebResourceResponse("text/plain", "utf-8", null)

      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
        failed = false
      }

      override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
        history()
      }

      override fun onPageFinished(view: WebView, url: String) {
        history()
      }

      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) {
          failed = true
          history()
        }
      }

      override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame && response.statusCode in 502..504) {
          failed = true
          history()
        }
      }
    }
    addView(page, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
  }

  private fun allows(uri: Uri): Boolean =
    authority != null && uri.scheme == "http" && uri.encodedAuthority == authority

  fun open(source: Map<String, String>) {
    if (authority != null) return
    val uri = source["uri"] ?: return
    val key = source["key"] ?: return
    if (!uri.matches(Regex("""http://p[a-f0-9]{32}\.localhost:\d{1,5}/\.inf-preview/start""")) ||
      !key.matches(Regex("[a-f0-9]{64}"))) return
    val url = Uri.parse(uri)
    if (url.port !in 1..65535) return
    authority = url.encodedAuthority
    page.loadUrl(uri, mapOf("X-Inf-Preview" to key))
  }

  fun navigate(command: String) {
    when (command) {
      "back" -> page.goBack()
      "forward" -> page.goForward()
      "reload" -> page.reload()
    }
  }

  private fun history() {
    val update = mapOf("back" to page.canGoBack(), "forward" to page.canGoForward(), "failed" to failed)
    if (update == lastHistory) return
    lastHistory = update
    onHistory(update)
  }

  fun close() {
    authority = null
    page.stopLoading()
    removeView(page)
    page.destroy()
  }
}
