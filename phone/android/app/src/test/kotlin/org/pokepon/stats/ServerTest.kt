package org.pokepon.stats

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.URI
import java.nio.file.Files

private const val HOME = "https://stats.example"

/** Against a made-up collector: what a page gets, what's asked for, and what's kept */
class ServerTest {
    private val dir: File = Files.createTempDirectory("game-stats").toFile()
    private val asked = mutableListOf<String>()
    private val news = mutableListOf<News>()
    private var collector: (String, Map<String, String>, ByteArray?) -> Reply = { _, _, _ -> Reply(200, mapOf("etag" to "\"1\""), "one".toByteArray()) }
    private val bundled = Site("bundled") { if (it == "index.html") "page".toByteArray() else null }

    private fun open() = Server(HOME, dir, 0, bundled, { method, url, headers, body ->
        val path = url.removePrefix(HOME)
        asked += "$method $path"
        collector(path, headers, body)
    }, Runnable::run).also { server -> server.tell = { news += it } }

    private fun signedIn(): Server = open().also { server ->
        val answers = collector
        collector = { _, _, _ -> Reply.json(200, JSONObject().put("token", "long").put("pass", "short")) }
        val state = URI(server.startSignIn()).query.split("&").first { it.startsWith("state=") }.drop(6)
        assertNull(server.finishSignIn(state, "code", null))
        collector = answers
        asked.clear()
    }
    private fun later() = File(dir, "saved").listFiles().orEmpty().forEach { file ->
        val (head, body) = file.readText().split("\n", limit = 2)
        file.writeText("${JSONObject(head).put("at", System.currentTimeMillis() - 5000)}\n$body")
    }
    private fun text(reply: Reply) = String(reply.body)

    @After fun clean() { dir.deleteRecursively() }

    @Test fun `signing in needs what this phone started, and works once`() {
        val server = open()
        val address = URI(server.startSignIn())
        assertEquals("/auth/app", address.path)
        assertTrue(address.query, Regex("to=phone&challenge=[\\w-]{43}&state=[\\w-]{43}").matches(address.query))
        val state = address.query.substringAfter("state=")
        assertEquals("expired", server.finishSignIn("somebody else's", "code", null))
        assertTrue(asked.isEmpty())
        var sent = JSONObject()
        collector = { _, _, body -> sent = JSONObject(String(body!!)); Reply.json(200, JSONObject().put("token", "long").put("pass", "short")) }
        assertNull(server.finishSignIn(state, "the-code", null))
        assertEquals("the-code", sent.getString("code"))
        assertEquals("long", open().session?.token)
        assertEquals("expired", server.finishSignIn(state, "the-code", null))
        assertEquals("denied", server.run { finishSignIn(URI(startSignIn()).query.substringAfter("state="), null, "denied") })
    }

    @Test fun `saved numbers come at once, and the page hears of newer ones`() {
        val server = signedIn()
        assertEquals("one", text(server.answer("/v1/overview?range=7d")))
        later()
        collector = { _, headers, _ -> assertEquals("\"1\"", headers["If-None-Match"]); Reply(200, mapOf("etag" to "W/\"2\""), "two".toByteArray()) }
        assertEquals("one", text(server.answer("/v1/overview?range=7d", savedWillDo = true)))
        assertEquals(listOf<News>(News.Fresh("/v1/overview?range=7d")), news)
        assertEquals("two", text(server.answer("/v1/overview?range=7d")))
        assertEquals("asked once more, not three times", 2, asked.size)
        assertEquals(304, server.answer("/v1/overview?range=7d", same = "\"2\"").status)
    }

    @Test fun `nothing changed is no news`() {
        val server = signedIn()
        server.answer("/v1/money?range=7d"); later()
        collector = { _, _, _ -> Reply(304) }
        assertEquals("one", text(server.answer("/v1/money?range=7d", savedWillDo = true)))
        assertTrue(news.isEmpty())
        assertTrue(server.saved("/v1/money?range=7d")!!.age < 2000)
    }

    @Test fun `without a connection the last numbers are there, and it says so`() {
        val server = signedIn()
        server.answer("/v1/glance"); later()
        for (down in listOf<() -> Reply>({ throw IOException() }, { Reply(530) })) {
            news.clear()
            collector = { _, _, _ -> down() }
            assertEquals("one", text(server.answer("/v1/glance", savedWillDo = true)))
            assertEquals(listOf<News>(News.Offline), news)
            assertEquals("1", server.answer("/v1/glance").headers["x-offline"])
        }
        assertNotNull(server.session)
    }

