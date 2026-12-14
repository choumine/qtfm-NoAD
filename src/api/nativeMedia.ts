import type { PlayMode, ProgramItem } from "../types";

export interface NativeMediaState {
  serviceRunning?: boolean;
  hasTrack: boolean;
  programId?: string | null;
  channelId?: string | null;
  title?: string | null;
  channelTitle?: string | null;
  cover?: string | null;
  isPlaying: boolean;
  isBuffering: boolean;
  isResolving: boolean;
  currentTime: number;
  duration: number;
  bufferedTime: number;
  playbackRate?: number;
  error?: string | null;
  completed?: boolean;
}

interface AndroidMediaPlayerBridge {
  isAvailable(): boolean;
  setProxyBaseUrl(url: string): void;
  syncPlaylist(queueJson: string): void;
  playTrack(trackJson: string, resumeSeconds: number): void;
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
  next(): void;
  prev(): void;
  setPlaybackRate(rate: number): void;
  setVolume(volume: number, muted: boolean): void;
  setPlayMode(mode: string): void;
  stop(): void;
  getStateJson(): string;
}

declare global {
  interface Window {
    AndroidMediaPlayer?: AndroidMediaPlayerBridge;
    __qtfmNativeState?: (state: NativeMediaState) => void;
  }
}

function getBridge(): AndroidMediaPlayerBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.AndroidMediaPlayer;
  if (!bridge) return null;
  try {
    return bridge.isAvailable() ? bridge : null;
  } catch {
    return null;
  }
}

export function hasNativeAndroidMedia(): boolean {
  return getBridge() !== null;
}

export const nativeMedia = {
  setProxyBaseUrl(url: string): void {
    const b = getBridge();
    if (b && url) {
      b.setProxyBaseUrl(url);
    }
  },

  syncPlaylist(programs: ProgramItem[], channelTitle: string): void {
    const b = getBridge();
    if (!b) return;
    const payload = programs.map((p) => ({
      id: p.id,
      channelId: p.channelId,
      title: p.title,
      channelTitle,
      cover: p.cover,
      duration: p.duration,
    }));
    b.syncPlaylist(JSON.stringify(payload));
  },

  playTrack(
    program: ProgramItem,
    channelTitle: string,
    resumeSeconds: number,
    streamUrl = ""
  ): void {
    const b = getBridge();
    if (!b) return;
    b.playTrack(
      JSON.stringify({
        id: program.id,
        channelId: program.channelId,
        title: program.title,
        channelTitle,
        cover: program.cover,
        duration: program.duration,
        streamUrl,
      }),
      resumeSeconds
    );
  },

  play(): void {
    getBridge()?.play();
  },

  pause(): void {
    getBridge()?.pause();
  },

  seekTo(seconds: number): void {
    getBridge()?.seekTo(Math.max(0, seconds));
  },

  next(): void {
    getBridge()?.next();
  },

  prev(): void {
    getBridge()?.prev();
  },

  setPlaybackRate(rate: number): void {
    getBridge()?.setPlaybackRate(rate);
  },

  setVolume(volume: number, muted: boolean): void {
    getBridge()?.setVolume(volume, muted);
  },

  setPlayMode(mode: PlayMode): void {
    getBridge()?.setPlayMode(mode);
  },

  stop(): void {
    getBridge()?.stop();
  },

  getState(): NativeMediaState | null {
    const b = getBridge();
    if (!b) return null;
    try {
      const raw = b.getStateJson();
      if (!raw) return null;
      return JSON.parse(raw) as NativeMediaState;
    } catch {
      return null;
    }
  },
};
