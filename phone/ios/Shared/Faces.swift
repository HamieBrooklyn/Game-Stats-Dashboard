import SwiftUI
import WidgetKit

/// How a widget looks. Also drawn in the app (More, Widgets), so these know nothing of where they are.
enum Style: String, Sendable { case auto, light, dark, colour }

/// The colours of one widget
struct Paint {
    var back, ink, ink2: Color
    var line: (Int) -> Color
    var block: Color?

    init(_ style: Style, slot: Int, scheme: ColorScheme) {
        if style == .colour {
            back = Color((slot > 0 ? Look.game(slot) : Look.ink).ui(false))
            (ink, ink2, line, block) = (.white, .white.opacity(0.8), { _ in .white }, .white)
        } else {
            let scheme: ColorScheme = style == .light ? .light : style == .dark ? .dark : scheme
            back = Look.plate.of(scheme)
            (ink, ink2, line) = (Look.ink.of(scheme), Look.ink2.of(scheme), { Look.game($0).of(scheme) })
        }
    }
}

/// The first line of every one: whose numbers, from when, and the button that gets new ones
private struct Head: View {
    var title: String
    var numbers: Numbers
    var at: Date
    var paint: Paint
    var wide: Bool
    var body: some View {
        HStack(spacing: 6) {
            GameIcon(numbers: numbers, side: 19, block: paint.block)
            Text(title).font(.mona(13, 620, most: 1.2)).foregroundStyle(paint.ink).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
            if wide { Text(at, style: .time).font(.mona(11.5, most: 1.2)).foregroundStyle(paint.ink2) }
            Button(intent: RefreshIntent()) { Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .bold)).foregroundStyle(paint.ink2).frame(width: 26, height: 26).contentShape(.rect) }
                .buttonStyle(.plain).padding(-4).accessibilityLabel("Update now")
        }
    }
}

struct PlayingFace: View {
    var numbers: Numbers
    var at: Date
    var style: Style
    var line: Bool
    var size: CGSize
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let paint = Paint(style, slot: numbers.slot, scheme: scheme)
        VStack(alignment: .leading, spacing: 0) {
            Head(title: numbers.name, numbers: numbers, at: at, paint: paint, wide: size.width > 230)
            Text(numbers.online.map(full) ?? "–").font(.mona(size.width > 230 ? 44 : 38, 680, 114, most: 1.1)).foregroundStyle(paint.ink).lineLimit(1).minimumScaleFactor(0.5)
                .contentTransition(.numericText()).widgetAccentable().padding(.top, 4)
            (size.width > 230 ? Text("playing now") : Text("playing, \(at, style: .time)")).font(.mona(12, most: 1.2)).foregroundStyle(paint.ink2).lineLimit(1)
            if line { LineView(values: numbers.line, color: paint.line(numbers.slot)).widgetAccentable().padding(.top, 8) } else { Spacer(minLength: 0) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct NumbersFace: View {
    var numbers: Numbers
    var at: Date
    var metrics: [Metric]
    var style: Style
    var line: Bool
    var size: CGSize
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let paint = Paint(style, slot: numbers.slot, scheme: scheme)
        let across = size.width > 230 ? 4 : 2
        VStack(alignment: .leading, spacing: 0) {
            Head(title: numbers.name, numbers: numbers, at: at, paint: paint, wide: size.width > 230)
            VStack(alignment: .leading, spacing: 9) {
                ForEach(Array(stride(from: 0, to: metrics.count, by: across)), id: \.self) { start in
                    HStack(spacing: 6) {
                        ForEach(Array(metrics[start..<min(start + across, metrics.count)].enumerated()), id: \.offset) { _, metric in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(metric.of(numbers)).font(.mona(20, 660, 108, most: 1.15)).foregroundStyle(paint.ink).lineLimit(1).minimumScaleFactor(0.6).widgetAccentable()
                                Text(metric.label).font(.mona(11, most: 1.15)).foregroundStyle(paint.ink2).lineLimit(1).minimumScaleFactor(0.75)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .padding(.top, 9)
            // (a small one is full with its four numbers)
            if line && across == 4 { LineView(values: numbers.line, color: paint.line(numbers.slot)).widgetAccentable().padding(.top, 10) } else { Spacer(minLength: 0) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct GamesFace: View {
    var glance: Glance
    var style: Style
    var line: Bool
    var size: CGSize
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let paint = Paint(style, slot: 0, scheme: scheme)
        let room = max(1, min(12, Int((size.height - 28 - 24) / 33)))
        VStack(alignment: .leading, spacing: 0) {
            Head(title: "\(glance.all.online.map(full) ?? "–") playing now", numbers: glance.all, at: glance.at, paint: paint, wide: true)
            VStack(spacing: 0) {
                ForEach(glance.ranked.prefix(room)) { game in
                    Link(destination: link(game.id)) {
                        HStack(spacing: 9) {
                            GameIcon(numbers: game, side: 23, block: paint.block)
                            Text(game.name).font(.mona(13.5, 520, most: 1.15)).foregroundStyle(paint.ink).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                            if line { LineView(values: game.line, color: paint.line(game.slot), stroke: 1.5).frame(width: 52, height: 18) }
                            Text(game.online.map(short) ?? "–").font(.mona(15, 660, 108, most: 1.15)).foregroundStyle(paint.ink).frame(minWidth: 38, alignment: .trailing).widgetAccentable()
                        }
                        .frame(height: 33)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 4)
            Spacer(minLength: 0)
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

func link(_ game: String) -> URL { URL(string: "gamestats://game/\(game.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "all")") ?? URL(string: "gamestats://game/all")! }

/// What's behind a face: the phone puts it there in a widget, the app by itself
struct Back: View {
    var style: Style
    var slot: Int
    @Environment(\.colorScheme) private var scheme
    var body: some View { Paint(style, slot: slot, scheme: scheme).back }
}
