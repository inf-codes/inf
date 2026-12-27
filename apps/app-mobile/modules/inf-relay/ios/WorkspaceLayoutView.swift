import ExpoModulesCore
import UIKit

/// A non-interactive sibling of the webview. UIKit positions the bar relative to
/// the current window, including on an outer display or in a left-hand split.
final class WorkspaceLayoutView: ExpoView {
  let onBarChange = EventDispatcher()
  private var previous: NSDictionary?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    // Keep the keyboard in this window's coordinate space. During a display
    // handoff, global keyboard notifications can still refer to the old screen.
    if #available(iOS 17.0, *) {
      keyboardLayoutGuide.usesBottomSafeArea = false
    }
    // A real subview makes UIKit run layoutSubviews on keyboard-only changes.
    let marker = UIView()
    marker.translatesAutoresizingMaskIntoConstraints = false
    addSubview(marker)
    NSLayoutConstraint.activate([
      marker.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
      marker.bottomAnchor.constraint(equalTo: bottomAnchor),
      marker.leadingAnchor.constraint(equalTo: leadingAnchor),
      marker.trailingAnchor.constraint(equalTo: trailingAnchor)
    ])
    #if INF_VERTICAL_BAR
    if #available(iOS 27.2, *) {
      registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
        (view: WorkspaceLayoutView, _: UITraitCollection) in
        view.setNeedsLayout()
      }
    }
    #endif
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard window != nil, !bounds.isEmpty else { return }
    let keyboard = keyboardLayoutGuide.layoutFrame.intersection(bounds)
    let height = keyboard.isNull ? 0 : keyboard.height
    let inset = height > safeAreaInsets.bottom && height < bounds.height ? height : 0
    let next: [String: Any] = ["bar": placement(), "keyboard": inset]
    guard previous != next as NSDictionary else { return }
    previous = next as NSDictionary
    onBarChange(next)
  }

  private func placement() -> [String: Any] {
    #if INF_VERTICAL_BAR
    if #available(iOS 27.2, *) {
      let edge: NSDirectionalRectEdge
      switch traitCollection.verticalBarEdge {
      case .leading: edge = .leading
      case .trailing: edge = .trailing
      default: return ["edge": "none"]
      }
      let guide = layoutGuide(for: .bar(onEdge: edge))
      let frame = guide.layoutFrame.intersection(bounds)
      guard !frame.isEmpty, !frame.isNull else { return ["edge": "none"] }
      let left = frame.midX < bounds.midX
      let inset = left
        ? max(safeAreaInsets.left, frame.maxX)
        : max(safeAreaInsets.right, bounds.maxX - frame.minX)
      var result: [String: Any] = [
        "edge": left ? "left" : "right",
        "offset": left ? frame.minX : bounds.maxX - frame.maxX,
        "width": frame.width,
        "inset": inset,
        "top": frame.minY,
        "bottom": bounds.maxY - frame.maxY
      ]
      // When the display curves in the middle, align the two panes to it.
      if let fold = reservedRegions(kind: .division).first(where: {
        $0.isActive && $0.frame.height > $0.frame.width
      }) {
        result["division"] = fold.frame.minX - (left ? inset : 0)
        result["gap"] = fold.frame.width
      }
      return result
    }
    #endif
    return ["edge": "none"]
  }
}
