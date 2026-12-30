import AppIntents
import SwiftUI
import WidgetKit

@main struct Widgets: WidgetBundle {
    var body: some Widget {
        PlayingWidget()
        NumbersWidget()
        GamesWidget()
        if #available(iOS 18, *) { CountControl() }
    }
}

// MARK: What someone can choose (hold the widget, Edit Widget)

struct GameChoice: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Game"
    static let defaultQuery = Games()
    static let all = GameChoice(id: "all", name: "All games")
    var id: String // (each on its own line: what reads these for the phone can't take two on one)
    var name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

    struct Games: EntityQuery {
        private func list() async -> [GameChoice] {
            Stats.server.lookAgain()
            if Stats.glance() == nil { await Stats.server.freshen(Glance.path, tell: false) }
            return [.all] + (Stats.glance()?.ranked ?? []).map { GameChoice(id: $0.id, name: $0.name) }
        }
        // (one that isn't in the list just now stays chosen: a phone that's offline knows no names)
        func entities(for ids: [String]) async throws -> [GameChoice] { let all = await list(); return ids.map { id in all.first { $0.id == id } ?? GameChoice(id: id, name: id) } }
        func suggestedEntities() async throws -> [GameChoice] { await list() }
        func defaultResult() async -> GameChoice? { .all }
    }
}

enum LookChoice: String, AppEnum {
    case auto, light, dark, colour
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Look"
    static let caseDisplayRepresentations: [LookChoice: DisplayRepresentation] = [.auto: "Automatic", .light: "Light", .dark: "Dark", .colour: "Game's colour"]
    var style: Style { Style(rawValue: rawValue) ?? .auto }
}

enum MetricChoice: String, AppEnum {
    case online, players, robux, new, session, d1
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Number"
    static let caseDisplayRepresentations: [MetricChoice: DisplayRepresentation] = [.online: "Playing now", .players: "Players, 24 hours", .robux: "Robux, 24 hours", .new: "New players, 24 hours", .session: "Average session", .d1: "Back next day"]
    var metric: Metric { Metric(rawValue: rawValue) ?? .online }
}

struct PlayingIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Playing now"
    @Parameter(title: "Game") var game: GameChoice?
    @Parameter(title: "Look", default: .auto) var look: LookChoice
    @Parameter(title: "Line of the last 24 hours", default: true) var line: Bool
}

struct NumbersIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Numbers"
    @Parameter(title: "Game") var game: GameChoice?
    @Parameter(title: "First number", default: .online) var first: MetricChoice
    @Parameter(title: "Second number", default: .players) var second: MetricChoice
    @Parameter(title: "Third number", default: .robux) var third: MetricChoice
    @Parameter(title: "Fourth number", default: .new) var fourth: MetricChoice
    @Parameter(title: "Look", default: .auto) var look: LookChoice
    @Parameter(title: "Line of the last 24 hours", default: true) var line: Bool
}

struct GamesIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Game list"
    @Parameter(title: "Look", default: .auto) var look: LookChoice
    @Parameter(title: "Lines of the last 24 hours", default: true) var line: Bool
}

// MARK: Getting the numbers

struct Entry<Intent: WidgetConfigurationIntent>: TimelineEntry {
    var date: Date
    var glance: Glance?
    var signedIn: Bool
    var intent: Intent
}

struct Provider<Intent: WidgetConfigurationIntent>: AppIntentTimelineProvider {
    private func entry(_ intent: Intent) -> Entry<Intent> { Entry(date: .now, glance: Stats.glance(), signedIn: Stats.server.session != nil, intent: intent) }

    func placeholder(in context: Context) -> Entry<Intent> { Entry(date: .now, glance: .sample, signedIn: true, intent: Intent()) }

    func snapshot(for intent: Intent, in context: Context) async -> Entry<Intent> {
        Stats.server.lookAgain()
        let now = entry(intent)
        return now.glance == nil && context.isPreview ? placeholder(in: context) : now
    }

    func timeline(for intent: Intent, in context: Context) async -> Timeline<Entry<Intent>> {
        Stats.server.lookAgain()
        await Stats.server.renewed()
        // (nothing to ask for when the app or another widget just did)
        let reached = (Stats.server.saved(Glance.path)?.age ?? .max) < 20_000 ? true : await Stats.server.freshen(Glance.path, tell: false)
        if let glance = Stats.glance() { _ = await Stats.icons.fetch(glance.games.map(\.icon)) }
        // The phone decides in the end; this is as often as it lets a widget that's looked at
        return Timeline(entries: [entry(intent)], policy: .after(.now + (reached ? 15 : 5) * 60))
    }
}

extension Glance {
    /// For the list of widgets, before anybody's signed in
    static let sample: Glance = {
        let line: [Int] = (0..<49).map { step in
            let x = Double(step), day = 380 * sin(x / 7.6), hour = 60 * sin(x / 1.9)
            return Int(620 + day + hour)
        }
        func game(_ id: String, _ name: String, _ slot: Int, _ share: Double) -> [String: Any] {
            ["id": id, "name": name, "slot": slot, "online": Int(1248 * share), "players": 36_400 * share, "robux": 52_100 * share, "newPlayers": 9_310 * share, "avgSession": 761, "d1": 0.121, "line": line.map { Int(Double($0) * share) }]
        }
        var all = game("all", "All games", 0, 1)
        all["at"] = Date.now.timeIntervalSince1970
        all["games"] = [game("1", "Your first game", 1, 0.65), game("2", "Another one", 3, 0.24), game("3", "And one more", 2, 0.11)]
        return Glance((try? JSONSerialization.data(withJSONObject: all)) ?? Data())!
    }()
}

