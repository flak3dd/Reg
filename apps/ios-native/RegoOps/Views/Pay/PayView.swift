import SwiftUI

public struct PayView: View {
    @ObservedObject var client = APIClient.shared
    @State private var selectedSegment: String = "Checkout"
    @State private var payStatus: PayStatus = .init()
    @State private var isShowingAuthorizeSheet: Bool = false

    private let segments = ["Checkout", "BPoint", "Direct", "Flow"]

    public init() {}

    public var body: some View {
        NavigationStack {
            ZStack {
                OpsTheme.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        // Header
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Payment Ops")
                                .font(.largeTitle)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textPrimary)

                            Text("Automated Processing & Gateway Controls")
                                .font(.subheadline)
                                .foregroundStyle(OpsTheme.textSecondary)
                        }
                        .padding(.top, 8)

                        // Segmented Picker
                        Picker("Mode", selection: $selectedSegment) {
                            ForEach(segments, id: \.self) { seg in
                                Text(seg).tag(seg)
                            }
                        }
                        .pickerStyle(.segmented)
                        .padding(.bottom, 4)

                        // Authorize Banner (Pending 3DS)
                        Button(action: {
                            isShowingAuthorizeSheet = true
                        }) {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("ACTION REQUIRED")
                                        .font(.monoBadge)
                                        .foregroundStyle(OpsTheme.amber)

                                    Text("3DS Authorize Needed")
                                        .font(.headline)
                                        .foregroundStyle(OpsTheme.textPrimary)

                                    Text("Card ending in •••• 4012 • $38.50 AUD")
                                        .font(.footnote)
                                        .foregroundStyle(OpsTheme.textSecondary)
                                }

                                Spacer()

                                Text("REVIEW ↗")
                                    .font(.subheadline)
                                    .fontWeight(.bold)
                                    .foregroundStyle(OpsTheme.amber)
                            }
                            .padding(16)
                            .background(OpsTheme.amberBg)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .stroke(OpsTheme.amber, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)

                        // Gateway Status Card
                        VStack(spacing: 12) {
                            statusRow(label: "Active Target", value: "WA - BPOINT CONFIRM")
                            Divider().overlay(OpsTheme.border)
                            statusRow(label: "Queued Tasks", value: "\(payStatus.cards_queue_count) Pending")
                            Divider().overlay(OpsTheme.border)
                            HStack {
                                Text("Security Invariant")
                                    .font(.subheadline)
                                    .foregroundStyle(OpsTheme.textSecondary)
                                Spacer()
                                Text("✓ LAST4 ONLY ON DEVICE")
                                    .font(.monoBadge)
                                    .foregroundStyle(OpsTheme.emerald)
                            }
                        }
                        .padding(16)
                        .opsCard()

                        // Recent Outcomes List (Strictly Last4 Only)
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Recent Outcomes")
                                .font(.title2)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textPrimary)

                            ForEach(payStatus.recent_outcomes) { outcome in
                                HStack {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 6) {
                                            Text("•••• \(outcome.card_last4) (\(outcome.brand ?? "CARD"))")
                                                .font(.monoMetric)
                                                .foregroundStyle(OpsTheme.textPrimary)

                                            if let bin = outcome.bin {
                                                Text("BIN \(bin)")
                                                    .font(.monoBadge)
                                                    .foregroundStyle(OpsTheme.sky)
                                                    .padding(.horizontal, 6)
                                                    .padding(.vertical, 2)
                                                    .background(OpsTheme.skyBg)
                                                    .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                                            }
                                        }

                                        if let info = outcome.bin_info {
                                            Text(info)
                                                .font(.caption2)
                                                .foregroundStyle(OpsTheme.textSecondary)
                                        }

                                        Text("\(outcome.transaction_date ?? outcome.timestamp) • \(outcome.target)")
                                            .font(.footnote)
                                            .foregroundStyle(OpsTheme.textMuted)
                                    }

                                    Spacer()

                                    Text(outcome.outcome)
                                        .font(.monoBadge)
                                        .foregroundStyle(outcome.outcome == "APPROVED" ? OpsTheme.emerald : OpsTheme.rose)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .background(outcome.outcome == "APPROVED" ? OpsTheme.emeraldBg : OpsTheme.roseBg)
                                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                }
                                .padding(14)
                                .opsCard()
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                }
            }
            .hideNavigationBar()
            .sheet(isPresented: $isShowingAuthorizeSheet) {
                AuthorizeSheet()
                    .presentationDetents([.medium, .fraction(0.65)])
            }
            .task {
                if let status = try? await client.fetchPayStatus(mode: selectedSegment.lowercased()) {
                    payStatus = status
                }
            }
        }
    }

    private func statusRow(label: String, value: String) -> some View {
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
}
