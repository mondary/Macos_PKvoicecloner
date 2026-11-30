import AppKit
import Combine
import Sparkle
import SwiftUI

enum PKLanguage: String, CaseIterable, Identifiable {
    case fr, en, es, de
    var id: String { rawValue }
    var flag: String { ["fr": "🇫🇷", "en": "🇬🇧", "es": "🇪🇸", "de": "🇩🇪"][rawValue]! }
    static var current: PKLanguage {
        let stored = UserDefaults.standard.string(forKey: "app-language") ?? "fr"
        return PKLanguage(rawValue: stored) ?? .fr
    }
}


@MainActor
final class UpdaterManager: NSObject, ObservableObject {
    static let shared = UpdaterManager()
    static let stableFeedURL = "https://raw.githubusercontent.com/mondary/Macos_PKvoicecloner/main/appcast.xml"
    static let devFeedURL = "https://raw.githubusercontent.com/mondary/Macos_PKvoicecloner/main/appcast-dev.xml"

    @Published var canCheckForUpdates = false
    @Published private(set) var latestStableVersion: String?
    @Published private(set) var latestDevVersion: String?
    @Published private(set) var availableUpdateVersion: String?
    private var latestStableBuild: String?
    private var latestDevBuild: String?
    private let feedProvider = PKFeedProvider()
    private let controller: SPUStandardUpdaterController

    var channel: String {
        get { UserDefaults.standard.string(forKey: "updateChannel") ?? "stable" }
        set {
            UserDefaults.standard.set(newValue, forKey: "updateChannel")
            let isDevBuild = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "").localizedCaseInsensitiveContains("-dev")
            controller.updater.automaticallyDownloadsUpdates = isDevBuild || newValue == "dev"
            refreshUpdateAvailability()
        }
    }

    private override init() {
        controller = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: feedProvider, userDriverDelegate: nil)
        super.init()
        controller.updater.publisher(for: \.canCheckForUpdates).assign(to: &$canCheckForUpdates)
    }

    func start() {
        let isDevBuild = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "").localizedCaseInsensitiveContains("-dev")
        controller.updater.automaticallyDownloadsUpdates = isDevBuild || channel == "dev"
        controller.startUpdater()
        refreshVersions()
    }

    func checkForUpdates() {
        refreshVersions()
        NSApp.activate(ignoringOtherApps: true)
        controller.checkForUpdates(nil)
    }

    func refreshVersions() {
        Task {
            async let stable = Self.latestInfo(at: Self.stableFeedURL)
            async let dev = Self.latestInfo(at: Self.devFeedURL)
            let result = await (stable, dev)
            latestStableVersion = result.0?.shortVersion
            latestStableBuild = result.0?.buildVersion
            latestDevVersion = result.1?.shortVersion
            latestDevBuild = result.1?.buildVersion
            refreshUpdateAvailability()
        }
    }

    fileprivate func versionStatus(for channel: String) -> PKChannelVersionStatus {
        let installedVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let installedChannel = installedVersion.localizedCaseInsensitiveContains("-dev") ? "dev" : "stable"
        guard channel == installedChannel else { return .otherChannel }
        guard let publishedBuild = channel == "dev" ? latestDevBuild : latestStableBuild,
              let installedBuild = Bundle.main.infoDictionary?["CFBundleVersion"] as? String,
              let order = compareBuildNumbers(publishedBuild, installedBuild) else { return .unavailable }
        switch order {
        case .orderedDescending: return .updateAvailable
        case .orderedSame: return .upToDate
        case .orderedAscending: return .installedAhead
        }
    }

    private func refreshUpdateAvailability() {
        let installedVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let isDevBuild = installedVersion.localizedCaseInsensitiveContains("-dev")
        let channel = isDevBuild ? "dev" : self.channel
        let publishedBuild = channel == "dev" ? latestDevBuild : latestStableBuild
        let installedBuild = Bundle.main.infoDictionary?["CFBundleVersion"] as? String
        availableUpdateVersion = if let publishedBuild, let installedBuild,
                                    compareBuildNumbers(publishedBuild, installedBuild) == .orderedDescending {
            channel == "dev" ? latestDevVersion : latestStableVersion
        } else {
            nil
        }
    }

    private static func latestInfo(at string: String) async -> PKAppcastInfo? {
        guard var components = URLComponents(string: string) else { return nil }
        components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "_pk_refresh", value: UUID().uuidString)]
        guard let url = components.url else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.setValue("no-cache, no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("no-cache", forHTTPHeaderField: "Pragma")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        let parser = PKAppcastParser()
        let xml = XMLParser(data: data)
        xml.delegate = parser
        return xml.parse() ? parser.info : nil
    }
}

private enum PKChannelVersionStatus {
    case updateAvailable, upToDate, installedAhead, otherChannel, unavailable

