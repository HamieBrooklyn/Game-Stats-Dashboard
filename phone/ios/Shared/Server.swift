import CryptoKit
import Foundation

struct Reply {
    var status: Int
    var headers: [String: String] = [:] // names in small letters
    var body = Data()

    static func json(_ status: Int, _ value: some Encodable) -> Reply {
        Reply(status: status, headers: ["content-type": "application/json; charset=utf-8"], body: (try? JSONEncoder().encode(value)) ?? Data())
    }
    static func error(_ status: Int, _ text: String) -> Reply { json(status, ["error": text]) }
    static var offline: Reply {
        var reply = error(503, "Can't reach the collector. Is the Mac on and the tunnel running?")
        reply.headers["x-offline"] = "1"
        return reply
    }
}

struct Asked {
    var method = "GET"
    var path: String // with its query
    var headers: [String: String] = [:]
    var body: Data?
}

/// One request, answered. Throws when there's no answer. Never follows a redirect: the token stays here.
typealias Http = @Sendable (_ home: String, Asked) async throws -> Reply

/// What's kept of signing in. pass: the short key the pages use for the live connection and uploads.
struct Session: Codable, Equatable { var home, token, pass: String; var at: Int }

/// What the page and the first screen are told
enum News: Equatable {
    /// There's a newer answer for this path than the one that was given
    case fresh(String)
    case offline, signedOut
    /// A new version of the dashboard is ready
    case site
}

/// Everything between the app and the collector: the session, what the pages ask for, and the saved answers. The Mac and
/// Windows app does the same (app/src/server.rs), and so does Android's. The widgets have one of their own, on the same files.
final class Server: @unchecked Sendable {
    let home: String
    private let dir: URL
    private let http: Http
    private let answers: Saved
    private let lock = NSLock()
    // Behind the lock:
    private var _session: Session?
    private var _site: Site
    private var _changed = 0
    private var updating = false
    /// Told on whichever thread it's found out
    var tell: @Sendable (News) -> Void = { _ in }

    init(home: String, dir: URL, builtAt: Date, bundled: Site, http: @escaping Http) {
        (self.home, self.dir, self.http) = (home, dir, http)
        answers = Saved(dir: dir.appending(path: "saved"))
        _site = Site.open(dir.appending(path: "site"), builtAt: builtAt, bundled: bundled)
        _session = Server.read(dir, home)
    }

    private static func read(_ dir: URL, _ home: String) -> Session? {
        (try? Data(contentsOf: dir.appending(path: "session.json"))).flatMap { try? JSONDecoder().decode(Session.self, from: $0) }.flatMap { $0.home == home ? $0 : nil }
    }
    private var sessionFile: URL { dir.appending(path: "session.json") }

    var session: Session? { lock.withLock { _session } }
    var site: Site { lock.withLock { _site } }
    func saved(_ path: String) -> Answer? { session == nil ? nil : answers.get(path) }

    /// The app may have signed in or out since a widget last looked
    func lookAgain() { lock.withLock { _session = Server.read(dir, home) } }

    // MARK: The session

    private struct Started: Codable { var state, verifier: String }
    private struct Given: Codable { var token, pass: String }

