package com.yorumi.app

import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.Icon
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Rational
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream

class MainActivity : TauriActivity() {
    companion object {
        private const val ACTION_PIP_TOGGLE_PLAY = "com.yorumi.app.ACTION_PIP_TOGGLE_PLAY"
    }

    private var view: WebView? = null
    private var legacy: WebView? = null
    private val downloads = NativeDownloadStoragePlugin()
    private val notifications = DownloadNotificationPlugin()
    private var pip = false
    private var pipPlaying = false
    private var enteringPip = false
    private var wasInPip = false
    private var pipAspectW = 16
    private var pipAspectH = 9
    private var ready = false

    private val pipActionReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == ACTION_PIP_TOGGLE_PLAY) {
                runOnUiThread {
                    view?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('yorumi-pip-action',{detail:{action:'toggle-play'}}))",
                        null
                    )
                }
            }
        }
    }

    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(n: Network, caps: NetworkCapabilities) {
            connection(caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET))
        }
        override fun onLost(n: Network) {
            connection(getSystemService(ConnectivityManager::class.java).activeNetwork != null)
        }
    }

    private fun connection(online: Boolean) {
        runOnUiThread {
            view?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('yorumi-network-change',{detail:{online:$online}}))",
                null
            )
        }
    }

    private fun hasPipSupport(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            packageManager.hasSystemFeature("android.software.picture_in_picture")

    private fun buildClampedAspectRatio(): Rational {
        val w = if (pipAspectW > 0) pipAspectW else 16
        val h = if (pipAspectH > 0) pipAspectH else 9
        val ratio = w.toFloat() / h.toFloat()
        return when {
            ratio < 0.45f -> Rational(9, 16)
            ratio > 2.35f -> Rational(21, 9)
            else -> Rational(w, h)
        }
    }

    private fun buildPipParams(): PictureInPictureParams {
        val builder = PictureInPictureParams.Builder()
            .setAspectRatio(buildClampedAspectRatio())

        val toggleIntent = Intent(ACTION_PIP_TOGGLE_PLAY).setPackage(packageName)
        val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        val pending = PendingIntent.getBroadcast(this, 42, toggleIntent, pendingFlags)
        val iconRes = if (pipPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val label = if (pipPlaying) "Pause" else "Play"
        val action = RemoteAction(Icon.createWithResource(this, iconRes), label, label, pending)
        builder.setActions(listOf(action))

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(pip && pipPlaying)
            builder.setSeamlessResizeEnabled(true)
        }
        return builder.build()
    }

    private fun syncPipParams() {
        if (!hasPipSupport()) return
        runOnUiThread {
            runCatching { setPictureInPictureParams(buildPipParams()) }
        }
    }

    override fun onCreate(state: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.BLACK)
        )
        super.onCreate(state)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)

        val filter = IntentFilter(ACTION_PIP_TOGGLE_PLAY)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(pipActionReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(pipActionReceiver, filter)
        }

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
        view?.evaluateJavascript(
            "window.__YORUMI_PENDING_ROUTE__=$quoted;window.dispatchEvent(new CustomEvent('yorumi-native-navigate',{detail:{path:$quoted}}))",
            null
        )
        listOf("openRoute", "downloadEntryId", "downloadAnimeId").forEach { intent.removeExtra(it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (ready) route(intent)
    }

    override fun onResume() {
        super.onResume()
        enteringPip = false
        UpdateInstalledReceiver.dismissNotice(this)
    }

    override fun onPause() {
        super.onPause()
        // WryActivity.onPause() calls mWebView.onPause(), which freezes HTML5 <video> playback.
        // Keep the WebView running when transitioning into or active inside Picture-in-Picture,
        // including Android 12+ auto-enter gesture where onPause fires before onPictureInPictureModeChanged.
        if (isInPictureInPictureMode || enteringPip || (pip && pipPlaying && hasPipSupport())) {
            view?.onResume()
            view?.resumeTimers()
        }
    }

    override fun onStop() {
        super.onStop()
        if (!isInPictureInPictureMode && !enteringPip) {
            if (wasInPip) {
                wasInPip = false
                runOnUiThread {
                    view?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('yorumi-pip-change',{detail:{active:false,closed:true}}));window.dispatchEvent(new CustomEvent('yorumi-pip-closed'))",
                        null
                    )
                }
            }
            view?.onPause()
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (pip && pipPlaying && hasPipSupport() && !isInPictureInPictureMode) {
            enteringPip = true
            val ok = runCatching { enterPictureInPictureMode(buildPipParams()) }.getOrDefault(false)
            if (!ok) enteringPip = false
        }
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        enteringPip = false
        wasInPip = isInPictureInPictureMode
        val closedByUser = !isInPictureInPictureMode && lifecycle.currentState == Lifecycle.State.CREATED
        runOnUiThread {
            if (isInPictureInPictureMode) {
                view?.onResume()
                view?.resumeTimers()
            }
            view?.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('yorumi-pip-change',{detail:{active:$isInPictureInPictureMode,closed:$closedByUser}}))",
                null
            )
            if (closedByUser) {
                view?.evaluateJavascript("window.dispatchEvent(new CustomEvent('yorumi-pip-closed'))", null)
            }
        }
    }

    private fun immersive(on: Boolean) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (on) controller.hide(WindowInsetsCompat.Type.systemBars()) else controller.show(WindowInsetsCompat.Type.systemBars())
    }

    private fun saveImageToGallery(call: NativeModule.PluginCall) {
        val base64 = call.getString("base64", "")
        val mimeType = call.getString("mimeType", "image/jpeg").ifBlank { "image/jpeg" }
        val filename = call.getString("filename", "yorumi_${System.currentTimeMillis()}.jpg")
            .replace(Regex("[^a-zA-Z0-9._-]"), "_")
        if (base64.isBlank()) {
            call.reject("Empty image payload")
            return
        }
        Thread {
            try {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, filename)
                        put(MediaStore.Images.Media.MIME_TYPE, mimeType)
                        put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Yorumi")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("MediaStore insert failed")
                    contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                        ?: throw IllegalStateException("Unable to open gallery output stream")
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    contentResolver.update(uri, values, null, null)
                    call.resolve(NativeModule.JSObject().put("path", "Pictures/Yorumi/$filename"))
                } else {
                    @Suppress("DEPRECATION")
                    val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "Yorumi")
                    if (!dir.exists()) dir.mkdirs()
                    val out = File(dir, filename)
                    FileOutputStream(out).use { it.write(bytes) }
                    call.resolve(NativeModule.JSObject().put("path", out.absolutePath))
                }
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed to save image to gallery")
            }
        }.start()
    }

    private fun shareImage(call: NativeModule.PluginCall) {
        val base64 = call.getString("base64", "")
        val mimeType = call.getString("mimeType", "image/jpeg").ifBlank { "image/jpeg" }
        val filename = call.getString("filename", "yorumi_share.jpg")
            .replace(Regex("[^a-zA-Z0-9._-]"), "_")
        if (base64.isBlank()) {
            call.reject("Empty image payload")
            return
        }
        Thread {
            try {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                val shareDir = File(cacheDir, "shared")
                if (!shareDir.exists()) shareDir.mkdirs()
                val outFile = File(shareDir, filename)
                FileOutputStream(outFile).use { it.write(bytes) }
                val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", outFile)
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = mimeType
                    putExtra(Intent.EXTRA_STREAM, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                runOnUiThread {
                    startActivity(Intent.createChooser(intent, "Share image"))
                }
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "Failed to share image")
            }
        }.start()
    }

    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        view = webView
        webView.settings.mediaPlaybackRequiresUserGesture = false
        downloads.attach(this)
        notifications.attach(this)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        WebViewCompat.addWebMessageListener(webView, "YorumiAndroid", setOf("http://tauri.localhost", "https://tauri.localhost")) { _, message, _, mainFrame, reply ->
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
                    "setPictureInPictureEnabled" -> {
                        pip = call.getBoolean("enabled", false)
                        syncPipParams()
                        call.resolve()
                    }
                    "updatePictureInPictureState" -> {
                        pipPlaying = call.getBoolean("playing", false)
                        val w = call.getInt("width", 0)
                        val h = call.getInt("height", 0)
                        if (w > 0 && h > 0) {
                            pipAspectW = w
                            pipAspectH = h
                        }
                        syncPipParams()
                        call.resolve()
                    }
                    "enterPictureInPicture" -> {
                        val w = call.getInt("width", 0)
                        val h = call.getInt("height", 0)
                        if (w > 0 && h > 0) {
                            pipAspectW = w
                            pipAspectH = h
                        }
                        pipPlaying = call.getBoolean("playing", true)
                        if (hasPipSupport()) {
                            runOnUiThread {
                                enteringPip = true
                                val ok = runCatching { enterPictureInPictureMode(buildPipParams()) }.getOrDefault(false)
                                if (ok) {
                                    view?.onResume()
                                    view?.resumeTimers()
                                    call.resolve()
                                } else {
                                    enteringPip = false
                                    call.reject("Picture-in-Picture unavailable")
                                }
                            }
                        } else {
                            call.reject("Picture-in-Picture not supported on this device")
                        }
                    }
                    "saveImageToGallery" -> saveImageToGallery(call)
                    "shareImage" -> shareImage(call)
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
        runCatching { unregisterReceiver(pipActionReceiver) }
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
        notifications.handleOnDestroy()
        downloads.handleOnDestroy()
        legacy?.destroy()
        view = null
        super.onDestroy()
    }
}
