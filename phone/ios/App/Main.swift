import SwiftUI

struct Main: View {
    let model: Model

    var body: some View {
        ZStack {
            Look.ground.color.ignoresSafeArea()
            if model.signedIn {
                Tabs(model: model, tab: model.tab, web: model.webUp > 0 ? model.web : nil)
                    .ignoresSafeArea()
                    .task { model.startWeb() } // once the first screen is up
            } else { SignIn(model: model) }
        }
        .sheet(item: Binding(get: { model.sheet }, set: { model.sheet = $0 })) { sheet in
            Group { if sheet == .more { More(model: model) } else { WidgetHelp(model: model) } }
                .preferredColorScheme(["light": .light, "dark": .dark][model.theme])
        }
    }
}

private struct SignIn: View {
    let model: Model
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Mark().frame(width: 64, height: 64)
                Text("See how your games are doing.").font(.mona(34, 700, 112)).padding(.top, 20)
                Text("Sign in with Roblox, then add your games. Your widgets start working too.").font(.mona(16)).foregroundStyle(Look.ink2.color).padding(.top, 10)
                if let problem = model.problem { Text(problem).font(.mona(14.5, 560)).foregroundStyle(Look.error.color).padding(.top, 16) }
                Button { model.signIn() } label: {
                    Text(model.signing ? "Signing in…" : "Sign in with Roblox").font(.mona(16.5, 650)).foregroundStyle(Look.plate.color)
                        .frame(maxWidth: .infinity, minHeight: 54).background(Look.ink.color, in: .rect(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain).disabled(model.signing).padding(.top, 26).accessibilityIdentifier("sign-in")
            }
            .foregroundStyle(Look.ink.color)
            .frame(maxWidth: 480, alignment: .leading)
            .padding(28)
            .frame(maxWidth: .infinity)
            .containerRelativeFrame(.vertical)
        }
        .scrollBounceBehavior(.basedOnSize)
    }
}

/// The other pages, the widgets, signing out
private struct More: View {
    let model: Model
    @State private var leaving = false
    private static let names = ["home": "Roblox Home", "ai": "AI", "setup": "Add a game"]
    private static let icons = [
        "funnels": "line.3.horizontal.decrease", "home": "house", "ads": "megaphone", "audience": "person.3", "icons": "photo", "feedback": "bubble.left", "people": "person.crop.circle", "ai": "sparkles",
        "plans": "rectangle.on.rectangle", "trends": "chart.line.uptrend.xyaxis", "setup": "plus",
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(model.page.pages.filter { !["overview", "live", "money"].contains($0) } + ["setup"], id: \.self) { page in
                    item(More.names[page] ?? page.capitalized, More.icons[page] ?? "square") { model.choose(page: page) }.accessibilityIdentifier("page-\(page)")
                }
                Look.line.color.frame(height: 1).padding(.vertical, 6)
                item("Widgets", "square.grid.2x2") { model.sheet = .widgets }
                item("Sign out", "rectangle.portrait.and.arrow.right", Look.error) { leaving = true }
            }
            .padding(.horizontal, 10).padding(.top, 22)
        }
        .presentationBackground(under: Look.plate)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .confirmationDialog("Sign out of Game Stats?", isPresented: $leaving, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { model.signOut() }
        } message: { Text("Your widgets stop showing numbers until you sign in again.") }
    }

    private func item(_ label: String, _ icon: String, _ tone: Tone = Look.ink, run: @escaping () -> Void) -> some View {
        Button(action: run) {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.system(size: 18, weight: .medium)).frame(width: 28)
                Text(label).font(.mona(16.5, 560))
            }
            .foregroundStyle(tone.color).padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// An app can't put a widget on an iPhone's screen by itself: what there is, and how to add it
private struct WidgetHelp: View {
    let model: Model
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Text("Widgets").font(.mona(26, 700, 112))
                if let glance = model.glance {
                    ScrollView(.horizontal) {
                        HStack(spacing: 12) {
                            sample("Playing now", 158, .colour, (glance.ranked.first ?? glance.all).slot) { PlayingFace(numbers: glance.ranked.first ?? glance.all, at: glance.at, style: .colour, line: true, size: CGSize(width: 158, height: 158)) }
                            sample("Numbers", 338, .auto) { NumbersFace(numbers: glance.all, at: glance.at, metrics: [.online, .players, .robux, .new], style: .auto, line: true, size: CGSize(width: 338, height: 158)) }
                            sample("Game list", 338, .dark) { GamesFace(glance: glance, style: .dark, line: true, size: CGSize(width: 338, height: 158)) }
                        }
                    }
                    .scrollIndicators(.hidden).scrollClipDisabled()
                }
                steps("On the Home Screen", ["Hold an empty place until the apps shake.", "Press Edit, then Add Widget, and find Game Stats.", "Hold the widget and press Edit Widget to choose the game, the numbers and the look."])
                steps("On the Lock Screen", ["Hold the Lock Screen and press Customize.", "Press the row under the clock and find Game Stats."])
                steps("In Control Center", ["Open it, press + and Add a Control, and find Game Stats."])
                Text("The iPhone decides when a widget is updated, mostly every 15 to 60 minutes. Press the arrow on one to update it now.").font(.mona(13.5)).foregroundStyle(Look.ink2.color)
            }
            .foregroundStyle(Look.ink.color)
            .padding(20).padding(.top, 10)
        }
        .background(Look.ground.color)
        .presentationDragIndicator(.visible)
    }

    private func sample(_ name: String, _ width: CGFloat, _ style: Style, _ slot: Int = 0, @ViewBuilder _ face: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            face().frame(width: width, height: 158).background(Back(style: style, slot: slot)).clipShape(.rect(cornerRadius: 24, style: .continuous)).allowsHitTesting(false)
            Text(name).font(.mona(13, 560)).foregroundStyle(Look.ink2.color).padding(.leading, 4)
        }
    }

    private func steps(_ title: String, _ steps: [String]) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).font(.mona(16, 650, 104))
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: 9) { Text("\(index + 1)").font(.mona(14.5, 650)).foregroundStyle(Look.ink2.color); Text(step).font(.mona(14.5)) }
            }
        }
    }
}

private extension View {
    /// Glass from iOS 26 on (the system's own, so nothing is put behind it); a plain colour before
    @ViewBuilder func presentationBackground(under tone: Tone) -> some View {
        if #available(iOS 26, *) { self } else { background(tone.color) }
    }
}
