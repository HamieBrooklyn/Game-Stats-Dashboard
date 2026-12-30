package org.pokepon.stats

import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.text.format.DateFormat
import android.util.SizeF
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.util.Date

enum class Kind(val label: String, val about: String, val provider: Class<out Widget>) {
    PLAYING("Playing now", "Players online, with the last 24 hours as a line", PlayingWidget::class.java),
    NUMBERS("Numbers", "The numbers you pick, over the last 24 hours", NumbersWidget::class.java),
    GAMES("Game list", "Every game with who's playing it, most played first", GamesWidget::class.java)
}
enum class Paint(val label: String) { AUTO("Automatic"), LIGHT("Light"), DARK("Dark"), COLOUR("Game's colour") }

/** What someone chose for one widget */
class Choice(val game: String = "all", val paint: Paint = Paint.AUTO, val metrics: List<Metric> = listOf(Metric.ONLINE, Metric.PLAYERS, Metric.ROBUX, Metric.NEW), val line: Boolean = true) {
    fun with(game: String = this.game, paint: Paint = this.paint, metrics: List<Metric> = this.metrics, line: Boolean = this.line) = Choice(game, paint, metrics, line)
    fun toJson() = JSONObject().put("game", game).put("paint", paint.name).put("metrics", JSONArray(metrics.map { it.name })).put("line", line).toString()

    companion object {
        fun of(json: String?): Choice = try {
            JSONObject(json!!).run {
                Choice(getString("game"), Paint.valueOf(getString("paint")), getJSONArray("metrics").let { list -> List(list.length()) { Metric.valueOf(list.getString(it)) } }, getBoolean("line"))
            }
        } catch (_: Exception) { Choice() }
    }
}

object Widgets {
    private fun prefs(context: Context) = context.getSharedPreferences("widgets", 0)
    fun choice(context: Context, id: Int) = Choice.of(prefs(context).getString("$id", null))
    fun choose(context: Context, id: Int, choice: Choice) = prefs(context).edit().putString("$id", choice.toJson()).apply()
    fun forget(context: Context, ids: IntArray) = prefs(context).edit().apply { ids.forEach { remove("$it") } }.apply()

    private fun ids(context: Context, kind: Kind) = AppWidgetManager.getInstance(context)?.getAppWidgetIds(ComponentName(context, kind.provider)) ?: IntArray(0)

    /** Every widget, from what's saved */
    fun drawAll(context: Context, busy: Boolean = false) {
        val glance = glance(context)
        for (kind in Kind.entries) for (id in ids(context, kind)) draw(context, kind, id, glance, busy)
    }

    fun glance(context: Context) = context.stats.server.saved(Glance.PATH)?.body?.let(Glance::parse)

    fun draw(context: Context, kind: Kind, id: Int, glance: Glance? = glance(context), busy: Boolean = false) {
        val manager = AppWidgetManager.getInstance(context)
        val choice = choice(context, id)
        val options = manager.getAppWidgetOptions(id)
        val sizes = sizes(options)
        val views = if (Build.VERSION.SDK_INT >= 31) RemoteViews(sizes.associateWith { WidgetView(context, kind, choice, glance, it, busy).build() })
        else WidgetView(context, kind, choice, glance, sizes.first(), busy).build()
        try { manager.updateAppWidget(id, views) } catch (_: RuntimeException) { } // (a launcher that has just dropped it)
    }

    @Suppress("DEPRECATION")
    private fun sizes(options: Bundle): List<SizeF> {
        val exact = if (Build.VERSION.SDK_INT >= 31) options.getParcelableArrayList<SizeF>(AppWidgetManager.OPTION_APPWIDGET_SIZES) else null
        if (!exact.isNullOrEmpty()) return exact.distinct().take(8)
        val size = { key: String, other: Int -> options.getInt(key).takeIf { it > 0 } ?: other }
        return listOf(SizeF(size(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 160).toFloat(), size(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 160).toFloat()))
    }

    /** Gets the newest numbers and draws them. Blocks. */
    fun update(context: Context) {
        val server = context.stats.server
        if (server.session != null) {
            server.renewed()
            server.freshen(Glance.PATH, false)
            glance(context)?.let { context.stats.icons.fetch(it.games.map(Numbers::icon)) }
        }
        drawAll(context)
        CountTile.ask(context)
    }

    /** Every 15 minutes, as often as Android lets an app that isn't open: only while there's a widget */
    fun start(context: Context) {
        val jobs = context.getSystemService(JobScheduler::class.java)
        if (Kind.entries.all { ids(context, it).isEmpty() }) return jobs.cancel(1)
        if (jobs.getPendingJob(1) == null) jobs.schedule(JobInfo.Builder(1, ComponentName(context, WidgetJob::class.java)).setPeriodic(15 * 60_000L).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build())
    }
}

class WidgetJob : JobService() {
    override fun onStartJob(job: JobParameters): Boolean {
        Stats.background.execute { try { Widgets.update(this) } finally { jobFinished(job, false) } }
        return true
    }
    override fun onStopJob(job: JobParameters) = false
}