// MARK: The widgets

/// What's there instead of numbers when there are none
private struct Without: View {
    var signedIn: Bool
    var gone: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Mark().frame(width: 26, height: 26)
            Text(!signedIn ? "Open the app and sign in" : gone ? "This game is gone. Hold the widget to change it." : "Can't reach your stats").font(.mona(13, 560, most: 1.2)).foregroundStyle(Look.ink.color)
        }
        .padding(14).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct Filled<Face: View>: View {
    var style: Style
    var slot = 0
    @ViewBuilder var face: (CGSize) -> Face
    var body: some View { GeometryReader { face($0.size) }.containerBackground(for: .widget) { Back(style: style, slot: slot) } }
}

struct PlayingWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "playing", intent: PlayingIntent.self, provider: Provider<PlayingIntent>()) { Playing(entry: $0) }
            .configurationDisplayName("Playing now").description("Players online, with the last 24 hours as a line.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
            .contentMarginsDisabled()
    }
}

private struct Playing: View {
    let entry: Entry<PlayingIntent>
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let id = entry.intent.game?.id ?? "all"
        let numbers = entry.glance?.find(id)
        Group {
            switch family {
            case .accessoryInline: Label("\(numbers?.online.map(short) ?? "–") playing", systemImage: "person.2.fill").containerBackground(.clear, for: .widget)
            case .accessoryCircular:
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Image(systemName: "person.2.fill").font(.system(size: 11))
                        Text(numbers?.online.map(short) ?? "–").font(.mona(19, 700, 104, most: 1)).lineLimit(1).minimumScaleFactor(0.5).widgetAccentable()
                    }
                    .padding(5)
                }
                .containerBackground(.clear, for: .widget)
            case .accessoryRectangular:
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(numbers?.online.map(short) ?? "–").font(.mona(20, 700, 108, most: 1)).widgetAccentable()
                        Text(id == "all" ? "playing" : numbers?.name ?? "playing").font(.mona(12.5, 560, most: 1)).lineLimit(1)
                    }
                    if entry.intent.line { LineView(values: numbers?.line ?? [], color: .primary, stroke: 1.75) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .containerBackground(.clear, for: .widget)
            default:
                Filled(style: numbers == nil ? .auto : entry.intent.look.style, slot: numbers?.slot ?? 0) { size in
                    if let glance = entry.glance, let numbers { PlayingFace(numbers: numbers, at: glance.at, style: entry.intent.look.style, line: entry.intent.line, size: size) }
                    else { Without(signedIn: entry.signedIn, gone: entry.glance != nil) }
                }
            }
        }
        .widgetURL(link(id))
    }
}

struct NumbersWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "numbers", intent: NumbersIntent.self, provider: Provider<NumbersIntent>()) { entry in
            let intent = entry.intent, id = intent.game?.id ?? "all"
            let numbers = entry.glance?.find(id)
            Filled(style: numbers == nil ? .auto : intent.look.style, slot: numbers?.slot ?? 0) { size in
                if let glance = entry.glance, let numbers {
                    NumbersFace(numbers: numbers, at: glance.at, metrics: [intent.first, intent.second, intent.third, intent.fourth].map(\.metric), style: intent.look.style, line: intent.line, size: size)
                } else { Without(signedIn: entry.signedIn, gone: entry.glance != nil) }
            }
            .widgetURL(link(id))
        }
        .configurationDisplayName("Numbers").description("The numbers you pick, for one game or all of them.")
        .supportedFamilies([.systemSmall, .systemMedium])
        .contentMarginsDisabled()
    }
}

struct GamesWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "games", intent: GamesIntent.self, provider: Provider<GamesIntent>()) { entry in
            Filled(style: entry.glance == nil ? .auto : entry.intent.look.style) { size in
                if let glance = entry.glance { GamesFace(glance: glance, style: entry.intent.look.style, line: entry.intent.line, size: size) }
                else { Without(signedIn: entry.signedIn, gone: false) }
            }
            .widgetURL(link("all"))
        }
        .configurationDisplayName("Game list").description("Every game with who's playing it, most played first.")
        .supportedFamilies([.systemMedium, .systemLarge, .systemExtraLarge])
        .contentMarginsDisabled()
    }
}

/// Who's playing, in Control Center, on the Lock Screen or behind the Action button
@available(iOS 18, *)
struct CountControl: ControlWidget {
    struct Count: ControlValueProvider {
        var previewValue: Int? { 1248 }
        func currentValue() async throws -> Int? {
            Stats.server.lookAgain()
            await Stats.server.freshen(Glance.path, tell: false)
            return Stats.glance()?.all.online
        }
    }
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "count", provider: Count()) { online in
            ControlWidgetButton(action: OpenStats()) { Label(online.map { "\(full($0)) playing" } ?? "Game Stats", systemImage: "person.2.fill") }
        }
        .displayName("Playing now").description("Players online in all your games. Opens Game Stats.")
    }
}
