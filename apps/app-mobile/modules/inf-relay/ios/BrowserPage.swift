import UIKit
import WebKit

// Never reuse the workspace WebView, its scripts, cookies or message handlers.
// A new view and data store are created for every authorized launch.
final class BrowserPage: UIView, WKNavigationDelegate, WKUIDelegate {
  var onHistory: (([String: Bool]) -> Void)?
  private let page: WKWebView
  private var port: Int?

  override init(frame: CGRect) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    page = WKWebView(frame: .zero, configuration: configuration)
    super.init(frame: frame)
    page.navigationDelegate = self
    page.uiDelegate = self
    page.allowsLinkPreview = false
    page.allowsBackForwardNavigationGestures = true
    page.scrollView.contentInsetAdjustmentBehavior = .never
    addSubview(page)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func layoutSubviews() {
    super.layoutSubviews()
    page.frame = bounds
  }

  func open(_ source: [String: String]) {
    guard port == nil,
          let uri = source["uri"], let url = URL(string: uri),
          let number = url.port, (1...65535).contains(number),
          uri == "http://127.0.0.1:\(number)/.inf-preview/start",
          let key = source["key"], key.count == 64, key.allSatisfy(\.isHexDigit)
    else { return }
    port = number
    var request = URLRequest(url: url)
    request.setValue(key, forHTTPHeaderField: "X-Inf-Preview")
    page.load(request)
  }

  func navigate(_ command: String) {
    switch command {
    case "back": page.goBack()
    case "forward": page.goForward()
    case "reload": page.reload()
    default: break
    }
  }

  private func allows(_ url: URL?) -> Bool {
    guard let url, let port else { return false }
    return url.scheme == "http" && url.host == "127.0.0.1" &&
      url.port == port && url.user == nil && url.password == nil
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    let allowed = action.targetFrame?.isMainFrame == true &&
      !action.shouldPerformDownload && allows(action.request.url)
    decisionHandler(allowed ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let allowed = response.isForMainFrame && response.canShowMIMEType && allows(response.response.url)
    decisionHandler(allowed ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
               initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
               decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(.deny)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    onHistory?(["back": page.canGoBack, "forward": page.canGoForward, "failed": false])
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
               withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { failed() }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { failed() }
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    failed()
  }

  private func failed() {
    onHistory?(["back": page.canGoBack, "forward": page.canGoForward, "failed": true])
  }
}
