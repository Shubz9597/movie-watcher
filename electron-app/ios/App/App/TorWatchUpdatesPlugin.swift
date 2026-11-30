import Foundation
import UIKit
import Capacitor

/**
 * App updates ("TorWatchUpdates", src/lib/app-updates.ts). iOS never lets an
 * app install itself: TestFlight does (Automatic Updates). The banner's
 * Update opens TestFlight on TorWatch through openURL.
 */
@objc(TorWatchUpdatesPlugin)
class TorWatchUpdatesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TorWatchUpdatesPlugin"
    public let jsName = "TorWatchUpdates"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openURL", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "install", returnType: CAPPluginReturnPromise),
    ]

    @objc func openURL(_ call: CAPPluginCall) {
        guard let address = call.getString("url"), let url = URL(string: address),
              ["itms-beta", "https"].contains(url.scheme?.lowercased() ?? "") else {
            call.reject("No address to open.")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() } else { call.reject("Could not open \(address).") }
            }
        }
    }

    @objc func install(_ call: CAPPluginCall) {
        call.unimplemented("iPhone updates install through TestFlight.")
    }
}