/** Does a receiver's work off the main thread, for as long as Android gives it */
private fun BroadcastReceiver.work(run: () -> Unit) {
    val pending = goAsync()
    Stats.background.execute { try { run() } finally { pending.finish() } }
}

abstract class Widget(private val kind: Kind) : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { Widgets.draw(context, kind, it) }
        Widgets.start(context)
        work { Widgets.update(context) }
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) = Widgets.draw(context, kind, id)
    override fun onDeleted(context: Context, ids: IntArray) = Widgets.forget(context, ids)
    override fun onDisabled(context: Context) = Widgets.start(context)
    override fun onRestored(context: Context, old: IntArray, new: IntArray) = old.forEachIndexed { index, id -> Widgets.choose(context, new[index], Widgets.choice(context, id)) }
}
class PlayingWidget : Widget(Kind.PLAYING)
class NumbersWidget : Widget(Kind.NUMBERS)
class GamesWidget : Widget(Kind.GAMES)

/** The refresh button on a widget, and a widget that was added from inside the app (with what was chosen for it) */
class WidgetPress : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0)
        intent.getStringExtra("choice")?.let { if (id != 0) Widgets.choose(context, id, Choice.of(it)) }
        Widgets.drawAll(context, busy = true)
        work { Widgets.update(context) }
    }
}

/** One widget at one size */
class WidgetView(private val context: Context, private val kind: Kind, private val choice: Choice, glance: Glance?, private val size: SizeF, private val busy: Boolean = false) {
    private val glance = glance.takeIf { context.stats.server.session != null }
    private val signedIn = context.stats.server.session != null
    private val numbers = this.glance?.find(if (kind == Kind.GAMES) "all" else choice.game)
    private val time get() = if (busy) "…" else DateFormat.getTimeFormat(context).format(Date(glance!!.at * 1000))
    private val density = context.resources.displayMetrics.density
    // White on the game's own colour; otherwise the dashboard's plates
    private val plain = choice.paint != Paint.COLOUR
    private val slot = numbers?.slot ?: 0
    private val back = if (plain) Look.plate else if (slot > 0) Look.game(slot).let { Tone(it.day, it.day) } else Tone(Look.ink.day, Look.ink.day)
    private val ink = if (plain) Look.ink else WHITE
    private val ink2 = if (plain) Look.ink2 else WHITE.faint(0xcc)

