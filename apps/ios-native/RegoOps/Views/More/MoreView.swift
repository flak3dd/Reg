import SwiftUI

public struct MoreView: View {
    @ObservedObject var client = APIClient.shared
    @State private var serverURL: String = "http://localhost:3050"
    @State private var isFaceIDEnabled: Bool = true
    @State private var isPushEnabled: Bool = true
    @State private var isShowingSavedAlert: Bool = false

    public init() {}

    public var body: some View {
        NavigationStack {
            ZStack {
                OpsTheme.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        // Title
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Settings & System")
                                .font(.largeTitle)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textPrimary)

                            Text("Node Connection & Security Configuration")
                                .font(.subheadline)
                                .foregroundStyle(OpsTheme.textSecondary)
                        }
                        .padding(.top, 8)

                        // Server URL Card
                        VStack(alignment: .leading, spacing: 10) {
                            Text("BACKEND SERVER URL")
                                .font(.monoBadge)
                                .foregroundStyle(OpsTheme.textMuted)

                            TextField("http://192.168.1.x:3050 or Tailscale URL", text: $serverURL)
                                .font(.monoCode)
                                .autocorrectionDisabled()
                                #if os(iOS)
                                .textInputAutocapitalization(.never)
                                #endif
                                .padding(12)
                                .background(OpsTheme.surfaceSubtle)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .stroke(OpsTheme.borderLight, lineWidth: 1)
                                    )
                                .foregroundStyle(OpsTheme.textPrimary)

                            Button(action: saveURL) {
                                HStack {
                                    Spacer()
                                    Text("Update Server Endpoint")
                                        .font(.subheadline)
                                        .fontWeight(.semibold)
                                        .foregroundStyle(OpsTheme.textPrimary)
                                    Spacer()
                                }
                                .frame(height: 42)
                                .background(OpsTheme.surfaceActive)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }

                            Text("LAN cleartext triggers an in-app security notice. Tailscale HTTPS/VPN recommended.")
                                .font(.caption2)
                                .foregroundStyle(OpsTheme.textMuted)
                        }
                        .padding(16)
                        .opsCard()

                        // Security & Access Preferences
                        VStack(alignment: .leading, spacing: 14) {
                            Text("SECURITY & ACCESS")
                                .font(.monoBadge)
                                .foregroundStyle(OpsTheme.textMuted)

                            Toggle(isOn: $isFaceIDEnabled) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("Face ID Gating")
                                        .font(.headline)
                                        .foregroundStyle(OpsTheme.textPrimary)
                                    Text("Require biometrics before Start/Stop & 3DS approval")
                                        .font(.caption)
                                        .foregroundStyle(OpsTheme.textSecondary)
                                }
                            }
                            .tint(OpsTheme.emerald)

                            Divider().overlay(OpsTheme.border)

                            Toggle(isOn: $isPushEnabled) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("APNs Push Notifications")
                                        .font(.headline)
                                        .foregroundStyle(OpsTheme.textPrimary)
                                    Text("Alert on 3DS authorization & worker crash")
                                        .font(.caption)
                                        .foregroundStyle(OpsTheme.textSecondary)
                                }
                            }
                            .tint(OpsTheme.emerald)
                        }
                        .padding(16)
                        .opsCard()

                        // System Diagnostics
                        VStack(alignment: .leading, spacing: 10) {
                            Text("SYSTEM INFO")
                                .font(.monoBadge)
                                .foregroundStyle(OpsTheme.textMuted)

                            infoRow(label: "Native Client", value: "SwiftUI (iOS 17+)")
                            Divider().overlay(OpsTheme.border)
                            infoRow(label: "Bundle Identifier", value: "com.flak3dd.regoops")
                            Divider().overlay(OpsTheme.border)
                            infoRow(label: "Security Invariant", value: "LAST4 ONLY (ZERO PAN)")
                        }
                        .padding(16)
                        .opsCard()

                        // Logout Button
                        Button(action: handleLogout) {
                            HStack {
                                Spacer()
                                Text("Log Out of Terminal")
                                    .font(.headline)
                                    .fontWeight(.bold)
                                    .foregroundStyle(OpsTheme.rose)
                                Spacer()
                            }
                            .frame(height: 50)
                            .background(OpsTheme.roseBg)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .stroke(OpsTheme.rose, lineWidth: 1)
                            )
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 30)
                }
            }
            .hideNavigationBar()
            .alert("Server Endpoint Saved", isPresented: $isShowingSavedAlert) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Native client will direct operational requests to \(serverURL)")
            }
            .onAppear {
                serverURL = client.baseURL
            }
        }
    }

    private func infoRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(OpsTheme.textSecondary)
            Spacer()
            Text(value)
                .font(.monoBadge)
                .foregroundStyle(OpsTheme.emerald)
        }
    }

    private func saveURL() {
        client.setBaseURL(serverURL)
        isShowingSavedAlert = true
    }

    private func handleLogout() {
        client.logout()
    }
}
