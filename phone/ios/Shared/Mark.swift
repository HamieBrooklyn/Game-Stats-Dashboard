import SwiftUI

/// The dashboard's mark (site/assets/mark.svg), 40 by 40
struct Mark: View {
    private typealias Draw = (_ m: (CGFloat, CGFloat) -> Void, _ l: (CGFloat, CGFloat) -> Void, _ q: (CGFloat, CGFloat, CGFloat, CGFloat) -> Void, _ z: () -> Void) -> Void
    private static let parts: [(UInt32, Draw)] = [
        (0x2e5d9d, { m, l, q, z in m(4, 22); l(6, 22); l(6, 20); l(11, 20); l(11, 22); l(13, 22); q(14, 22, 14, 23); l(14, 28); l(3, 28); l(3, 23); q(3, 22, 4, 22); z() }),
        (0x4781dc, { m, l, q, z in m(3, 29); l(14, 29); l(14, 36); q(14, 37, 13, 37); l(4, 37); q(3, 37, 3, 36); z() }),
        (0xe2571f, { m, l, q, z in m(16, 5); l(18, 5); l(18, 3); l(23, 3); l(23, 5); l(24.5, 5); q(25.5, 5, 25.5, 6); l(25.5, 13); l(14.5, 13); l(14.5, 6); q(14.5, 5, 15.5, 5); z() }),
        (0xc2470f, { m, l, q, z in m(14.5, 14); l(25.5, 14); l(25.5, 28); l(14.5, 28); z() }),
        (0xe2571f, { m, l, q, z in m(14.5, 29); l(25.5, 29); l(25.5, 36); q(25.5, 37, 24.5, 37); l(15.5, 37); q(14.5, 37, 14.5, 36); z() }),
        (0x19a986, { m, l, q, z in m(27.5, 14); l(29.5, 14); l(29.5, 12); l(34.5, 12); l(34.5, 14); l(36, 14); q(37, 14, 37, 15); l(37, 21); l(26, 21); l(26, 15); q(26, 14, 27, 14); z() }),
        (0x028367, { m, l, q, z in m(26, 22); l(37, 22); l(37, 28); l(26, 28); z() }),
        (0x19a986, { m, l, q, z in m(26, 29); l(37, 29); l(37, 36); q(37, 37, 36, 37); l(27, 37); q(26, 37, 26, 36); z() }),
    ]

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 40, y: size.height / 40)
            for (color, draw) in Mark.parts {
                var path = Path()
                draw({ path.move(to: CGPoint(x: $0, y: $1)) }, { path.addLine(to: CGPoint(x: $0, y: $1)) }, { path.addQuadCurve(to: CGPoint(x: $2, y: $3), control: CGPoint(x: $0, y: $1)) }, { path.closeSubpath() })
                context.fill(path, with: .color(Tone(day: color, night: color).color))
            }
        }
        .accessibilityHidden(true)
    }
}