    /** By day and by night when it follows the phone (the launcher switches by itself from Android 12), or the one that was chosen */
    private fun RemoteViews.color(id: Int, method: String, tone: Tone) {
        val always = when (choice.paint) { Paint.LIGHT -> false; Paint.DARK -> true; else -> null }
        if (always == null && Build.VERSION.SDK_INT >= 31) setColorInt(id, method, tone.day, tone.night)
        else setInt(id, method, tone.of(always ?: context.isDark("system")))
    }
    private fun RemoteViews.say(id: Int, text: String, tone: Tone, sp: Float? = null) {
        setViewVisibility(id, View.VISIBLE)
        setTextViewText(id, text)
        color(id, "setTextColor", tone)
        if (sp != null) setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, sp)
    }

    fun build(): RemoteViews {
        val low = size.height < 84
        val views = RemoteViews(context.packageName, if (low) R.layout.widget_low else R.layout.widget)
        // (a launcher draws this over what was there before: what isn't said now has to go)
        for (id in listOf(R.id.note, R.id.time, R.id.refresh, R.id.number, R.id.under, R.id.list, R.id.line)) views.setViewVisibility(id, View.GONE)
        views.color(R.id.back, "setColorFilter", back)
        views.setOnClickPendingIntent(android.R.id.background, open(numbers?.id ?: "all"))
        val name = numbers?.name ?: if (choice.game == "all" || kind == Kind.GAMES) "All games" else "Game Stats"
        if (numbers == null) {
            val why = if (!signedIn) "Open the app and sign in" else if (this.glance != null) "This game is gone. Hold to change the widget." else "Loading…"
            views.say(R.id.name, "Game Stats", ink)
            views.say(if (low) R.id.under else R.id.note, why, ink2)
            views.setViewVisibility(R.id.icon, View.GONE)
            return views
        }
        icon(views, R.id.icon, numbers)
        views.say(R.id.name, name, ink)
        if (low) {
            views.say(R.id.number, numbers.online?.let { short(it.toLong()) } ?: "–", ink)
            views.say(R.id.under, if (kind == Kind.NUMBERS) choice.metrics.filter { it != Metric.ONLINE }.take(2).joinToString(", ") { "${it.of(numbers)} ${it.label.lowercase()}" } else "playing now", ink2)
            return views
        }
        // (no room for the time beside a game's name on a narrow one, unless it's old)
        if (size.width >= 230 || (kind == Kind.NUMBERS && System.currentTimeMillis() / 1000 - this.glance!!.at > 45 * 60)) views.say(R.id.time, time, ink2)
        views.setViewVisibility(R.id.refresh, View.VISIBLE)
        views.color(R.id.refresh, "setColorFilter", ink2)
        views.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(context, 0, Intent(context, WidgetPress::class.java), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        val left = size.height - 28 - 26 // dp, inside the edges and under the first line
        when (kind) {
            Kind.PLAYING -> playing(views, numbers, left)
            Kind.NUMBERS -> cells(views, numbers, left)
            Kind.GAMES -> rows(views, left)
        }
        return views
    }

    private fun playing(views: RemoteViews, numbers: Numbers, left: Float) {
        val large = left >= 90
        views.say(R.id.number, numbers.online?.let { full(it.toLong()) } ?: "–", ink, if (large) 38f else 28f)
        views.say(R.id.under, if (size.width >= 230) "playing now" else "playing, $time", ink2)
        val height = left - (if (large) 66 else 52)
        if (choice.line && height >= 18) line(views, numbers, height)
    }

    private fun line(views: RemoteViews, numbers: Numbers, height: Float) {
        val width = (size.width - 28).coerceIn(40f, 420f)
        views.setViewVisibility(R.id.line, View.VISIBLE)
        views.setImageViewBitmap(R.id.line, Line.bitmap(numbers.line, -1, (width * density).toInt(), (height.coerceAtMost(200f) * density).toInt(), 2.25f * density))
        views.color(R.id.line, "setColorFilter", if (plain) Look.game(numbers.slot) else WHITE)
    }

    private fun cells(views: RemoteViews, numbers: Numbers, left: Float) {
        val across = if (size.width >= 280) 4 else if (size.width >= 130) 2 else 1
        val shown = choice.metrics.take((left / 46).toInt().coerceAtLeast(1) * across)
        views.setViewVisibility(R.id.list, View.VISIBLE)
        views.removeAllViews(R.id.list)
        for (few in shown.chunked(across)) {
            val row = RemoteViews(context.packageName, R.layout.widget_cells)
            for (metric in few) row.addView(R.id.cells, RemoteViews(context.packageName, R.layout.widget_cell).apply {
                say(R.id.cell_number, metric.of(numbers), ink)
                say(R.id.cell_label, metric.label, ink2)
            })
            views.addView(R.id.list, row)
        }
        val height = left - 46 * ((shown.size + across - 1) / across) - 8
        if (choice.line && height >= 24) line(views, numbers, height)
    }

    private fun rows(views: RemoteViews, left: Float) {
        val games = glance!!.ranked
        views.setViewVisibility(R.id.list, View.VISIBLE)
        views.removeAllViews(R.id.list)
        views.say(R.id.name, "${glance.all.online?.let { full(it.toLong()) } ?: "–"} playing now", ink)
        for (game in games.take((left / 34).toInt().coerceIn(1, 14))) views.addView(R.id.list, RemoteViews(context.packageName, R.layout.widget_game).apply {
            icon(this, R.id.game_icon, game)
            say(R.id.game_name, game.name, ink)
            say(R.id.game_online, game.online?.let { short(it.toLong()) } ?: "–", ink)
            if (choice.line && size.width >= 230 && game.line.isNotEmpty()) {
                setViewVisibility(R.id.game_line, View.VISIBLE)
                setImageViewBitmap(R.id.game_line, Line.bitmap(game.line, -1, (52 * density).toInt(), (18 * density).toInt(), 1.5f * density))
                color(R.id.game_line, "setColorFilter", if (plain) Look.game(game.slot) else WHITE)
            }
            setOnClickPendingIntent(R.id.game, open(game.id))
        })
    }

    private fun icon(views: RemoteViews, id: Int, numbers: Numbers) {
        val icon = context.stats.icons.get(numbers.icon)
        views.setViewVisibility(id, View.VISIBLE)
        views.setInt(id, "setColorFilter", 0)
        if (icon != null) { views.setImageViewBitmap(id, icon); return }
        views.setImageViewResource(id, if (numbers.slot > 0) R.drawable.plate_small else R.drawable.mark)
        if (numbers.slot > 0) views.color(id, "setColorFilter", if (plain) Look.game(numbers.slot) else WHITE)
    }

    private fun open(game: String) = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).setAction("open").setData(Uri.parse("gamestats://game/${Uri.encode(game)}")).putExtra("game", game), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private companion object { val WHITE = Tone(-1, -1) }
}

/** Who's playing, among the switches at the top of the phone */
class CountTile : TileService() {
    override fun onStartListening() {
        show()
        val now = Widgets.glance(this)?.at ?: 0
        if (System.currentTimeMillis() / 1000 - now > 60) Stats.background.execute { stats.server.freshen(Glance.PATH, false); Stats.main.post(::show) }
    }

    private fun show() {
        val tile = qsTile ?: return
        val online = Widgets.glance(this)?.all?.online
        tile.state = if (online != null) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        tile.label = if (online != null) "${full(online.toLong())} playing" else "Game Stats"
        tile.updateTile()
    }

    @Suppress("DEPRECATION")
    @android.annotation.SuppressLint("StartActivityAndCollapseDeprecated")
    override fun onClick() {
        val intent = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("game", "all")
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 1, intent, PendingIntent.FLAG_IMMUTABLE)) else startActivityAndCollapse(intent)
    }

    companion object { fun ask(context: Context) = try { requestListeningState(context, ComponentName(context, CountTile::class.java)) } catch (_: Exception) { } }
}