    private static func random() -> String { base64(Data((0..<32).map { _ in UInt8.random(in: 0...255) })) } // (the system's own generator)
    private static func base64(_ data: Data) -> String { data.base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "") }

    /// The page to open in the browser to sign in, and what makes of the address it comes back with a session. Its code only
    /// works together with the secret half that never leaves here.
    func startSignIn() -> (address: URL, finish: (URL) async -> String?) {
        let started = Started(state: Server.random(), verifier: Server.random())
        let challenge = Server.base64(Data(SHA256.hash(data: Data(started.verifier.utf8))))
        let address = URL(string: "\(home)/auth/app?to=phone&challenge=\(challenge)&state=\(started.state)")!
        return (address, { await self.finish(started, $0) })
    }

    /// nil: signed in. Otherwise why not.
    private func finish(_ started: Started, _ back: URL) async -> String? {
        let items = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let value = { (name: String) in items.first { $0.name == name }?.value }
        guard value("state") == started.state else { return "expired" }
        guard let code = value("code") else { return value("auth_error") ?? "failed" }
        guard let (_, session) = try? await sessionFrom("/auth/app/token", ["code": code, "verifier": started.verifier], token: nil) else { return "offline" }
        guard let session else { return "failed" }
        answers.clear() // somebody else's, if anybody's
        keep(session)
        return nil
    }

    private func keep(_ session: Session) {
        lock.withLock {
            _session = session
            if let data = try? JSONEncoder().encode(session) { try? write(data, to: sessionFile) }
        }
    }

    func signOut() {
        lock.withLock { _session = nil; try? FileManager.default.removeItem(at: sessionFile) }
        answers.clear()
    }

    /// The collector turned this token down: signed out, unless there's another by now
    private func turnedDown(_ token: String) {
        guard session?.token == token else { return }
        if let other = Server.read(dir, home), other.token != token { lock.withLock { _session = other }; return } // (the app or a widget renewed it)
        signOut()
        tell(.signedOut)
    }

    private func sessionFrom(_ path: String, _ body: [String: String], token: String?) async throws -> (Int, Session?) {
        var asked = Asked(method: "POST", path: path, headers: ["Content-Type": "application/json"], body: try JSONEncoder().encode(body))
        if let token { asked.headers["Authorization"] = "Bearer \(token)" }
        let reply = try await http(home, asked)
        guard reply.status == 200, let given = try? JSONDecoder().decode(Given.self, from: reply.body) else { return (reply.status, nil) }
        return (200, Session(home: home, token: given.token, pass: given.pass, at: Date.ms))
    }

    /// The session, renewed when it's been a while. Offline, the old one stays.
    @discardableResult func renewed() async -> Session? {
        guard let old = session else { return nil }
        if Date.ms - old.at < 6 * 3_600_000 { return old }
        if let (status, new) = try? await sessionFrom("/auth/app/renew", [:], token: old.token) {
            // (signed out while it was on its way: stays that way)
            if status == 401 { turnedDown(old.token) } else if let new, session?.token == old.token { keep(new) }
        }
        return session
    }

    // MARK: Numbers

    static let justNow = 2_000 // ms: an answer this fresh isn't asked for again
    static let warm = 60_000 // nor is one this fresh, when nobody's waiting for it
    struct Off: Error {}

    /// An answer that can be shown again later: numbers, which come with an etag, and who's signed in
    static func keeps(_ path: String) -> Bool { path.hasPrefix("/v1/") && !path.hasPrefix("/v1/plan/") }

    private func ask(_ asked: Asked, etag: String?) async throws -> Reply {
        var asked = asked
        let token = session?.token
        if let token { asked.headers["Authorization"] = "Bearer \(token)" }
        if let etag { asked.headers["If-None-Match"] = etag }
        let reply = try await http(home, asked)
        // Cloudflare answers 502 and up by itself while the collector or its tunnel is off
        if reply.status >= 502 { throw Off() }
        if reply.status == 401, let token { turnedDown(token) }
        return reply
    }

    /// What a page gets. savedWillDo: it draws whatever is saved, and is told when there's something newer. same: the etag it
    /// already has; then the answer is a 304.
    func answer(_ asked: Asked, same: String? = nil, savedWillDo: Bool = false) async -> Reply {
        guard session != nil else { return .error(401, "Sign in again.") }
        let path = asked.path
        if asked.method != "GET" || !Server.keeps(path) || asked.headers["range"] != nil {
            let reply = (try? await ask(asked, etag: same)) ?? .offline
            if asked.method != "GET" && !path.hasPrefix("/v1/plan/") { lock.withLock { _changed = Date.ms } }
            return reply
        }
        let known = answers.get(path)
        if let known, savedWillDo || known.age < Server.justNow, known.at > lock.withLock({ _changed }) {
            if known.age >= Server.justNow { Task.detached { await self.freshen(path, tell: true) } }
            return Server.given(known, same)
        }
        if let reply = try? await fetch(path, known, same) { return reply }
        // From before a change, but better than nothing
        guard savedWillDo, let left = answers.get(path) else { return .offline }
        tell(.offline)
        return Server.given(left, same)
    }

    /// Asks for an answer that's kept, sending what's saved of it along so that only a change comes back
    private func fetch(_ path: String, _ known: Answer?, _ same: String? = nil) async throws -> Reply {
        let token = session?.token
        let reply = try await ask(Asked(path: path), etag: known?.etag)
        let mine = token != nil && session?.token == token // not signed out, or in as another, meanwhile
        if reply.status == 304, let known {
            if mine { answers.put(path, etag: known.etag, body: known.body) }
            return Server.given(known, same)
        }
        // (who's signed in has no etag of the collector's: what it says is one)
        let etag = reply.headers["etag"].map { $0.hasPrefix("W/") ? String($0.dropFirst(2)) : $0 } ?? (path == "/v1/me" ? "\"\(hex(reply.body).prefix(24))\"" : nil)
        guard reply.status == 200, let etag, mine else { return reply }
        answers.put(path, etag: etag, body: reply.body)
        return Server.given(Answer(etag: etag, at: Date.ms, body: reply.body), same)
    }

    /// Brings a saved answer up to date. tell: a page has the old one. False: nobody answered.
    @discardableResult func freshen(_ path: String, tell: Bool) async -> Bool {
        let known = saved(path)
        guard let reply = try? await fetch(path, known) else {
            if tell { self.tell(.offline) }
            return false
        }
        // (also when it's gone, or not theirs any more: the page asks again and hears it)
        if tell && reply.status != 401 && (reply.status != 200 || saved(path)?.etag != known?.etag) { self.tell(.fresh(path)) }
        return true
    }

    /// Fetches pages before anybody opens them, a few at a time
    func warm(_ paths: [String]) async {
        let cold = paths.prefix(100).filter { Server.keeps($0) && (saved($0)?.age ?? .max) > Server.warm }
        await withTaskGroup(of: Bool.self) { group in
            var left = cold[...]
            for path in left.prefix(3) { group.addTask { await self.freshen(path, tell: false) } }
            left = left.dropFirst(3)
            while let reached = await group.next() {
                if reached, let path = left.popFirst() { group.addTask { await self.freshen(path, tell: false) } }
            }
        }
    }

    // MARK: The dashboard's files

    /// Gets the newest, when they've changed. They're used the next time the page loads.
    func updateSite() async {
        guard lock.withLock({ if updating { return false }; updating = true; return true }) else { return }
        defer { lock.withLock { updating = false } }
        let get = { (path: String) async throws -> Data in
            let reply = try await self.http(self.home, Asked(path: path))
            guard reply.status == 200 else { throw Off() }
            return reply.body
        }
        guard let data = try? await get("/app/site.json"), let listing = try? JSONDecoder().decode(Site.Listing.self, from: data),
              listing.isSound, listing.version != site.version else { return }
        var bodies: [String: Data] = [:]
        for file in listing.files {
            var body = site.having(file)
            if body == nil { body = try? await get(file.from) }
            guard let body, hex(body) == file.sha256 else { return } // changed on the way (the collector restarted): next time
            bodies[file.name] = body
        }
        guard let new = try? Site.keep(dir.appending(path: "site"), listing, bodies) else { return }
        lock.withLock { _site = new }
        tell(.site)
    }

    func prune() { answers.prune() }

    /// A saved answer as the page asked for it: nothing but "the same" when it already has it
    private static func given(_ answer: Answer, _ same: String?) -> Reply {
        let is304 = same.map { $0.hasPrefix("W/") ? String($0.dropFirst(2)) : $0 } == answer.etag
        return Reply(status: is304 ? 304 : 200, headers: ["content-type": "application/json; charset=utf-8", "etag": answer.etag], body: is304 ? Data() : answer.body)
    }
}
