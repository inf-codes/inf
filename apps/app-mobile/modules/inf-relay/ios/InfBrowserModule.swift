import ExpoModulesCore
import UIKit

public final class InfBrowserModule: Module {
  public func definition() -> ModuleDefinition {
    Name("InfBrowser")
    View(BrowserView.self) {
      Events("onHistory")
      Prop("source") { (view: BrowserView, source: [String: String]?) in
        if let source { view.page.open(source) }
      }
      AsyncFunction("navigate") { (view: BrowserView, command: String) in
        view.page.navigate(command)
      }
    }
  }
}

final class BrowserView: ExpoView {
  let onHistory = EventDispatcher()
  let page = BrowserPage(frame: .zero)

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    page.onHistory = { [weak self] event in self?.onHistory(event) }
    addSubview(page)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    page.frame = bounds
  }
}
