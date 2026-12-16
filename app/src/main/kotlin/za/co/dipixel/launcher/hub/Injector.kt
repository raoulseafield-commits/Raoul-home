package za.co.dipixel.launcher.hub

import android.content.Context
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket

/**
 * Client side of [InjectorMain]: one open socket to it.
 * Rules that keep the remote fast:
 *  - a button press never waits for a (re)start, it falls back instantly
 *  - only one start can run at a time, at most once every 30 s
 *  - a copy that answers ping is never killed
 */
object Injector {
    const val LOG = "/data/local/tmp/mitv_injector.log"

    private val lock = Any()
    private val startLock = Any()
    private var socket: Socket? = null
    private var out: OutputStream? = null
    @Volatile var running = false
        private set
    @Volatile var lastStart = 0L
        private set
    @Volatile private var launchedAt = 0L
    @Volatile var lastStartResult = "not started"
        private set

    /** Blocking start, only used from background threads. */
    fun ensureStarted(context: Context): Boolean {
        if (connect()) return true
        synchronized(startLock) {
            if (connect()) return true
            if (System.currentTimeMillis() - lastStart < 30_000) return false
            lastStart = System.currentTimeMillis()
            val apk = context.applicationInfo.sourceDir
            val main = InjectorMain::class.java.name
            // [M] stops pkill matching this very shell command
            val pattern = main.replace("InjectorMain", "Injector[M]ain")
            // If a helper is already starting (slow on this box right after an update), leave it alone:
            // killing and restarting it every 30 s would mean it never finishes starting.
            val alive = Shell.run(context, "pgrep -f '$pattern'")?.trim().orEmpty()
            if (Shell.lastOk.not()) { lastStartResult = "adb not approved on the TV yet"; return false }
            val fresh = alive.isBlank() || System.currentTimeMillis() - launchedAt > 240_000
            if (fresh) {
                launchedAt = System.currentTimeMillis()
                // Two separate commands on purpose. In one command line, pkill -f would also match the shell
                // running it (that line contains the helper's name) and kill it before the helper ever started.
                Shell.run(context, "pkill -f '$pattern'; rm -f $LOG")
                Thread.sleep(300)
                Shell.runDetached(context, "(CLASSPATH=${Shell.quote(apk)} setsid nohup app_process /system/bin $main </dev/null >$LOG 2>&1 &) ; exit 0")
            }
            for (i in 0 until 100) {   // up to 20 s per look
                Thread.sleep(200)
                if (connect()) { lastStartResult = "running (took ${(System.currentTimeMillis() - launchedAt) / 1000} s)"; return true }
            }
            val pid = Shell.run(context, "pgrep -f '$pattern'")?.trim()?.replace("\n", ",").orEmpty()
            val log = Shell.run(context, "tail -c 240 $LOG 2>&1")?.trim()?.replace("\n", " / ").orEmpty()
            val free = Shell.run(context, "df -h /data | tail -1")?.trim()?.split(Regex("\\s+"))?.getOrNull(3) ?: "?"
            lastStartResult = "waiting ${(System.currentTimeMillis() - launchedAt) / 1000} s. helper ${if (pid.isBlank()) "NOT running" else "running pid $pid"}. log: ${log.ifBlank { "empty" }}. free space $free"
            return false
        }
    }

    /** Fresh check for the status line: is it up right now? Starts it in the background if not. */
    fun check(context: Context): Boolean { if (connect()) return true; startInBackground(context); return false }

    private fun startInBackground(context: Context) {
        if (System.currentTimeMillis() - lastStart < 30_000) return
        Thread { ensureStarted(context.applicationContext) }.start()
    }

    private fun connect(): Boolean = synchronized(lock) {
        val s0 = socket
        if (s0 != null && s0.isConnected && !s0.isClosed) return true
        try {
            val s = Socket()
            s.tcpNoDelay = true
            s.connect(InetSocketAddress("127.0.0.1", InjectorMain.PORT), 250)
            s.getOutputStream().apply { write("p\n".toByteArray()); flush() }
            s.soTimeout = 600
            val ok = BufferedReader(InputStreamReader(s.getInputStream())).readLine() == "p"
            s.soTimeout = 0
            if (!ok) { s.close(); running = false; false }
            else { socket = s; out = s.getOutputStream(); running = true; true }
        } catch (e: Exception) { running = false; false }
    }

    private fun close() = synchronized(lock) {
        try { socket?.close() } catch (e: Exception) {}
        socket = null; out = null; running = false
    }

    /** Never blocks on a start: returns false right away if the injector isn't there. */
    fun send(context: Context, line: String): Boolean {
        synchronized(lock) {
            if (connect()) {
                try { out!!.write((line + "\n").toByteArray()); out!!.flush(); return true }
                catch (e: Exception) { }
            }
        }
        close()
        startInBackground(context)
        return false
    }

    fun key(context: Context, code: Int, times: Int = 1, long: Boolean = false): Boolean {
        var ok = true
        repeat(times.coerceIn(1, 10)) { ok = send(context, (if (long) "l " else "k ") + code) && ok }
        return ok
    }

    fun text(context: Context, text: String): Boolean = send(context, "t " + text.replace("\n", " "))
}
