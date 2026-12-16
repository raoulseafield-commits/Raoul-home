package za.co.dipixel.launcher.hub

import android.content.Context
import org.json.JSONObject
import za.co.dipixel.launcher.BuildConfig
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * One-click update: Mi TV downloads its own newest build and installs it through the box's adb.
 * No PC, no zip. Started from Settings on the TV or from Mi Remote.
 */
object Updater {
    private const val RELEASE = "https://api.github.com/repos/raoulseafield-commits/Raoul-home/releases/tags/latest"
    private const val APK = "https://github.com/raoulseafield-commits/Raoul-home/releases/latest/download/home.apk"
    private const val TMP = "/data/local/tmp/mitv_update.apk"

    val VERSION = "v" + BuildConfig.VERSION_NAME
    @Volatile var status = "Mi TV $VERSION"
        private set
    private fun prefs(c: Context) = c.getSharedPreferences("updater", Context.MODE_PRIVATE)

    /** Called when Mi TV starts: if the last update did not take, say so instead of staying silent. */
    fun onStart(context: Context) {
        val p = prefs(context); val tried = p.getString("trying", "") ?: ""
        if (tried.isBlank()) return
        status = if (tried == VERSION) "Updated to $VERSION"
        else (p.getString("lastError", "")?.ifBlank { null } ?: "The update to $tried did not install. The box is probably too full: uninstall an app you don't use, then try again.")
        p.edit().remove("trying").apply()
    }

    @Volatile var busy = false
        private set

    /** The newest published build id, or null when it can't be reached. */
    fun latest(): String? = try {
        val c = (URL(RELEASE).openConnection() as HttpURLConnection).apply { connectTimeout = 8000; readTimeout = 8000; setRequestProperty("User-Agent", "MiTV") }
        val body = JSONObject(c.inputStream.bufferedReader().use { it.readText() }).optString("body")
        Regex("Version (\\d+\\.\\d+)").find(body)?.groupValues?.get(1)?.let { "v$it" }
    } catch (e: Exception) { null }

    fun state(): JSONObject = JSONObject().put("ok", true).put("version", VERSION).put("status", status).put("busy", busy)

    /** Checks, downloads and installs. Mi TV restarts by itself at the end. Safe to call twice. */
    fun run(context: Context, force: Boolean = false) {
        if (busy) return
        busy = true
        Thread {
            try {
                status = "Checking for an update..."
                val newest = latest()
                if (newest == null) { status = "Couldn't reach the update server. Check the Wi-Fi."; return@Thread }
                if (newest == VERSION && !force) { status = "Up to date ($newest)"; return@Thread }
                if (Shell.run(context, "echo ok")?.trim() != "ok") { status = "The TV hasn't allowed Mi TV to install yet. Accept 'Allow USB debugging' on the TV, then try again."; return@Thread }
                Shell.run(context, "pm trim-caches 999G; rm -f $TMP")
                val file = File(context.cacheDir, "update.apk")
                val c = (URL(APK).openConnection() as HttpURLConnection).apply { connectTimeout = 15000; readTimeout = 30000; instanceFollowRedirects = true }
                val total = c.contentLengthLong.coerceAtLeast(1)
                c.inputStream.use { input -> file.outputStream().use { out ->
                    val buf = ByteArray(1 shl 16); var done = 0L; var last = -1
                    while (true) {
                        val n = input.read(buf); if (n < 0) break
                        out.write(buf, 0, n); done += n
                        val pct = (done * 100 / total).toInt(); if (pct != last) { last = pct; status = "Downloading $newest... $pct%" }
                    }
                } }
                if (file.length() < 5_000_000) { status = "The download didn't finish. Try again."; return@Thread }
                status = "Installing $newest..."
                val pkg = context.packageName
                prefs(context).edit().putString("trying", newest).apply()
                // a helper on the box itself that reopens Mi TV after it has been replaced
                Shell.runDetached(context, "(setsid nohup sh -c 'for i in 1 2 3 4 5 6; do sleep 20; am start -n $pkg/.MainActivity; done' </dev/null >/dev/null 2>&1 &) ; exit 0")
                status = "Installing $newest. Mi TV restarts in a minute or two."
                val err = Shell.install(context, file)     // Mi TV is normally replaced during this call
                file.delete()
                val free = Shell.run(context, "df -h /data | tail -1")?.trim()?.split(Regex("\\s+"))?.getOrNull(3) ?: "?"
                status = when {
                    err == null -> "Installed $newest. Restarting..."
                    err.contains("space", true) || err.contains("STORAGE", true) -> "The box is too full to update (free: $free). Uninstall an app you don't use (All apps, hold OK), then try again."
                    else -> "Update didn't install: ${err.take(140)}"
                }
                prefs(context).edit().putString("lastError", if (err == null) "" else status).apply()
            } catch (e: Exception) {
                status = "Update failed: ${e.message ?: "unknown"}"
            } finally { busy = false }
        }.start()
    }
}
