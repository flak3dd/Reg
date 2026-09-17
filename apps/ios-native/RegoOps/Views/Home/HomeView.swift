import SwiftUI

public struct HomeView: View {
    @ObservedObject var client = APIClient.shared
    @State private var summary: MobileSummary = .init()
    @State private var isShowingAuthorizeSheet: Bool = false
    @State private var isRefreshing: Bool = false

    public init() {}

    public var body: some View {
        NavigationStack {
            ZStack {
                OpsTheme.background.ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        // Title & Status
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Ops Command")
                                .font(.largeTitle)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textPrimary)

                            Text("System Overview • Tailscale/LAN Connected")
                                .font(.subheadline)
                                .foregroundStyle(OpsTheme.textSecondary)
                        }
                        .padding(.top, 8)

                        // 2x2 Mosaic Status Grid
                        LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
                            mosaicCard(
                                title: "Rego Worker",
                                status: summary.rego.status.uppercased(),
                                detail: "\(summary.rego.hitsCount) hits found",
                                dotColor: summary.rego.status == "running" ? OpsTheme.emerald : OpsTheme.rose
                            )

                            Button(action: {
                                if summary.checkout.pendingAuthorize {
                                    isShowingAuthorizeSheet = true
                                }
                            }) {
                                mosaicCard(
                                    title: "Direct Checkout",
                                    status: summary.checkout.status.uppercased(),
                                    detail: summary.checkout.pendingAuthorize ? "1 3DS Required" : "Queue Idle",
                                    dotColor: summary.checkout.pendingAuthorize ? OpsTheme.amber : OpsTheme.emerald
                                )
                            }
                            .buttonStyle(.plain)

                            mosaicCard(
                                title: "BPoint Engine",
                                status: summary.bpoint.status.uppercased(),
                                detail: "\(summary.bpoint.queueLength) queued",
                                dotColor: OpsTheme.sky
                            )

                            mosaicCard(
                                title: "Proxy Pool",
                                status: summary.proxy.healthy ? "HEALTHY" : "DOWN",
                                detail: "\(summary.proxy.latencyMs ?? 0)ms latency",
                                dotColor: summary.proxy.healthy ? OpsTheme.emerald : OpsTheme.rose
                            )
                        }

                        // Attention Inbox
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Attention Inbox")
                                .font(.title2)
                                .fontWeight(.bold)
                                .foregroundStyle(OpsTheme.textPrimary)

                            if summary.attentionInbox.isEmpty {
                                HStack {
                                    Spacer()
                                    VStack(spacing: 6) {
                                        Image(systemName: "checkmark.shield.fill")
                                            .font(.system(size: 28))
                                            .foregroundStyle(OpsTheme.emerald)
                                        Text("All systems operational")
                                            .font(.headline)
                                            .foregroundStyle(OpsTheme.textPrimary)
                                        Text("No pending approvals or unhandled errors")
                                            .font(.footnote)
                                            .foregroundStyle(OpsTheme.textSecondary)
                                    }
                                    .padding(24)
                                    Spacer()
                                }
                                .opsCard()
                            } else {
                                ForEach(summary.attentionInbox) { item in
                                    Button(action: {
                                        if item.actionRoute == "pay_authorize" {
                                            isShowingAuthorizeSheet = true
                                        }
                                    }) {
                                        VStack(alignment: .leading, spacing: 6) {
                                            HStack {
                                                Text(item.title)
                                                    .font(.headline)
                                                    .foregroundStyle(OpsTheme.textPrimary)
                                                Spacer()
                                                Text("ACTION ↗")
                                                    .font(.monoBadge)
                                                    .foregroundStyle(OpsTheme.amber)
                                            }
                                            Text(item.message)
                                                .font(.subheadline)
                                                .foregroundStyle(OpsTheme.textSecondary)
                                        }
                                        .padding(14)
                                        .opsCard(borderColor: item.level == "critical" ? OpsTheme.rose : OpsTheme.amber)
                                        .background(item.level == "critical" ? OpsTheme.roseBg : OpsTheme.amberBg)
                                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 30)
                }
                .refreshable {
                    await reloadSummary()
                }
            }
            .hideNavigationBar()
            .sheet(isPresented: $isShowingAuthorizeSheet) {
                AuthorizeSheet()
                    .presentationDetents([.medium, .fraction(0.65)])
            }
            .task {
                await reloadSummary()
            }
        }
    }

    private func mosaicCard(title: String, status: String, detail: String, dotColor: Color) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                    .font(.caption)
                    .fontWeight(.semibold)
                    .foregroundStyle(OpsTheme.textSecondary)
                Spacer()
                Circle()
                    .fill(dotColor)
                    .frame(width: 8, height: 8)
            }
            Text(status)
                .font(.monoMetric)
                .foregroundStyle(OpsTheme.textPrimary)
            Text(detail)
                .font(.footnote)
                .foregroundStyle(OpsTheme.textMuted)
        }
        .padding(14)
        .opsCard()
    }

    private func reloadSummary() async {
        if let data = try? await client.fetchSummary() {
            summary = data
        }
    }
}
