// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "OpenPTKit",
    platforms: [.iOS(.v26), .macOS(.v26), .watchOS(.v26)],
    products: [.library(name: "OpenPTKit", targets: ["OpenPTKit"])],
    targets: [
        .target(name: "OpenPTKit", swiftSettings: [.treatAllWarnings(as: .error)]),
        .testTarget(name: "OpenPTKitTests", dependencies: ["OpenPTKit"], resources: [.copy("Ornekler")]),
    ]
)
