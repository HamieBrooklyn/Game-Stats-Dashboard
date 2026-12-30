package org.pokepon.stats

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.webkit.JsResult
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayInputStream
import java.net.URLDecoder

private const val ORIGIN = "http://stats.localhost" // a name that's always this phone; nothing of it reaches the network

private const val OLD = """<!doctype html><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">
<style>body{font:16px/1.5 sans-serif;margin:24px;background:#dfe3e6;color:#1b2024}a{color:inherit;font-weight:600}@media(prefers-color-scheme:dark){body{background:#181b1f;color:#eef1f3}}</style>
<h2>This page needs a newer Android System WebView</h2><p>It's the part of Android that shows pages in apps, and it's updated in Google Play. The first screen and your widgets work without it.</p>
<p><a href="https://play.google.com/store/apps/details?id=com.google.android.webview">Update it in Google Play</a></p>"""

/** The dashboard's own pages (../../site), served from the phone. What they ask for goes through [Server]. */
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class Web(private val activity: MainActivity, private val server: Server) : WebView(activity) {
    /** What the page said last: what's open, and which pages there are (tellPhone in site/assets/native.js) */
    var page = JSONObject()
        private set
    private var next: String? = null // where to go once the page is up
    private var up = false
    var files: ValueCallback<Array<Uri>>? = null
    /** Google Play keeps the webview new; on a phone where it couldn't, the pages can't be drawn */
    private val old = (Regex("Chrome/(\\d+)").find(settings.userAgentString)?.groupValues?.get(1)?.toInt() ?: 999) < 123 // (light-dark() in their CSS)

    init {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mediaPlaybackRequiresUserGesture = true
        overScrollMode = OVER_SCROLL_NEVER
        isVerticalScrollBarEnabled = false
        if (BuildConfig.DEBUG) setWebContentsDebuggingEnabled(true)
        webViewClient = Client()
        webChromeClient = Chrome()
    }

    fun start(at: String) { up = false; loadUrl("$ORIGIN/#$at") }

    fun go(to: String) { if (up) tell("go", to) else next = to }

    fun tell(what: String, value: String) = evaluateJavascript("window.STATS_APP?.tell(${JSONObject.quote(what)}, ${JSONObject.quote(value)})", null)

    /** Closes what's open over the page, if anything is, and says whether */
    fun closesSomething(then: (Boolean) -> Unit) = evaluateJavascript("window.STATS_APP?.back()") { then(it == "true") }

    // --- What the page asks for. On the webview's own threads. ---

    private fun respond(request: WebResourceRequest): WebResourceResponse? {
        val url = request.url
        if ("${url.scheme}://${url.authority}" != ORIGIN) return null // the games' icons, YouTube: from where they are
        val headers = request.requestHeaders.mapKeys { it.key.lowercase() }
        // A video from elsewhere in a page can't act as it
        if (headers["origin"].let { it != null && it != ORIGIN } || request.method !in listOf("GET", "HEAD")) return response(Reply.error(403, "origin"))
        val path = url.encodedPath ?: "/"
        if (path == "/config.js") {
            val values = mapOf("HOME" to server.home, "VERSION" to BuildConfig.VERSION_NAME, "OS" to "android").map { "const ${it.key} = ${JSONObject.quote(it.value)};\n" }.joinToString("")
            val page = activity.assets.open("site/page.js").use { String(it.readBytes()) }
            return response(Reply(200, mapOf("content-type" to "text/javascript"), "{\n$values$page}\n".toByteArray()))
        }
        if (path == "/" && old) return response(Reply(200, mapOf("content-type" to "text/html"), OLD.toByteArray()))
        server.site.get(path)?.let { (body, kind) -> return response(Reply(200, mapOf("content-type" to kind), body)) }
        if (path == "/auth/options") return response(Reply.json(200, JSONObject().put("roblox", true)))
        if (path.startsWith("/app/")) {
            // Only our own code can send this header: another origin would have to be let first
            if ("x-app" !in headers) return response(Reply.error(403, "app"))
            return response(forThePage(path.drop(5), URLDecoder.decode((headers["x-body"] ?: "null").replace("+", "%2B"), "UTF-8")))
        }
        if (!path.startsWith("/v1/")) return response(Reply.error(404, "not found"))
        val query = url.encodedQuery?.let { "?$it" }.orEmpty()
        val pass = headers.filterKeys { it == "range" || it == "accept" }
        return response(server.answer(path + query, headers["if-none-match"], "x-saved" in headers, pass))
    }

    private fun response(reply: Reply): WebResourceResponse {
        // (a webview takes no 304 from an app: phone/page.js turns this back into one)
        val same = reply.status in 300..399
        val headers = mutableMapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff")
        for ((name, value) in reply.headers) if (name in KEPT) headers[name] = value
        if (same) headers["X-Same"] = "1"
        val kind = reply.headers["content-type"]?.substringBefore(';') ?: "application/octet-stream"
        return WebResourceResponse(kind, if (kind.startsWith("text/") || kind == "application/json") "utf-8" else null, if (same) 200 else reply.status, "x", headers, ByteArrayInputStream(reply.body))
    }

    /** /app/...: what only the app can do (call in phone/page.js) */
    private fun forThePage(what: String, body: String): Reply {
        val said = JSONTokener(body).nextValue()
        when (what) {
            "pass" -> return Reply(200, mapOf("content-type" to "application/json"), (server.renewed()?.pass?.let(JSONObject::quote) ?: "null").toByteArray())
            "changed" -> server.changed()
            "warm" -> server.warm(Server.paths(body))
            "copy" -> post { activity.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Game Stats", said.toString())) }
            "sign-out" -> post { activity.signOut() }
            "sign-in" -> post { activity.signedOut() }
            "page" -> post {
                page = said as? JSONObject ?: return@post
                up = true
                next?.let { next = null; tell("go", it) }
                activity.onPage(page)
            }
            else -> return Reply.error(404, "not found")
        }
        return Reply(204)
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = try { respond(request) } catch (error: Exception) {
            android.util.Log.w("GameStats", "a request of the page's failed", error)
            response(Reply.error(500, "The app couldn't do that."))
        }

        // Nothing but the dashboard is ever shown in it
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val url = request.url.toString()
            if (url.startsWith("$ORIGIN/")) {
                // The privacy policy and the terms are the website's. (A picture from a board or the chat opens here: only the app is signed in for it.)
                if (request.url.path == "/" || request.url.path!!.startsWith("/v1/plan/file/")) return false
                activity.outside(server.home + request.url.path)
            } else activity.outside(url)
            return true
        }

        override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean { activity.webGone(); return true }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean = ask(message, result, false)
        override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean = ask(message, result, true)
        private fun ask(message: String, result: JsResult, choice: Boolean): Boolean {
            val dialog = AlertDialog.Builder(activity).setMessage(message).setPositiveButton(android.R.string.ok) { _, _ -> result.confirm() }.setOnCancelListener { result.cancel() }
            if (choice) dialog.setNegativeButton(android.R.string.cancel) { _, _ -> result.cancel() }
            dialog.show()
            return true
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            files?.onReceiveValue(null)
            files = callback
            return try {
                val intent = params.createIntent()
                if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                // (a list of kinds, "image/*,video/mp4", isn't one Android knows as a type)
                val kinds = params.acceptTypes.flatMap { it.split(",") }.map(String::trim).filter { '/' in it }
                intent.type = kinds.singleOrNull() ?: "*/*"
                if (kinds.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, kinds.toTypedArray())
                @Suppress("DEPRECATION") activity.startActivityForResult(intent, FILES)
                true
            } catch (_: android.content.ActivityNotFoundException) { files = null; false }
        }
    }

    fun picked(result: Int, data: Intent?) {
        val many = data?.clipData?.let { clip -> Array(clip.itemCount) { clip.getItemAt(it).uri } }
        files?.onReceiveValue(if (result == Activity.RESULT_OK) many ?: WebChromeClient.FileChooserParams.parseResult(result, data) else null)
        files = null
    }

    companion object {
        const val FILES = 7
        private val KEPT = setOf("etag", "content-range", "accept-ranges", "content-disposition", "x-offline")
    }
}
