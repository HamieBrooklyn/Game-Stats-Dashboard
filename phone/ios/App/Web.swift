import UIKit
import WebKit

/// The dashboard's own pages (../../site), served from the phone under stats://localhost. What they ask for goes through Server.
@MainActor final class Web: NSObject {
    let view: WKWebView
    private weak var model: Model?
    private let server = Stats.server
    private var next: String? // where to go once the page is up
    private var up = false
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]
    private static let origin = "stats://localhost"

    init(model: Model, at path: String) {
        self.model = model
        let settings = WKWebViewConfiguration()
        settings.allowsInlineMediaPlayback = true
        settings.suppressesIncrementalRendering = false
        let handler = Handler()
        settings.setURLSchemeHandler(handler, forURLScheme: "stats")
        view = WKWebView(frame: UIScreen.main.bounds, configuration: settings)
        super.init()
        handler.web = self
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isOpaque = false
        view.backgroundColor = Look.ground.ui
        view.underPageBackgroundColor = Look.ground.ui
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.showsVerticalScrollIndicator = false
        view.allowsBackForwardNavigationGestures = true // from the left edge: the page before
        view.allowsLinkPreview = false
        view.scrollView.keyboardDismissMode = .interactive
        view.scrollView.bouncesZoom = false // (nothing zooms: site/assets/app.js says so to the page)
        #if DEBUG
        view.isInspectable = true
        #endif
        view.load(URLRequest(url: URL(string: "\(Web.origin)/#\(path)")!))
    }

    static func forget() { WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {} }

    func go(_ path: String) { if up { tell("go", path) } else { next = path } }

    func tell(_ what: String, _ value: String) {
        view.callAsyncJavaScript("window.STATS_APP?.tell(what, value)", arguments: ["what": what, "value": value], in: nil, in: .page)
    }

    // MARK: What the page asks for

    /// (WebKit holds on to its handler, so this one only knows the way to the rest)
    private final class Handler: NSObject, WKURLSchemeHandler {
        weak var web: Web?
        func webView(_ view: WKWebView, start task: any WKURLSchemeTask) { web?.start(task) }
        func webView(_ view: WKWebView, stop task: any WKURLSchemeTask) { web?.running.removeValue(forKey: ObjectIdentifier(task))?.cancel() }
    }

    private func start(_ task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task), request = task.request
        running[id] = Task {
            let reply = await respond(request)
            // (one that was stopped meanwhile must hear nothing more)
            guard running.removeValue(forKey: id) != nil, let url = request.url else { return }
            var headers = reply.headers
            headers["X-Content-Type-Options"] = "nosniff"
            headers["Cache-Control"] = headers["Cache-Control"] ?? "no-store"
            headers["content-length"] = String(reply.body.count)
            for gone in ["content-encoding", "transfer-encoding", "set-cookie"] { headers[gone] = nil }
            task.didReceive(HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers)!)
            task.didReceive(reply.body)
            task.didFinish()
        }
    }

    private func respond(_ request: URLRequest) async -> Reply {
        guard let url = request.url, url.host() == "localhost" else { return .error(404, "not found") }
        let path = url.path(percentEncoded: true).isEmpty ? "/" : url.path(percentEncoded: true)
        let method = request.httpMethod ?? "GET"
        // A video from elsewhere in a page can't act as it
        if let origin = request.value(forHTTPHeaderField: "Origin"), origin != Web.origin { return .error(403, "origin") }
        if method == "GET" || method == "HEAD" {
            if path == "/config.js" { return Reply(status: 200, headers: ["content-type": "text/javascript; charset=utf-8"], body: Web.config) }
            if let (body, kind) = server.site.get(path) { return Reply(status: 200, headers: ["content-type": kind], body: body) }
        }
        let body = request.httpBody ?? request.httpBodyStream.map(Web.read) ?? Data()
        if path == "/auth/options" { return .json(200, ["roblox": true]) }
        if path == "/auth/logout" && method == "POST" { model?.signOut(); return .json(200, ["ok": true]) }
        if path.hasPrefix("/app/") {
            // Only our own code can send this header: another origin would have to be let first
            guard method == "POST", request.value(forHTTPHeaderField: "X-App") != nil else { return .error(403, "app") }
            return await forThePage(String(path.dropFirst(5)), body)
        }
        guard path.hasPrefix("/v1/") else { return .error(404, "not found") }
        var asked = Asked(method: method, path: path + (url.query(percentEncoded: true).map { "?\($0)" } ?? ""), body: method == "GET" ? nil : body)
        for name in ["Content-Type", "Range", "Accept"] { asked.headers[name.lowercased()] = request.value(forHTTPHeaderField: name) }
        return await server.answer(asked, same: request.value(forHTTPHeaderField: "If-None-Match"), savedWillDo: request.value(forHTTPHeaderField: "X-Saved") != nil)
    }

    /// POST /app/...: what only the app can do (call in phone/page.js)
    private func forThePage(_ what: String, _ body: Data) async -> Reply {
        switch what {
        case "pass": return .json(200, await server.renewed()?.pass)
        case "warm":
            let paths = (try? JSONDecoder().decode([String].self, from: body)) ?? []
            Task.detached(priority: .utility) { [server] in await server.warm(paths) }
        case "copy": UIPasteboard.general.string = (try? JSONDecoder().decode(String.self, from: body)) ?? ""
        case "sign-in": model?.signedOut()
        case "page":
            guard let page = try? JSONDecoder().decode(Page.self, from: body) else { return .error(400, "page") }
            up = true
            view.scrollView.pinchGestureRecognizer?.isEnabled = false // (WebKit makes it with the page)
            if let path = next { next = nil; tell("go", path); model?.page.pages = page.pages } else { model?.said(page) } // (it may be there already, and say nothing more)
        default: return .error(404, "not found")
        }
        return Reply(status: 204)
    }

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(contentsOf: buffer[..<count]) }
        return data
    }

    private static let config: Data = {
        let page = Bundle.main.url(forResource: "page", withExtension: "js", subdirectory: "site").flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
        let text = { (value: String) in String(decoding: (try? JSONEncoder().encode(value)) ?? Data(), as: UTF8.self) }
        return Data("{\nconst HOME = \(text(Stats.home));\nconst VERSION = \(text(Stats.version));\nconst OS = 'ios';\n\(page)}\n".utf8)
    }()
}

