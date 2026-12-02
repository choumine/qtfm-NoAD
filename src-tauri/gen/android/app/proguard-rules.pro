# Keep WebView @JavascriptInterface bridge methods for native Android audio sync
-keepattributes *Annotation*
-keepclassmembers class cn.qtfm.noad.player.AndroidMediaBridge {
    @android.webkit.JavascriptInterface <methods>;
    public *;
}
-keep class cn.qtfm.noad.player.AndroidMediaBridge { *; }
-keep class cn.qtfm.noad.player.MediaPlaybackService { *; }
-keep class androidx.media.session.MediaButtonReceiver { *; }
