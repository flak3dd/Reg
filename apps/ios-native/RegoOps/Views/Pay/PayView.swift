import SwiftUI

public struct PayView: View {
    @ObservedObject var client = APIClient.shared
    @State private var selectedSegment: String = "Checkout"
    @State private var payStatus: PayStatus = .init()
    @State private var isShowingAuthorizeSheet: Bool = false
    @State private var isShowingAddCardsSheet: Bool = false
    @State private var isProcessingAction: Bool = false
    @State private var actionToast: String? = nil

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
                        .padding(.bottom, 2)

                        // Toast Notification
                        if let toast = actionToast {
                            HStack {
                                Text(toast)
                                    .font(.footnote)
                                    .foregroundStyle(OpsTheme.emerald)
                                Spacer()
                            }
                            .padding(10)
                            .background(OpsTheme.emeraldBg)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .transition(.opacity)
                        }

                        // Queue & Load Cards Quick Actions
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("CARDS IN QUEUE")
                                    .font(.monoBadge)
                                    .foregroundStyle(OpsTheme.textMuted)

                                Text("\(payStatus.cards_queue_count)")
                                    .font(.system(size: 28, weight: .bold, design: .monospaced))
                                    .foregroundStyle(payStatus.cards_queue_count > 0 ? OpsTheme.emerald : OpsTheme.amber)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14)
                            .opsCard()

                            Button(action: {
                                isShowingAddCardsSheet = true
                            }) {
                                VStack(spacing: 6) {
                                    Image(systemName: "creditcard.and.123")
                                        .font(.system(size: 20))
                                        .foregroundStyle(OpsTheme.emerald)

                                    Text("Load Cards")
                                        .font(.caption)
                                        .fontWeight(.bold)
                                        .foregroundStyle(OpsTheme.textPrimary)
                                }
                                .frame(maxWidth: .infinity)
                                .padding(14)
                                .background(OpsTheme.surfaceActive)
                                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                                        .stroke(OpsTheme.borderLight, lineWidth: 1)
                                )
                            }
                            .buttonStyle(.plain)
                        }

                        // Start / Stop Checkout Control Button
                        Button(action: toggleCheckoutAction) {
                            HStack {
                                Spacer()
                                if isProcessingAction {
                                    ProgressView()
                                        .tint(OpsTheme.textPrimary)
                                } else {
                                    Image(systemName: "play.fill")
                                    Text("Start WA Checkout Automation")
                                        .font(.headline)
                                        .fontWeight(.bold)
                                }
                                Spacer()
                            }
                            .frame(height: 50)
                            .foregroundStyle(OpsTheme.background)
                            .background(payStatus.cards_queue_count > 0 ? OpsTheme.emerald : OpsTheme.textMuted)
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .disabled(payStatus.cards_queue_count == 0 || isProcessingAction)

                        // Gateway Status Card
                        VStack(spacing: 12) {
                            statusRow(label: "Active Target", value: selectedSegment == "BPoint" ? "WA BPOINT GATEWAY" : "WA INTERACTIVE CHECKOUT")
                            Divider().overlay(OpsTheme.border)
                            statusRow(label: "Queue Health", value: payStatus.cards_queue_count > 0 ? "READY" : "NO CARDS")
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

                            if payStatus.recent_outcomes.isEmpty {
                                HStack {
                                    Spacer()
                                    Text("No outcomes recorded yet")
                                        .font(.footnote)
                                        .foregroundStyle(OpsTheme.textMuted)
                                    Spacer()
                                }
                                .padding(24)
                                .opsCard()
                            } else {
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
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 24)
                }
                .refreshable {
                    await loadPayStatus()
                }
            }
            .hideNavigationBar()
            .sheet(isPresented: $isShowingAuthorizeSheet) {
                AuthorizeSheet()
                    .presentationDetents([.medium, .fraction(0.65)])
            }
            .sheet(isPresented: $isShowingAddCardsSheet) {
                AddCardsSheet {
                    Task {
                        await loadPayStatus()
                    }
                }
                .presentationDetents([.medium, .fraction(0.75)])
            }
            .task {
                await loadPayStatus()
            }
            .onChange(of: selectedSegment) { _, _ in
                Task {
                    await loadPayStatus()
                }
            }
        }
    }

    private func loadPayStatus() async {
        if let status = try? await client.fetchPayStatus(mode: selectedSegment.lowercased()) {
            payStatus = status
        }
    }

    private func toggleCheckoutAction() {
        isProcessingAction = true
        Task {
            do {
                try await client.startCheckout()
                withAnimation {
                    actionToast = "✓ Checkout worker started"
                }
                await loadPayStatus()
            } catch {
                withAnimation {
                    actionToast = "Failed to start checkout: \(error.localizedDescription)"
                }
            }
            isProcessingAction = false
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            withAnimation {
                actionToast = nil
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
