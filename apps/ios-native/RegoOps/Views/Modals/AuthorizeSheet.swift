import SwiftUI

public struct AuthorizeSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var isProcessing: Bool = false
    @State private var statusMessage: String?

    public init() {}

    public var body: some View {
        ZStack {
            OpsTheme.surface.ignoresSafeArea()

            VStack(alignment: .leading, spacing: 18) {
                // Top drag pill
                HStack {
                    Spacer()
                    Capsule()
                        .fill(OpsTheme.surfaceActive)
                        .frame(width: 36, height: 5)
                    Spacer()
                }
                .padding(.top, 10)

                // Badge
                Text("3DS / STEP-UP VERIFICATION")
                    .font(.monoBadge)
                    .foregroundStyle(OpsTheme.amber)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(OpsTheme.amberBg)
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

                Text("Authorize Payment")
                    .font(.title2)
                    .fontWeight(.bold)
                    .foregroundStyle(OpsTheme.textPrimary)

                Text("A headless checkout worker is awaiting operator authorization for the following transaction:")
                    .font(.subheadline)
                    .foregroundStyle(OpsTheme.textSecondary)

                // Transaction breakdown card
                VStack(spacing: 12) {
                    detailRow(label: "Target Gateway", value: "BPoint Confirmation")
                    Divider().overlay(OpsTheme.border)
                    detailRow(label: "Card Masked", value: "•••• 4012 (VISA)")
                    Divider().overlay(OpsTheme.border)
                    HStack {
                        Text("Amount")
                            .font(.subheadline)
                            .foregroundStyle(OpsTheme.textSecondary)
                        Spacer()
                        Text("$38.50 AUD")
                            .font(.monoMetric)
                            .foregroundStyle(OpsTheme.emerald)
                    }
                    Divider().overlay(OpsTheme.border)
                    detailRow(label: "Plate Ref", value: "1ABC892")
                }
                .padding(16)
                .background(OpsTheme.surfaceSubtle)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                // Security confirmation banner
                HStack {
                    Spacer()
                    Text("🔒 Compliant: Zero full PAN or CVV stored on this device")
                        .font(.footnote)
                        .foregroundStyle(OpsTheme.textMuted)
                    Spacer()
                }

                Spacer()

                // Actions
                VStack(spacing: 10) {
                    Button(action: handleApprove) {
                        HStack {
                            Spacer()
                            if isProcessing {
                                ProgressView()
                                    .tint(OpsTheme.textInverse)
                            } else {
                                Image(systemName: "faceid")
                                Text("APPROVE WITH FACE ID")
                                    .font(.headline)
                                    .fontWeight(.bold)
                            }
                            Spacer()
                        }
                        .frame(height: 50)
                        .foregroundStyle(OpsTheme.textInverse)
                        .background(OpsTheme.emerald)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .disabled(isProcessing)

                    Button(action: handleReject) {
                        HStack {
                            Spacer()
                            Text("REJECT TRANSACTION")
                                .font(.headline)
                                .fontWeight(.bold)
                            Spacer()
                        }
                        .frame(height: 50)
                        .foregroundStyle(OpsTheme.rose)
                        .background(OpsTheme.roseBg)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .stroke(OpsTheme.rose, lineWidth: 1)
                        )
                    }
                    .disabled(isProcessing)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 20)
        }
    }

    private func detailRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(OpsTheme.textSecondary)
            Spacer()
            Text(value)
                .font(.monoMetric)
                .foregroundStyle(OpsTheme.textPrimary)
        }
    }

    private func handleApprove() {
        isProcessing = true
        Task {
            let authed = await BiometricsService.shared.authenticate(reason: "Authorize payment step-up for •••• 4012")
            if authed {
                try? await APIClient.shared.authorizePayment(id: "req-1", approved: true)
                dismiss()
            }
            isProcessing = false
        }
    }

    private func handleReject() {
        isProcessing = true
        Task {
            try? await APIClient.shared.authorizePayment(id: "req-1", approved: false)
            isProcessing = false
            dismiss()
        }
    }
}
