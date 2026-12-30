package org.pokepon.stats

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executor

class Reply(val status: Int, val headers: Map<String, String> = emptyMap(), val body: ByteArray = ByteArray(0)) {
    companion object {
        fun json(status: Int, value: Any) = Reply(status, mapOf("content-type" to "application/json"), value.toString().toByteArray())
        fun error(status: Int, text: String) = json(status, JSONObject().put("error", text))
        fun offline() = error(503, "Can't reach the collector. Is the Mac on and the tunnel running?").let { Reply(it.status, it.headers + ("x-offline" to "1"), it.body) }
    }
}

/** One request, answered. Throws an IOException when there's no answer. Never follows a redirect: the token stays here. */
fun interface Http { fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?): Reply }

/** What's kept of signing in. pass: the short key the pages use for the live connection, uploads and changes. */
class Session(val home: String, val token: String, val pass: String, val at: Long) {
    fun toJson() = JSONObject().put("home", home).put("token", token).put("pass", pass).put("at", at)
}

/** What the page and the first screen are told */
sealed interface News {
    /** There's a newer answer for this path than the one that was given */
    data class Fresh(val path: String) : News
    data object Offline : News
    data object SignedOut : News
    /** A new version of the dashboard is ready */
    data object NewSite : News
}

/**
 * Everything between the app and the collector: the session, what the pages ask for, and the saved answers. The Mac and
 * Windows app does the same (app/src/server.rs). Blocks: never called on the main thread, except [saved] and [session].
 */
class Server(val home: String, private val dir: File, builtAt: Long, bundled: Site, private val http: Http, private val background: Executor) {
    @Volatile var session: Session? = try {
        JSONObject(File(dir, "session.json").readText()).run { Session(getString("home"), getString("token"), getString("pass"), getLong("at")) }.takeIf { it.home == home }
    } catch (_: Exception) { null }
        private set
    @Volatile var site = Site.open(File(dir, "site"), builtAt, bundled)
        private set
    /** Told on whichever thread it's found out */
    @Volatile var tell: (News) -> Unit = {}
    /** When something was last changed from here: what was saved before may no longer be so */
    @Volatile private var changed = 0L
    private val answers = Saved(File(dir, "saved"))

    fun saved(path: String) = if (session == null) null else answers.get(path)
    fun changed() { changed = System.currentTimeMillis() }

    // --- The session ---

    /** The page to open in the browser to sign in. The browser comes back with a code that only works with this secret half. */
    fun startSignIn(): String {
        val state = random(); val verifier = random()
        File(dir, "signing-in.json").writeWhole(JSONObject().put("state", state).put("verifier", verifier).toString().toByteArray())
        val challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
        return "$home/auth/app?to=phone&challenge=$challenge&state=$state"
    }

    /** What the browser came back with. Null: signed in. Otherwise why not. */
    fun finishSignIn(state: String?, code: String?, error: String?): String? {
        val file = File(dir, "signing-in.json")
        val started = try { JSONObject(file.readText()) } catch (_: Exception) { return "expired" }
        if (state != started.getString("state")) return "expired"
        file.delete()
        if (code == null) return error ?: "failed"
        val given = try { sessionFrom("/auth/app/token", JSONObject().put("code", code).put("verifier", started.getString("verifier")), null) } catch (_: IOException) { return "offline" }
        answers.clear() // somebody else's, if anybody's
        keep(given.second ?: return "failed")
        return null
    }

    @Synchronized private fun keep(new: Session) {
        File(dir, "session.json").writeWhole(new.toJson().toString().toByteArray())
        session = new
    }

    @Synchronized fun signOut() {
        session = null
        File(dir, "session.json").delete()
        answers.clear()
    }

    /** The collector turned this token down: signed out, unless there's another by now */
    private fun turnedDown(token: String) {
        if (session?.token == token) { signOut(); tell(News.SignedOut) }
    }

    private fun sessionFrom(path: String, body: JSONObject, token: String?): Pair<Int, Session?> {
        val headers = mapOf("Content-Type" to "application/json") + if (token != null) mapOf("Authorization" to "Bearer $token") else emptyMap()
        val reply = http.send("POST", home + path, headers, body.toString().toByteArray())
        if (reply.status != 200) return reply.status to null
        return 200 to try { JSONObject(String(reply.body)).run { Session(home, getString("token"), getString("pass"), System.currentTimeMillis()) } } catch (_: Exception) { null }
    }

    /** The session, renewed when it's been a while. Offline, the old one stays. */
    fun renewed(): Session? {
        val old = session ?: return null
        if (System.currentTimeMillis() - old.at < 6 * 3_600_000L) return old
        try {
            val (status, new) = sessionFrom("/auth/app/renew", JSONObject(), old.token)
            // (signed out while it was on its way: stays that way)
            if (status == 401) turnedDown(old.token) else if (new != null && session?.token == old.token) keep(new)
        } catch (_: IOException) { }
        return session
    }

    // --- Numbers ---

