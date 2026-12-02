package cn.qtfm.noad.player

import android.content.Context
import android.content.Intent
import android.webkit.JavascriptInterface
import androidx.core.content.ContextCompat

class AndroidMediaBridge(
    private val context: Context,
    private val onRequestNotificationPermission: () -> Unit
) {
    @JavascriptInterface
    fun isAvailable(): Boolean = true

    @JavascriptInterface
    fun setProxyBaseUrl(url: String) {
        MediaPlaybackService.setProxyBaseUrl(url)
    }

    @JavascriptInterface
    fun syncPlaylist(queueJson: String) {
        MediaPlaybackService.updateQueue(queueJson)
    }

    @JavascriptInterface
    fun playTrack(trackJson: String, resumeSeconds: Double) {
        onRequestNotificationPermission()
        val intent = Intent(context, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_PLAY_TRACK
            putExtra(MediaPlaybackService.EXTRA_TRACK_JSON, trackJson)
            putExtra(
                MediaPlaybackService.EXTRA_RESUME_MS,
                (resumeSeconds.coerceAtLeast(0.0) * 1000.0).toLong()
            )
        }
        ContextCompat.startForegroundService(context, intent)
    }

    @JavascriptInterface
    fun play() {
        onRequestNotificationPermission()
        val intent = Intent(context, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_PLAY
        }
        ContextCompat.startForegroundService(context, intent)
    }

    @JavascriptInterface
    fun pause() {
        MediaPlaybackService.pauseIfRunning()
    }

    @JavascriptInterface
    fun seekTo(seconds: Double) {
        MediaPlaybackService.seekIfRunning((seconds.coerceAtLeast(0.0) * 1000.0).toLong())
    }

    @JavascriptInterface
    fun next() {
        onRequestNotificationPermission()
        val intent = Intent(context, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_NEXT
        }
        ContextCompat.startForegroundService(context, intent)
    }

    @JavascriptInterface
    fun prev() {
        onRequestNotificationPermission()
        val intent = Intent(context, MediaPlaybackService::class.java).apply {
            action = MediaPlaybackService.ACTION_PREV
        }
        ContextCompat.startForegroundService(context, intent)
    }

    @JavascriptInterface
    fun setPlaybackRate(rate: Double) {
        MediaPlaybackService.updatePlaybackRate(rate.toFloat())
    }

    @JavascriptInterface
    fun setVolume(volume: Double, muted: Boolean) {
        MediaPlaybackService.updateVolume(volume.toFloat(), muted)
    }

    @JavascriptInterface
    fun setPlayMode(mode: String) {
        MediaPlaybackService.updatePlayMode(mode)
    }

    @JavascriptInterface
    fun stop() {
        MediaPlaybackService.stopIfRunning()
    }

    @JavascriptInterface
    fun getStateJson(): String = MediaPlaybackService.getCurrentStateJson()
}
