import XCTest

private let home = "https://stats.example"

/// Against a made-up collector: what a page gets, what's asked for, and what's kept
final class ServerTests: XCTestCase {
    /// Heard and asked on any thread
    private final class Log: @unchecked Sendable {
        private let lock = NSLock()
        private var _asked: [String] = [], _news: [News] = []
        private var _collector: @Sendable (Asked) throws -> Reply = { _ in Reply(status: 200, headers: ["etag": "\"1\""], body: Data("one".utf8)) }
        var asked: [String] { get { lock.withLock { _asked } } set { lock.withLock { _asked = newValue } } }
        var news: [News] { get { lock.withLock { _news } } set { lock.withLock { _news = newValue } } }
        var collector: @Sendable (Asked) throws -> Reply { get { lock.withLock { _collector } } set { lock.withLock { _collector = newValue } } }
    }

    private var dir: URL!
    private var log: Log!
    private var bundled: Site!
    private static let session: @Sendable (Asked) throws -> Reply = { _ in .json(200, ["token": "long", "pass": "short"]) }

    override func setUpWithError() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        (dir, log, bundled) = (root.appending(path: "stats"), Log(), Site(version: "bundled", home: root.appending(path: "bundled")))
        try write(Data("page".utf8), to: bundled.home.appending(path: "index.html"))
    }
    override func tearDown() { try? FileManager.default.removeItem(at: dir.deletingLastPathComponent()) }

    private func open(at home: String = home) -> Server {
        let log = log!
        let server = Server(home: home, dir: dir, builtAt: .distantPast, bundled: bundled, http: { _, asked in
            log.asked.append("\(asked.method) \(asked.path)")
            return try log.collector(asked)
        })
        server.tell = { log.news.append($0) }
        return server
    }
    private func back(_ address: URL, _ rest: String) -> URL {
        let state = URLComponents(url: address, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "state" }!.value!
        return URL(string: "gamestats://signed-in?state=\(state)&\(rest)")!
    }
    private func signedIn() async -> Server {
        let server = open(), answers = log.collector
        log.collector = Self.session
        let start = server.startSignIn()
        let error = await start.finish(back(start.address, "code=c"))
        XCTAssertNil(error)
        log.collector = answers
        log.asked = []
        return server
    }
    private func age(_ file: URL, _ change: (inout [String: Any]) -> Void) throws {
        let data = try Data(contentsOf: file), end = data.firstIndex(of: 10) ?? data.endIndex
        var head = try JSONSerialization.jsonObject(with: data[..<end]) as! [String: Any]
        change(&head)
        try (JSONSerialization.data(withJSONObject: head) + data[end...]).write(to: file)
    }
    /// What's saved is five seconds old
    private func later() throws {
        for file in try FileManager.default.contentsOfDirectory(at: dir.appending(path: "saved"), includingPropertiesForKeys: nil) { try age(file) { $0["at"] = Date.ms - 5000 } }
    }
    private func text(_ reply: Reply) -> String { String(decoding: reply.body, as: UTF8.self) }
    /// The page is answered first and hears the rest after
    private func hears(_ news: [News], line: UInt = #line) async throws {
        for _ in 0..<200 where log.news != news { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(log.news, news, line: line)
    }

    func testSigningInNeedsWhatThisPhoneStarted() async throws {
        let server = open(), log = log!, start = server.startSignIn()
        XCTAssertEqual(start.address.path(), "/auth/app")
        XCTAssertNotNil(start.address.query()!.wholeMatch(of: #/to=phone&challenge=[\w\-]{43}&state=[\w\-]{43}/#), start.address.absoluteString)
        var error = await start.finish(URL(string: "gamestats://signed-in?state=other&code=c")!)
        XCTAssertEqual(error, "expired")
        XCTAssertEqual(log.asked, [])
        error = await start.finish(back(start.address, "auth_error=denied"))
        XCTAssertEqual(error, "denied")
        log.collector = { asked in
            XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: asked.body!)["code"], "the-code")
            return try Self.session(asked)
        }
        error = await start.finish(back(start.address, "code=the-code"))
        XCTAssertNil(error)
        XCTAssertEqual(open().session?.token, "long")
        XCTAssertNil(open(at: "https://other.example").session, "another collector's session is no use")
    }

    func testSavedNumbersComeAtOnceAndThePageHearsOfNewerOnes() async throws {
        let server = await signedIn(), path = "/v1/overview?range=7d"
        var reply = await server.answer(Asked(path: path))
        XCTAssertEqual(text(reply), "one")
        try later()
        log.collector = { asked in
            XCTAssertEqual(asked.headers["If-None-Match"], "\"1\"")
            XCTAssertEqual(asked.headers["Authorization"], "Bearer long")
            return Reply(status: 200, headers: ["etag": "W/\"2\""], body: Data("two".utf8))
        }
        reply = await server.answer(Asked(path: path), savedWillDo: true)
        XCTAssertEqual(text(reply), "one")
        try await hears([.fresh(path)])
        reply = await server.answer(Asked(path: path))
        XCTAssertEqual(text(reply), "two")
        XCTAssertEqual(log.asked.count, 2, "asked once more, not three times")
        reply = await server.answer(Asked(path: path), same: "\"2\"")
        XCTAssertEqual(reply.status, 304)
        XCTAssertTrue(reply.body.isEmpty)
    }

    func testNothingChangedIsNoNews() async throws {
        let server = await signedIn(), path = "/v1/money?range=7d"
        _ = await server.answer(Asked(path: path))
        try later()
        log.collector = { _ in Reply(status: 304) }
        let reply = await server.answer(Asked(path: path), savedWillDo: true)
        XCTAssertEqual(text(reply), "one")
        for _ in 0..<200 where server.saved(path)!.age >= 2000 { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertLessThan(server.saved(path)!.age, 2000)
        XCTAssertEqual(log.news, [])
    }

    func testWithoutAConnectionTheLastNumbersAreThere() async throws {
        let server = await signedIn(), path = "/v1/glance"
        _ = await server.answer(Asked(path: path))
        try later()
        let downs: [@Sendable (Asked) throws -> Reply] = [{ _ in throw URLError(.notConnectedToInternet) }, { _ in Reply(status: 530) }]
        for down in downs {
            log.news = []
            log.collector = down
            var reply = await server.answer(Asked(path: path), savedWillDo: true)
            XCTAssertEqual(text(reply), "one")
            try await hears([.offline])
            reply = await server.answer(Asked(path: path))
            XCTAssertEqual(reply.headers["x-offline"], "1")
        }
        XCTAssertNotNil(server.session)
    }

    func testAfterAChangeNumbersFromBeforeItArentShown() async throws {
        let server = await signedIn(), path = "/v1/overview?range=7d"
        _ = await server.answer(Asked(path: path))
        try later()
        log.collector = { _ in Reply(status: 200, headers: ["etag": "\"2\""], body: Data("two".utf8)) }
        _ = await server.answer(Asked(method: "POST", path: "/v1/games", body: Data("{}".utf8)))
        let reply = await server.answer(Asked(path: path), savedWillDo: true)
        XCTAssertEqual(text(reply), "two")
    }

    func testRemovedOnThePeoplePageIsSignedOutHere() async throws {
        let server = await signedIn(), path = "/v1/glance"
        _ = await server.answer(Asked(path: path))
        try later()
        log.collector = { _ in Reply(status: 401) }
        _ = await server.answer(Asked(path: path), savedWillDo: true)
        try await hears([.signedOut])
        XCTAssertNil(server.session)
        XCTAssertNil(server.saved(path))
        let reply = await server.answer(Asked(path: path), savedWillDo: true)
        XCTAssertEqual(reply.status, 401)
        for left in ["saved", "session.json"] { XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appending(path: left).path), left) }
    }

    func testAWidgetHearsThatTheAppSignedInOrRenewed() async throws {
        let widget = open()
        XCTAssertNil(widget.session)
        let app = await signedIn()
        widget.lookAgain()
        XCTAssertEqual(widget.session, app.session)
        // The widget still has the old token when the app has a new one: turned down, it takes that and stays signed in
        try age(dir.appending(path: "session.json")) { $0["token"] = "new" }
        log.collector = { asked in asked.headers["Authorization"] == "Bearer new" ? Reply(status: 200, headers: ["etag": "\"1\""], body: Data("one".utf8)) : Reply(status: 401) }
        await widget.freshen("/v1/glance", tell: false)
        XCTAssertEqual(widget.session?.token, "new")
        await widget.freshen("/v1/glance", tell: false)
        XCTAssertEqual(widget.saved("/v1/glance").map { String(decoding: $0.body, as: UTF8.self) }, "one")
    }

    func testWhatSomebodysBoardsSayIsntKept() async {
        let server = await signedIn()
        _ = await server.answer(Asked(path: "/v1/plan/boards"))
        XCTAssertNil(server.saved("/v1/plan/boards"))
    }

    func testTheSessionRenewsItself() async throws {
        let server = await signedIn()
        var session = await server.renewed()
        XCTAssertEqual(session?.token, "long")
        XCTAssertEqual(log.asked, [])
        try age(dir.appending(path: "session.json")) { $0["at"] = 0 }
        let old = open()
        log.collector = { _ in throw URLError(.notConnectedToInternet) }
        session = await old.renewed()
        XCTAssertEqual(session?.token, "long", "offline: stays")
        log.collector = { asked in
            XCTAssertEqual(asked.headers["Authorization"], "Bearer long")
            return .json(200, ["token": "new", "pass": "p"])
        }
        session = await old.renewed()
        XCTAssertEqual(session?.token, "new")
    }

    func testTheDashboardsFilesKeepUpWholeOrNotAtAll() async throws {
        let server = open(), log = log!
        XCTAssertEqual(server.site.get("/").map { String(decoding: $0.body, as: UTF8.self) }, "page")
        let listing = { (name: String, code: String) in
            #"{"version":"abc123","files":[{"name":"index.html","from":"/","sha256":"\#(hex(Data("new page".utf8)))"},{"name":"\#(name)","from":"/assets-1/app.js","sha256":"\#(hex(Data(code.utf8)))"}]}"#
        }
        let send = { (list: String) in
            log.collector = { asked in Reply(status: 200, body: Data((["/app/site.json": list, "/": "new page", "/assets-1/app.js": "code()"][asked.path]!).utf8)) }
        }
        send(listing("assets/app.js", "something else"))
        await server.updateSite()
        XCTAssertEqual(server.site.version, "bundled", "a file that isn't what the list says: all of it waits")
        for bad in ["../app.js", "assets/../../x", "assets/a/b.js", "assets/.x", "other.html"] {
            send(listing(bad, "code()"))
            await server.updateSite()
            XCTAssertEqual(server.site.version, "bundled", bad)
        }
        send(listing("assets/app.js", "code()"))
        await server.updateSite()
        XCTAssertEqual(open().site.version, "abc123")
        XCTAssertEqual(server.site.get("/assets-1/app.js").map { String(decoding: $0.body, as: UTF8.self) }, "code()")
        XCTAssertEqual(log.news, [.site])
        for path in ["/assets/../site.json", "/site.json", "/assets", "/assets/none.js"] { XCTAssertNil(server.site.get(path), path) }
        XCTAssertEqual(Site.open(dir.appending(path: "site"), builtAt: .now + 60, bundled: bundled).version, "bundled", "a newer app brings newer files")
    }
}

