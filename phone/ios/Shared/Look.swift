import SwiftUI

/// A colour by day and by night: the dashboard's own (site/assets/styles.css)
struct Tone {
    var day, night: UInt32
    func of(_ scheme: ColorScheme) -> Color { Color(ui(scheme == .dark)) }
    func ui(_ dark: Bool) -> UIColor {
        let hex = dark ? night : day
        return UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
    /// Changes with the phone
    var color: Color { Color(ui) }
    var ui: UIColor { UIColor { self.ui($0.userInterfaceStyle == .dark) } }
}

enum Look {
    static let ground = Tone(day: 0xdfe3e6, night: 0x181b1f)
    static let plate = Tone(day: 0xffffff, night: 0x23272d)
    static let ink = Tone(day: 0x1b2024, night: 0xeef1f3)
    static let ink2 = Tone(day: 0x545d65, night: 0xabb4bb)
    static let line = Tone(day: 0xd9dee2, night: 0x3a4148)
    static let error = Tone(day: 0xbd2a34, night: 0xff8585)
    private static let games = [
        Tone(day: 0x2e5d9d, night: 0x4781dc), Tone(day: 0xab551f, night: 0xed4f31), Tone(day: 0x028367, night: 0x19a986), Tone(day: 0x9e6b02, night: 0xa6760c), Tone(day: 0xba0f55, night: 0xec4299),
        Tone(day: 0x2b5f1b, night: 0x409322), Tone(day: 0x81219d, night: 0xcd5ef6), Tone(day: 0x097aa2, night: 0x168ab6), Tone(day: 0x894518, night: 0xd07c4c), Tone(day: 0x4a4fb0, night: 0x8a90f2), Tone(day: 0x66650f, night: 0xb5b13c), Tone(day: 0x4b6074, night: 0x8fa7bd),
    ]
    /// A game's colour; ink for all of them together
    static func game(_ slot: Int) -> Tone { slot < 1 ? ink : games[(slot - 1) % games.count] }
}

extension Font {
    /// Mona Sans: wide for numbers and headings, as on the site. Grows with the phone's text size, up to `most` times.
    static func mona(_ size: CGFloat, _ weight: CGFloat = 450, _ width: CGFloat = 100, most: CGFloat = 1.5) -> Font {
        let scaled = min(UIFontMetrics.default.scaledValue(for: size), size * most)
        let axes = [0x7767_6874: weight, 0x7764_7468: width] // wght, wdth
        return Font(UIFont(descriptor: UIFontDescriptor(fontAttributes: [.name: "MonaSans-ExtraLight", UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): axes]), size: scaled) as CTFont)
    }
}

/// Who was online: a line, broken where the collector was off
struct LineShape: Shape {
    var values: [Int?]
    var stroke: CGFloat
    var closed = false

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard values.lazy.compactMap({ $0 }).prefix(2).count == 2 else { return path }
        let top = CGFloat(max(values.compactMap { $0 }.max() ?? 1, 1))
        let at = { (index: Int, value: Int) in
            CGPoint(x: stroke + CGFloat(index) * (rect.width - 2 * stroke) / CGFloat(values.count - 1), y: rect.height - stroke - CGFloat(value) / top * (rect.height - 2.5 * stroke))
        }
        var last: CGPoint?
        for (index, value) in values.enumerated() {
            if let value {
                let point = at(index, value)
                if last != nil { path.addLine(to: point) } else if closed { path.move(to: CGPoint(x: point.x, y: rect.height)); path.addLine(to: point) } else { path.move(to: point) }
                last = point
            }
            if let end = last, value == nil || index == values.count - 1 {
                if closed { path.addLine(to: CGPoint(x: end.x, y: rect.height)); path.closeSubpath() }
                last = nil
            }
        }
        return path
    }
}

struct LineView: View {
    var values: [Int?]
    var color: Color
    var stroke: CGFloat = 2.25
    var area = true
    var body: some View {
        ZStack {
            if area { LineShape(values: values, stroke: stroke, closed: true).fill(color.opacity(0.15)) }
            LineShape(values: values, stroke: stroke).stroke(color, style: StrokeStyle(lineWidth: stroke, lineCap: .round, lineJoin: .round))
        }
        .accessibilityHidden(true)
    }
}

/// A game's icon, or a block in its colour; the dashboard's own mark for all of them
struct GameIcon: View {
    var numbers: Numbers
    var side: CGFloat
    var block: Color?
    var body: some View {
        Group {
            if let icon = Stats.icons.get(numbers.icon) { Image(uiImage: icon).resizable() }
            else if numbers.slot == 0 { Mark() }
            else { block ?? Look.game(numbers.slot).color }
        }
        .frame(width: side, height: side)
        .clipShape(.rect(cornerRadius: numbers.slot == 0 ? 0 : side * 0.22, style: .continuous))
        .accessibilityHidden(true)
    }
}
