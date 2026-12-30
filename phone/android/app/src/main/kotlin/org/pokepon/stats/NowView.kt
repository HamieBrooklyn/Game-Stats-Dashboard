package org.pokepon.stats

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.text.format.DateFormat
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.util.Date

/** The first screen: who's playing now, over all games and in each. Drawn from what's saved before anything is asked. */
@SuppressLint("ViewConstructor", "SetTextI18n")
class NowView(context: Context, private val dark: Boolean, private val open: (game: String) -> Unit, private val refresh: () -> Unit) : ScrollView(context) {
    private val ink = Look.ink.of(dark)
    private val ink2 = Look.ink2.of(dark)
    private val total = context.text(68f, ink, 680, 116, "–")
    private val state = context.text(13f, ink2)
    private val line = LineView(context, context.dp(2.5f).toFloat()).apply { color = ink }
    private val facts = listOf(Metric.PLAYERS, Metric.NEW, Metric.ROBUX).map { it to context.text(21f, ink, 640, 112, "–") }
    private val list = context.column()
    private val rows = HashMap<String, Row>()
    private var glance: Glance? = null
    private var offline = false

    private inner class Row(id: String) {
        val icon = ImageView(context)
        val name = context.text(16f, ink, 620).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END; setLineSpacing(0f, .98f) }
        val about = context.text(12.5f, ink2).apply { maxLines = 1; ellipsize = TextUtils.TruncateAt.END }
        val line = LineView(context, context.dp(1.75f).toFloat(), area = false)
        val online = context.text(22f, ink, 660, 112).apply { gravity = Gravity.END; }
        val view = context.row {
            setPadding(context.dp(12), 0, context.dp(14), 0)
            minimumHeight = context.dp(72)
            background = rounded(Look.plate.of(dark), context.dp(12).toFloat(), Look.line.of(dark))
            add(icon, context.dp(44), context.dp(44))
            add(context.column(name, about).apply { (about.layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(3) }, 0, WRAP, 1f, left = 12)
            add(line, context.dp(64), context.dp(28), left = 10)
            add(online, context.dp(58), WRAP, left = 6)
            setOnClickListener { open(id) }
        }
    }

    init {
        isFillViewport = true
        isVerticalScrollBarEnabled = false
        clipToPadding = false
        addView(context.column {
            setPadding(context.dp(12), context.dp(10), context.dp(12), context.dp(20))
            add(context.column {
                setPadding(context.dp(6), 0, context.dp(6), 0)
                add(context.row {
                    add(context.text(16f, ink, 620, 104, "Playing now"), 0, WRAP, 1f)
                    add(state)
                }, height = context.dp(36))
                add(total, top = 2)
                add(line, FILL, context.dp(96), top = 10)
                add(context.row {
                    add(context.text(12f, ink2, text = "24 hours ago"), 0, WRAP, 1f)
                    add(context.text(12f, ink2, text = "Now"))
                }, top = 5)
                add(context.row {
                    for ((metric, value) in facts) add(context.column(value, context.text(12.5f, ink2, text = "${metric.label}, 24h")).apply { (getChildAt(1).layoutParams as LinearLayout.LayoutParams).topMargin = context.dp(3) }, 0, WRAP, 1f)
                }, top = 20)
            })
            add(list, top = 20)
        }, FrameLayout.LayoutParams(FILL, WRAP))
    }

    fun show(new: Glance?, offline: Boolean = this.offline) {
        this.offline = offline
        glance = new ?: glance
        val shown = glance
        val time = shown?.let { DateFormat.getTimeFormat(context).format(Date(it.at * 1000)) }
        state.text = when { offline && time != null -> "Offline, from $time"; offline -> "Can't reach the collector"; time != null -> "Updated $time"; else -> "Loading…" }
        state.setTextColor(if (offline) Look.error.of(dark) else ink2)
        if (shown == null) return
        total.text = shown.all.online?.let { full(it.toLong()) } ?: "–"
        total.contentDescription = "${total.text} playing now"
        line.values = shown.all.line
        for ((metric, value) in facts) value.text = metric.of(shown.all)
        if (rows.keys != shown.games.map { it.id }.toSet()) { list.removeAllViews(); rows.clear() }
        shown.ranked.forEachIndexed { index, game ->
            val row = rows.getOrPut(game.id) { Row(game.id) }
            row.name.text = game.name
            row.about.text = if (game.get("players") == null) "No numbers yet" else "${Metric.PLAYERS.of(game)} players, R$ ${Metric.ROBUX.of(game)}"
            row.online.text = game.online?.let { short(it.toLong()) } ?: "–"
            row.view.contentDescription = "${game.name}: ${row.online.text} playing now. ${row.about.text} in 24 hours."
            row.line.color = Look.game(game.slot).of(dark)
            row.line.values = game.line
            icon(row.icon, game)
            // (only moved when the order changed: a row in someone's hands stays put)
            if (list.getChildAt(index) !== row.view) { list.removeView(row.view); list.addView(row.view, index, LinearLayout.LayoutParams(FILL, WRAP).apply { bottomMargin = context.dp(6) }) }
        }
    }

    private fun icon(view: ImageView, game: Numbers) {
        val icon = context.stats.icons.get(game.icon)
        if (icon != null) view.setImageBitmap(icon) else view.setImageDrawable(GradientDrawable().apply { setColor(Look.game(game.slot).of(dark)); cornerRadius = context.dp(10).toFloat() })
    }

    // Pulled down from the top: asks again
    private var from = 0f
    private var pulled = false
    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> { from = event.y; pulled = scrollY > 0 }
            MotionEvent.ACTION_MOVE -> if (!pulled && scrollY == 0 && event.y - from > context.dp(90)) {
                pulled = true
                performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
                state.text = "Updating…"
                refresh()
            }
        }
        return super.dispatchTouchEvent(event)
    }
}
