import ExpoModulesCore
import Foundation

private func relayCall(_ input: String, blocking: Bool) -> String {
  guard let output = input.withCString({ inf_relay_call($0, blocking) }) else {
    return #"{"Err":"failed"}"#
  }
  defer { inf_relay_free(output) }
  return String(cString: output)
}

public final class InfRelayModule: Module {
  public func definition() -> ModuleDefinition {
    Name("InfRelay")

    View(WorkspaceLayoutView.self) {
      Events("onBarChange")
      OnViewDidUpdateProps { (view: WorkspaceLayoutView) in
        view.setNeedsLayout()
      }
    }

    Function("control") { (input: String) in
      relayCall(input, blocking: false)
    }

    // One long-lived view subscription must never block a concurrent dispatch
    // or an unrelated Expo module on the default serial queue.
    AsyncFunction("exchange") { (input: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        promise.resolve(relayCall(input, blocking: true))
      }
    }
  }
}
