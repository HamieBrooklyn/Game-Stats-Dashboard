package org.pokepon.stats

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong

/** An answer of the collector's. at: when it last said this is how it is, in ms. */
class Answer(val etag: String, val at: Long, val body: ByteArray) {
    val age get() = System.currentTimeMillis() - at
}

fun hex(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

private val drafts = AtomicLong()

/** Writes a file whole or not at all: a half-written one is never read */
fun File.writeWhole(bytes: ByteArray) {
    parentFile?.mkdirs()
    val draft = File("$path.part${drafts.incrementAndGet()}")
    draft.writeBytes(bytes)
    if (!draft.renameTo(this)) { draft.delete(); throw IOException("can't write $this") }
}

/**
 * The last answers, kept on the phone, so a page or a widget shows its numbers at once and brings them up to date after.
 * One file per path: a line of JSON (path, etag, when), then the answer as it came. Signing out empties it.
 */
class Saved(private val dir: File) {
    private fun file(path: String) = File(dir, hex(path.toByteArray()).take(32))

    fun get(path: String): Answer? = try {
        val bytes = file(path).readBytes()
        val end = bytes.indexOf('\n'.code.toByte())
        val head = JSONObject(String(bytes, 0, end))
        if (head.getString("path") == path) Answer(head.getString("etag"), head.getLong("at"), bytes.copyOfRange(end + 1, bytes.size)) else null
    } catch (_: Exception) { null }

    fun put(path: String, etag: String, body: ByteArray) {
        val head = JSONObject().put("path", path).put("etag", etag).put("at", System.currentTimeMillis())
        try { file(path).writeWhole("$head\n".toByteArray() + body) } catch (_: IOException) { } // (a full phone only makes it slower)
    }

    fun clear() { dir.deleteRecursively() }

    /** Two weeks, and 400 answers at most */
    fun prune() {
        val old = System.currentTimeMillis() - 14 * 86_400_000L
        dir.listFiles().orEmpty().sortedByDescending { it.lastModified() }
            .forEachIndexed { index, file -> if (index >= 400 || file.lastModified() < old || '.' in file.name) file.delete() }
    }
}
