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
    private func see(_ element: XCUIElement, _ seconds: TimeInterval = 20, line: UInt = #line) {
        if element.waitForExistence(timeout: seconds) { return }
        picture("missing")
        print(app.debugDescription)
        XCTFail("not there: \(element)", line: line)
    }
    private func connection(_ what: String) async throws {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8094/\(what)")!)
        request.httpMethod = "POST"
        _ = try await URLSession.shared.data(for: request)
    }
    /// Signed in, whatever was before
    private func open(_ arguments: [String] = []) {
        app.launchArguments = arguments
        app.launch()
        if app.buttons["sign-in"].waitForExistence(timeout: 3) {
            app.buttons["sign-in"].tap()
            let go = phone.buttons["Continue"]
            see(go)
            go.tap()
        }
        see(app.staticTexts["total"])
    }

    func test1Pages() async throws {
        try await connection("mend")
        app.launch()
        see(app.buttons["sign-in"])
        picture("1 sign in")
        open()
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'playing now.'")).firstMatch
        see(row)
        picture("2 now")

        row.tap()
        see(app.webViews.staticTexts["Playing now"].firstMatch)
        sleep(2)
        picture("3 a game")
        app.buttons["tab-money"].tap()
        see(app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'robux'")).firstMatch)
        sleep(1)
        picture("4 money")
        app.buttons["tab-live"].tap()
        sleep(2)
        picture("5 live")
        app.buttons["tab-more"].tap()
        see(app.buttons["page-people"])
        picture("6 more")
        app.buttons["page-people"].tap()
        see(app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Sam'")).firstMatch)
        picture("7 people")
        app.buttons["tab-more"].tap()
        app.buttons["Widgets"].tap()
        see(app.staticTexts["On the Home Screen"])
        sleep(1)
        picture("8 about widgets")
        app.swipeDown(velocity: .fast)

        // Without a connection: the last numbers, and it says so
        app.terminate()
        try await connection("cut")
        app.launch()
        see(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Offline'")).firstMatch)
        picture("9 offline")
        try await connection("mend")
        see(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Updated'")).firstMatch, 40)
    }

    func test2Widgets() async throws {
        try await connection("mend")
        open()
        XCUIDevice.shared.press(.home)
        sleep(1)
        for (index, name) in ["Playing now", "Numbers", "Game list"].enumerated() { try add(name, index) }
        sleep(6)
        picture("widgets")
        // Pressing a game in the list opens it
        let list = phone.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'playing now' AND identifier CONTAINS[c] 'stats'")).firstMatch
        if list.exists { print(list.debugDescription) }
        print(phone.debugDescription)
    }

    private func add(_ name: String, _ index: Int) throws {
        // An empty place, then Edit, Add Widget
        phone.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.76)).press(forDuration: 1.6)
        let edit = phone.buttons["Edit"]
        see(edit)
        edit.tap()
        phone.buttons["Add Widget"].firstMatch.tap()
        let search = phone.searchFields.firstMatch
        see(search)
        search.tap()
        search.typeText("Game Stats")
        sleep(2)
        picture("gallery \(index)")
        print(phone.debugDescription)
        let found = phone.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Game Stats'")).allElementsBoundByIndex.last { $0.isHittable && $0.elementType != .searchField }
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
