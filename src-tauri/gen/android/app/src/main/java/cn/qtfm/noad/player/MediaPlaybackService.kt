package cn.qtfm.noad.player

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.webkit.WebView
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.media.app.NotificationCompat.MediaStyle
import androidx.media.session.MediaButtonReceiver
import org.json.JSONArray
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

data class MediaTrack(
    val id: String,
    val channelId: String,
    val title: String,
    val channelTitle: String,
    val coverUrl: String,
    val durationSec: Double,
    val streamUrl: String = ""
)

class MediaPlaybackService : Service() {

    companion object {
        const val CHANNEL_ID = "qtfm_media_playback"
        const val NOTIFICATION_ID = 418553

        private const val PREFS_NAME = "qtfm_native_playback_state_v1"
        private const val KEY_TRACK_JSON = "last_track_json"
        private const val KEY_POSITION_MS = "last_position_ms"
        private const val KEY_DURATION_MS = "last_duration_ms"

        // Re-resolve a fresh CDN stream URL if paused longer than 4 minutes to avoid stale sockets/tokens
        private const val STALE_PAUSE_THRESHOLD_MS = 4L * 60L * 1000L
        private const val INITIAL_SEEK_FALLBACK_TIMEOUT_MS = 3500L

        const val ACTION_PLAY_TRACK = "cn.qtfm.noad.player.ACTION_PLAY_TRACK"
        const val ACTION_PLAY = "cn.qtfm.noad.player.ACTION_PLAY"
        const val ACTION_PAUSE = "cn.qtfm.noad.player.ACTION_PAUSE"
        const val ACTION_TOGGLE = "cn.qtfm.noad.player.ACTION_TOGGLE"
        const val ACTION_NEXT = "cn.qtfm.noad.player.ACTION_NEXT"
        const val ACTION_PREV = "cn.qtfm.noad.player.ACTION_PREV"
        const val ACTION_SEEK = "cn.qtfm.noad.player.ACTION_SEEK"
        const val ACTION_STOP = "cn.qtfm.noad.player.ACTION_STOP"
        const val ACTION_SET_RATE = "cn.qtfm.noad.player.ACTION_SET_RATE"
        const val ACTION_SET_VOLUME = "cn.qtfm.noad.player.ACTION_SET_VOLUME"
        const val ACTION_SET_PLAY_MODE = "cn.qtfm.noad.player.ACTION_SET_PLAY_MODE"

        const val EXTRA_TRACK_JSON = "track_json"
        const val EXTRA_RESUME_MS = "resume_ms"
        const val EXTRA_SEEK_MS = "seek_ms"
        const val EXTRA_RATE = "rate"
        const val EXTRA_VOLUME = "volume"
        const val EXTRA_MUTED = "muted"
        const val EXTRA_PLAY_MODE = "play_mode"

        @Volatile
        private var webViewRef: WeakReference<WebView>? = null

        @Volatile
        private var proxyBaseUrl: String = ""

        @Volatile
        private var sharedQueue: List<MediaTrack> = emptyList()

        @Volatile
        private var sharedVolume: Float = 1.0f

        @Volatile
        private var sharedMuted: Boolean = false

        @Volatile
        private var sharedPlaybackSpeed: Float = 1.0f

        @Volatile
        private var sharedPlayMode: String = "sequence"

        @Volatile
        private var sharedStateJson: String =
            """{"serviceRunning":false,"hasTrack":false,"isPlaying":false,"isBuffering":false,"isResolving":false,"currentTime":0,"duration":0,"bufferedTime":0,"error":null}"""

        @Volatile
        private var serviceInstance: MediaPlaybackService? = null

        fun attachWebView(webView: WebView) {
            webViewRef = WeakReference(webView)
            serviceInstance?.pushStateToWebView()
        }

        fun setProxyBaseUrl(url: String) {
            val cleaned = url.trim().trimEnd('/')
            if (cleaned.startsWith("http://127.0.0.1:")) {
                proxyBaseUrl = cleaned
            }
        }

        fun updateVolume(vol: Float, isMuted: Boolean) {
            sharedVolume = vol.coerceIn(0f, 1f)
            sharedMuted = isMuted
            serviceInstance?.let { svc ->
                svc.mainHandler.post {
                    svc.volume = sharedVolume
                    svc.muted = sharedMuted
                    svc.applyVolume(duck = false)
                }
            }
        }

        fun updatePlaybackRate(rate: Float) {
            sharedPlaybackSpeed = rate.coerceIn(0.5f, 3.0f)
            serviceInstance?.let { svc ->
                svc.mainHandler.post {
                    svc.setSpeed(sharedPlaybackSpeed)
                }
            }
        }

        fun updatePlayMode(mode: String) {
            sharedPlayMode = mode
            serviceInstance?.let { svc ->
                svc.mainHandler.post {
                    svc.playMode = sharedPlayMode
                    svc.updateMediaSessionState()
                    svc.updateNotification()
                }
            }
        }

        fun pauseIfRunning() {
            serviceInstance?.let { svc ->
                svc.mainHandler.post { svc.pausePlayback() }
            }
        }

        fun seekIfRunning(ms: Long) {
            serviceInstance?.let { svc ->
                svc.mainHandler.post { svc.seekToMs(ms) }
            }
        }

        fun stopIfRunning() {
            serviceInstance?.let { svc ->
                svc.mainHandler.post { svc.stopPlaybackAndService() }
            }
        }

        fun updateQueue(queueJson: String) {
            try {
                val arr = JSONArray(queueJson)
                val list = ArrayList<MediaTrack>(arr.length())
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    list.add(
                        MediaTrack(
                            id = o.optString("id", ""),
                            channelId = o.optString("channelId", ""),
                            title = o.optString("title", "未命名节目"),
                            channelTitle = o.optString("channelTitle", "QTFM NoAD"),
                            coverUrl = o.optString("cover", ""),
                            durationSec = o.optDouble("duration", 0.0)
                        )
                    )
                }
                sharedQueue = list
                serviceInstance?.onQueueUpdated()
            } catch (_: Exception) {
                // Ignore malformed queue payloads
            }
        }

