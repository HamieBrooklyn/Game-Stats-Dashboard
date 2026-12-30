import UIKit

/// What the app and its widgets share: the collector, and the folder both can open
enum Stats {
    static let home = Bundle.main.object(forInfoDictionaryKey: "StatsHome") as? String ?? "https://stats.pokepon.org"
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    static let isWidget = Bundle.main.bundlePath.hasSuffix(".appex")

    /// The group both are in. (AltStore and SideStore give it another name when they sign the app, and say which.)
    static let folder: URL = {
        let groups = (Bundle.main.object(forInfoDictionaryKey: "ALTAppGroups") as? [String] ?? []) + [Bundle.main.object(forInfoDictionaryKey: "StatsGroup") as? String ?? "group.org.pokepon.stats"]
        let shared = groups.lazy.compactMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }.first
        var folder = (shared ?? URL.applicationSupportDirectory).appending(path: "stats")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        return folder
    }()

    static let server: Server = {
        let bundle = Bundle.main.bundleURL
        let built = (try? Bundle.main.executableURL?.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
        return Server(home: home, dir: folder, builtAt: built, bundled: Site(version: "bundled", home: bundle.appending(path: "site")), http: Wire.send)
    }()

    static let icons = Icons(dir: folder.appending(path: "icons"))
    static func glance() -> Glance? { server.saved(Glance.path).flatMap { Glance($0.body) } }
}

/// The phone's own network stack: HTTP/3, so a phone that's just woken up asks and is answered in one go
private enum Wire {
    private final class Stay: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
    }
    private static let session: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.urlCache = nil
        settings.httpCookieStorage = nil
        settings.timeoutIntervalForRequest = Stats.isWidget ? 12 : 30
        settings.httpAdditionalHeaders = ["User-Agent": "GameStats/\(Stats.version) iOS"]
        return URLSession(configuration: settings, delegate: Stay(), delegateQueue: nil)
    }()

    static let send: Http = { home, asked in
        guard let url = URL(string: home + asked.path) else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpMethod = asked.method
        request.httpBody = asked.body
        request.assumesHTTP3Capable = url.scheme == "https"
        for (name, value) in asked.headers { request.setValue(value, forHTTPHeaderField: name) }
        let (body, response) = try await session.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        var headers: [String: String] = [:]
        for case let (name as String, value as String) in response.allHeaderFields { headers[name.lowercased()] = value }
        return Reply(status: response.statusCode, headers: headers, body: body)
    }
}

/// The games' icons, from Roblox, kept small on the phone. A game with a new icon has a new address.
final class Icons: @unchecked Sendable {
    private let dir: URL
    private let near = NSCache<NSString, UIImage>()
    init(dir: URL) { self.dir = dir }

    private func file(_ url: String) -> URL { dir.appending(path: "\(hex(Data(url.utf8)).prefix(32)).png") }

    func get(_ url: String?) -> UIImage? {
        guard let url else { return nil }
        if let image = near.object(forKey: url as NSString) { return image }
        guard let image = UIImage(contentsOfFile: file(url).path) else { return nil }
        near.setObject(image, forKey: url as NSString)
        return image
    }

    /// Gets the ones that aren't here. True: there's something new to draw.
    func fetch(_ urls: [String?]) async -> Bool {
        let missing = Set(urls.compactMap { $0 }).filter { get($0) == nil }
        return await withTaskGroup(of: Bool.self) { group in
            for url in missing { group.addTask { await self.fetch(url) } }
            return await group.reduce(false) { $0 || $1 }
        }
    }

    private func fetch(_ url: String) async -> Bool {
        guard let address = URL(string: url), address.scheme == "https", address.host()?.hasSuffix(".rbxcdn.com") == true,
              let (data, _) = try? await URLSession.shared.data(for: URLRequest(url: address, timeoutInterval: 8)),
              let image = await UIImage(data: data)?.byPreparingThumbnail(ofSize: CGSize(width: 128, height: 128)), let small = image.pngData() else { return false }
        try? write(small, to: file(url))
        near.setObject(image, forKey: url as NSString)
        return true
    }
}