final class GlanceTests: XCTestCase {
    func testNumbersFitInAWidgetAndNeverSayMoreThanThereAre() {
        XCTAssertEqual([0, 9_999, 10_049, 12_399, 123_999, 1_299_999].map(short), ["0", "9,999", "10k", "12.3k", "123k", "1.2M"])
    }

    func testAGlanceIsReadAlsoWithThingsMissing() throws {
        let glance = try XCTUnwrap(Glance(Data(#"{"at":5,"online":69,"players":367,"robux":1979,"avgSession":693.04,"d1":0.2202,"newPlayers":null,"line":[1,null,3],"games":[{"id":"new","name":"New","slot":5,"icon":null,"online":null,"line":[]},{"id":"cars","name":"Cars","slot":1,"icon":"https://x/y.png","online":51,"line":[1]}]}"#.utf8)))
        XCTAssertEqual(Metric.allCases.map { $0.of(glance.all) }, ["69", "367", "1,979", "–", "11m 33s", "22.0%"])
        XCTAssertEqual(glance.all.line, [1, nil, 3])
        XCTAssertEqual(glance.ranked.map(\.id), ["cars", "new"])
        XCTAssertNil(glance.find("gone"))
        XCTAssertNil(Glance(Data("<html>".utf8)))
    }
}
