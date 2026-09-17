import SwiftUI

public struct LoginView: View {
    @ObservedObject var client = APIClient.shared
    @State private var passcode: String = ""
    @State private var isLoading: Bool = false
    @State private var errorMessage: String?

    public init() {}

    public var body: some View {
        ZStack {
            OpsTheme.background.ignoresSafeArea()

            VStack(alignment: .leading, spacing: 20) {
                Spacer()

                // Operational badge
                Text("PHOSPHOR OPS • NATIVE SWIFT")
                    .font(.monoBadge)
                    .foregroundStyle(OpsTheme.emerald)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(OpsTheme.surfaceSubtle)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

                Text("Operator Access")
                    .font(.largeTitle)
                    .fontWeight(.bold)
                    .foregroundStyle(OpsTheme.textPrimary)

                Text("Authenticate session for high-speed Rego scraping & payment automation controls.")
                    .font(.subheadline)
                    .foregroundStyle(OpsTheme.textSecondary)

                VStack(alignment: .leading, spacing: 8) {
                    Text("OPERATOR PASSCODE")
                        .font(.monoBadge)
                        .foregroundStyle(OpsTheme.textMuted)

                    SecureField("••••••••••••", text: $passcode)
                        .padding()
                        .background(OpsTheme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(OpsTheme.border, lineWidth: 1)
                        )
                        .foregroundStyle(OpsTheme.textPrimary)
                }
                .padding(.top, 16)

                if let errorMessage {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(OpsTheme.rose)
                }

                Button(action: handleLogin) {
                    HStack {
                        Spacer()
                        if isLoading {
                            ProgressView()
                                .tint(OpsTheme.textInverse)
                        } else {
                            Text("UNLOCK TERMINAL")
                                .font(.headline)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textInverse)
                        }
                        Spacer()
                    }
                    .frame(height: 50)
                    .background(OpsTheme.emerald)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .disabled(isLoading || passcode.isEmpty)

                Spacer()

                // Security invariant disclaimer
                HStack {
                    Spacer()
                    Text("🔒 Zero-trust native client • Zero full PAN / CVV in memory or storage")
                        .font(.footnote)
                        .foregroundStyle(OpsTheme.textMuted)
                        .multilineTextAlignment(.center)
                    Spacer()
                }
            }
            .padding(.horizontal, 24)
        }
    }

    private func handleLogin() {
        isLoading = true
        errorMessage = nil

        Task {
            do {
                try await client.login(passcode: passcode)
            } catch {
                errorMessage = error.localizedDescription
            }
            isLoading = false
        }
    }
}
