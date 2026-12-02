import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Disc3,
  ListOrdered,
  Loader2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { ChannelInfo, PlayMode, ProgramItem } from "../types";
import { formatDuration } from "../utils/format";

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2];

interface PlayerDockProps {
  channel: ChannelInfo | null;
  currentProgram: ProgramItem | null;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  isBuffering: boolean;
  audioError: string | null;
  currentTime: number;
  duration: number;
  bufferedTime: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  playMode: PlayMode;
  canPrev: boolean;
  canNext: boolean;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onSkipRelative: (delta: number) => void;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onCyclePlaybackRate: () => void;
  onCyclePlayMode: () => void;
  onRetryPlayback: () => void;
}

export const PlayerDock: React.FC<PlayerDockProps> = ({
  channel,
  currentProgram,
  isPlaying,
  isLoadingAudio,
  isBuffering,
  audioError,
  currentTime,
  duration,
  bufferedTime,
  volume,
  muted,
  playbackRate,
  playMode,
  canPrev,
  canNext,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onSkipRelative,
  onVolumeChange,
  onToggleMute,
  onCyclePlaybackRate,
  onCyclePlayMode,
  onRetryPlayback,
}) => {
  const [draggingTime, setDraggingTime] = useState<number | null>(null);
  const [coverErr, setCoverErr] = useState(false);

  const effectiveDuration =
    duration > 0 ? duration : currentProgram?.duration ?? 0;
  const displayTime = draggingTime !== null ? draggingTime : currentTime;

  const progressPct = useMemo(() => {
    if (effectiveDuration <= 0) return 0;
    return Math.min(100, Math.max(0, (displayTime / effectiveDuration) * 100));
  }, [displayTime, effectiveDuration]);

  const bufferedPct = useMemo(() => {
    if (effectiveDuration <= 0) return 0;
    return Math.min(100, Math.max(0, (bufferedTime / effectiveDuration) * 100));
  }, [bufferedTime, effectiveDuration]);

  const coverUrl = currentProgram?.cover || channel?.cover || "";

  const playModeMeta =
    playMode === "loop-one"
      ? { label: "单曲循环", icon: <Repeat1 size={16} /> }
      : playMode === "loop-all"
        ? { label: "列表循环", icon: <Repeat size={16} /> }
        : { label: "顺序播放", icon: <ListOrdered size={16} /> };

  const VolumeIcon =
    muted || volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;

  const isBusy = isLoadingAudio || isBuffering;
  const nextRate =
    PLAYBACK_RATES[
      (PLAYBACK_RATES.indexOf(playbackRate) + 1) % PLAYBACK_RATES.length
    ];

  return (
    <footer className="player-dock">
      <div className="dock-left">
        <div className={`dock-cover-wrap ${isPlaying ? "spinning" : ""}`}>
          {coverUrl && !coverErr ? (
            <img
              src={coverUrl}
              alt={currentProgram?.title || "封面"}
              className="dock-cover"
              referrerPolicy="no-referrer"
              onError={() => setCoverErr(true)}
            />
          ) : (
            <div className="dock-cover-fallback">
              <Disc3 size={22} />
            </div>
          )}
        </div>

        <div className="dock-track-meta">
          <div
            className="dock-track-title"
            title={currentProgram?.title || "未选择节目"}
          >
            {currentProgram ? currentProgram.title : "点击右侧播放列表开始收听"}
          </div>
          <div className="dock-track-sub">
            {audioError ? (
              <span className="dock-error" title={audioError}>
                <AlertTriangle size={12} />
                <span className="dock-error-text">{audioError}</span>
                <button
                  type="button"
                  className="dock-retry-link"
                  onClick={onRetryPlayback}
                >
                  重试
                </button>
              </span>
            ) : isLoadingAudio ? (
              <span className="dock-status-accent">正在解析音频播放地址...</span>
            ) : isBuffering ? (
              <span className="dock-status-accent">音频缓冲中...</span>
            ) : (
              <span>{channel?.title || "QTFM NoAD 音频播放器"}</span>
            )}
          </div>
        </div>
      </div>

      <div className="dock-center">
        <div className="transport-controls">
          <button
            type="button"
            className="transport-btn"
            onClick={onPrev}
            disabled={!canPrev}
            title="上一期"
            aria-label="上一期"
          >
            <SkipBack size={16} fill="currentColor" />
          </button>

          <button
            type="button"
            className="transport-btn skip-btn"
            onClick={() => onSkipRelative(-15)}
            disabled={!currentProgram}
            title="后退 15 秒 (←)"
            aria-label="后退 15 秒"
          >
            <RotateCcw size={15} />
            <span className="skip-label">15</span>
          </button>

          <button
            type="button"
            className="play-main-btn"
            onClick={onTogglePlay}
            disabled={!currentProgram && !channel}
            title={isPlaying ? "暂停 (Space)" : "播放 (Space)"}
            aria-label={isPlaying ? "暂停" : "播放"}
          >
            {isBusy ? (
              <Loader2 size={20} className="spin" />
            ) : isPlaying ? (
              <Pause size={20} fill="currentColor" />
            ) : (
              <Play size={20} fill="currentColor" className="play-icon-offset" />
            )}
          </button>

          <button
            type="button"
            className="transport-btn skip-btn"
            onClick={() => onSkipRelative(30)}
            disabled={!currentProgram}
            title="前进 30 秒 (→)"
            aria-label="前进 30 秒"
          >
            <RotateCw size={15} />
            <span className="skip-label">30</span>
          </button>

          <button
            type="button"
            className="transport-btn"
            onClick={onNext}
            disabled={!canNext}
            title="下一期"
            aria-label="下一期"
          >
            <SkipForward size={16} fill="currentColor" />
          </button>
        </div>

        <div className="scrubber-row">
          <span className="time-label">{formatDuration(displayTime)}</span>
          <div className="scrubber-track-wrap">
            <div className="scrubber-rail">
              <div
                className="scrubber-buffered"
                style={{ width: `${bufferedPct}%` }}
              />
              <div
                className="scrubber-fill"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <input
              type="range"
              className="scrubber-input"
              min={0}
              max={effectiveDuration > 0 ? effectiveDuration : 100}
              step={0.5}
              value={Math.min(displayTime, effectiveDuration || 100)}
              disabled={!currentProgram || effectiveDuration <= 0}
              aria-label="播放进度"
              onChange={(e) => setDraggingTime(Number(e.target.value))}
              onPointerUp={(e) => {
                const targetTime = Number(
                  (e.target as HTMLInputElement).value
                );
                setDraggingTime(null);
                onSeek(targetTime);
              }}
              onKeyUp={(e) => {
                if (
                  e.key === "ArrowLeft" ||
                  e.key === "ArrowRight" ||
                  e.key === "Home" ||
                  e.key === "End"
                ) {
                  const targetTime = Number(
                    (e.target as HTMLInputElement).value
                  );
                  setDraggingTime(null);
                  onSeek(targetTime);
                }
              }}
              onBlur={() => {
                if (draggingTime !== null) {
                  const val = draggingTime;
                  setDraggingTime(null);
                  onSeek(val);
                }
              }}
            />
          </div>
          <span className="time-label">
            {formatDuration(effectiveDuration)}
          </span>
        </div>
      </div>

      <div className="dock-right">
        <button
          type="button"
          className="rate-pill"
          onClick={onCyclePlaybackRate}
          title={`当前倍速 ${playbackRate}x，点击切换为 ${nextRate}x`}
        >
          {Number.isInteger(playbackRate)
            ? `${playbackRate}.0x`
            : `${playbackRate}x`}
        </button>

        <button
          type="button"
          className={`dock-tool-btn ${playMode !== "sequence" ? "accent" : ""}`}
          onClick={onCyclePlayMode}
          title={`播放模式：${playModeMeta.label}`}
          aria-label={`播放模式：${playModeMeta.label}`}
        >
          {playModeMeta.icon}
        </button>

        <div className="volume-box">
          <button
            type="button"
            className="dock-tool-btn"
            onClick={onToggleMute}
            title={muted ? "取消静音" : "静音"}
            aria-label={muted ? "取消静音" : "静音"}
          >
            <VolumeIcon size={16} />
          </button>
          <input
            type="range"
            className="volume-slider"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : volume}
            onChange={(e) => onVolumeChange(Number(e.target.value))}
            aria-label="音量"
            style={{
              background: `linear-gradient(to right, var(--accent) ${(muted ? 0 : volume) * 100}%, var(--surface-3) ${(muted ? 0 : volume) * 100}%)`,
            }}
          />
        </div>
      </div>
    </footer>
  );
};