        fun getCurrentStateJson(): String = sharedStateJson

        fun pushCurrentState() {
            serviceInstance?.pushStateToWebView()
        }

        private fun inferProxyBase(url: String) {
            if (proxyBaseUrl.isNotEmpty()) return
            val prefix = "http://127.0.0.1:"
            if (url.startsWith(prefix)) {
                val slashIdx = url.indexOf('/', prefix.length)
                if (slashIdx > prefix.length) {
                    proxyBaseUrl = url.substring(0, slashIdx)
                }
            }
        }
    }

    private lateinit var mediaSession: MediaSessionCompat
    private lateinit var notificationManager: NotificationManager
    private lateinit var audioManager: AudioManager
    private var audioFocusRequest: AudioFocusRequest? = null

    private var mediaPlayer: MediaPlayer? = null
    private var isPrepared: Boolean = false
    private var isPlaying: Boolean = false
    private var isBuffering: Boolean = false
    private var isResolving: Boolean = false
    private var isForeground: Boolean = false
    private var resumeOnFocusGain: Boolean = false
    private var noisyReceiverRegistered: Boolean = false

    private var awaitingInitialSeek: Boolean = false
    private var pendingSeekFallback: Runnable? = null
    private var pausedAtElapsedMs: Long = 0L
    private var startedPlayingAtElapsedMs: Long = 0L
    private var autoRecoverCount: Int = 0
    private var lastPersistedPositionMs: Long = 0L

    private var currentTrack: MediaTrack? = null
    private var currentPositionMs: Long = 0L
    private var currentDurationMs: Long = 0L
    private var bufferedPercent: Int = 0
    private var playbackSpeed: Float = 1.0f
    private var volume: Float = 1.0f
    private var muted: Boolean = false
    private var playMode: String = "sequence"
    private var lastError: String? = null
    private var pendingResumeMs: Long = 0L

    private var cachedCoverUrl: String = ""
    private var cachedCoverBitmap: Bitmap? = null

    private val playbackGen = AtomicInteger(0)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val ioExecutor = Executors.newCachedThreadPool()

    private val progressTicker = object : Runnable {
        override fun run() {
            val mp = mediaPlayer
            if (isPrepared && isPlaying && !awaitingInitialSeek && mp != null) {
                try {
                    val pos = mp.currentPosition.toLong()
                    // Guard against transient 0 reported right after seek/start when we are well into the track
                    if (pos > 0L || currentPositionMs < 2000L) {
                        currentPositionMs = pos.coerceAtLeast(0L)
                    }
                    val d = mp.duration.toLong()
                    if (d > 0L) currentDurationMs = d

                    // Reset auto-recover budget after 10 seconds of smooth playback
                    if (autoRecoverCount > 0 && startedPlayingAtElapsedMs > 0L &&
                        SystemClock.elapsedRealtime() - startedPlayingAtElapsedMs >= 10_000L
                    ) {
                        autoRecoverCount = 0
                    }

                    if (kotlin.math.abs(currentPositionMs - lastPersistedPositionMs) >= 3000L) {
                        persistPlaybackState()
                    }
                } catch (_: Exception) {
                    // Ignore transient MediaPlayer state errors
                }
            }
            pushStateToWebView()
            if (isPlaying || isBuffering || isResolving || awaitingInitialSeek) {
                mainHandler.postDelayed(this, 500L)
            }
        }
    }

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                pausePlayback()
            }
        }
    }

    private val audioFocusListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                resumeOnFocusGain = false
                pausePlayback()
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                if (isPlaying) {
                    resumeOnFocusGain = true
                    pausePlayback()
                }
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                applyVolume(duck = true)
            }
            AudioManager.AUDIOFOCUS_GAIN -> {
                applyVolume(duck = false)
                if (resumeOnFocusGain) {
                    resumeOnFocusGain = false
                    resumePlayback()
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        serviceInstance = this
        volume = sharedVolume
        muted = sharedMuted
        playbackSpeed = sharedPlaybackSpeed
        playMode = sharedPlayMode
        notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager

        restorePersistedState()
        createNotificationChannel()
        initMediaSession()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent != null) {
            MediaButtonReceiver.handleIntent(mediaSession, intent)
        }

        when (intent?.action) {
            ACTION_PLAY_TRACK -> {
                val trackJson = intent.getStringExtra(EXTRA_TRACK_JSON)
                val resumeMs = intent.getLongExtra(EXTRA_RESUME_MS, 0L)
                if (!trackJson.isNullOrEmpty()) {
                    val track = parseTrackJson(trackJson)
                    if (track != null) {
                        currentTrack = track
                        inferProxyBase(track.streamUrl)
                        inferProxyBase(track.coverUrl)
                        // Promote immediately to foreground to satisfy Android 12+ 5-second rule
                        ensureForegroundNotification()
                        playTrackInternal(track, resumeMs, resetRecoverCount = true)
                    }
                }
            }
            ACTION_PLAY -> {
                ensureForegroundNotification()
                resumePlayback()
            }
            ACTION_PAUSE -> pausePlayback()
            ACTION_TOGGLE -> {
                ensureForegroundNotification()
                if (isPlaying) pausePlayback() else resumePlayback()
            }
            ACTION_NEXT -> {
                ensureForegroundNotification()
                skipByDelta(+1)
            }
            ACTION_PREV -> {
                ensureForegroundNotification()
                skipByDelta(-1)
            }
            ACTION_SEEK -> {
                val seekMs = intent.getLongExtra(EXTRA_SEEK_MS, 0L)
                seekToMs(seekMs)
            }
            ACTION_SET_RATE -> {
                val rate = intent.getFloatExtra(EXTRA_RATE, 1.0f).coerceIn(0.5f, 3.0f)
                setSpeed(rate)
            }
            ACTION_SET_VOLUME -> {
                volume = intent.getFloatExtra(EXTRA_VOLUME, 1.0f).coerceIn(0f, 1f)
                muted = intent.getBooleanExtra(EXTRA_MUTED, false)
                applyVolume(duck = false)
            }
            ACTION_SET_PLAY_MODE -> {
                playMode = intent.getStringExtra(EXTRA_PLAY_MODE) ?: "sequence"
                updateMediaSessionState()
                updateNotification()
            }
            ACTION_STOP -> {
                ensureForegroundNotification()
                stopPlaybackAndService()
            }
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        persistPlaybackState()
        cancelPendingSeekFallback()
        mainHandler.removeCallbacks(progressTicker)
        unregisterNoisyReceiver()
        abandonAudioFocus()
        releaseMediaPlayer()
        mediaSession.isActive = false
        mediaSession.release()
        ioExecutor.shutdownNow()
        if (serviceInstance === this) {
            serviceInstance = null
        }
        sharedStateJson = buildStateJson(completed = false, serviceRunning = false)
        super.onDestroy()
    }

    private fun persistPlaybackState(overridePositionMs: Long? = null) {
        val track = currentTrack ?: return
        val posMs = (overridePositionMs ?: currentPositionMs).coerceAtLeast(0L)
        val durMs = currentDurationMs.coerceAtLeast(0L)
        lastPersistedPositionMs = posMs

        try {
            val trackObj = JSONObject().apply {
                put("id", track.id)
                put("channelId", track.channelId)
                put("title", track.title)
                put("channelTitle", track.channelTitle)
                put("cover", track.coverUrl)
                put("duration", track.durationSec)
                // Intentionally omit streamUrl so future restores always resolve a fresh CDN URL
            }
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_TRACK_JSON, trackObj.toString())
                .putLong(KEY_POSITION_MS, posMs)
                .putLong(KEY_DURATION_MS, durMs)
                .apply()
        } catch (_: Exception) {
        }
    }

    private fun restorePersistedState() {
        try {
            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val rawTrack = prefs.getString(KEY_TRACK_JSON, null) ?: return
            val track = parseTrackJson(rawTrack) ?: return
            val posMs = prefs.getLong(KEY_POSITION_MS, 0L).coerceAtLeast(0L)
            val durMs = prefs.getLong(KEY_DURATION_MS, (track.durationSec * 1000.0).toLong()).coerceAtLeast(0L)
            if (currentTrack == null) {
                currentTrack = track.copy(streamUrl = "")
                currentPositionMs = posMs
                currentDurationMs = durMs
                lastPersistedPositionMs = posMs
            }
        } catch (_: Exception) {
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "音频播放控制",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "在状态栏与锁屏界面显示正在播放的音频节目和控制按钮"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            notificationManager.createNotificationChannel(channel)
        }
    }

    private fun initMediaSession() {
        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(this, MainActivity::class.java)
        openIntent.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        val sessionActivityPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        mediaSession = MediaSessionCompat(this, "QtfmMediaSession").apply {
            setSessionActivity(sessionActivityPending)
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() {
                    ensureForegroundNotification()
                    resumePlayback()
                }

                override fun onPause() {
                    pausePlayback()
                }

                override fun onSkipToNext() {
                    ensureForegroundNotification()
                    skipByDelta(+1)
                }

                override fun onSkipToPrevious() {
                    ensureForegroundNotification()
                    skipByDelta(-1)
                }

                override fun onSeekTo(pos: Long) {
                    seekToMs(pos)
                }

                override fun onStop() {
                    stopPlaybackAndService()
                }
            })
        }
    }

    private fun parseTrackJson(raw: String): MediaTrack? {
        return try {
            val o = JSONObject(raw)
            MediaTrack(
                id = o.optString("id", ""),
                channelId = o.optString("channelId", ""),
                title = o.optString("title", "未命名节目"),
                channelTitle = o.optString("channelTitle", "QTFM NoAD"),
                coverUrl = o.optString("cover", ""),
                durationSec = o.optDouble("duration", 0.0),
                streamUrl = o.optString("streamUrl", "")
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun playTrackInternal(
        track: MediaTrack,
        resumeMs: Long,
        resetRecoverCount: Boolean = true
    ) {
        val gen = playbackGen.incrementAndGet()
        if (resetRecoverCount) {
            autoRecoverCount = 0
        }
        cancelPendingSeekFallback()
        awaitingInitialSeek = false
        releaseMediaPlayer()

        currentTrack = track
        pendingResumeMs = resumeMs.coerceAtLeast(0L)
        currentPositionMs = pendingResumeMs
        currentDurationMs = (track.durationSec * 1000.0).toLong().coerceAtLeast(0L)
        bufferedPercent = 0
        lastError = null
        isPrepared = false
        isPlaying = false
        pausedAtElapsedMs = 0L
        persistPlaybackState()

        loadCoverAsync(track.coverUrl)

        if (track.streamUrl.isNotEmpty()) {
            isResolving = false
            isBuffering = true
            updateMediaSessionMetadata()
            updateMediaSessionState()
            updateNotification()
            pushStateToWebView()
            prepareAndStartPlayer(gen, track.streamUrl)
        } else {
            resolveAndPlayTrack(gen, track)
        }
    }

    private fun resolveAndPlayTrack(gen: Int, track: MediaTrack) {
        isResolving = true
        isBuffering = false
        updateMediaSessionMetadata()
        updateMediaSessionState()
        updateNotification()
        pushStateToWebView()

        val base = proxyBaseUrl
        if (base.isEmpty()) {
            onPlaybackError(gen, "本地音频代理未就绪")
            return
        }

        ioExecutor.execute {
            try {
                val url = URL("$base/resolve/${track.channelId}/${track.id}")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 12000
                    readTimeout = 20000
                }
                val code = conn.responseCode
                val body = (if (code in 200..299) conn.inputStream else conn.errorStream)
                    ?.bufferedReader()
                    ?.use { it.readText() }
                    ?: ""
                conn.disconnect()

                if (playbackGen.get() != gen) return@execute

                if (code in 200..299) {
                    val json = JSONObject(body)
                    val streamUrl = json.optString("streamUrl", "")
                    if (streamUrl.isNotEmpty()) {
                        mainHandler.post {
                            if (playbackGen.get() != gen) return@post
                            currentTrack = track.copy(streamUrl = streamUrl)
                            isResolving = false
                            isBuffering = true
                            updateMediaSessionState()
                            updateNotification()
                            pushStateToWebView()
                            prepareAndStartPlayer(gen, streamUrl)
                        }
                    } else {
                        mainHandler.post { onPlaybackError(gen, "未返回有效的音频流地址") }
                    }
                } else {
                    val msg = try {
                        JSONObject(body).optString("error", "音频地址解析失败 (HTTP $code)")
                    } catch (_: Exception) {
                        "音频地址解析失败 (HTTP $code)"
                    }
                    mainHandler.post { onPlaybackError(gen, msg) }
                }
            } catch (e: Exception) {
                if (playbackGen.get() == gen) {
                    mainHandler.post { onPlaybackError(gen, "解析音频流失败: ${e.message ?: "网络异常"}") }
                }
            }
        }
    }

    private fun cancelPendingSeekFallback() {
        pendingSeekFallback?.let { mainHandler.removeCallbacks(it) }
        pendingSeekFallback = null
    }

    private fun seekMediaPlayer(player: MediaPlayer, targetMs: Long) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            player.seekTo(targetMs, MediaPlayer.SEEK_CLOSEST_SYNC)
        } else {
            player.seekTo(targetMs.toInt())
        }
    }

    private fun startPreparedPlayer(gen: Int, player: MediaPlayer) {
        if (playbackGen.get() != gen || mediaPlayer !== player || !isPrepared) return
        cancelPendingSeekFallback()
        awaitingInitialSeek = false
        isBuffering = false

        if (requestAudioFocus()) {
            try {
                applyVolume(duck = false)
                player.start()
                applyPlaybackSpeedSafely(player)
                isPlaying = true
                lastError = null
                pausedAtElapsedMs = 0L
                startedPlayingAtElapsedMs = SystemClock.elapsedRealtime()
                mediaSession.isActive = true
                registerNoisyReceiver()
                ensureForegroundNotification()
                updateMediaSessionMetadata()
                updateMediaSessionState()
                updateNotification()
                startProgressTicker()
                pushStateToWebView()
            } catch (e: Exception) {
                onPlaybackError(gen, "启动音频播放失败: ${e.message ?: "未知错误"}")
            }
        } else {
            isPlaying = false
            updateMediaSessionState()
            updateNotification()
            pushStateToWebView()
        }
    }

    private fun prepareAndStartPlayer(gen: Int, streamUrl: String) {
        releaseMediaPlayer()

        val mp = MediaPlayer()
        mediaPlayer = mp

        try {
            mp.setWakeMode(applicationContext, PowerManager.PARTIAL_WAKE_LOCK)
            mp.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            mp.setDataSource(streamUrl)

            mp.setOnSeekCompleteListener { player ->
                if (playbackGen.get() != gen || mediaPlayer !== player) return@setOnSeekCompleteListener
                if (awaitingInitialSeek) {
                    val actualPos = try {
                        player.currentPosition.toLong()
                    } catch (_: Exception) {
                        currentPositionMs
                    }
                    if (actualPos > 0L) {
                        currentPositionMs = actualPos
                    }
                    startPreparedPlayer(gen, player)
                } else {
                    updateMediaSessionState()
                    pushStateToWebView()
                }
            }

            mp.setOnPreparedListener { player ->
                if (playbackGen.get() != gen) {
                    player.release()
                    return@setOnPreparedListener
                }
                isPrepared = true
                val dur = player.duration.toLong()
                if (dur > 0L) {
                    currentDurationMs = dur
                }

                val resumeTarget = pendingResumeMs
                pendingResumeMs = 0L

                val shouldSeek = resumeTarget > 1000L &&
                    (currentDurationMs <= 0L || resumeTarget < currentDurationMs - 5000L)

                if (shouldSeek) {
                    // Wait for async HTTP Range seek to finish before calling start(),
                    // otherwise Android NuPlayer frequently drops the seek and plays from 0:00.
                    awaitingInitialSeek = true
                    isBuffering = true
                    currentPositionMs = resumeTarget
                    updateMediaSessionMetadata()
                    updateMediaSessionState()
                    pushStateToWebView()

                    val fallback = Runnable {
                        if (playbackGen.get() == gen && awaitingInitialSeek && mediaPlayer === player) {
                            startPreparedPlayer(gen, player)
                        }
                    }
                    pendingSeekFallback = fallback
                    mainHandler.postDelayed(fallback, INITIAL_SEEK_FALLBACK_TIMEOUT_MS)

                    try {
                        seekMediaPlayer(player, resumeTarget)
                    } catch (_: Exception) {
                        startPreparedPlayer(gen, player)
                    }
                } else {
                    startPreparedPlayer(gen, player)
                }
            }

            mp.setOnBufferingUpdateListener { _, percent ->
                if (playbackGen.get() == gen) {
                    bufferedPercent = percent.coerceIn(0, 100)
                }
            }

            mp.setOnInfoListener { _, what, _ ->
                if (playbackGen.get() != gen) return@setOnInfoListener false
                when (what) {
                    MediaPlayer.MEDIA_INFO_BUFFERING_START -> {
                        isBuffering = true
                        updateMediaSessionState()
                        pushStateToWebView()
                    }
                    MediaPlayer.MEDIA_INFO_BUFFERING_END -> {
                        isBuffering = false
                        updateMediaSessionState()
                        pushStateToWebView()
                    }
                }
                false
            }

            mp.setOnCompletionListener {
                if (playbackGen.get() != gen) return@setOnCompletionListener
                handleTrackCompleted(gen)
            }

            mp.setOnErrorListener { _, what, extra ->
                if (playbackGen.get() != gen) return@setOnErrorListener true
                // If an existing stream fails mid-playback (e.g. expired CDN URL or Wi-Fi/5G switch),
                // auto-recover once from exact currentPositionMs with a freshly resolved URL.
                val track = currentTrack
                if (track != null && currentPositionMs > 3000L && autoRecoverCount < 1) {
                    autoRecoverCount++
                    playTrackInternal(
                        track.copy(streamUrl = ""),
                        currentPositionMs,
                        resetRecoverCount = false
                    )
                    return@setOnErrorListener true
                }
                onPlaybackError(gen, "音频播放失败 (code=$what/$extra)，请重试")
                true
            }

            mp.prepareAsync()
            startProgressTicker()
        } catch (e: Exception) {
            onPlaybackError(gen, "播放器初始化失败: ${e.message ?: "未知错误"}")
        }
    }

    private fun resumePlayback() {
        val mp = mediaPlayer
        val track = currentTrack

        // If already resolving/preparing or waiting for initial seek, do not restart!
        if (isResolving || awaitingInitialSeek) {
            return
        }

        val pausedTooLong = pausedAtElapsedMs > 0L &&
            (SystemClock.elapsedRealtime() - pausedAtElapsedMs >= STALE_PAUSE_THRESHOLD_MS)

        if (mp != null && isPrepared && !pausedTooLong) {
            if (!isPlaying) {
                if (!requestAudioFocus()) return
                try {
                    val savedPos = currentPositionMs
                    val mpPos = try {
                        mp.currentPosition.toLong()
                    } catch (_: Exception) {
                        -1L
                    }
                    // Guard: if MediaPlayer inexplicably reset to 0 while we know savedPos > 5s, seek back first!
                    if (savedPos > 5000L && mpPos in 0L..1000L) {
                        val gen = playbackGen.get()
                        awaitingInitialSeek = true
                        isBuffering = true
                        val fallback = Runnable {
                            if (playbackGen.get() == gen && awaitingInitialSeek && mediaPlayer === mp) {
                                startPreparedPlayer(gen, mp)
                            }
                        }
                        pendingSeekFallback = fallback
                        mainHandler.postDelayed(fallback, INITIAL_SEEK_FALLBACK_TIMEOUT_MS)
                        seekMediaPlayer(mp, savedPos)
                        return
                    }

                    applyVolume(duck = false)
                    mp.start()
                    applyPlaybackSpeedSafely(mp)
                    isPlaying = true
                    lastError = null
                    pausedAtElapsedMs = 0L
                    startedPlayingAtElapsedMs = SystemClock.elapsedRealtime()
                    mediaSession.isActive = true
                    registerNoisyReceiver()
                    ensureForegroundNotification()
                    updateMediaSessionState()
                    updateNotification()
                    startProgressTicker()
                    pushStateToWebView()
                    return
                } catch (_: Exception) {
                    // Fall through to fresh re-resolve at exact currentPositionMs
                }
            } else {
                return
            }
        }

        // Re-resolve a fresh URL and resume from exact saved currentPositionMs
        if (track != null) {
            playTrackInternal(
                track.copy(streamUrl = ""),
                currentPositionMs,
                resetRecoverCount = true
            )
            return
        }

        // Try restoring last played track & position from SharedPreferences before falling back to queue[0]
        restorePersistedState()
        val restored = currentTrack
        if (restored != null) {
            playTrackInternal(
                restored.copy(streamUrl = ""),
                currentPositionMs,
                resetRecoverCount = true
            )
        } else if (sharedQueue.isNotEmpty()) {
            playTrackInternal(sharedQueue[0].copy(streamUrl = ""), 0L, resetRecoverCount = true)
        }
    }

    private fun pausePlayback() {
        val mp = mediaPlayer
        if (mp != null && isPrepared && !awaitingInitialSeek) {
            try {
                if (mp.isPlaying) {
                    val pos = mp.currentPosition.toLong()
                    if (pos > 0L || currentPositionMs < 2000L) {
                        currentPositionMs = pos.coerceAtLeast(0L)
                    }
                    mp.pause()
                }
            } catch (_: Exception) {
            }
        }
        isPlaying = false
        isBuffering = false
        pausedAtElapsedMs = SystemClock.elapsedRealtime()
        persistPlaybackState()
        unregisterNoisyReceiver()
        mainHandler.removeCallbacks(progressTicker)
        updateMediaSessionState()
        // Keep media notification visible on status bar & lock screen while paused,
        // but detach foreground lock so user can also swipe-dismiss if desired.
        if (isForeground) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
            isForeground = false
        }
        updateNotification()
        pushStateToWebView()
    }

    private fun seekToMs(targetMs: Long) {
        val clamped = if (currentDurationMs > 0L) {
            targetMs.coerceIn(0L, currentDurationMs)
        } else {
            targetMs.coerceAtLeast(0L)
        }
        currentPositionMs = clamped
        if (!isPrepared) {
            pendingResumeMs = clamped
        }
        persistPlaybackState()
        val mp = mediaPlayer
        if (mp != null && isPrepared) {
            try {
                seekMediaPlayer(mp, clamped)
            } catch (_: Exception) {
            }
        }
        updateMediaSessionState()
        pushStateToWebView()
    }

    private fun setSpeed(rate: Float) {
        playbackSpeed = rate
        val mp = mediaPlayer
        if (mp != null && isPrepared && isPlaying) {
            applyPlaybackSpeedSafely(mp)
        }
        updateMediaSessionState()
        pushStateToWebView()
    }

    private fun applyPlaybackSpeedSafely(mp: MediaPlayer) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                val params = mp.playbackParams
                if (params.speed != playbackSpeed) {
                    params.speed = playbackSpeed
                    mp.playbackParams = params
                }
            } catch (_: Exception) {
                // Some devices reject speed tweaks on certain codecs
            }
        }
    }

    private fun applyVolume(duck: Boolean) {
        val mp = mediaPlayer ?: return
        val effective = when {
            muted -> 0f
            duck -> (volume * 0.25f).coerceIn(0f, 1f)
            else -> volume.coerceIn(0f, 1f)
        }
        try {
            mp.setVolume(effective, effective)
        } catch (_: Exception) {
        }
    }

    private fun handleTrackCompleted(gen: Int) {
        // Detect premature HTTP socket EOF (stream dropped mid-podcast) and auto-recover from currentPositionMs
        val track = currentTrack
        if (track != null &&
            currentDurationMs > 30_000L &&
            currentPositionMs > 5_000L &&
            currentPositionMs < currentDurationMs - 15_000L &&
            autoRecoverCount < 1
        ) {
            autoRecoverCount++
            playTrackInternal(
                track.copy(streamUrl = ""),
                currentPositionMs,
                resetRecoverCount = false
            )
            return
        }

        if (playbackGen.get() != gen) return
        isPlaying = false
        isBuffering = false
        currentPositionMs = currentDurationMs
        persistPlaybackState(overridePositionMs = 0L)
        pushStateToWebView(completed = true)

        if (playMode == "loop-one") {
            val mp = mediaPlayer
            if (mp != null && isPrepared) {
                try {
                    mp.seekTo(0)
                    currentPositionMs = 0L
                    mp.start()
                    applyPlaybackSpeedSafely(mp)
                    isPlaying = true
                    startedPlayingAtElapsedMs = SystemClock.elapsedRealtime()
                    updateMediaSessionState()
                    updateNotification()
                    startProgressTicker()
                    pushStateToWebView()
                    return
                } catch (_: Exception) {
                }
            }
        }

        val next = findAdjacentTrack(+1)
        if (next != null) {
            ensureForegroundNotification()
            playTrackInternal(next.copy(streamUrl = ""), 0L, resetRecoverCount = true)
        } else {
            unregisterNoisyReceiver()
            mainHandler.removeCallbacks(progressTicker)
            updateMediaSessionState()
            if (isForeground) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
                isForeground = false
            }
            updateNotification()
            pushStateToWebView()
        }
    }

    private fun skipByDelta(delta: Int) {
        val target = findAdjacentTrack(delta) ?: return
        playTrackInternal(target.copy(streamUrl = ""), 0L, resetRecoverCount = true)
    }

    private fun currentQueueIndex(): Int {
        val track = currentTrack ?: return -1
        return sharedQueue.indexOfFirst { it.id == track.id && it.channelId == track.channelId }
    }

    private fun findAdjacentTrack(delta: Int): MediaTrack? {
        val q = sharedQueue
        if (q.isEmpty()) return null
        val idx = currentQueueIndex()
        if (idx < 0) return q.firstOrNull()
        val nextIdx = idx + delta
        return when {
            nextIdx in q.indices -> q[nextIdx]
            playMode == "loop-all" && delta > 0 -> q.first()
            playMode == "loop-all" && delta < 0 -> q.last()
            else -> null
        }
    }

    private fun canPrev(): Boolean = findAdjacentTrack(-1) != null
    private fun canNext(): Boolean = findAdjacentTrack(+1) != null

    private fun onQueueUpdated() {
        mainHandler.post {
            updateMediaSessionState()
            updateNotification()
        }
    }

    private fun onPlaybackError(gen: Int, message: String) {
        if (playbackGen.get() != gen) return
        cancelPendingSeekFallback()
        awaitingInitialSeek = false
        isPlaying = false
        isBuffering = false
        isResolving = false
        lastError = message
        persistPlaybackState()
        unregisterNoisyReceiver()
        mainHandler.removeCallbacks(progressTicker)
        updateMediaSessionState()
        if (isForeground) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
            isForeground = false
        }
        updateNotification()
        pushStateToWebView()
    }

    private fun stopPlaybackAndService() {
        playbackGen.incrementAndGet()
        cancelPendingSeekFallback()
        awaitingInitialSeek = false
        // Snapshot exact playback position before releasing MediaPlayer
        val mp = mediaPlayer
        if (mp != null && isPrepared) {
            try {
                val pos = mp.currentPosition.toLong()
                if (pos > 0L) currentPositionMs = pos
            } catch (_: Exception) {
            }
        }
        persistPlaybackState()
        isPlaying = false
        isBuffering = false
        isResolving = false
        unregisterNoisyReceiver()
        abandonAudioFocus()
        mainHandler.removeCallbacks(progressTicker)
        releaseMediaPlayer()
        mediaSession.isActive = false
        updateMediaSessionState()
        pushStateToWebView(completed = false, serviceRunning = false)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        isForeground = false
        notificationManager.cancel(NOTIFICATION_ID)
        stopSelf()
    }

    private fun releaseMediaPlayer() {
        isPrepared = false
        try {
            mediaPlayer?.stop()
        } catch (_: Exception) {
        }
        try {
            mediaPlayer?.release()
        } catch (_: Exception) {
        }
        mediaPlayer = null
    }

    private fun requestAudioFocus(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setOnAudioFocusChangeListener(audioFocusListener)
                .build()
            audioFocusRequest = req
            audioManager.requestAudioFocus(req) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                audioFocusListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN
            ) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        }
    }

    private fun abandonAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            audioFocusRequest = null
        } else {
            @Suppress("DEPRECATION")
            audioManager.abandonAudioFocus(audioFocusListener)
        }
    }

    private fun registerNoisyReceiver() {
        if (noisyReceiverRegistered) return
        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        ContextCompat.registerReceiver(
            this,
            noisyReceiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        )
        noisyReceiverRegistered = true
    }

    private fun unregisterNoisyReceiver() {
        if (!noisyReceiverRegistered) return
        try {
            unregisterReceiver(noisyReceiver)
        } catch (_: Exception) {
        }
        noisyReceiverRegistered = false
    }

    private fun loadCoverAsync(coverUrl: String) {
        if (coverUrl.isBlank()) {
            cachedCoverUrl = ""
            cachedCoverBitmap = null
            return
        }
        if (coverUrl == cachedCoverUrl && cachedCoverBitmap != null) {
            return
        }
        ioExecutor.execute {
            try {
                val conn = (URL(coverUrl).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 8000
                    readTimeout = 8000
                }
                if (conn.responseCode in 200..299) {
                    val bmp = conn.inputStream.use { BitmapFactory.decodeStream(it) }
                    if (bmp != null) {
                        mainHandler.post {
                            cachedCoverUrl = coverUrl
                            cachedCoverBitmap = bmp
                            if (currentTrack?.coverUrl == coverUrl) {
                                updateMediaSessionMetadata()
                                updateNotification()
                            }
                        }
                    }
                }
                conn.disconnect()
            } catch (_: Exception) {
                // Fallback to app launcher icon
            }
        }
    }

    private fun updateMediaSessionMetadata() {
        val track = currentTrack ?: return
        val artwork = if (track.coverUrl == cachedCoverUrl) cachedCoverBitmap else null
        val builder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, track.title)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, track.channelTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, track.channelTitle)
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, currentDurationMs)
        if (artwork != null) {
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, artwork)
            builder.putBitmap(MediaMetadataCompat.METADATA_KEY_ART, artwork)
        }
        mediaSession.setMetadata(builder.build())
    }

    private fun updateMediaSessionState() {
        var actions = PlaybackStateCompat.ACTION_PLAY or
            PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_SEEK_TO or
            PlaybackStateCompat.ACTION_STOP

        if (canPrev()) {
            actions = actions or PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS
        }
        if (canNext()) {
            actions = actions or PlaybackStateCompat.ACTION_SKIP_TO_NEXT
        }

        val stateCode = when {
            lastError != null -> PlaybackStateCompat.STATE_ERROR
            isResolving || isBuffering || awaitingInitialSeek -> PlaybackStateCompat.STATE_BUFFERING
            isPlaying -> PlaybackStateCompat.STATE_PLAYING
            currentTrack != null -> PlaybackStateCompat.STATE_PAUSED
            else -> PlaybackStateCompat.STATE_STOPPED
        }

        val speed = if (isPlaying) playbackSpeed else 0f
        val stateBuilder = PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(stateCode, currentPositionMs, speed)

        if (lastError != null) {
            stateBuilder.setErrorMessage(PlaybackStateCompat.ERROR_CODE_APP_ERROR, lastError)
        }

        mediaSession.setPlaybackState(stateBuilder.build())
    }

    private fun serviceActionPendingIntent(action: String, requestCode: Int): PendingIntent {
        val intent = Intent(this, MediaPlaybackService::class.java).apply {
            this.action = action
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            PendingIntent.getForegroundService(this, requestCode, intent, flags)
        } else {
            PendingIntent.getService(this, requestCode, intent, flags)
        }
    }

    private fun buildNotification(): Notification {
        val track = currentTrack
        val title = track?.title ?: "QTFM NoAD"
        val subtitle = when {
            lastError != null -> lastError!!
            isResolving -> "正在解析音频地址..."
            isBuffering || awaitingInitialSeek -> "音频缓冲中..."
            else -> track?.channelTitle ?: "蜻蜓FM 音频播放器"
        }

        val openIntent = packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(this, MainActivity::class.java)
        openIntent.flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        val contentIntent = PendingIntent.getActivity(
            this,
            10,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val largeIcon = if (track != null && track.coverUrl == cachedCoverUrl && cachedCoverBitmap != null) {
            cachedCoverBitmap
        } else {
            BitmapFactory.decodeResource(resources, R.mipmap.ic_launcher)
        }

        val playPauseIcon = if (isPlaying) R.drawable.ic_media_pause else R.drawable.ic_media_play
        val playPauseLabel = if (isPlaying) "暂停" else "播放"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_radio)
            .setLargeIcon(largeIcon)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setSubText(track?.channelTitle)
            .setContentIntent(contentIntent)
            .setDeleteIntent(serviceActionPendingIntent(ACTION_STOP, 14))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setOngoing(isPlaying || isBuffering || isResolving || awaitingInitialSeek)
            .addAction(
                NotificationCompat.Action(
                    R.drawable.ic_media_prev,
                    "上一期",
                    serviceActionPendingIntent(ACTION_PREV, 11)
                )
            )
            .addAction(
                NotificationCompat.Action(
                    playPauseIcon,
                    playPauseLabel,
                    serviceActionPendingIntent(ACTION_TOGGLE, 12)
                )
            )
            .addAction(
                NotificationCompat.Action(
                    R.drawable.ic_media_next,
                    "下一期",
                    serviceActionPendingIntent(ACTION_NEXT, 13)
                )
            )
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun ensureForegroundNotification() {
        val notification = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            isForeground = true
        } catch (_: Exception) {
            notificationManager.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification() {
        if (currentTrack == null) return
        val notification = buildNotification()
        if (isForeground) {
            notificationManager.notify(NOTIFICATION_ID, notification)
        } else if (isPlaying || isBuffering || isResolving || awaitingInitialSeek) {
            ensureForegroundNotification()
        } else {
            notificationManager.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun startProgressTicker() {
        mainHandler.removeCallbacks(progressTicker)
        mainHandler.postDelayed(progressTicker, 500L)
    }

    private fun buildStateJson(
        completed: Boolean = false,
        serviceRunning: Boolean = true
    ): String {
        val track = currentTrack
        val bufferedSec = if (currentDurationMs > 0L) {
            (currentDurationMs / 1000.0) * (bufferedPercent / 100.0)
        } else {
            0.0
        }
        val obj = JSONObject().apply {
            put("serviceRunning", serviceRunning)
            put("hasTrack", track != null)
            put("programId", track?.id ?: JSONObject.NULL)
            put("channelId", track?.channelId ?: JSONObject.NULL)
            put("title", track?.title ?: JSONObject.NULL)
            put("channelTitle", track?.channelTitle ?: JSONObject.NULL)
            put("cover", track?.coverUrl ?: JSONObject.NULL)
            put("isPlaying", isPlaying)
            put("isBuffering", isBuffering || awaitingInitialSeek)
            put("isResolving", isResolving)
            put("currentTime", currentPositionMs / 1000.0)
            put("duration", currentDurationMs / 1000.0)
            put("bufferedTime", bufferedSec)
            put("playbackRate", playbackSpeed.toDouble())
            put("error", lastError ?: JSONObject.NULL)
            put("completed", completed)
        }
        return obj.toString()
    }

    fun pushStateToWebView(
        completed: Boolean = false,
        serviceRunning: Boolean = true
    ) {
        val json = buildStateJson(completed, serviceRunning)
        sharedStateJson = json
        val wv = webViewRef?.get() ?: return
        val js = "window.__qtfmNativeState && window.__qtfmNativeState($json);"
        wv.post {
            try {
                wv.evaluateJavascript(js, null)
            } catch (_: Exception) {
            }
        }
    }
}
