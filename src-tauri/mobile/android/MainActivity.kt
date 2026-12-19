package com.yorumi.app

import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : TauriActivity() {
    private var view: WebView? = null
    private var legacy: WebView? = null
    private val downloads = NativeDownloadStoragePlugin()
    private val notifications = DownloadNotificationPlugin()
    private var pip = false
    private var ready = false
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(n: Network, caps: NetworkCapabilities) {
            connection(caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
        }
        override fun onLost(n: Network) {
            connection(getSystemService(ConnectivityManager::class.java).activeNetwork != null)
        }
    }
    private fun connection(online: Boolean) {
        runOnUiThread { view?.evaluateJavascript("window.dispatchEvent(new CustomEvent('yorumi-network-change',{detail:{online:$online}}))", null) }
    }
    override fun onCreate(state: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.BLACK)
        )
        super.onCreate(state)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (ready) view?.evaluateJavascript("window.dispatchEvent(new Event('yorumi-native-back'))", null)
                else moveTaskToBack(true)
            }
        })
    }
    private fun route(intent: Intent) {
        val id = intent.getStringExtra("downloadEntryId") ?: intent.getStringExtra("downloadAnimeId")
        val kind = when (intent.getStringExtra("downloadMediaType")) { "ln" -> "ln"; "manga" -> "manga"; else -> "anime" }
        val path = intent.getStringExtra("openRoute") ?: id?.let { "/$kind/details/" + android.net.Uri.encode(it) } ?: return
        if (!path.startsWith("/") || path.startsWith("//")) return
        val quoted = JSONObject.quote(path)
        view?.evaluateJavascript("window.__YORUMI_PENDING_ROUTE__=$quoted;window.dispatchEvent(new CustomEvent('yorumi-native-navigate',{detail:{path:$quoted}}))", null)
        listOf("openRoute","downloadEntryId","downloadAnimeId").forEach { intent.removeExtra(it) }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (ready) route(intent)
    }
    override fun onResume() {
        super.onResume()
        UpdateInstalledReceiver.dismissNotice(this)
    }
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (pip && Build.VERSION.SDK_INT >= 26 && packageManager.hasSystemFeature("android.software.picture_in_picture")) {
            runCatching { enterPictureInPictureMode(PictureInPictureParams.Builder().build()) }
        }
    }
    private fun immersive(on: Boolean) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (on) controller.hide(WindowInsetsCompat.Type.systemBars()) else controller.show(WindowInsetsCompat.Type.systemBars())
    }
    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        view = webView
        webView.settings.mediaPlaybackRequiresUserGesture = false
        downloads.attach(this)
        notifications.attach(this)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(webView, "YorumiAndroid", setOf("http://tauri.localhost","https://tauri.localhost")) { _, message, _, mainFrame, reply ->
            if (!mainFrame) return@addWebMessageListener
            val request = JSONObject(message.data ?: return@addWebMessageListener)
            val call = NativeModule.PluginCall(this, request, reply)
            downloads.connect(reply)
            notifications.connect(reply)
            try {
                when (request.getString("method")) {
                    "ready" -> { ready = true; route(intent); call.resolve() }
                    "setNavigationBarColor" -> {
                        val color = if (call.getBoolean("sheet", false)) Color.rgb(18, 19, 24) else Color.BLACK
                        @Suppress("DEPRECATION")
                        window.navigationBarColor = color
                        WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = false
                        call.resolve()
                    }
                    "minimize" -> { moveTaskToBack(true); call.resolve() }
                    "enter", "exit", "enterLandscape", "exitLandscape" -> {
                        val mode = request.getString("method")
                        val on = mode.startsWith("enter")
                        if (mode.endsWith("Landscape")) requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                        immersive(on)
                        call.resolve()
                    }
                    "setPictureInPictureEnabled" -> { pip = call.getBoolean("enabled",false); call.resolve() }
                    "catalog" -> downloads.catalog(call)
                    "download" -> downloads.download(call)
                    "writeText" -> downloads.writeText(call)
                    "delete" -> downloads.delete(call)
                    "setPaused" -> downloads.setPaused(call)
                    "cancel" -> downloads.cancel(call)
                    "downloadAndInstallApk" -> downloads.downloadAndInstallApk(call)
                    "show" -> notifications.show(call)
                    "update" -> notifications.update(call)
                    "complete" -> notifications.complete(call)
                    "fail" -> notifications.fail(call)
                    "notifyUpdate" -> notifications.notifyUpdate(call)
                    "legacyStart" -> {
                        legacy?.destroy()
                        legacy = WebView(this).apply {
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            settings.blockNetworkLoads = true
                            settings.allowFileAccess = false
                            settings.allowContentAccess = false
                            WebViewCompat.addWebMessageListener(this, "LegacyWriter", setOf("http://localhost")) { _, chunk, _, top, _ ->
                                if (top) reply.postMessage(chunk.data ?: "")
                            }
                            val html = assets.open("legacy.html").bufferedReader().use { it.readText() }
                            loadDataWithBaseURL("http://localhost/", html, "text/html", "UTF-8", null)
                        }
                        call.resolve()
                    }
                    "legacyNext" -> { legacy?.evaluateJavascript("window.nextRecord()", null); call.resolve() }
                    "legacyEnd" -> { legacy?.destroy(); legacy = null; call.resolve() }
                    else -> call.reject("Unknown Android operation")
                }
            } catch (e: Exception) { call.reject(e.message) }
        }
    }
    override fun onDestroy() {
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
        notifications.handleOnDestroy()
        downloads.handleOnDestroy()
        legacy?.destroy()
        view = null
        super.onDestroy()
    }
}