extension Web: WKNavigationDelegate, WKUIDelegate {
    /// The browser, or Roblox. Only those: a link in a chat must not start anything else.
    private func outside(_ url: URL) {
        if ["https", "http", "roblox"].contains(url.scheme ?? "") { UIApplication.shared.open(url) }
    }

    // Nothing but the dashboard is ever shown in it
    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if let frame = action.targetFrame, !frame.isMainFrame { return url.scheme == "about" || url.host() == "www.youtube-nocookie.com" ? .allow : .cancel }
        if url.scheme == "stats" {
            // A picture from a board or the chat opens here: only the app is signed in for it. The privacy policy and the terms are the website's.
            if url.path() == "/" || url.path() == "" || url.path().hasPrefix("/v1/plan/file/") {
                if action.targetFrame == nil { view.load(action.request); return .cancel }
                return .allow
            }
            if let site = URL(string: Stats.home + url.path()) { outside(site) }
        } else { outside(url) }
        return .cancel
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { model?.webGone() }

    func webView(_ view: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async { _ = await ask(message, choice: false) }
    func webView(_ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool { await ask(message, choice: true) }

    private func ask(_ message: String, choice: Bool) async -> Bool {
        guard var top = view.window?.rootViewController else { return false }
        while let over = top.presentedViewController { top = over }
        return await withCheckedContinuation { done in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            if choice { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) }) }
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: true) })
            top.present(alert, animated: true)
        }
    }
}
