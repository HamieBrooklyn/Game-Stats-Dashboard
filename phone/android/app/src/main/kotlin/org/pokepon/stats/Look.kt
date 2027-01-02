package org.pokepon.stats

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.max

/** A colour by day and by night: the dashboard's own (site/assets/styles.css) */
class Tone(val day: Int, val night: Int) {
    fun of(dark: Boolean) = if (dark) night else day
    fun faint(alpha: Int) = Tone(day and 0xffffff or (alpha shl 24), night and 0xffffff or (alpha shl 24))
}
private fun tone(day: Long, night: Long) = Tone((0xff000000 or day).toInt(), (0xff000000 or night).toInt())

object Look {
    val ground = tone(0xdfe3e6, 0x181b1f)
    val plate = tone(0xffffff, 0x23272d)
    val plate2 = tone(0xf1f3f5, 0x2e343a)
    val ink = tone(0x1b2024, 0xeef1f3)
    val ink2 = tone(0x545d65, 0xabb4bb)
    val line = tone(0xd9dee2, 0x3a4148)
    val error = tone(0xbd2a34, 0xff8585)
    private val games = listOf(tone(0x2e5d9d, 0x4781dc), tone(0xab551f, 0xed4f31), tone(0x028367, 0x19a986), tone(0x9e6b02, 0xa6760c), tone(0xba0f55, 0xec4299), tone(0x2b5f1b, 0x409322), tone(0x81219d, 0xcd5ef6), tone(0x097aa2, 0x168ab6), tone(0x894518, 0xd07c4c), tone(0x4a4fb0, 0x8a90f2), tone(0x66650f, 0xb5b13c), tone(0x4b6074, 0x8fa7bd))
    /** A game's colour; ink for all of them together */
    fun game(slot: Int) = if (slot < 1) ink else games[(slot - 1) % games.size]

    private val faces = HashMap<Pair<Int, Int>, Typeface>()
    /** Mona Sans: wide for numbers and headings, as on the site */
    fun face(context: Context, weight: Int, width: Int = 100): Typeface = faces.getOrPut(weight to width) {
        Typeface.Builder(context.assets, "font/MonaSans.ttf").setFontVariationSettings("'wght' $weight, 'wdth' $width").build() ?: Typeface.DEFAULT
    }
}

fun Context.isDark(theme: String = getSharedPreferences("app", 0).getString("theme", "system")!!) = when (theme) {
    "dark" -> true
    "light" -> false
    else -> resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
}

fun Context.dp(value: Number) = (value.toFloat() * resources.displayMetrics.density).toInt()

/** Who was online: a line with its area under it, broken where the collector was off */
object Line {
    fun draw(canvas: Canvas, values: List<Int?>, color: Int, width: Float, height: Float, stroke: Float, area: Boolean = true) {
        if (values.count { it != null } < 2) return
        val top = max(values.maxOf { it ?: 0 }, 1).toFloat()
        val x = { index: Int -> stroke + index * (width - 2 * stroke) / (values.size - 1) }
        val y = { value: Int -> height - stroke - value / top * (height - 2.5f * stroke) }
        val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; style = Paint.Style.STROKE; strokeWidth = stroke; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color and 0xffffff or 0x26000000 }
        var start = 0
        while (start < values.size) {
            if (values[start] == null) { start++; continue }
            var end = start
            while (end + 1 < values.size && values[end + 1] != null) end++
            val path = Path().apply { for (index in start..end) if (index == start) moveTo(x(index), y(values[index]!!)) else lineTo(x(index), y(values[index]!!)) }
            if (end == start) path.lineTo(x(start) + .1f, y(values[start]!!))
            canvas.drawPath(path, line)
            if (area && end > start) canvas.drawPath(Path(path).apply { lineTo(x(end), height); lineTo(x(start), height); close() }, fill)
            start = end + 1
        }
    }

    fun bitmap(values: List<Int?>, color: Int, width: Int, height: Int, stroke: Float): Bitmap =
        Bitmap.createBitmap(max(width, 1), max(height, 1), Bitmap.Config.ARGB_8888).also { draw(Canvas(it), values, color, width.toFloat(), height.toFloat(), stroke) }
}

@SuppressLint("ViewConstructor")
class LineView(context: Context, private val stroke: Float, private val area: Boolean = true) : View(context) {
    var values: List<Int?> = emptyList()
        set(new) { if (new != field) { field = new; invalidate() } }
    var color = 0
        set(new) { field = new; invalidate() }
    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }
    override fun onDraw(canvas: Canvas) = Line.draw(canvas, values, color, width.toFloat(), height.toFloat(), stroke, area)
}

// --- Building screens ---

fun Context.text(size: Float, color: Int, weight: Int = 450, width: Int = 100, text: String = "") = TextView(this).apply {
    this.text = text
    textSize = size
    setTextColor(color)
    typeface = Look.face(context, weight, width)
    includeFontPadding = false
}

fun rounded(color: Int, radius: Float, press: Int? = null) = GradientDrawable().apply { setColor(color); cornerRadius = radius }.let {
    if (press == null) it else RippleDrawable(ColorStateList.valueOf(press), it, GradientDrawable().apply { setColor(-1); cornerRadius = radius })
}

fun Context.column(vararg views: View, build: LinearLayout.() -> Unit = {}) = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; build(); views.forEach { add(it) } }
fun Context.row(vararg views: View, build: LinearLayout.() -> Unit = {}) = LinearLayout(this).apply { gravity = android.view.Gravity.CENTER_VERTICAL; build(); views.forEach { add(it) } }

const val FILL = ViewGroup.LayoutParams.MATCH_PARENT
const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT

fun <V : View> LinearLayout.add(view: V, width: Int = if (orientation == LinearLayout.VERTICAL) FILL else WRAP, height: Int = WRAP, weight: Float = 0f, top: Int = 0, left: Int = 0): V {
    if (view.parent == null) addView(view, (view.layoutParams as? LinearLayout.LayoutParams) ?: LinearLayout.LayoutParams(width, height, weight).apply { topMargin = context.dp(top); leftMargin = context.dp(left) })
    return view
}
