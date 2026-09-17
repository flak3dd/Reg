import SwiftUI

public struct ScreenshotSheet: View {
    @Environment(\.dismiss) private var dismiss
    public let plate: String
    public let time: String

    public init(plate: String = "1ABC892", time: String = "10:42 AM") {
        self.plate = plate
        self.time = time
    }

    public var body: some View {
        ZStack {
            OpsTheme.surface.ignoresSafeArea()

            VStack(alignment: .leading, spacing: 16) {
                // Top drag pill
                HStack {
                    Spacer()
                    Capsule()
                        .fill(OpsTheme.surfaceActive)
                        .frame(width: 36, height: 5)
                    Spacer()
                }
                .padding(.top, 10)

                // Header
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Rego Evidence")
                            .font(.title2)
                            .fontWeight(.bold)
                            .foregroundStyle(OpsTheme.textPrimary)

                        Text("Plate \(plate) • Captured \(time)")
                            .font(.footnote)
                            .foregroundStyle(OpsTheme.textSecondary)
                    }

                    Spacer()

                    Button("Done") {
                        dismiss()
                    }
                    .font(.subheadline)
                    .fontWeight(.semibold)
                    .foregroundStyle(OpsTheme.textPrimary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(OpsTheme.surfaceActive)
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                }

                // Evidence viewer frame
                VStack(spacing: 12) {
                    Spacer()
                    Image(systemName: "camera.viewfinder")
                        .font(.system(size: 48))
                        .foregroundStyle(OpsTheme.emerald)

                    Text("WA Transport Portal Evidence")
                        .font(.headline)
                        .foregroundStyle(OpsTheme.textPrimary)

                    Text("Plate: \(plate) • Status: CURRENT")
                        .font(.monoMetric)
                        .foregroundStyle(OpsTheme.emerald)

                    Text("Headless Playwright browser capture authenticated and recorded.")
                        .font(.footnote)
                        .foregroundStyle(OpsTheme.textMuted)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 20)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: 300)
                .background(OpsTheme.surfaceSubtle)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .stroke(OpsTheme.border, lineWidth: 1)
                )

                Spacer()

                // Share link
                ShareLink(item: "Rego verification evidence for plate \(plate) captured at \(time)") {
                    HStack {
                        Spacer()
                        Image(systemName: "square.and.arrow.up")
                        Text("Save / Export Evidence")
                            .font(.headline)
                            .fontWeight(.semibold)
                        Spacer()
                    }
                    .frame(height: 50)
                    .foregroundStyle(OpsTheme.textPrimary)
                    .background(OpsTheme.surfaceActive)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 20)
        }
    }
}
