import Foundation

/// The dashboard's own files. The app comes with the ones it was built with; after that it keeps up with the collector's
/// (GET /app/site.json), so a change to the site reaches the app without a new version of it.
struct Site {
    struct File: Codable { var name, from, sha256: String }
    struct Listing: Codable {
        var version: String
        var files: [File]
        /// Only index.html and plain names in assets/: nothing the collector sends is ever written anywhere else
        var isSound: Bool {
            Site.plain(version) && files.count < 1000 && files.contains { $0.name == "index.html" } && files.allSatisfy {
                $0.from.hasPrefix("/") && ($0.name == "index.html" || ($0.name.hasPrefix("assets/") && Site.plain(String($0.name.dropFirst(7)))))
            }
        }
    }

    var version: String
    var home: URL

    static func plain(_ text: String) -> Bool { text.wholeMatch(of: #/[A-Za-z0-9_\-][A-Za-z0-9_.\-]*/#) != nil }

    /// "/", "/assets/app.js" or "/assets-<version>/app.js": what's there and what kind it is
    func get(_ path: String) -> (body: Data, kind: String)? {
        var name = "index.html"
        if path != "/" && path != "/index.html" {
            let parts = path.dropFirst().split(separator: "/", omittingEmptySubsequences: false).map(String.init)
            guard parts.count == 2, parts[0] == "assets" || parts[0].hasPrefix("assets-"), Site.plain(parts[1]) else { return nil }
            name = "assets/\(parts[1])"
        }
        return read(name).map { ($0, Site.kind(name)) }
    }

    func read(_ name: String) -> Data? { try? Data(contentsOf: home.appending(path: name), options: .mappedIfSafe) }
    func having(_ file: File) -> Data? { read(file.name).flatMap { hex($0) == file.sha256 ? $0 : nil } }

    static func kind(_ name: String) -> String {
        switch name.split(separator: ".").last {
        case "html": "text/html; charset=utf-8"
        case "js": "text/javascript; charset=utf-8"
        case "css": "text/css; charset=utf-8"
        case "svg": "image/svg+xml"
        case "woff2": "font/woff2"
        case "webp": "image/webp"
        case "png": "image/png"
        default: "text/plain; charset=utf-8"
        }
    }

    /// The newest whole copy on the phone, or the one the app came with (also when the app was updated after that copy was made)
    static func open(_ dir: URL, builtAt: Date, bundled: Site) -> Site {
        let current = dir.appending(path: "current")
        guard let date = try? current.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, date > builtAt,
              let version = try? String(contentsOf: current, encoding: .utf8) else { return bundled }
        return at(dir, version) ?? bundled
    }

    static func at(_ dir: URL, _ version: String) -> Site? {
        let home = dir.appending(path: version)
        guard plain(version), let data = try? Data(contentsOf: home.appending(path: "site.json")),
              let listing = try? JSONDecoder().decode(Listing.self, from: data), listing.isSound,
              // (each was checked when it was written, whole or not at all: only whether it's there is asked at the start)
              listing.files.allSatisfy({ FileManager.default.fileExists(atPath: home.appending(path: $0.name).path) }) else { return nil }
        return Site(version: version, home: home)
    }

    /// Puts a whole new version on the phone and makes it the one to open; older ones go
    static func keep(_ dir: URL, _ listing: Listing, _ bodies: [String: Data]) throws -> Site? {
        let home = dir.appending(path: listing.version)
        for (name, body) in bodies { try write(body, to: home.appending(path: name)) }
        try write(JSONEncoder().encode(listing), to: home.appending(path: "site.json"))
        try write(Data(listing.version.utf8), to: dir.appending(path: "current"))
        for old in try FileManager.default.contentsOfDirectory(atPath: dir.path) where old != "current" && old != listing.version {
            try? FileManager.default.removeItem(at: dir.appending(path: old))
        }
        return at(dir, listing.version)
    }
}
