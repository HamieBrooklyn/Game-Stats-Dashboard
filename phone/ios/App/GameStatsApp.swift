import SwiftUI
import WidgetKit

/// The first screen and the bar under it are the phone's own, so they're there at once. The dashboard's pages are loaded
/// behind them as soon as the first screen is up.
@main struct GameStatsApp: App {
    @State private var model = Model()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            Main(model: model)
                .preferredColorScheme(["light": .light, "dark": .dark][model.theme])
                .onOpenURL(perform: model.open)
                .onChange(of: phase, initial: true) { model.phase(phase) }
        }
    }
}

enum Tab: String, CaseIterable {
    case now, overview, live, money, more
    var label: String { rawValue.capitalized }
    var icon: String {
        switch self {
        case .now: "person.2.fill"
        case .overview: "chart.bar.fill"
        case .live: "waveform.path.ecg"
        case .money: "hexagon.fill"
        case .more: "ellipsis"
        }
    }
}

/// What a page says about itself (tellPhone in site/assets/native.js)
struct Page: Codable, Equatable {
    var page = "", game = "all"
    var pages: [String] = []
    var theme = "system"
}

@MainActor @Observable final class Model {
    let server = Stats.server
    var signedIn = Stats.server.session != nil
    var glance = Stats.glance()
    var offline = false
    var tab = Tab.now
    var page = Page()
    var theme = UserDefaults.standard.string(forKey: "theme") ?? "system"
    var problem: String?
    var signing = false
    var sheet: Sheet?
    @ObservationIgnored private(set) var web: Web?
    var webUp = 0 // a new one was made: the view takes it
    @ObservationIgnored private var game = "all"
    @ObservationIgnored private var ticking: Task<Void, Never>?
    @ObservationIgnored private var signer: Signer?
    @ObservationIgnored private var active = false

    enum Sheet: String, Identifiable { case more, widgets; var id: String { rawValue } }

    init() {
        server.tell = { [weak self] news in Task { @MainActor in self?.heard(news) } }
    }

    func phase(_ phase: ScenePhase) {
        if phase == .background { WidgetCenter.shared.reloadAllTimelines() } // the widgets as fresh as what was just on the screen
        guard (phase == .active) != active else { return }
        active = phase == .active
        ticking?.cancel()
        guard active else { return }
        ticking = Task { [server] in
            Task.detached(priority: .utility) { await server.renewed(); await server.updateSite(); server.prune() }
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(for: .seconds(15)) // as often as the collector reads it
            }
        }
    }

    func refresh() async {
        guard signedIn else { return }
        let reached = await server.freshen(Glance.path, tell: false)
        guard signedIn else { return }
        offline = !reached
        glance = Stats.glance() ?? glance
        if let icons = glance?.games.map(\.icon), await Stats.icons.fetch(icons) { glance = Stats.glance() }
    }

    private func heard(_ news: News) {
        switch news {
        case .fresh(let path): web?.tell("fresh", path)
        case .offline: web?.tell("offline", "")
        case .site: web?.tell("site", "")
        case .signedOut: signedOut()
        }
    }

    // MARK: Where we are

    func startWeb(at path: String = "/overview") {
        guard web == nil, signedIn else { return }
        web = Web(model: self, at: path)
        webUp += 1
    }

    /// The page's process was ended (the phone needed the memory): a new one, on the same page
    func webGone() {
        web = nil
        startWeb(at: "/\(page.page.isEmpty ? "overview" : page.page)" + query(page.page))
    }

    private func query(_ page: String) -> String {
        guard game != "all", !["setup", "people", "ai", "plans", "trends"].contains(page) else { return "" }
        return "?game=\(game.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? game)"
    }

    func choose(_ next: Tab) {
        if next == .more { sheet = .more; return }
        if next == .now { game = "all"; tab = .now; Task { await refresh() } } else { choose(page: next.rawValue, tab: next) }
    }
    func choose(page name: String, tab next: Tab = .more, game: String? = nil) {
        if let game { self.game = game }
        sheet = nil
        tab = next
        let path = "/\(name)" + query(name)
        if web == nil { startWeb(at: path) } else { web?.go(path) }
    }

    func said(_ page: Page) {
        self.page = page
        if page.theme != theme { theme = page.theme; UserDefaults.standard.set(theme, forKey: "theme") }
        guard tab != .now else { return }
        game = page.game
        tab = Tab(rawValue: page.page) ?? .more
    }

    /// A widget that was pressed: gamestats://game/<id>
    func open(_ url: URL) {
        guard signedIn, url.scheme == "gamestats", url.host() == "game" else { return }
        let id = url.lastPathComponent
        if id == "all" || id == "/" { sheet = nil; choose(.now) } else { choose(page: "overview", tab: .overview, game: id) }
    }

    // MARK: Signing in and out

    func signIn() {
        guard !signing else { return }
        (signing, problem) = (true, nil)
        let start = server.startSignIn()
        signer = Signer()
        Task {
            let error = switch await signer!.browse(start.address) {
            case .success(let back): await start.finish(back)
            case .failure(let error): error == .cancelled ? "" : "failed"
            }
            signing = false
            guard let error else {
                signedIn = true
                await refresh()
                startWeb()
                WidgetCenter.shared.reloadAllTimelines()
                return
            }
            problem = error.isEmpty ? nil : Model.why[error] ?? Model.why["failed"]
        }
    }
    func signOut() { server.signOut(); signedOut() }
    func signedOut() {
        guard server.session == nil, signedIn else { return }
        (signedIn, glance, web, tab, page, game, sheet, offline) = (false, nil, nil, .now, Page(), "all", nil, false)
        Web.forget()
        WidgetCenter.shared.reloadAllTimelines()
    }

    private static let why = [
        "denied": "Roblox sign-in was cancelled.", "expired": "That sign-in took too long. Try again.",
        "no_invite": "Only invited people can sign in right now. Ask the owner for an invite link.",
        "blocked": "This Roblox account was removed from the dashboard. Only the owner can let it back in.",
        "offline": "Can't reach the collector. Is the phone online?", "busy": "Too many tries. Wait 15 minutes.",
        "failed": "Roblox sign-in didn't work. Try again in a minute.",
    ]
}
