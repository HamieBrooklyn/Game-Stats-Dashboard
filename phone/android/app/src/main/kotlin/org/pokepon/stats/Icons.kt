package org.pokepon.stats

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.util.LruCache
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

private const val SIDE = 128 // pixels

/** The games' icons, from Roblox, kept on the phone with their corners rounded. A game with a new icon has a new address. */
class Icons(private val dir: File) {
    private val near = LruCache<String, Bitmap>(60)
    private val tried = ConcurrentHashMap<String, Long>()

    /** What's here already */
    fun get(url: String?): Bitmap? {
        if (url == null) return null
        return near[url] ?: BitmapFactory.decodeFile(file(url).path)?.also { near.put(url, it) }
    }

    /** Gets the ones that aren't. Blocks. True: there's something new to draw. */
    fun fetch(urls: List<String?>): Boolean {
        val missing = urls.filterNotNull().distinct().filter { get(it) == null && System.currentTimeMillis() - (tried[it] ?: 0) > 10 * 60_000 }
        return missing.count(::fetch) > 0
    }

    private fun fetch(url: String): Boolean = try {
        tried[url] = System.currentTimeMillis()
        val address = URL(url)
        require(address.protocol == "https" && address.host.endsWith(".rbxcdn.com"))
        val connection = address.openConnection() as HttpURLConnection
        connection.connectTimeout = 8000
        connection.readTimeout = 8000
        val whole = connection.inputStream.use(BitmapFactory::decodeStream)
        val icon = rounded(whole)
        dir.mkdirs()
        val out = java.io.ByteArrayOutputStream().also { icon.compress(Bitmap.CompressFormat.PNG, 100, it) }
        file(url).writeWhole(out.toByteArray())
        near.put(url, icon)
        true
    } catch (_: Exception) { false }

    private fun rounded(whole: Bitmap): Bitmap {
        val scaled = Bitmap.createScaledBitmap(whole, SIDE, SIDE, true)
        val made = Bitmap.createBitmap(SIDE, SIDE, Bitmap.Config.ARGB_8888)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(scaled, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
        Canvas(made).drawRoundRect(0f, 0f, SIDE.toFloat(), SIDE.toFloat(), SIDE * .22f, SIDE * .22f, paint)
        return made
    }

    private fun file(url: String) = File(dir, hex(url.toByteArray()).take(32))
}
