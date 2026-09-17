import SwiftUI

public extension Font {
    static let plateHero = Font.system(size: 34, weight: .heavy, design: .monospaced)
    static let monoMetric = Font.system(size: 16, weight: .semibold, design: .monospaced)
    static let monoCode = Font.system(size: 13, weight: .regular, design: .monospaced)
    static let monoBadge = Font.system(size: 11, weight: .bold, design: .monospaced)
}

public struct CardStyle: ViewModifier {
    public var borderColor: Color = OpsTheme.border

    public func body(content: Content) -> some View {
        content
            .background(OpsTheme.surface)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(borderColor, lineWidth: 1)
            )
    }
}

public extension View {
    func opsCard(borderColor: Color = OpsTheme.border) -> some View {
        modifier(CardStyle(borderColor: borderColor))
    }

    func hideNavigationBar() -> some View {
        #if os(iOS)
        self.toolbar(.hidden, for: .navigationBar)
        #else
        self
        #endif
    }
}
