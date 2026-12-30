import SwiftUI

/// The first screen: who's playing now, over all games and in each. Drawn from what's saved before anything is asked.
struct NowView: View {
    let model: Model

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                head.padding(.horizontal, 6)
                LazyVStack(spacing: 6) {
                    ForEach(model.glance?.ranked ?? []) { game in
                        Button { model.choose(page: "overview", tab: .overview, game: game.id) } label: { Row(game: game) }.buttonStyle(Press())
                    }
                }
                .padding(.top, 20)
            }
            .padding(.horizontal, 12).padding(.top, 8).padding(.bottom, 20)
            .frame(maxWidth: 720).frame(maxWidth: .infinity)
        }
        .scrollIndicators(.hidden)
        .background(Look.ground.color)
        .refreshable { await model.refresh() }
        .foregroundStyle(Look.ink.color)
    }

    private var all: Numbers? { model.glance?.all }
    private var state: String {
        guard let at = model.glance?.at.formatted(date: .omitted, time: .shortened) else { return model.offline ? "Can't reach the collector" : "Loading…" }
        return model.offline ? "Offline, from \(at)" : "Updated \(at)"
    }

    private var head: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Playing now").font(.mona(16, 620, 104))
                Spacer()
                Text(state).font(.mona(13)).foregroundStyle((model.offline ? Look.error : Look.ink2).color)
            }
            .frame(minHeight: 36)
            Text(all?.online.map(full) ?? "–").font(.mona(68, 680, 116, most: 1.2)).lineLimit(1).minimumScaleFactor(0.5)
                .contentTransition(.numericText()).animation(.default, value: all?.online)
                .accessibilityLabel("\(all?.online.map(full) ?? "–") playing now").accessibilityIdentifier("total")
            LineView(values: all?.line ?? [], color: Look.ink.color, stroke: 2.5).frame(height: 96).padding(.top, 6)
            HStack { Text("24 hours ago"); Spacer(); Text("Now") }.font(.mona(12)).foregroundStyle(Look.ink2.color).padding(.top, 5)
            HStack(alignment: .top) {
                ForEach([Metric.players, .new, .robux], id: \.self) { metric in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(metric.of(all)).font(.mona(21, 640, 112))
                        Text("\(metric.label), 24h").font(.mona(12.5)).foregroundStyle(Look.ink2.color)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 18)
        }
    }

    private struct Row: View {
        let game: Numbers
        var body: some View {
            HStack(spacing: 12) {
                GameIcon(numbers: game, side: 44)
                VStack(alignment: .leading, spacing: 3) {
                    Text(game.name).font(.mona(16, 620)).lineLimit(2).multilineTextAlignment(.leading)
                    Text(about).font(.mona(12.5)).foregroundStyle(Look.ink2.color).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                LineView(values: game.line, color: Look.game(game.slot).color, stroke: 1.75, area: false).frame(width: 64, height: 28)
                Text(game.online.map(short) ?? "–").font(.mona(22, 660, 112, most: 1.25)).lineLimit(1).minimumScaleFactor(0.6).frame(width: 60, alignment: .trailing)
            }
            .padding(.horizontal, 12).padding(.vertical, 12)
            .background(Look.plate.color, in: .rect(cornerRadius: 12, style: .continuous))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(game.name): \(game.online.map(full) ?? "–") playing now. \(about) in 24 hours.")
        }
        private var about: String { game.values[.players] == nil ? "No numbers yet" : "\(Metric.players.of(game)) players, R$ \(Metric.robux.of(game))" }
    }

    private struct Press: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
    }
}
