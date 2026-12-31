import ExpoModulesCore
import Foundation

public final class InfRelayModule: Module {
  public func definition() -> ModuleDefinition {
    Name("InfRelay")
    Function("installedVersion") { () -> [String: String] in
      let info = Bundle.main.infoDictionary
      return [
        "platform": "ios",
        "current": info?["CFBundleShortVersionString"] as? String ?? "",
        "build": info?["CFBundleVersion"] as? String ?? ""
      ]
    }
    View(WorkspaceLayoutView.self) {
      Events("onBarChange")
      OnViewDidUpdateProps { (view: WorkspaceLayoutView) in
        view.setNeedsLayout()
      }
    }

    AsyncFunction("call") { (request: String) throws -> String in
      let fm = FileManager.default
      var dir = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                           appropriateFor: nil, create: true).appendingPathComponent("inf-relay", isDirectory: true)
      try fm.createDirectory(at: dir, withIntermediateDirectories: true,
                             attributes: [.posixPermissions: 0o700, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var flags = URLResourceValues()
      flags.isExcludedFromBackup = true
      try dir.setResourceValues(flags)
      guard var frame = try JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: Any],
            var params = frame["params"] as? [String: Any] else { throw CocoaError(.coderReadCorrupt) }
      params["profile"] = dir.path
      frame["params"] = params
      let body = String(decoding: try JSONSerialization.data(withJSONObject: frame), as: UTF8.self)
      guard let result = body.withCString({ inf_transport_call($0) }) else { throw CocoaError(.coderReadCorrupt) }
      defer { inf_transport_free(result) }
      return String(cString: result)
    }.runOnQueue(DispatchQueue.global(qos: .userInitiated))
  }
}
