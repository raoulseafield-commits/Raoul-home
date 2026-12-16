package za.co.dipixel.launcher.ui

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.material3.Text
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import za.co.dipixel.launcher.data.Apps
import za.co.dipixel.launcher.data.Config
import za.co.dipixel.launcher.data.TvApp

/** Parts of the box itself: never offered for removal. */
private val PROTECTED = setOf("com.android.tv.settings", "com.google.android.gms", "com.android.vending", "com.google.android.katniss",
    "com.google.android.tts", "com.google.android.webview", "com.android.providers.tv", "com.google.android.tv.remote.service")

private fun uninstall(context: android.content.Context, app: TvApp, done: (String) -> Unit) {
    Thread {
        // through the box's own adb: works for downloaded apps and for the ones that came with the box
        val out = za.co.dipixel.launcher.hub.Shell.run(context, "pm uninstall --user 0 ${app.packageName} 2>&1")
        val ok = out?.contains("Success") == true
        if (!ok) try {   // fall back to Android's own uninstall screen
            context.startActivity(android.content.Intent(android.content.Intent.ACTION_DELETE, android.net.Uri.parse("package:${app.packageName}"))
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) { }
        Apps.invalidate()
        done(if (ok) "${app.label} uninstalled" else "Finish removing ${app.label} on the next screen")
    }.start()
}

@Composable
fun AllAppsScreen(config: Config, apps: List<TvApp>, onConfig: (Config) -> Unit) {
    val context = LocalContext.current
    var menuApp by remember { mutableStateOf<TvApp?>(null) }
    var confirm by remember { mutableStateOf(false) }
    var gone by remember { mutableStateOf(setOf<String>()) }
    Box(Modifier.fillMaxSize()) {
    Column(Modifier.fillMaxSize().background(Color(0xFF0E0E12)).padding(horizontal = 48.dp, vertical = 32.dp)) {
        Text("All apps", color = Palette.text, fontSize = 30.sp, fontWeight = FontWeight.SemiBold)
        Text("Hold OK on an app to pin it to the home row or uninstall it", color = Palette.textFaint, fontSize = 14.sp)
        Spacer(Modifier.height(20.dp))
        LazyVerticalGrid(
            columns = GridCells.Adaptive(150.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            contentPadding = PaddingValues(8.dp)
        ) {
            items(apps.filter { it.packageName !in gone }, key = { it.packageName }) { app ->
                Column {
                    AppTile(
                        app,
                        onClick = { if (menuApp == null) Apps.launch(context, app.packageName) },
                        onLongClick = { confirm = false; menuApp = app }
                    )
                    Text(app.label, color = Palette.textDim, fontSize = 13.sp, maxLines = 1, modifier = Modifier.padding(top = 6.dp, start = 4.dp))
                }
            }
        }
    }
    menuApp?.let { app ->
        BackHandler { menuApp = null }
        val focus = remember { FocusRequester() }
        LaunchedEffect(app.packageName, confirm) { try { focus.requestFocus() } catch (e: Exception) {} }
        val current = favouriteApps(config, apps).map { it.packageName }
        val pinned = app.packageName in current
        val removable = app.packageName != context.packageName && app.packageName !in PROTECTED
        Box(Modifier.fillMaxSize().then(holdGuard(app.packageName)).background(Color(0xB3000000)), contentAlignment = Alignment.Center) {
            Column(Modifier.width(340.dp).clip(RoundedCornerShape(18.dp)).background(Color(0xF21C1C22)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(app.label, color = Palette.text, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 6.dp, bottom = 4.dp))
                if (!confirm) {
                    MenuRow(if (pinned) "Unpin from home row" else "Pin to home row", {
                        onConfig(config.copy(favouriteApps = if (pinned) current - app.packageName else current + app.packageName))
                        Toast.makeText(context, if (pinned) "Unpinned ${app.label}" else "Pinned ${app.label}", Toast.LENGTH_SHORT).show()
                        menuApp = null
                    }, Modifier.focusRequester(focus))
                    if (removable) MenuRow("Uninstall", { confirm = true })
                    MenuRow("Cancel", { menuApp = null })
                } else {
                    Text("Uninstall ${app.label} from this TV?", color = Palette.textDim, fontSize = 14.sp, modifier = Modifier.padding(start = 6.dp))
                    MenuRow("No, keep it", { menuApp = null }, Modifier.focusRequester(focus))
                    MenuRow("Yes, uninstall", {
                        val target = app
                        menuApp = null; gone = gone + target.packageName
                        onConfig(config.copy(favouriteApps = current - target.packageName))
                        val main = android.os.Handler(android.os.Looper.getMainLooper())
                        uninstall(context.applicationContext, target) { msg -> main.post { Toast.makeText(context, msg, Toast.LENGTH_LONG).show() } }
                    })
                }
            }
        }
    }
    }
}
