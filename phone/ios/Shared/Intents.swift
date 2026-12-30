import AppIntents
import WidgetKit

/// The arrow on a widget. The widget is drawn again by itself when this is done.
struct RefreshIntent: AppIntent {
    static let title: LocalizedStringResource = "Update Game Stats"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult {
        Stats.server.lookAgain()
        await Stats.server.freshen(Glance.path, tell: false)
        WidgetCenter.shared.reloadAllTimelines() // (the others show the same numbers)
        return .result()
    }
}

/// From Control Center, the Action button or Siri
struct OpenStats: AppIntent {
    static let title: LocalizedStringResource = "Open Game Stats"
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { .result() }
}

struct WhosPlaying: AppIntent {
    static let title: LocalizedStringResource = "Who's playing now"
    static let description = IntentDescription("Says how many people are in your games.")
    func perform() async throws -> some IntentResult & ReturnsValue<Int> & ProvidesDialog {
        Stats.server.lookAgain()
        await Stats.server.renewed()
        await Stats.server.freshen(Glance.path, tell: false)
        guard let glance = Stats.glance(), let online = glance.all.online else { return .result(value: 0, dialog: "I can't tell right now. Open Game Stats and see if you're signed in.") }
        let top = glance.ranked.prefix(3).filter { ($0.online ?? 0) > 0 }.map { "\($0.name) \(full($0.online ?? 0))" }
        return .result(value: online, dialog: "\(full(online)) playing now\(top.isEmpty ? "" : ": \(top.joined(separator: ", "))").")
    }
}
