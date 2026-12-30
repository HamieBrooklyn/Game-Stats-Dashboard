package org.pokepon.stats

import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.util.Locale
import kotlin.math.roundToInt

/** The last 24 hours in a few numbers (GET /v1/glance): one game's, or all of them together (id "all") */
class Numbers(val id: String, val name: String, val slot: Int, val icon: String?, private val json: JSONObject) {
    /** Players online, a point per half hour. Null: the collector was off. */
    val line: List<Int?> = json.optJSONArray("line")?.let { list -> List(list.length()) { if (list.isNull(it)) null else list.getInt(it) } }.orEmpty()
    val online get() = get("online")?.toInt()
    fun get(key: String) = if (json.isNull(key)) null else json.optDouble(key).takeUnless(Double::isNaN)
}

class Glance(val at: Long, val all: Numbers, val games: List<Numbers>) {
    fun find(id: String) = if (id == "all") all else games.find { it.id == id }
    /** Most played first. The ones with no numbers yet are last. */
    val ranked by lazy { games.sortedByDescending { it.online ?: -1 } }

    companion object {
        const val PATH = "/v1/glance"

        fun parse(body: ByteArray): Glance? = try {
            val json = JSONObject(String(body))
            val games: JSONArray = json.getJSONArray("games")
            Glance(json.getLong("at"), Numbers("all", "All games", 0, null, json), List(games.length()) {
                games.getJSONObject(it).run { Numbers(getString("id"), getString("name"), optInt("slot", 1), if (isNull("icon")) null else getString("icon"), this) }
            })
        } catch (_: Exception) { null }
    }
}

/** The numbers a widget can show */
enum class Metric(val key: String, val label: String) {
    ONLINE("online", "Playing now"), PLAYERS("players", "Players"), ROBUX("robux", "Robux"),
    NEW("newPlayers", "New players"), SESSION("avgSession", "Avg. session"), D1("d1", "Back next day");

    fun of(numbers: Numbers?): String {
        val value = numbers?.get(key) ?: return "–"
        return when (this) {
            D1 -> "%.1f%%".format(Locale.US, value * 100)
            SESSION -> value.roundToInt().let { if (it < 3600) "${it / 60}m ${it % 60}s" else "${it / 3600}h ${it % 3600 / 60}m" }
            else -> short(value.toLong())
        }
    }
}

/** 0, 9999, 12.3k, 123k, 1.2M: never more than there are */
fun short(count: Long): String {
    if (count < 10_000) return full(count)
    val (unit, mark) = if (count < 1_000_000) 1_000L to "k" else 1_000_000L to "M"
    val whole = count / unit; val tenth = count % unit * 10 / unit
    return if (whole < 100 && tenth > 0) "$whole.$tenth$mark" else "$whole$mark"
}

fun full(count: Long): String = NumberFormat.getIntegerInstance(Locale.US).format(count)
