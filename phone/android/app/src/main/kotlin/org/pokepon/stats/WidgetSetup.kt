package org.pokepon.stats

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast

/** Makes a widget: from inside the app (More, Widgets), or when one is put on the home screen or changed there. The real one is drawn at the top. */
@SuppressLint("SetTextI18n")
class WidgetSetup : Activity() {
    private var id = 0
    private var kind = Kind.PLAYING
    private var choice = Choice()
    private var dark = false
    private lateinit var body: LinearLayout
    private lateinit var preview: FrameLayout

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        dark = isDark()
        id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, 0)
        setResult(RESULT_CANCELED, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
        if (id != 0) {
            val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(id)?.provider?.className
            kind = Kind.entries.find { it.provider.name == provider } ?: Kind.PLAYING
            choice = Widgets.choice(this, id)
        }
        state?.getString("choice")?.let { choice = Choice.of(it); kind = Kind.entries[state.getInt("kind")] }
        window.setBackgroundDrawable(ColorDrawable(Look.ground.of(dark)))
        body = column()
        preview = FrameLayout(this)
        val scroll = ScrollView(this).apply { isVerticalScrollBarEnabled = false; addView(body) }
        val button = text(16.5f, Look.plate.of(dark), 650, text = if (id != 0) "Save" else "Add to home screen").apply {
            gravity = Gravity.CENTER
            background = rounded(Look.ink.of(dark), dp(12).toFloat(), 0x55888888)
            setOnClickListener { done() }
        }
        val page = column {
            add(preview, FILL, dp(210))
            add(scroll, FILL, 0, 1f)
            add(button, FILL, dp(54), top = 8)
        }
        setContentView(page)
        if (Build.VERSION.SDK_INT >= 30) {
            @Suppress("DEPRECATION") window.setDecorFitsSystemWindows(false)
            val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (dark) 0 else light, light)
            page.setOnApplyWindowInsetsListener { _, insets -> insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()).let { page.setPadding(dp(16) + it.left, dp(8) + it.top, dp(16) + it.right, dp(14) + it.bottom) }; insets }
        } else { page.fitsSystemWindows = true; page.setPadding(dp(16), dp(8), dp(16), dp(14)) }
        draw()
        if (Widgets.glance(this) == null) Stats.background.execute { stats.server.freshen(Glance.PATH, false); runOnUiThread { if (!isDestroyed) draw() } }
    }

    override fun onSaveInstanceState(state: Bundle) { super.onSaveInstanceState(state); state.putString("choice", choice.toJson()); state.putInt("kind", kind.ordinal) }

    private fun change(new: Choice) { choice = new; draw() }

    private fun draw() {
        val glance = Widgets.glance(this)
        val size = when (kind) { Kind.PLAYING -> SizeF(172f, 172f); Kind.NUMBERS -> SizeF(320f, 172f).takeIf { choice.metrics.size > 4 || choice.line } ?: SizeF(190f, 150f); Kind.GAMES -> SizeF(320f, 196f) }
        preview.removeAllViews()
        preview.addView(WidgetView(this, kind, choice, glance, size).build().apply(this, preview), FrameLayout.LayoutParams(dp(size.width), dp(size.height), Gravity.CENTER))
        preview.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS

        body.removeAllViews()
        if (id == 0) section("Widget", Kind.entries.map { it.label to (it == kind) }) { kind = Kind.entries[it]; draw() }
        body.add(text(13.5f, Look.ink2.of(dark), text = kind.about), top = 8)
        if (kind != Kind.GAMES) {
            val games = listOf("all" to "All games") + glance?.games.orEmpty().map { it.id to it.name }
            section("Game", games.map { it.second to (it.first == choice.game) }) { change(choice.with(game = games[it].first)) }
        }
        if (kind == Kind.NUMBERS) section("Numbers, in the order you pick them", Metric.entries.map { it.label to (it in choice.metrics) }) {
            val metric = Metric.entries[it]
            val next = if (metric in choice.metrics) choice.metrics - metric else choice.metrics + metric
            if (next.isNotEmpty()) change(choice.with(metrics = next))
        }
        section("Look", Paint.entries.map { (if (it == Paint.COLOUR && (kind == Kind.GAMES || choice.game == "all")) "Ink" else it.label) to (it == choice.paint) }) { change(choice.with(paint = Paint.entries[it])) }
        section("Line of the last 24 hours", listOf("Show" to choice.line, "Hide" to !choice.line)) { change(choice.with(line = it == 0)) }
        body.add(text(12.5f, Look.ink2.of(dark), text = "Android updates widgets about every 15 minutes. Press the arrow on one to update it now.").apply { setLineSpacing(0f, 1.2f) }, top = 20)
    }

    private fun section(title: String, options: List<Pair<String, Boolean>>, pick: (Int) -> Unit) {
        body.add(text(14f, Look.ink.of(dark), 640, 104, title), top = 20)
        val chips = row()
        options.forEachIndexed { index, (label, on) ->
            chips.add(chip(label, on).apply { setOnClickListener { pick(index) } }, WRAP, dp(42), left = if (index > 0) 6 else 0)
        }
        body.add(HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(chips)
            val at = options.indexOfFirst { it.second }
            if (at > 1) post { chips.getChildAt(at)?.let { scrollTo(it.left - dp(40), 0) } }
        }, top = 8)
    }

    private fun chip(label: String, on: Boolean): TextView = text(14.5f, (if (on) Look.plate else Look.ink).of(dark), 580, text = label).apply {
        gravity = Gravity.CENTER
        setPadding(dp(15), 0, dp(15), 0)
        background = rounded((if (on) Look.ink else Look.plate).of(dark), dp(10).toFloat(), 0x33888888)
        isSelected = on
        maxLines = 1
    }

    private fun done() {
        if (id != 0) {
            Widgets.choose(this, id, choice)
            Widgets.draw(this, kind, id)
            setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
            return finish()
        }
        val manager = AppWidgetManager.getInstance(this)
        val added = PendingIntent.getBroadcast(this, 2, Intent(this, WidgetPress::class.java).setAction("added").putExtra("choice", choice.toJson()), PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0) // (the launcher adds the new widget's id)
        if (!manager.isRequestPinAppWidgetSupported || !manager.requestPinAppWidget(ComponentName(this, kind.provider), null, added))
            Toast.makeText(this, "Hold an empty place on your home screen, press Widgets and find Game Stats.", Toast.LENGTH_LONG).show()
    }
}