    private fun ask(path: String, etag: String?, headers: Map<String, String> = emptyMap()): Reply {
        val token = session?.token
        val all = headers.toMutableMap()
        if (token != null) all["Authorization"] = "Bearer $token"
        if (etag != null) all["If-None-Match"] = etag
        val reply = http.send("GET", home + path, all, null)
        // Cloudflare answers 502 and up by itself while the collector or its tunnel is off
        if (reply.status >= 502) throw IOException("the collector is off")
        if (reply.status == 401 && token != null) turnedDown(token)
        return reply
    }

    /**
     * What a page gets for a GET. savedWillDo: it draws whatever is saved, and is told when there's something newer.
     * same: the etag it already has; then the answer is a 304.
     */
    fun answer(path: String, same: String? = null, savedWillDo: Boolean = false, headers: Map<String, String> = emptyMap()): Reply {
        if (session == null) return Reply.error(401, "Sign in again.")
        if (!keeps(path) || headers.keys.any { it.equals("range", true) }) return try { ask(path, same, headers) } catch (_: IOException) { Reply.offline() }
        val known = answers.get(path)
        if (known != null && (savedWillDo || known.age < JUST_NOW) && known.at > changed) {
            if (known.age >= JUST_NOW) background.execute { freshen(path, true) }
            return given(known, same)
        }
        return try { fetch(path, known, same) } catch (_: IOException) {
            // From before a change, but better than nothing
            val left = if (savedWillDo) answers.get(path) else null
            if (left == null) Reply.offline() else { tell(News.Offline); given(left, same) }
        }
    }

    /** Asks for an answer that's kept, sending what's saved of it along so that only a change comes back */
    private fun fetch(path: String, known: Answer?, same: String? = null): Reply {
        val token = session?.token
        val reply = ask(path, known?.etag)
        val mine = session?.token == token && token != null // not signed out, or in as another, meanwhile
        if (reply.status == 304 && known != null) {
            if (mine) answers.put(path, known.etag, known.body)
            return given(known, same)
        }
        // (who's signed in has no etag of the collector's: what it says is one)
        val etag = reply.headers["etag"]?.removePrefix("W/") ?: if (path == "/v1/me") "\"${hex(reply.body).take(24)}\"" else null
        if (reply.status != 200 || etag == null || !mine) return reply
        answers.put(path, etag, reply.body)
        return given(Answer(etag, System.currentTimeMillis(), reply.body), same)
    }

    /** Brings a saved answer up to date. tell: a page has the old one. False: nobody answered. */
    fun freshen(path: String, tell: Boolean): Boolean {
        val known = saved(path)
        try {
            val reply = fetch(path, known)
            // (also when it's gone, or not theirs any more: the page asks again and hears it)
            if (tell && reply.status != 401 && (reply.status != 200 || saved(path)?.etag != known?.etag)) this.tell(News.Fresh(path))
            return true
        } catch (_: IOException) {
            if (tell) this.tell(News.Offline)
            return false
        }
    }

    /** Fetches pages before anybody opens them, a few at a time */
    fun warm(paths: List<String>) {
        val queue = ConcurrentLinkedQueue(paths.take(100).filter { keeps(it) && (saved(it)?.age ?: Long.MAX_VALUE) > WARM })
        repeat(3) { background.execute { while (true) if (!freshen(queue.poll() ?: break, false)) break } }
    }

    // --- The dashboard's files ---

    /** Gets the newest, when they've changed. They're used the next time the page loads. */
    @Synchronized fun updateSite() {
        try {
            val get = { path: String -> http.send("GET", home + path, emptyMap(), null).also { if (it.status != 200) throw IOException("${it.status}") }.body }
            val listing = Site.parse(String(get("/app/site.json")))
            if (listing.version == site.version || !listing.isSound) return
            val bodies = listing.files.associate { entry ->
                val body = site.having(entry) ?: get(entry.from)
                if (hex(body) != entry.sha256) return // changed on the way (the collector restarted): next time
                entry.name to body
            }
            site = Site.keep(File(dir, "site"), listing, bodies) ?: return
            tell(News.NewSite)
        } catch (_: Exception) { } // next time
    }

    fun prune() = answers.prune()

    companion object {
        const val JUST_NOW = 2_000L // an answer this fresh isn't asked for again
        const val WARM = 60_000L // nor is one this fresh, when nobody's waiting for it

        /** An answer that can be shown again later: numbers, which come with an etag, and who's signed in */
        fun keeps(path: String) = path.startsWith("/v1/") && !path.startsWith("/v1/plan/")

        /** A saved answer as the page asked for it: nothing but "the same" when it already has it */
        private fun given(answer: Answer, same: String?) = mapOf("content-type" to "application/json", "etag" to answer.etag).let {
            if (same?.removePrefix("W/") == answer.etag) Reply(304, it) else Reply(200, it, answer.body)
        }

        private fun random() = ByteArray(32).also { SecureRandom().nextBytes(it) }.let { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }

        fun paths(json: String): List<String> = try { JSONArray(json).let { list -> List(list.length()) { list.getString(it) } } } catch (_: Exception) { emptyList() }
    }
}
