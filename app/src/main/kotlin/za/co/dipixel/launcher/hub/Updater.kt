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
                if (!Shell.push(context, file, TMP)) { status = "Couldn't hand the update to the TV. The box may be full."; return@Thread }
                file.delete()
                val pkg = context.packageName
                // runs on the box itself, so it carries on while Mi TV is replaced, then opens Mi TV again
                val script = "pm install -r -g $TMP > /data/local/tmp/mitv_update.log 2>&1; rm -f $TMP; " +
                    "am start -n $pkg/.MainActivity; sleep 6; am start -n $pkg/.MainActivity"
                // setsid: its own session, so it is not stopped when Mi TV (and its connection) is replaced mid-install
                Shell.runDetached(context, "(setsid nohup sh -c '$script' </dev/null >/dev/null 2>&1 &) ; exit 0")
                status = "Installing $newest. Mi TV restarts in a minute or two."
                Thread.sleep(240_000)
                // still here after four minutes: the install did not replace us
                val log = Shell.run(context, "cat /data/local/tmp/mitv_update.log")?.trim()?.take(120) ?: ""
                status = if (log.contains("space", true)) "The box is full. Uninstall an app you don't use, then try again." else "Update didn't install. $log"
            } catch (e: Exception) {
                status = "Update failed: ${e.message ?: "unknown"}"
            } finally { busy = false }
        }.start()
    }
}
