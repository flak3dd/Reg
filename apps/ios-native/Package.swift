// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "RegoOps",
    platforms: [
        .iOS(.v17),
        .macOS(.v14)
    ],
    products: [
        .library(
            name: "RegoOps",
            targets: ["RegoOps"]
        ),
    ],
    dependencies: [],
    targets: [
        .target(
            name: "RegoOps",
            path: "RegoOps",
            exclude: ["Info.plist"],
            resources: [
                .process("Assets.xcassets")
            ]
        ),
    ]
)
