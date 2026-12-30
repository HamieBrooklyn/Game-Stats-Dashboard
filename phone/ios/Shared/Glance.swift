import Foundation

/// The last 24 hours in a few numbers (GET /v1/glance): one game's, or all of them together (id "all")
struct Numbers: Identifiable {
    var id, name: String
    var slot: Int
    var icon: String?
    /// Players online, a point per half hour. nil: the collector was off.
    var line: [Int?]
    var online: Int?
    var values: [Metric: Double]
}

struct Glance {
    static let path = "/v1/glance"
    var at: Date
    var all: Numbers
    var games: [Numbers]

    func find(_ id: String) -> Numbers? { id == "all" ? all : games.first { $0.id == id } }
    /// Most played first. The ones with no numbers yet are last.
    var ranked: [Numbers] { games.enumerated().sorted { ($0.element.online ?? -1, -$0.offset) > ($1.element.online ?? -1, -$1.offset) }.map(\.element) }

    private struct Sent: Decodable {
        var id, name: String?
        var slot: Int?
        var icon: String?
        var online: Int?
        var players, newPlayers, robux, avgSession, d1: Double?
        var line: [Int?]?
        var at: Double?
        var games: [Sent]?

        func numbers(id: String, name: String, slot: Int) -> Numbers {
            let pairs: [(Metric, Double?)] = [(.online, online.map(Double.init)), (.players, players), (.robux, robux), (.new, newPlayers), (.session, avgSession), (.d1, d1)]
            return Numbers(id: id, name: name, slot: slot, icon: icon, line: line ?? [], online: online, values: Dictionary(uniqueKeysWithValues: pairs.compactMap { pair in pair.1.map { (pair.0, $0) } }))
        }
    }

    init?(_ body: Data) {
        guard let sent = try? JSONDecoder().decode(Sent.self, from: body), let at = sent.at, let games = sent.games else { return nil }
        self.at = Date(timeIntervalSince1970: at)
        all = sent.numbers(id: "all", name: "All games", slot: 0)
        self.games = games.compactMap { game in game.id.map { game.numbers(id: $0, name: game.name ?? $0, slot: game.slot ?? 1) } }
    }
}

/// The numbers a widget can show
enum Metric: String, CaseIterable, Sendable {
    case online, players, robux, new, session, d1

    var label: String {
        switch self {
        case .online: "Playing now"
        case .players: "Players"
        case .robux: "Robux"
        case .new: "New players"
        case .session: "Avg. session"
        case .d1: "Back next day"
        }
    }

    func of(_ numbers: Numbers?) -> String {
        guard let value = numbers?.values[self] else { return "–" }
        switch self {
        case .d1: return String(format: "%.1f%%", value * 100)
        case .session:
            let seconds = Int(value.rounded())
            return seconds < 3600 ? "\(seconds / 60)m \(seconds % 60)s" : "\(seconds / 3600)h \(seconds % 3600 / 60)m"
        default: return short(Int(value))
        }
    }
}

/// 0, 9,999, 12.3k, 123k, 1.2M: never more than there are
func short(_ count: Int) -> String {
    if count < 10_000 { return full(count) }
    let (unit, mark) = count < 1_000_000 ? (1_000, "k") : (1_000_000, "M")
    let (whole, tenth) = (count / unit, count % unit * 10 / unit)
    return whole < 100 && tenth > 0 ? "\(whole).\(tenth)\(mark)" : "\(whole)\(mark)"
}

func full(_ count: Int) -> String { count.formatted(.number.locale(Locale(identifier: "en_US"))) }
