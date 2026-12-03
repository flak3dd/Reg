import SwiftUI

public struct RegoView: View {
    @ObservedObject var client = APIClient.shared
    @State private var regoStatus: RegoStatus = .init()
    @State private var isRunning: Bool = false
    @State private var selectedHitForScreenshot: RegoHit?
    @State private var isShowingFaceIDError: Bool = false

    public init() {}

    public var body: some View {
        NavigationStack {
            ZStack {
                OpsTheme.background.ignoresSafeArea()

                VStack(spacing: 0) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 18) {
                            // Header
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Rego Engine")
                                    .font(.largeTitle)
                                    .fontWeight(.bold)
                                    .foregroundStyle(OpsTheme.textPrimary)

                                Text("Real-time Scraping & Plate Verification")
                                    .font(.subheadline)
                                    .foregroundStyle(OpsTheme.textSecondary)
                            }
                            .padding(.top, 8)

                            // Live Plate Hero Card
                            VStack(spacing: 12) {
                                Text("CURRENT TARGET")
                                    .font(.monoBadge)
                                    .foregroundStyle(OpsTheme.textMuted)

                                Text(isRunning ? regoStatus.current_plate : "--- ---")
                                    .font(.plateHero)
                                    .foregroundStyle(isRunning ? OpsTheme.emerald : OpsTheme.textMuted)
                                    .contentTransition(.numericText())

                                HStack(spacing: 8) {
                                    Circle()
                                        .fill(isRunning ? OpsTheme.emerald : OpsTheme.textMuted)
                                        .frame(width: 8, height: 8)

                                    Text(isRunning ? "PHASE 2: VERIFYING REGISTRATION" : "WORKER IDLE")
                                        .font(.monoBadge)
                                        .foregroundStyle(OpsTheme.textSecondary)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(OpsTheme.surfaceSubtle)
                                .clipShape(Capsule())
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 24)
                            .opsCard()

                            // Metrics Row
                            HStack(spacing: 12) {
                                metricBox(title: "Total Hits", value: "\(regoStatus.hits)")
                                metricBox(title: "Plates / Min", value: isRunning ? "\(regoStatus.rate_per_min)" : "0")
                                metricBox(title: "Workers", value: isRunning ? "4" : "0")
                            }

                            // Recent Hits List
                            VStack(alignment: .leading, spacing: 10) {
                                Text("Recent Hits")
                                    .font(.title2)
                                    .fontWeight(.bold)
                                    .foregroundStyle(OpsTheme.textPrimary)

                                ForEach(regoStatus.recent_hits) { hit in
                                    Button(action: {
                                        selectedHitForScreenshot = hit
                                    }) {
                                        HStack {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(hit.plate)
                                                    .font(.monoMetric)
                                                    .foregroundStyle(OpsTheme.textPrimary)

                                                Text(hit.timestamp)
                                                    .font(.footnote)
                                                    .foregroundStyle(OpsTheme.textSecondary)
                                            }

                                            Spacer()

                                            VStack(alignment: .trailing, spacing: 2) {
                                                if let amount = hit.amount {
                                                    Text(amount)
                                                        .font(.subheadline)
                                                        .fontWeight(.bold)
                                                        .foregroundStyle(OpsTheme.emerald)
                                                }

                                                Text("VIEW CAPTURE ↗")
                                                    .font(.monoBadge)
                                                    .foregroundStyle(OpsTheme.textMuted)
                                            }
                                        }
                                        .padding(14)
                                        .opsCard()
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 24)
                    }
                    .refreshable {
                        if let status = try? await client.fetchRegoStatus() {
                            regoStatus = status
                            isRunning = status.status == "running"
                        }
                    }

                    // Bottom Thumb-Zone Sticky Action Bar
                    VStack(spacing: 0) {
                        Divider().overlay(OpsTheme.border)
                        
                        HStack {
                            if isRunning {
                                Button(action: handleStop) {
                                    HStack {
                                        Spacer()
                                        Image(systemName: "stop.fill")
                                        Text("STOP WORKER")
                                            .font(.headline)
                                            .fontWeight(.bold)
                                        Spacer()
                                    }
                                    .frame(height: 52)
                                    .foregroundStyle(OpsTheme.textPrimary)
                                    .background(OpsTheme.rose)
                                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                            } else {
                                Button(action: handleStart) {
                                    HStack {
                                        Spacer()
                                        Image(systemName: "faceid")
                                        Text("START BATCH (FACE ID)")
                                            .font(.headline)
                                            .fontWeight(.bold)
                                        Spacer()
                                    }
                                    .frame(height: 52)
                                    .foregroundStyle(OpsTheme.textInverse)
                                    .background(OpsTheme.emerald)
                                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                }
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(OpsTheme.surface)
                    }
                }
            }
            .hideNavigationBar()
            .sheet(item: $selectedHitForScreenshot) { hit in
                ScreenshotSheet(plate: hit.plate, time: hit.timestamp)
                    .presentationDetents([.medium, .fraction(0.7)])
            }
            .alert("Biometric Auth Required", isPresented: $isShowingFaceIDError) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Face ID or device passcode is required before launching registration scraper workers.")
            }
            .task {
                if let status = try? await client.fetchRegoStatus() {
                    regoStatus = status
                    isRunning = status.status == "running"
                }
            }
        }
    }

    private func metricBox(title: String, value: String) -> some View {
        VStack(spacing: 4) {
            Text(value)
                .font(.monoMetric)
                .foregroundStyle(OpsTheme.textPrimary)

            Text(title)
                .font(.caption2)
                .foregroundStyle(OpsTheme.textSecondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 14)
        .opsCard()
    }

    private func handleStart() {
        Task {
            let authed = await BiometricsService.shared.authenticate(reason: "Authenticate to start Rego scraping worker")
            if authed {
                try? await client.startRego()
                isRunning = true
            } else {
                isShowingFaceIDError = true
            }
        }
    }

    private func handleStop() {
        Task {
            try? await client.stopRego()
            isRunning = false
        }
    }
}