    var symbol: String {
        switch self {
        case .updateAvailable: "arrow.down.circle.fill"
        case .upToDate: "checkmark.circle.fill"
        case .installedAhead: "arrow.up.circle.fill"
        case .otherChannel: "circle.dashed"
        case .unavailable: "questionmark.circle"
        }
    }
    var color: Color {
        switch self {
        case .updateAvailable: .accentColor
        case .upToDate: .green
        case .installedAhead: .orange
        case .otherChannel, .unavailable: .secondary
        }
    }
    func title(language: PKLanguage) -> String {
        switch self {
        case .updateAvailable: [PKLanguage.fr: "Mise à jour disponible", .en: "Update available", .es: "Actualización disponible", .de: "Update verfügbar"][language]!
        case .upToDate: [PKLanguage.fr: "À jour", .en: "Up to date", .es: "Actualizado", .de: "Aktuell"][language]!
        case .installedAhead: [PKLanguage.fr: "Version installée plus récente", .en: "Installed version is newer", .es: "La versión instalada es más reciente", .de: "Installierte Version ist neuer"][language]!
        case .otherChannel: [PKLanguage.fr: "Autre canal", .en: "Other channel", .es: "Otro canal", .de: "Anderer Kanal"][language]!
        case .unavailable: [PKLanguage.fr: "Version indisponible", .en: "Version unavailable", .es: "Versión no disponible", .de: "Version nicht verfügbar"][language]!
        }
    }
}

private struct PKAppcastInfo {
    let shortVersion: String
    let buildVersion: String
}

private func compareBuildNumbers(_ lhs: String, _ rhs: String) -> ComparisonResult? {
    func components(_ value: String) -> [UInt64]? {
        let parts = value.split(separator: ".")
        guard !parts.isEmpty else { return nil }
        let numbers = parts.compactMap { UInt64($0) }
        return numbers.count == parts.count ? numbers : nil
    }
    guard let left = components(lhs), let right = components(rhs) else { return nil }
    for index in 0..<max(left.count, right.count) {
        let a = index < left.count ? left[index] : 0
        let b = index < right.count ? right[index] : 0
        if a != b { return a < b ? .orderedAscending : .orderedDescending }
    }
    return .orderedSame
}

private final class PKFeedProvider: NSObject, SPUUpdaterDelegate {
    nonisolated func feedURLString(for updater: SPUUpdater) -> String? {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let isDev = version.localizedCaseInsensitiveContains("-dev") || UserDefaults.standard.string(forKey: "updateChannel") == "dev"
        let address = isDev
            ? "https://raw.githubusercontent.com/mondary/Macos_PKvoicecloner/main/appcast-dev.xml"
            : "https://raw.githubusercontent.com/mondary/Macos_PKvoicecloner/main/appcast.xml"
        guard var components = URLComponents(string: address) else { return address }
        components.queryItems = (components.queryItems ?? []) + [URLQueryItem(name: "_pk_refresh", value: UUID().uuidString)]
        return components.url?.absoluteString ?? address
    }
}

private final class PKAppcastParser: NSObject, XMLParserDelegate {
    private var reading = false
    private var readingBuild = false
    private var text = ""
    private var shortVersion: String?
    private var buildVersion: String?
    var info: PKAppcastInfo? {
        guard let shortVersion, let buildVersion else { return nil }
        return PKAppcastInfo(shortVersion: shortVersion, buildVersion: buildVersion)
    }
    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName qName: String?, attributes attributeDict: [String: String] = [:]) {
        if elementName == "sparkle:shortVersionString" || qName == "sparkle:shortVersionString" { reading = true; text = "" }
        else if elementName == "sparkle:version" || qName == "sparkle:version" { readingBuild = true; text = "" }
    }
    func parser(_ parser: XMLParser, foundCharacters string: String) { if reading || readingBuild { text += string } }
    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
        if reading && (elementName == "sparkle:shortVersionString" || qName == "sparkle:shortVersionString") {
            shortVersion = text.trimmingCharacters(in: .whitespacesAndNewlines); reading = false
        } else if readingBuild && (elementName == "sparkle:version" || qName == "sparkle:version") {
            buildVersion = text.trimmingCharacters(in: .whitespacesAndNewlines); readingBuild = false
        }
    }
}


extension Notification.Name {
    static let pkAppPresentationPreferencesChanged = Notification.Name("pkAppPresentationPreferencesChanged")
}





private func languageValue(_ fr: String, _ en: String) -> String { PKLanguage.current == .fr ? fr : en }

private extension NSColor {
    convenience init?(hex: String) {
        guard let value = UInt64(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) else { return nil }
        self.init(srgbRed: CGFloat((value >> 16) & 255) / 255, green: CGFloat((value >> 8) & 255) / 255, blue: CGFloat(value & 255) / 255, alpha: 1)
    }
}

private func settingsHeader(_ title: String, _ subtitle: String, icon: String) -> some View {
    HStack(spacing: 12) {
        Image(systemName: icon).font(.system(size: 20)).frame(width: 42, height: 42).background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
        VStack(alignment: .leading, spacing: 3) { Text(title).font(.system(size: 21, weight: .bold)); Text(subtitle).font(.caption).foregroundStyle(.secondary) }
        Spacer()
    }.padding(.bottom, 4)
}

private func settingsCard<Content: View>(_ title: String, icon: String, @ViewBuilder content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 12) {
        Label(title, systemImage: icon).font(.headline)
        content()
    }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(nsColor: .separatorColor).opacity(0.6), lineWidth: 0.5))
}
