import SwiftUI
import WidgetKit

/**
 * Sattle's two Home Screen widgets, "Add expense" and "Scan bill". Each is
 * one button, an icon and its label, and a tap opens the app there.
 *
 * They show nothing of the person's: no group, no amount, no name. So there
 * is nothing to fetch, nothing to share with the app and nothing that goes
 * out of date. iOS draws each one once and keeps the picture.
 *
 * A tap reaches the app as a link, which its JavaScript reads with React
 * Native's Linking (src/widgets/). iOS hands a widget's link to the app the
 * widget belongs to and to no other, so the `sattle` scheme isn't registered
 * anywhere: a web page or another app can't open these screens with it.
 *
 * Widgets are a small program of their own inside the app, which iOS runs
 * without it. plugins/withIosWidgets.js adds that program, and every Swift
 * file in this folder, to the Xcode project.
 */
@main
struct SattleWidgets: WidgetBundle {
  var body: some Widget {
    AddExpenseWidget()
    ScanBillWidget()
  }
}

struct AddExpenseWidget: Widget {
  var body: some WidgetConfiguration {
    OneButton(
      kind: "AddExpense",
      label: "Add expense",
      about: "Start a new expense in one tap.",
      link: "sattle://add-expense",
      icon: .plus,
      filled: true
    ).widget
  }
}

struct ScanBillWidget: Widget {
  var body: some WidgetConfiguration {
    OneButton(
      kind: "ScanBill",
      label: "Scan bill",
      about: "Scan a bill and split it by item. For groups in rupees.",
      link: "sattle://scan-bill",
      icon: .camera,
      filled: false
    ).widget
  }
}

/** What one widget is: how it's named, what it draws, and where a tap on it goes. */
struct OneButton {
  /** What iOS knows a widget by once it's on someone's Home Screen, so it never changes. */
  let kind: String
  let label: String
  /** Said under it in the widget gallery. */
  let about: String
  let link: String
  let icon: Icon
  /** Filled with the app's blue, or a plain card: the pair is told apart at a glance. */
  let filled: Bool

  @MainActor var widget: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: Once()) { _ in Face(button: self) }
      .configurationDisplayName(label)
      .description(about)
      .supportedFamilies([.systemSmall])
      .notForCars()
  }
}

private extension WidgetConfiguration {
  /**
   * CarPlay offers every small widget, but can't open an app that isn't made
   * for cars: there a tap on these would do nothing. This puts them under
   * "Other" in its list.
   */
  func notForCars() -> some WidgetConfiguration {
    if #available(iOS 26.0, *) {
      return disfavoredLocations([.carPlay], for: [.systemSmall])
    }
    return self
  }
}

/** The button never changes, so there is one picture of it and iOS is never told to ask again. */
struct Once: TimelineProvider {
  struct Entry: TimelineEntry {
    let date = Date()
  }

  func placeholder(in context: Context) -> Entry { Entry() }

  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    completion(Timeline(entries: [Entry()], policy: .never))
  }
}

struct Face: View {
  let button: OneButton
  @Environment(\.colorScheme) private var scheme
  @Environment(\.showsWidgetContainerBackground) private var onCard

  var body: some View {
    square
    // One thing to VoiceOver, the size of the widget. Made of the drawing itself, it would be no
    // bigger than the icon and the label.
    .accessibilityHidden(true)
    .overlay { Color.clear.accessibilityElement().accessibilityLabel(button.label) }
    // Before its first picture, and after a restart until the phone is unlocked, iOS shows a widget
    // with its words blocked out. There is nothing in these to hide.
    .unredacted()
    .widgetURL(URL(string: button.link))
  }

  private var square: some View {
    VStack(alignment: .leading, spacing: 0) {
      Drawing(icon: button.icon, size: 44)
        // The drawings stand a little in from the edges of their grid. With that taken off, they
        // line up with the label and leave it the room.
        .padding(.leading, -44 * button.icon.inset / 24)
        .padding(.vertical, -44 * 4 / 24)
        .foregroundStyle(iconColor)
        // On a tinted Home Screen before iOS 26, this is the part that takes the tint.
        .widgetAccentable()
      Spacer(minLength: 8)
      // Grows with the phone's text size, onto a second line and then as far as the card has room.
      Text(button.label)
        .font(.headline)
        .foregroundStyle(ink)
        .lineLimit(2)
        .minimumScaleFactor(0.5)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .card(fill)
  }

  // The app's colours, from src/ui/theme.ts: accent, ink and surface. The blue of the filled one
  // is the light theme's in both, since white can't be read on the dark theme's.

  /**
   * StandBy takes the card away and leaves the rest on black, where only the
   * dark theme's colours can be read. A tinted or clear Home Screen takes it
   * away as well, and then paints what's left white by itself.
   */
  private var dark: Bool { scheme == .dark || !onCard }
  private var fill: Color { button.filled ? Color(0x0B57D0) : dark ? Color(0x161B25) : .white }
  private var iconColor: Color { button.filled ? .white : dark ? Color(0x7FA2FF) : Color(0x0B57D0) }
  private var ink: Color { button.filled ? .white : dark ? Color(0xF0F3F8) : Color(0x0B1426) }
}

private extension View {
  /**
   * The card behind it. From iOS 17 the system draws the card and the
   * margins, so that it can take them away. Before that they're part of the
   * picture.
   */
  @ViewBuilder func card(_ fill: Color) -> some View {
    if #available(iOS 17.0, *) {
      containerBackground(fill, for: .widget)
    } else {
      padding().background(fill)
    }
  }
}

private extension Color {
  init(_ rgb: UInt32) {
    self.init(red: Double(rgb >> 16 & 0xFF) / 255, green: Double(rgb >> 8 & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255)
  }
}

/** The app's own line icons (GLYPHS in src/ui/primitives.tsx), on their 24 by 24 grid. */
enum Icon {
  case plus, camera

  /** How far in from the grid's left edge it starts, the stroke's own width counted. */
  var inset: CGFloat { self == .plus ? 4 : 1.5 }

  var path: Path {
    Path { p in
      switch self {
      case .plus:
        p.move(to: CGPoint(x: 12, y: 5))
        p.addLine(to: CGPoint(x: 12, y: 19))
        p.move(to: CGPoint(x: 5, y: 12))
        p.addLine(to: CGPoint(x: 19, y: 12))
      case .camera:
        p.addLines([CGPoint(x: 7, y: 8), CGPoint(x: 8.5, y: 5.5), CGPoint(x: 15.5, y: 5.5), CGPoint(x: 17, y: 8)])
        let corners = [CGPoint(x: 21.5, y: 8), CGPoint(x: 21.5, y: 19), CGPoint(x: 2.5, y: 19), CGPoint(x: 2.5, y: 8), CGPoint(x: 7, y: 8)]
        for (corner, next) in zip(corners, corners.dropFirst()) { p.addArc(tangent1End: corner, tangent2End: next, radius: 1.5) }
        p.closeSubpath()
        p.addEllipse(in: CGRect(x: 8.7, y: 10, width: 6.6, height: 6.6))
      }
    }
  }
}

/** An icon, `size` points square. */
struct Drawing: View {
  let icon: Icon
  let size: CGFloat

  var body: some View {
    icon.path
      .applying(CGAffineTransform(scaleX: size / 24, y: size / 24))
      .stroke(style: StrokeStyle(lineWidth: 2 * size / 24, lineCap: .round, lineJoin: .round))
      .frame(width: size, height: size)
  }
}
