package cn.qtfm.noad.player

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var requestedNotificationPermission = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.parseColor("#0E1015")),
      navigationBarStyle = SystemBarStyle.dark(Color.parseColor("#151821"))
    )
    super.onCreate(savedInstanceState)

    volumeControlStream = AudioManager.STREAM_MUSIC

    val rootView = findViewById<android.view.View>(android.R.id.content)
    rootView.setBackgroundColor(Color.parseColor("#0E1015"))
    ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }

    ensureNotificationPermission()
  }

  @SuppressLint("JavascriptInterface")
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(
      AndroidMediaBridge(applicationContext) {
        runOnUiThread { ensureNotificationPermission() }
      },
      "AndroidMediaPlayer"
    )
    MediaPlaybackService.attachWebView(webView)
  }

  override fun onResume() {
    super.onResume()
    MediaPlaybackService.pushCurrentState()
  }

  private fun ensureNotificationPermission() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val granted = ContextCompat.checkSelfPermission(
      this,
      Manifest.permission.POST_NOTIFICATIONS
    ) == PackageManager.PERMISSION_GRANTED
    if (!granted && !requestedNotificationPermission) {
      requestedNotificationPermission = true
      requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) { }
    }
  }
}
