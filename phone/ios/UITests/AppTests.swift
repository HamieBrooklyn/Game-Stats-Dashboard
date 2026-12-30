import XCTest

/// The app itself on a simulator, against phone/e2e/serve.mjs (built with STATS_HOME=http://127.0.0.1:8094): signs in as Sam,
/// goes through the pages, loses the connection, puts the widgets on the Home Screen. What it saw is attached as pictures.
@MainActor final class AppTests: XCTestCase {
    private let app = XCUIApplication()
    private let phone = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUp() async throws { continueAfterFailure = false }

    private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        (picture.name, picture.lifetime) = (name, .keepAlways)
        add(picture)
    }
    private struct Missing: Error { var what: String }
    /// (throws, because an async test goes on after a failure, with presses that do nothing)
    private func see(_ element: XCUIElement, _ seconds: TimeInterval = 90, in place: XCUIApplication? = nil) throws {
        if element.waitForExistence(timeout: seconds) { return }
        picture("missing")
        print((place ?? app).debugDescription)
        throw Missing(what: "\(element)")
    }
    private func text(_ part: String) -> XCUIElement { app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch }
    /// The demo's milestones, each with a button to close it
    private func cheer() {
        let close = app.webViews.buttons.matching(NSPredicate(format: "label ENDSWITH '!'")).firstMatch
        for _ in 0..<20 where close.waitForExistence(timeout: 1.5) {
            if close.isHittable { close.tap() }
            usleep(700_000) // (the next one slides in where this one was)
        }
    }
    private func connection(_ what: String) async throws {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8094/\(what)")!)
        request.httpMethod = "POST"
        _ = try await URLSession.shared.data(for: request)
    }
    /// Signed in, whatever was before
    private func open(_ arguments: [String] = []) throws {
        app.launchArguments = arguments
        app.launch()
        if app.buttons["sign-in"].waitForExistence(timeout: 8) {
            app.buttons["sign-in"].tap()
            let go = phone.buttons["Continue"]
            try see(go, in: phone)
            go.tap()
        }
        try see(app.staticTexts["total"])
    }

    func test1Pages() async throws {
        try await connection("mend")
        app.launch()
        try see(app.buttons["sign-in"])
        picture("1 sign in")
        try open()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'playing now.'")).firstMatch
        try see(row)
        picture("2 now")

        row.tap()
        try see(text("Last 7 days"))
        cheer()
        picture("3 a game")
        // Nothing zooms: not by pressing twice, not by pinching
        let heading = text("Last 7 days"), before = heading.frame
        app.webViews.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45)).doubleTap()
        sleep(1)
        app.webViews.firstMatch.pinch(withScale: 2, velocity: 2)
        sleep(1)
        XCTAssertEqual(heading.frame.width, before.width, accuracy: 1)
        app.swipeUp()
        sleep(1)
        picture("3 a game further down")
        app.buttons["tab-money"].tap()
        try see(text("Robux"))
        sleep(1)
        picture("4 money")
        app.buttons["tab-live"].tap()
        try see(text("server"))
        sleep(1)
        picture("5 live")
        app.buttons["tab-more"].tap()
        try see(app.buttons["page-trends"])
        picture("6 more")
        app.buttons["page-trends"].tap()
        try see(app.webViews.otherElements.matching(NSPredicate(format: "label CONTAINS 'Trends'")).firstMatch)
        sleep(1)
        picture("7 trends")
        // Typing on a page, with the keyboard over it
        app.buttons["tab-more"].tap()
        app.buttons["page-setup"].tap()
        let another = app.webViews.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Add another'")).firstMatch  // (folded away for who has games)
        try see(another)
        another.tap()
        let field = app.webViews.textFields.firstMatch
        try see(field)
        field.tap()
        field.typeText("1234")
        picture("7 typing")
        app.toolbars.buttons.element(boundBy: app.toolbars.buttons.count - 1).tap() // (the keyboard's Done; it covers the bar)
        // The chat fills the screen, down to the bar
        app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'chat'")).firstMatch.tap()
        sleep(1)
        picture("7 chat")
        app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'close'")).firstMatch.tap()
        app.buttons["tab-more"].tap()
        app.swipeUp()
        app.buttons["Widgets"].tap()
        try see(app.staticTexts["On the Home Screen"])
        sleep(1)
        picture("8 about widgets")
        app.swipeDown(velocity: .fast)
        XCUIDevice.shared.appearance = .dark
        app.buttons["tab-now"].tap()
        sleep(1)
        picture("8 dark")
        app.buttons["tab-overview"].tap()
        sleep(2)
        picture("8 dark page")
        XCUIDevice.shared.appearance = .light

        // Without a connection: the last numbers, and it says so
        app.terminate()
        try await connection("cut")
        app.launch()
        try see(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Offline'")).firstMatch)
        picture("9 offline")
        try await connection("mend")
        try see(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Updated'")).firstMatch, 40)
    }

    /// A dialog and a board, which come down to the bar
    func test3Boards() async throws {
        try await connection("mend")
        try open()
        app.buttons["tab-overview"].tap()
        try see(text("Last 7 days"))
        cheer()
        app.buttons["tab-more"].tap()
        try see(app.buttons["page-plans"])
        app.buttons["page-plans"].tap()
        let new = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS 'update' OR label CONTAINS 'plan'")).firstMatch
        try see(new)
        sleep(1)
        picture("1 plans")
        new.tap()
        let make = app.webViews.buttons["Make the plan"]
        try see(make)
        sleep(1)
        picture("2 dialog")
        app.buttons["tab-live"].tap() // (a box goes with its page)
        try see(text("Playing now"))
        XCTAssertFalse(make.exists)
        app.buttons["tab-more"].tap()
        try see(app.buttons["page-plans"])
        app.buttons["page-plans"].tap()
        try see(new)
        new.tap()
        try see(make)
        app.webViews.firstMatch.swipeUp()
        sleep(1)
        make.tap()
        sleep(4)
        picture("3 board")
    }

    func test2Widgets() async throws {
        try await connection("mend")
        try open()
        XCUIDevice.shared.press(.home)
        sleep(1)
        for (index, name) in ["Playing now", "Numbers", "Game list"].enumerated() { try add(name, index) }
        sleep(6)
        picture("widgets")
        // Its own game and look
        let widget = phone.icons.matching(NSPredicate(format: "value == 'Widget'")).element(boundBy: 2)
        widget.press(forDuration: 1.3)
        try see(phone.buttons["Edit Widget"], in: phone)
        phone.buttons["Edit Widget"].tap()
        sleep(2)
        picture("widgets edit")
        try choose("Game", "Cut The Chocolate")
        try choose("Look", "Game's colour")
        picture("widgets edited")
        XCUIDevice.shared.press(.home)
        sleep(4)
        XCUIDevice.shared.appearance = .dark
        sleep(2)
        picture("widgets dark")
        XCUIDevice.shared.appearance = .light
        // The arrow, and pressing a game in the list opens it
        phone.buttons["Update now"].firstMatch.tap()
        sleep(3)
        picture("widgets updated")
        phone.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Cut The Chocolate'")).firstMatch.tap()
        try see(text("Last 7 days"))
        XCTAssertTrue(app.buttons["tab-overview"].isSelected)
        picture("widgets opened")
    }

    /// The one on top that says exactly this (the Home Screen is still there behind Edit Widget)
    private func top(_ label: String, _ seconds: TimeInterval) throws -> XCUIElement {
        let all = phone.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label))
        let end = Date.now + seconds
        repeat {
            if let found = all.allElementsBoundByIndex.last(where: { $0.exists && $0.isHittable }) { return found }
            sleep(1)
        } while .now < end
        picture("missing")
        print(phone.debugDescription)
        throw Missing(what: label)
    }

    /// One line of Edit Widget: what it is on the left, what's chosen on the right
    private func choose(_ name: String, _ value: String) throws {
        let line = try top(name, 60)
        phone.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: phone.frame.width * 0.78, dy: line.frame.midY)).tap()
        let choice = try top(value, 30)
        picture("widgets choosing \(name)")
        choice.tap()
        sleep(1)
    }

    private func add(_ name: String, _ index: Int) throws {
        // An empty place, then Edit, Add Widget
        phone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.76)).press(forDuration: 1.6)
        let edit = phone.buttons["Edit"]
        try see(edit, in: phone)
        edit.tap()
        phone.buttons["Add Widget"].firstMatch.tap()
        let search = phone.searchFields.firstMatch
        try see(search, in: phone)
        search.tap()
        search.typeText("Game Stats")
        sleep(2)
        picture("gallery \(index)")
        var found: XCUIElement?
        for _ in 0..<12 {
            found = phone.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Game Stats'")).allElementsBoundByIndex.last { $0.isHittable && $0.elementType != .searchField }
            if found != nil { break }
            // A phone takes a while to list the widgets of an app it only just got, and only looks again for a new search
            sleep(5)
            search.typeText(XCUIKeyboardKey.delete.rawValue + "s")
            sleep(1)
        }
        try XCTUnwrap(found).tap()
        sleep(2)
        while !phone.staticTexts[name].isHittable { phone.swipeLeft(); sleep(1) }
        picture("choice \(index)")
        phone.buttons.matching(NSPredicate(format: "label CONTAINS 'Add Widget'")).firstMatch.tap()
        sleep(2)
        phone.buttons["Done"].firstMatch.tap()
        sleep(1)
    }
}