    @Test fun `after a change here, saved numbers from before it aren't shown`() {
        val server = signedIn()
        server.answer("/v1/overview?range=7d"); later()
        server.changed()
        collector = { _, _, _ -> Reply(200, mapOf("etag" to "\"2\""), "two".toByteArray()) }
        assertEquals("two", text(server.answer("/v1/overview?range=7d", savedWillDo = true)))
    }

    @Test fun `removed on the People page is signed out here, with nothing left`() {
        val server = signedIn()
        server.answer("/v1/glance"); later()
        collector = { _, _, _ -> Reply(401) }
        server.answer("/v1/glance", savedWillDo = true)
        assertEquals(listOf<News>(News.SignedOut), news)
        assertNull(server.session)
        assertNull(server.saved("/v1/glance"))
        assertEquals(401, server.answer("/v1/glance", savedWillDo = true).status)
        assertFalse(File(dir, "saved").exists() || File(dir, "session.json").exists())
    }

    @Test fun `what somebody's boards say isn't kept`() {
        val server = signedIn()
        server.answer("/v1/plan/boards")
        assertNull(server.saved("/v1/plan/boards"))
    }

    @Test fun `the session renews itself, and only its owner's`() {
        val server = signedIn()
        assertEquals("long", server.renewed()?.token)
        assertTrue(asked.isEmpty())
        val file = File(dir, "session.json")
        file.writeText(JSONObject(file.readText()).put("at", 0).toString())
        val old = open()
        collector = { _, _, _ -> throw IOException() }
        assertEquals("offline: stays", "long", old.renewed()?.token)
        collector = { _, headers, _ -> assertEquals("Bearer long", headers["Authorization"]); Reply.json(200, JSONObject().put("token", "new").put("pass", "p")) }
        assertEquals("new", old.renewed()?.token)
        assertNull("another collector's session is no use", Server("https://other.example", dir, 0, bundled, { _, _, _, _ -> Reply(200) }, Runnable::run).session)
    }

    @Test fun `the dashboard's files keep up, whole or not at all`() {
        val server = open()
        assertEquals("page", server.site.get("/")?.first?.let(::String))
        val files = mutableMapOf("/" to "new page", "/assets-1/app.js" to "code()")
        fun list(name: String = "assets/app.js", code: String = "code()") = """{"version":"abc123","files":[{"name":"index.html","from":"/","sha256":"${hex("new page".toByteArray())}"},{"name":"$name","from":"/assets-1/app.js","sha256":"${hex(code.toByteArray())}"}]}"""
        var listing = list(code = "something else")
        collector = { path, _, _ -> Reply(200, body = (if (path == "/app/site.json") listing else files.getValue(path)).toByteArray()) }
        server.updateSite()
        assertEquals("a file that isn't what the list says: all of it waits", "bundled", server.site.version)
        for (bad in listOf("../app.js", "assets/../../x", "assets/a/b.js", "assets/.x", "other.html")) { listing = list(bad); server.updateSite(); assertEquals(bad, "bundled", server.site.version) }
        listing = list()
        server.updateSite()
        assertEquals("abc123", open().site.version)
        assertEquals("code()", server.site.get("/assets-1/app.js")?.first?.let(::String))
        assertEquals(listOf<News>(News.NewSite), news)
        for (path in listOf("/assets/../site.json", "/site.json", "/assets", "/assets/none.js")) assertNull(path, server.site.get(path))
        assertEquals("a newer app brings newer files", "bundled", Site.open(File(dir, "site"), System.currentTimeMillis() + 60_000, bundled).version)
    }
}

class GlanceTest {
    @Test fun `numbers fit in a widget and never say more than there are`() {
        assertEquals(listOf("0", "9,999", "10k", "12.3k", "123k", "1.2M"), listOf(0L, 9_999, 10_049, 12_399, 123_999, 1_299_999).map(::short))
    }

    @Test fun `a glance is read, also with things missing`() {
        val glance = Glance.parse("""{"at":5,"online":69,"players":367,"robux":1979,"avgSession":693.04,"d1":0.2202,"newPlayers":null,"line":[1,null,3],"games":[{"id":"new","name":"New","slot":5,"icon":null,"online":null,"line":[]},{"id":"cars","name":"Cars","slot":1,"icon":"https://x/y.png","online":51,"line":[1]}]}""".toByteArray())!!
        assertEquals(listOf("69", "367", "1,979", "–", "11m 33s", "22.0%"), Metric.entries.map { it.of(glance.all) })
        assertEquals(listOf(1, null, 3), glance.all.line)
        assertEquals(listOf("cars", "new"), glance.ranked.map { it.id })
        assertNull(glance.find("gone"))
        assertNull(Glance.parse("<html>".toByteArray()))
    }
}
