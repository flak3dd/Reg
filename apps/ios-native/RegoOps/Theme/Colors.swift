import SwiftUI

public extension Color {
    init(hex: UInt, alpha: Double = 1.0) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xff) / 255,
            green: Double((hex >> 08) & 0xff) / 255,
            blue: Double((hex >> 00) & 0xff) / 255,
            opacity: alpha
        )
    }
}

public struct OpsTheme {
    // Base palette
    public static let background = Color(hex: 0x09090B)       // Obsidian base
    public static let surface = Color(hex: 0x18181B)          // Module card container
    public static let surfaceSubtle = Color(hex: 0x27272A)    // Secondary backgrounds
    public static let surfaceActive = Color(hex: 0x3F3F46)    // Pressed/selected items
    public static let border = Color(hex: 0x27272A)           // 1px hairline separators
    public static let borderLight = Color(hex: 0x3F3F46)

    // Status accents
    public static let emerald = Color(hex: 0x10B981)          // Healthy, running, live
    public static let emeraldBg = Color(hex: 0x10B981, alpha: 0.15)
    
    public static let amber = Color(hex: 0xF59E0B)            // Warning, 3DS authorize pending
    public static let amberBg = Color(hex: 0xF59E0B, alpha: 0.15)
    
    public static let rose = Color(hex: 0xF43F5E)             // Error, worker crash, stopped
    public static let roseBg = Color(hex: 0xF43F5E, alpha: 0.15)
    
    public static let sky = Color(hex: 0x0EA5E9)              // Info, connecting, network
    public static let skyBg = Color(hex: 0x0EA5E9, alpha: 0.15)

    // Text
    public static let textPrimary = Color(hex: 0xFAFAFA)
    public static let textSecondary = Color(hex: 0xA1A1AA)
    public static let textMuted = Color(hex: 0x71717A)
    public static let textInverse = Color(hex: 0x09090B)
}
