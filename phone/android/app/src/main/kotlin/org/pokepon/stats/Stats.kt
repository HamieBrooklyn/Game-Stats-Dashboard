package org.pokepon.stats

import android.annotation.SuppressLint
import android.app.Application
import android.content.Context
import android.net.http.HttpEngine
import android.net.http.HttpException
import android.net.http.UploadDataProvider
import android.net.http.UploadDataSink
import android.net.http.UrlRequest
import android.net.http.UrlResponseInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.nio.ByteBuffer
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** What the app and its widgets share: one per process, and nothing in it starts before it's asked for */
class Stats : Application() {
    val server by lazy {
        val updated = packageManager.getPackageInfo(packageName, 0).lastUpdateTime
        val bundled = Site("bundled") { name -> try { assets.open("site/$name").use { it.readBytes() } } catch (_: IOException) { null } }
        val http = if (Build.VERSION.SDK_INT >= 34) QuicHttp(this) else PlainHttp()
        Server(BuildConfig.HOME, File(filesDir, "stats"), updated, bundled, http, background)
    }
    val icons by lazy { Icons(File(cacheDir, "icons")) }

    companion object {
        val main = Handler(Looper.getMainLooper())
        val background: ExecutorService = ThreadPoolExecutor(6, 6, 20, TimeUnit.SECONDS, LinkedBlockingQueue()).apply { allowCoreThreadTimeOut(true) }
    }
}

val Context.stats get() = applicationContext as Stats

private const val PATIENCE = 30L // seconds
private val AGENT = "GameStats/${BuildConfig.VERSION_NAME} Android"

/** Android's own Chrome network stack: HTTP/3, so a phone that's just woken up asks and is answered in one go */
@SuppressLint("NewApi") // (only made from Android 14 on: Stats.server)
private class QuicHttp(context: Context) : Http {
    private val engine = HttpEngine.Builder(context).setUserAgent(AGENT).setEnableBrotli(true).setEnableQuic(true)
        .setStoragePath(File(context.cacheDir, "http").apply { mkdirs() }.path)
        .setEnableHttpCache(HttpEngine.Builder.HTTP_CACHE_DISK_NO_HTTP, 256 * 1024) // (only what it learns about the server)
        .apply { URI(BuildConfig.HOME).takeIf { it.scheme == "https" }?.let { addQuicHint(it.host, 443, 443) } }
        .build()

    override fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?): Reply {
        val done = CompletableFuture<Reply>()
        val received = ByteArrayOutputStream()
        val callback = object : UrlRequest.Callback {
            override fun onRedirectReceived(request: UrlRequest, info: UrlResponseInfo, to: String) { request.cancel() }
            override fun onResponseStarted(request: UrlRequest, info: UrlResponseInfo) { request.read(ByteBuffer.allocateDirect(64 * 1024)) }
            override fun onReadCompleted(request: UrlRequest, info: UrlResponseInfo, buffer: ByteBuffer) {
                buffer.flip()
                received.write(ByteArray(buffer.remaining()).also(buffer::get))
                buffer.clear()
                request.read(buffer)
            }
            override fun onSucceeded(request: UrlRequest, info: UrlResponseInfo) {
                done.complete(Reply(info.httpStatusCode, info.headers.asMap.entries.associate { it.key.lowercase() to it.value.last() }, received.toByteArray()))
            }
            override fun onFailed(request: UrlRequest, info: UrlResponseInfo?, error: HttpException) { done.completeExceptionally(error) }
            override fun onCanceled(request: UrlRequest, info: UrlResponseInfo?) { done.completeExceptionally(IOException("cancelled")) }
        }
        val builder = engine.newUrlRequestBuilder(url, Runnable::run, callback).setHttpMethod(method).setDirectExecutorAllowed(true)
        for ((name, value) in headers) builder.addHeader(name, value)
        if (body != null) builder.setUploadDataProvider(object : UploadDataProvider() {
            private val left = ByteBuffer.wrap(body)
            override fun getLength() = body.size.toLong()
            override fun read(sink: UploadDataSink, buffer: ByteBuffer) {
                val part = left.slice().apply { limit(minOf(buffer.remaining(), left.remaining())) }
                left.position(left.position() + part.remaining())
                buffer.put(part)
                sink.onReadSucceeded(false)
            }
            override fun rewind(sink: UploadDataSink) { left.rewind(); sink.onRewindSucceeded() }
        }, Runnable::run)
        val request = builder.build()
        request.start()
        return try { done.get(PATIENCE, TimeUnit.SECONDS) } catch (error: Exception) {
            request.cancel()
            throw IOException(error)
        }
    }
}

/** Before Android 14 */
private class PlainHttp : Http {
    override fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?): Reply {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 10_000
        connection.readTimeout = PATIENCE.toInt() * 1000
        connection.useCaches = false
        connection.setRequestProperty("User-Agent", AGENT)
        for ((name, value) in headers) connection.setRequestProperty(name, value)
        if (body != null) { connection.doOutput = true; connection.setFixedLengthStreamingMode(body.size); connection.outputStream.use { it.write(body) } }
        val status = connection.responseCode
        val answer = (if (status >= 400) connection.errorStream else connection.inputStream)?.use { it.readBytes() } ?: ByteArray(0)
        return Reply(status, connection.headerFields.filterKeys { it != null }.entries.associate { it.key.lowercase() to it.value.last() }, answer)
    }
}
