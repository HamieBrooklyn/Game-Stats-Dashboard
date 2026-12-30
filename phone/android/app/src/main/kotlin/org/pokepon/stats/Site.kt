package org.pokepon.stats

import org.json.JSONObject
import java.io.File

/**
 * The dashboard's own files. The app comes with the ones it was built with; after that it keeps up with the collector's
 * (GET /app/site.json), so a change to the site reaches the app without a new version of it.
 */
class Site(val version: String, private val read: (String) -> ByteArray?) {
    class Entry(val name: String, val from: String, val sha256: String)
    class Listing(val version: String, val files: List<Entry>, val text: String) {
        /** Only index.html and plain names in assets/: nothing the collector sends is ever written anywhere else */
        val isSound get() = PLAIN.matches(version) && files.size < 1000 && files.any { it.name == "index.html" } &&
            files.all { it.from.startsWith("/") && (it.name == "index.html" || (it.name.startsWith("assets/") && PLAIN.matches(it.name.drop(7)))) }
    }

    /** "/", "/assets/app.js" or "/assets-<version>/app.js": what's there and what kind it is */
    fun get(path: String): Pair<ByteArray, String>? {
        val name = nameOf(path) ?: return null
        return read(name)?.let { it to kind(name) }
    }

    fun having(entry: Entry) = read(entry.name)?.takeIf { hex(it) == entry.sha256 }

    companion object {
        private val PLAIN = Regex("[A-Za-z0-9_-][A-Za-z0-9_.-]*")

        fun nameOf(path: String): String? {
            if (path == "/" || path == "/index.html") return "index.html"
            val (dir, name) = path.removePrefix("/").split("/").takeIf { it.size == 2 } ?: return null
            return if ((dir == "assets" || dir.startsWith("assets-")) && PLAIN.matches(name)) "assets/$name" else null
        }

        fun kind(name: String) = when (name.substringAfterLast('.')) {
            "html" -> "text/html"
            "js" -> "text/javascript"
            "css" -> "text/css"
            "svg" -> "image/svg+xml"
            "woff2" -> "font/woff2"
            "webp" -> "image/webp"
            "png" -> "image/png"
            else -> "text/plain"
        }

        fun parse(text: String): Listing {
            val json = JSONObject(text)
            val files = json.getJSONArray("files")
            return Listing(json.getString("version"), List(files.length()) { files.getJSONObject(it).run { Entry(getString("name"), getString("from"), getString("sha256")) } }, text)
        }

        /** The newest whole copy on the phone, or the one the app came with (or, after an update of the app, was it older?) */
        fun open(dir: File, builtAt: Long, bundled: Site): Site = try {
            val current = File(dir, "current")
            if (current.lastModified() < builtAt) bundled else at(dir, current.readText().trim()) ?: bundled
        } catch (_: Exception) { bundled }

        fun at(dir: File, version: String): Site? {
            if (!PLAIN.matches(version)) return null
            val home = File(dir, version)
            val listing = try { parse(File(home, "site.json").readText()) } catch (_: Exception) { return null }
            // (each was checked when it was written, whole or not at all: only whether it's there is asked at the start)
            if (!listing.isSound || !listing.files.all { File(home, it.name).isFile }) return null
            return Site(version) { name -> try { File(home, name).readBytes() } catch (_: Exception) { null } }
        }

        /** Puts a whole new version on the phone and makes it the one to open; older ones go */
        fun keep(dir: File, listing: Listing, bodies: Map<String, ByteArray>): Site? {
            val home = File(dir, listing.version)
            for ((name, body) in bodies) File(home, name).writeWhole(body)
            File(home, "site.json").writeWhole(listing.text.toByteArray())
            File(dir, "current").writeWhole(listing.version.toByteArray())
            for (old in dir.listFiles().orEmpty()) if (old.isDirectory && old.name != listing.version) old.deleteRecursively()
            return at(dir, listing.version)
        }
    }
}
