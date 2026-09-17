import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

public struct RegoOpsRootView: View {
    public init() {}

    public var body: some View {
        ContentView()
            .preferredColorScheme(.dark)
    }
}

#if os(iOS)
@main
public struct RegoOpsApp: App {
    public init() {}

    public var body: some Scene {
        WindowGroup {
            RegoOpsRootView()
        }
    }
}
#endif
