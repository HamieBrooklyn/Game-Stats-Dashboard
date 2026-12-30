package org.pokepon.stats

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/**
 * The app: the first screen and the bar under it are Android's own, so they're there at once. The dashboard's pages are
 * loaded behind them as soon as the first screen is up.
 */
@SuppressLint("SetTextI18n")
class MainActivity : Activity() {
    private enum class Tab(val label: String, val icon: Int, val page: String?) {
        NOW("Now", R.drawable.tab_now, null), OVERVIEW("Overview", R.drawable.tab_overview, "overview"),
        LIVE("Live", R.drawable.tab_live, "live"), MONEY("Money", R.drawable.tab_money, "money"), MORE("More", R.drawable.tab_more, null)
    }

    private val server get() = stats.server
    private var dark = false
    private lateinit var root: LinearLayout
    private lateinit var stage: FrameLayout
    private lateinit var bar: LinearLayout
    private var now: NowView? = null
    private var web: Web? = null
    private var more: View? = null
    private var tab = Tab.NOW
    private var game = "all"
    private var steps = 0 // pages opened inside a page since its tab was chosen: what Back goes through first
    private var at: Pair<String, String>? = null // the page that's open, and its game
    private var expected: Pair<String, String>? = null // the one the app itself just asked for
    private var shown = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        dark = isDark()
        root = column()
        stage = FrameLayout(this)
        bar = row { setBaselineAligned(false) }
        root.addView(stage, LinearLayout.LayoutParams(FILL, 0, 1f))
        root.addView(bar, LinearLayout.LayoutParams(FILL, WRAP))
        setContentView(root)
        paint()
        root.setOnApplyWindowInsetsListener { _, insets -> fit(insets); insets }
        if (Build.VERSION.SDK_INT >= 33) onBackInvokedDispatcher.registerOnBackInvokedCallback(0) { if (!back()) finish() }
        server.tell = { news -> Stats.main.post { onNews(news) } }
        build()
        if (state != null) game = state.getString("game", "all")
        read(intent)
        if (state != null && server.session != null && tab == Tab.NOW) Tab.entries[state.getInt("tab")].let { if (it != Tab.MORE) choose(it) }
        // Everything else once the first screen has been drawn
        root.post { root.post(::afterFirst) }
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putInt("tab", tab.ordinal)
        state.putString("game", game)
    }

    private fun afterFirst() {
        if (isDestroyed) return
        reportFullyDrawn()
        shown = true
        if (server.session != null) startWeb()
        Stats.background.execute { server.renewed(); server.updateSite(); server.prune() }
    }

    /** The system bars' colours, by day and by night */
    private fun paint() {
        val ground = Look.ground.of(dark)
        root.setBackgroundColor(ground)
        window.setBackgroundDrawable(ColorDrawable(ground))
        bar.setBackgroundColor(Look.plate.of(dark))
        if (Build.VERSION.SDK_INT >= 30) {
            @Suppress("DEPRECATION") window.setDecorFitsSystemWindows(false)
            val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (dark) 0 else light, light)
        } else @Suppress("DEPRECATION") {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                if (dark) 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        }
        if (Build.VERSION.SDK_INT < 35) @Suppress("DEPRECATION") { window.statusBarColor = 0; window.navigationBarColor = 0 }
    }

    /** Around the status bar, the camera, the system's own bar and the keyboard */
    private fun fit(insets: WindowInsets) {
        val left: Int; val top: Int; val right: Int; val bottom: Int; val keys: Int
        if (Build.VERSION.SDK_INT >= 30) {
            val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            left = bars.left; top = bars.top; right = bars.right; bottom = bars.bottom
            keys = insets.getInsets(WindowInsets.Type.ime()).bottom
        } else @Suppress("DEPRECATION") {
            left = insets.systemWindowInsetLeft; top = insets.systemWindowInsetTop; right = insets.systemWindowInsetRight
            // (before Android 11 the keyboard and the system's bar are one number; no bar is this high)
            val below = insets.systemWindowInsetBottom
            keys = if (below > dp(110)) below else 0
            bottom = if (keys > 0) 0 else below
        }
        root.setPadding(left, top, right, if (keys > 0) keys else 0)
        bar.setPadding(dp(6), dp(5), dp(6), dp(5) + bottom)
        bar.visibility = if (keys > 0 || server.session == null) View.GONE else View.VISIBLE
        if (server.session == null) stage.setPadding(0, 0, 0, if (keys > 0) 0 else bottom) else stage.setPadding(0, 0, 0, 0)
    }

    // --- What's on the screen ---

    private fun build() {
        stage.removeAllViews()
        web?.destroy(); web = null; now = null; more = null; at = null
        tab = Tab.NOW; steps = 0
        if (server.session == null) { bar.visibility = View.GONE; stage.addView(signInView()); root.requestApplyInsets(); return }
        bar.visibility = View.VISIBLE
        bar.removeAllViews()
        for (each in Tab.entries) bar.addView(column {
            gravity = Gravity.CENTER
            minimumHeight = dp(50)
            background = rounded(0, dp(9).toFloat(), Look.line.of(dark))
            add(ImageView(context).apply { setImageResource(each.icon) }, dp(22), dp(22))
            add(text(11.5f, 0, 580, text = each.label), WRAP, WRAP, top = 3)
            contentDescription = each.label
            setOnClickListener { choose(each) }
        }, LinearLayout.LayoutParams(0, WRAP, 1f))
        now = NowView(this, dark, { choose(Tab.OVERVIEW, "/overview?game=${Uri.encode(it)}") }, ::refresh).also { stage.addView(it) }
        showGlance()
        mark()
        root.requestApplyInsets()
    }

    private fun mark() = Tab.entries.forEachIndexed { index, each ->
        val item = bar.getChildAt(index) as? LinearLayout ?: return@forEachIndexed
        val on = if (more != null) each == Tab.MORE else each == tab
        val color = (if (on) Look.ink else Look.ink2).of(dark)
        (item.getChildAt(0) as ImageView).imageTintList = ColorStateList.valueOf(color)
        (item.getChildAt(1) as TextView).apply { setTextColor(color); typeface = Look.face(context, if (on) 700 else 550) }
        item.isSelected = on
    }

    private fun startWeb(at: String = "/overview") {
        if (web != null || server.session == null) return
        web = Web(this, server).also {
            it.setBackgroundColor(Look.ground.of(dark))
            it.visibility = View.INVISIBLE
            stage.addView(it, 0, FrameLayout.LayoutParams(FILL, FILL))
            it.start(at)
        }
    }

    private fun choose(next: Tab, to: String? = null) {
        if (next == Tab.MORE) { if (more == null) openMore() else closeMore(); return }
        closeMore()
        val again = tab == next && to == null
        tab = next
        if (next != Tab.NOW) {
            val path = to ?: "/${next.page}${if (game != "all") "?game=${Uri.encode(game)}" else ""}"
            openPath(path)
        } else if (again) now?.smoothScrollTo(0, 0)
        // (hidden, a page knows it is, and stops asking)
        web?.visibility = if (next == Tab.NOW) View.INVISIBLE else View.VISIBLE
        now?.visibility = if (next == Tab.NOW) View.VISIBLE else View.INVISIBLE
        if (next == Tab.NOW) { game = "all"; refresh() }
        mark()
    }

    /** A page the app itself chose, not a step inside one */
    private fun openPath(path: String) {
        val to = path.drop(1).substringBefore('?') to (Uri.parse(path).getQueryParameter("game") ?: "all")
        expected = to.takeIf { web == null || it != at } // (already there: the page has nothing new to say)
        steps = 0
        if (web == null) startWeb(path) else web?.go(path)
    }

    /** The page says what it is now */
    fun onPage(page: JSONObject) {
        val name = page.optString("page")
        val here = name to page.optString("game", "all")
        if (here == expected || expected?.first == name && expected?.second != "all" && here.second == "all") expected = null // (a page that isn't about one game, or a game that's gone)
        else if (here != at && tab != Tab.NOW) steps++
        at = here
        game = if (tab == Tab.NOW) "all" else here.second
        val theme = page.optString("theme", "system")
        val prefs = getSharedPreferences("app", 0)
        if (theme != prefs.getString("theme", "system")) { prefs.edit().putString("theme", theme).apply(); if (isDark(theme) != dark) return recreate() }
        if (tab != Tab.NOW) { tab = Tab.entries.find { it.page == name } ?: Tab.MORE; mark() }
    }

    private fun back(): Boolean {
        if (more != null) { closeMore(); return true }
        if (server.session == null || tab == Tab.NOW) return false
        // (a box or the chat over the page closes first)
        web?.closesSomething { closed -> if (!closed && tab != Tab.NOW) pageBack() } ?: pageBack()
        return true
    }
    private fun pageBack() {
        if (steps > 0 && web?.canGoBack() == true) { steps -= 2; if (steps < -1) steps = -1; web?.goBack() } else choose(Tab.NOW)
    }
    @SuppressLint("GestureBackNavigation") @Deprecated("For before Android 13") override fun onBackPressed() { if (!back()) @Suppress("DEPRECATION") super.onBackPressed() }

    // --- More: the other pages, the widgets, signing out ---

    private fun openMore() {
        val pages = web?.page?.optJSONArray("pages")?.let { list -> List(list.length()) { list.getString(it) } }.orEmpty().filter { it !in listOf("overview", "live", "money") }
        val sheet = column {
            setPadding(dp(8), dp(10), dp(8), dp(10))
            background = android.graphics.drawable.GradientDrawable().apply { setColor(Look.plate.of(dark)); cornerRadii = FloatArray(8) { if (it < 4) dp(16).toFloat() else 0f } }
            isClickable = true
        }
        fun item(label: String, color: Int = Look.ink.of(dark), run: () -> Unit) = sheet.add(text(16f, color, 560, text = label).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            setPadding(dp(14), 0, dp(14), 0)
            background = rounded(0, dp(9).toFloat(), Look.line.of(dark))
            setOnClickListener { closeMore(); run() }
        })
        for (page in pages) item(PAGES[page] ?: page.replaceFirstChar(Char::uppercase)) { choosePage(page) }
        item("Add a game") { choosePage("setup") }
        sheet.add(View(this).apply { setBackgroundColor(Look.line.of(dark)) }, FILL, dp(1), top = 6)
        item("Widgets") { startActivity(Intent(this, WidgetSetup::class.java)) }
        item("Sign out", Look.error.of(dark), ::signOut)
        more = FrameLayout(this).apply {
            setBackgroundColor(0x66000000)
            setOnClickListener { closeMore() }
            addView(ScrollView(context).apply { isVerticalScrollBarEnabled = false; addView(sheet) }, FrameLayout.LayoutParams(FILL, WRAP, Gravity.BOTTOM).apply { topMargin = dp(48) })
            alpha = 0f
            animate().alpha(1f).setDuration(120)
            stage.addView(this, FrameLayout.LayoutParams(FILL, FILL))
        }
        mark()
    }
    private fun choosePage(page: String) {
        tab = Tab.MORE
        choosePath("/$page${if (game != "all" && page !in listOf("setup", "people", "ai", "plans", "trends")) "?game=${Uri.encode(game)}" else ""}")
    }
    private fun choosePath(path: String) {
        openPath(path)
        web?.visibility = View.VISIBLE
        now?.visibility = View.INVISIBLE
        mark()
    }
    private fun closeMore() { more?.let(stage::removeView); more = null; mark() }

    // --- Numbers ---

    private val again = Runnable { refresh() }

    /** What's saved at once, then the newest */
    private fun showGlance(offline: Boolean = false) {
        val glance = server.saved(Glance.PATH)?.body?.let(Glance::parse)
        now?.show(glance, offline)
        if (glance != null) Stats.background.execute { if (stats.icons.fetch(glance.games.map { it.icon })) runOnUiThread { now?.show(glance) } }
    }

    private fun refresh() {
        Stats.main.removeCallbacks(again)
        if (server.session == null || isFinishing) return
        Stats.background.execute {
            val reached = server.freshen(Glance.PATH, false)
            runOnUiThread { if (server.session != null && !isDestroyed) { showGlance(!reached); Widgets.drawAll(this) } }
        }
        Stats.main.postDelayed(again, 15_000) // as often as the collector reads it
    }

    override fun onStart() {
        super.onStart()
        web?.onResume()
        refresh()
        if (shown) Stats.background.execute { server.renewed(); server.updateSite() }
    }

    override fun onStop() {
        super.onStop()
        web?.onPause()
        Stats.main.removeCallbacks(again)
    }

    override fun onDestroy() {
        super.onDestroy()
        web?.destroy()
        web = null
    }

    private fun onNews(news: News) {
        when (news) {
            is News.Fresh -> web?.tell("fresh", news.path)
            News.Offline -> web?.tell("offline", "")
            News.NewSite -> web?.tell("site", "")
            News.SignedOut -> signedOut()
        }
    }

    // --- Signing in and out ---

    private var problem: TextView? = null
    private var signing: TextView? = null

    private fun signInView() = column {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(28), dp(24), dp(28), dp(24))
        add(ImageView(context).apply { setImageResource(R.drawable.mark) }, dp(64), dp(64))
        add(text(34f, Look.ink.of(dark), 700, 112, text = "See how your games are doing.").apply { setLineSpacing(0f, .86f) }, top = 22)
        add(text(16f, Look.ink2.of(dark), text = "Sign in with Roblox, then add your games. Your widgets start working too.").apply { setLineSpacing(0f, 1.02f) }, top = 12)
        problem = add(text(14.5f, Look.error.of(dark), 560).apply { visibility = View.GONE; setLineSpacing(0f, 1.2f) }, top = 16)
        signing = add(text(16.5f, Look.plate.of(dark), 650, text = "Sign in with Roblox").apply {
            gravity = Gravity.CENTER
            background = rounded(Look.ink.of(dark), dp(12).toFloat(), 0x55888888)
            setOnClickListener { problem?.visibility = View.GONE; browse(server.startSignIn()) }
        }, FILL, dp(54), top = 26)
    }

    /** The browser, over the app where the phone's browser can do that */
    private fun browse(address: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(address))
        intent.putExtras(Bundle().apply { putBinder("android.support.customtabs.extra.SESSION", null) })
        try { startActivity(intent) } catch (_: ActivityNotFoundException) { fail("offline") }
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); read(intent) }

    /** Back from the browser (gamestats://signed-in), or a widget that was pressed */
    private fun read(intent: Intent) {
        val data = intent.data
        if (data?.scheme == "gamestats" && data.host == "signed-in") {
            setIntent(Intent(this, MainActivity::class.java)) // (once)
            signing?.apply { text = "Signing in…"; isEnabled = false }
            Stats.background.execute {
                val error = server.finishSignIn(data.getQueryParameter("state"), data.getQueryParameter("code"), data.getQueryParameter("auth_error"))
                if (error == null) server.freshen(Glance.PATH, false)
                runOnUiThread { if (isDestroyed) return@runOnUiThread; if (error == null) { build(); startWeb(); refresh(); Widgets.start(this) } else fail(error) }
            }
            return
        }
        val pressed = intent.getStringExtra("game") ?: return
        if (server.session == null) return
        setIntent(Intent(this, MainActivity::class.java))
        if (pressed == "all") choose(Tab.NOW) else choose(Tab.OVERVIEW, "/overview?game=${Uri.encode(pressed)}")
    }

    private fun fail(why: String) {
        if (server.session != null) return
        signing?.apply { text = "Sign in with Roblox"; isEnabled = true }
        problem?.apply { text = WHY[why] ?: WHY["failed"]; visibility = View.VISIBLE }
    }

    fun signOut() { server.signOut(); signedOut() }
    fun signedOut() { if (server.session == null) { build(); android.webkit.WebStorage.getInstance().deleteAllData(); Widgets.drawAll(this) } }

    /** The page's process was ended (the phone needed the memory): a new one, on the same page */
    fun webGone() {
        val page = web?.page?.optString("page").orEmpty().ifEmpty { "overview" }
        web?.let { stage.removeView(it); it.destroy() }
        web = null
        at = null
        startWeb("/$page${if (game != "all") "?game=${Uri.encode(game)}" else ""}")
        if (tab != Tab.NOW) web?.visibility = View.VISIBLE
    }

    /** The browser, or Roblox. Only those: a link in a chat must not start anything else. */
    fun outside(address: String) {
        if (listOf("https://", "http://", "roblox:").none { address.startsWith(it) }) return
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(address)).addCategory(Intent.CATEGORY_BROWSABLE)) } catch (_: ActivityNotFoundException) { }
    }

    @Deprecated("The only way without a library") override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        if (request == Web.FILES) web?.picked(result, data)
    }

    private companion object {
        val PAGES = mapOf("funnels" to "Funnels", "audience" to "Audience", "home" to "Roblox Home", "ads" to "Ads", "icons" to "Icons", "feedback" to "Feedback", "plans" to "Plans", "trends" to "Trends", "people" to "People", "ai" to "AI")
        val WHY = mapOf(
            "denied" to "Roblox sign-in was cancelled.", "expired" to "That sign-in took too long. Try again.",
            "no_invite" to "Only invited people can sign in right now. Ask the owner for an invite link.",
            "blocked" to "This Roblox account was removed from the dashboard. Only the owner can let it back in.",
            "offline" to "Can't reach the collector. Is the phone online?", "busy" to "Too many tries. Wait 15 minutes.",
            "failed" to "Roblox sign-in didn't work. Try again in a minute.",
        )
    }
}
