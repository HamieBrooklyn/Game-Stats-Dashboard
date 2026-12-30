import CryptoKit
import Foundation

/// An answer of the collector's. at: when it last said this is how it is, in ms.
struct Answer {
    var etag: String
    var at: Int
    var body: Data
    var age: Int { Date.ms - at }
}

extension Date { static var ms: Int { Int(Date().timeIntervalSince1970 * 1000) } }

func hex(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

/// Whole or not at all, and readable while the phone is locked (a widget is drawn then too), but not before it was first unlocked
func write(_ data: Data, to file: URL) throws {
    try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
}

/// The last answers, kept on the phone, so a page or a widget shows its numbers at once and brings them up to date after.
/// One file per path: a line of JSON (path, etag, when), then the answer as it came. Signing out empties it.
struct Saved {
    let dir: URL
    private struct Head: Codable { var path, etag: String; var at: Int }

    private func file(_ path: String) -> URL { dir.appending(path: String(hex(Data(path.utf8)).prefix(32))) }

    func get(_ path: String) -> Answer? {
        guard let bytes = try? Data(contentsOf: file(path)), let end = bytes.firstIndex(of: 10),
              let head = try? JSONDecoder().decode(Head.self, from: bytes[..<end]), head.path == path else { return nil }
        return Answer(etag: head.etag, at: head.at, body: Data(bytes[(end + 1)...]))
    }

    func put(_ path: String, etag: String, body: Data, at: Int = Date.ms) {
        guard let head = try? JSONEncoder().encode(Head(path: path, etag: etag, at: at)) else { return }
        try? write(head + [10] + body, to: file(path)) // (a full phone only makes it slower)
    }

    func clear() { try? FileManager.default.removeItem(at: dir) }

    /// Two weeks, and 400 answers at most
    func prune() {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let dated = files.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
        for (index, (file, date)) in dated.sorted(by: { $0.1 > $1.1 }).enumerated() where index >= 400 || date.timeIntervalSinceNow < -14 * 86400 {
            try? FileManager.default.removeItem(at: file)
        }
    }
}
