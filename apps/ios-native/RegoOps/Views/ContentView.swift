import SwiftUI

#if canImport(UIKit)
import UIKit
#endif

@MainActor
public struct ContentView: View {
    @ObservedObject var client = APIClient.shared
    @State private var selectedTab: Int = 0

    public init() {
        #if canImport(UIKit)
        // Configure native iOS TabBar appearance
        let appearance = UITabBarAppearance()
        appearance.configureWithOpaqueBackground()
        appearance.backgroundColor = UIColor(OpsTheme.background)
        appearance.shadowColor = UIColor(OpsTheme.border)

        UITabBar.appearance().standardAppearance = appearance
        UITabBar.appearance().scrollEdgeAppearance = appearance
        #endif
    }

    public var body: some View {
        Group {
            if !client.isAuthenticated {
                LoginView()
            } else {
                TabView(selection: $selectedTab) {
                    HomeView()
                        .tabItem {
                            Label("Home", systemImage: "house.fill")
                        }
                        .tag(0)

                    RegoView()
                        .tabItem {
                            Label("Rego", systemImage: "car.fill")
                        }
                        .tag(1)

                    PayView()
                        .tabItem {
                            Label("Pay", systemImage: "creditcard.fill")
                        }
                        .tag(2)

                    LogsView()
                        .tabItem {
                            Label("Logs", systemImage: "list.bullet")
                        }
                        .tag(3)

                    MoreView()
                        .tabItem {
                            Label("More", systemImage: "ellipsis.circle.fill")
                        }
                        .tag(4)
                }
                .tint(OpsTheme.emerald)
            }
        }
    }
}
