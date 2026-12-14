import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hasNativeAndroidMedia,
  nativeMedia,
  type NativeMediaState,
} from "./api/nativeMedia";
import {
  fetchChannelPlaylist,
  fetchMorePrograms,
  getDefaultChannelUrl,
  getLocalProxyBaseUrl,
  resolveProgramAudio,
} from "./api/qtfm";
import { ChannelBar } from "./components/ChannelBar";
import { ChannelSidebar } from "./components/ChannelSidebar";
import { PlayerDock } from "./components/PlayerDock";
import { PlaylistPanel } from "./components/PlaylistPanel";
import type {
  ChannelInfo,
  PlayMode,
  ProgramItem,
  RecentChannel,
  SortOrder,
} from "./types";
import { DEFAULT_CHANNEL_URL, extractErrorMessage } from "./utils/format";
import {
  loadLastPlayed,
  loadPrefs,
  loadProgressMap,
  loadRecentChannels,
  removeRecentChannel,
  saveEpisodeProgress,
  saveLastPlayed,
  savePrefs,
  saveRecentChannel,
  type ProgressEntry,
} from "./utils/storage";

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2];
const PLAY_MODES: PlayMode[] = ["sequence", "loop-all", "loop-one"];
const PAGE_SIZE = 30;

export function App() {
  const initialPrefs = useMemo(() => loadPrefs(), []);
  const useNativeAndroid = useMemo(() => hasNativeAndroidMedia(), []);

  const [urlInput, setUrlInput] = useState<string>(DEFAULT_CHANNEL_URL);
  const [activeSourceUrl, setActiveSourceUrl] =
    useState<string>(DEFAULT_CHANNEL_URL);

  const [channel, setChannel] = useState<ChannelInfo | null>(null);
  const [programs, setPrograms] = useState<ProgramItem[]>([]);
  const [page, setPage] = useState<number>(1);
  const [total, setTotal] = useState<number>(0);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [order, setOrder] = useState<SortOrder>(initialPrefs.order);

  const [loadingPlaylist, setLoadingPlaylist] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");

  const [recentChannels, setRecentChannels] = useState<RecentChannel[]>(() =>
    loadRecentChannels()
  );
  const [progressMap, setProgressMap] = useState<Record<string, ProgressEntry>>(
    () => loadProgressMap()
  );

  // Audio playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playRequestIdRef = useRef<number>(0);
  const lastSavedSecRef = useRef<number>(0);
  const pendingResumeTimeRef = useRef<number>(0);
  const programsRef = useRef<ProgramItem[]>([]);
  const channelRef = useRef<ChannelInfo | null>(null);
  const currentProgramRef = useRef<ProgramItem | null>(null);
  const currentTimeRef = useRef<number>(0);
  const durationRef = useRef<number>(0);

  const [currentProgram, setCurrentProgram] = useState<ProgramItem | null>(null);
  const [resolvingProgramId, setResolvingProgramId] = useState<string | null>(
    null
  );
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isBuffering, setIsBuffering] = useState<boolean>(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [bufferedTime, setBufferedTime] = useState<number>(0);

  const [volume, setVolume] = useState<number>(initialPrefs.volume);
  const [muted, setMuted] = useState<boolean>(initialPrefs.muted);
  const [playbackRate, setPlaybackRate] = useState<number>(
    initialPrefs.playbackRate
  );
  const [playMode, setPlayMode] = useState<PlayMode>(initialPrefs.playMode);

  programsRef.current = programs;
  channelRef.current = channel;
  currentProgramRef.current = currentProgram;
  currentTimeRef.current = currentTime;
  durationRef.current = duration;

  const computeResumeSeconds = useCallback((program: ProgramItem): number => {
    const saved = loadProgressMap()[`${program.channelId}:${program.id}`];
    const isSameCurrent =
      currentProgramRef.current?.id === program.id &&
      currentProgramRef.current?.channelId === program.channelId;

    const maxKnownDur =
      saved?.duration && saved.duration > 0
        ? saved.duration
        : program.duration > 0
          ? program.duration
          : isSameCurrent && durationRef.current > 0
            ? durationRef.current
            : Infinity;

    let candidate = saved?.position ?? 0;
    if (isSameCurrent && currentTimeRef.current > candidate) {
      candidate = currentTimeRef.current;
    }

    if (candidate >= 3 && candidate < maxKnownDur - 8) {
      return Math.floor(candidate);
    }
    return 0;
  }, []);

  // Apply native Android playback state snapshot to React UI
  const applyNativeState = useCallback((state: NativeMediaState) => {
    if (!state) return;

    setIsPlaying(Boolean(state.isPlaying));
    setIsBuffering(Boolean(state.isBuffering));
    setAudioError(state.error ?? null);

    if (
      typeof state.duration === "number" &&
      Number.isFinite(state.duration) &&
      state.duration > 0
    ) {
      setDuration(state.duration);
    }
    if (
      typeof state.bufferedTime === "number" &&
      Number.isFinite(state.bufferedTime)
    ) {
      setBufferedTime(state.bufferedTime);
    }

    if (state.hasTrack && state.programId) {
      setResolvingProgramId(state.isResolving ? state.programId : null);

      const cur = currentProgramRef.current;
      const isTrackSwitch =
        !cur ||
        cur.id !== state.programId ||
        cur.channelId !== (state.channelId ?? cur.channelId);

      // Avoid clobbering UI resume time with transient 0 while resolving/buffering the same track
      if (
        typeof state.currentTime === "number" &&
        Number.isFinite(state.currentTime)
      ) {
        const isTransientZero =
          !isTrackSwitch &&
          (state.isResolving || state.isBuffering) &&
          state.currentTime < 1 &&
          currentTimeRef.current >= 3;
        if (!isTransientZero) {
          setCurrentTime(state.currentTime);
        }
      }

      let activeProg = cur;
      if (isTrackSwitch) {
        const matched = programsRef.current.find(
          (p) =>
            p.id === state.programId &&
            (!state.channelId || p.channelId === state.channelId)
        );
        activeProg = matched ?? {
          id: state.programId,
          channelId: state.channelId ?? channelRef.current?.id ?? "",
          title: state.title ?? "未命名节目",
          duration: state.duration > 0 ? state.duration : 0,
          updateTime: "",
          cover: state.cover ?? channelRef.current?.cover ?? "",
          isFree: true,
        };
        setCurrentProgram(activeProg);
        lastSavedSecRef.current = 0;
      }

      const cid = state.channelId ?? activeProg?.channelId ?? "";
      if (cid) {
        const totalDur =
          state.duration > 0 ? state.duration : activeProg?.duration ?? 0;

        if (state.completed) {
          setProgressMap(
            saveEpisodeProgress(cid, state.programId, totalDur, totalDur)
          );
          if (activeProg) {
            saveLastPlayed(
              activeProg,
              state.channelTitle ?? channelRef.current?.title ?? "",
              0
            );
          }
        } else if (
          state.currentTime >= 3 &&
          (!state.isPlaying ||
            Math.abs(state.currentTime - lastSavedSecRef.current) >= 4)
        ) {
          lastSavedSecRef.current = state.currentTime;
          setProgressMap(
            saveEpisodeProgress(
              cid,
              state.programId,
              state.currentTime,
              totalDur
            )
          );
          if (activeProg) {
            saveLastPlayed(
              activeProg,
              state.channelTitle ?? channelRef.current?.title ?? "",
              state.currentTime
            );
          }
        }
      }
    } else {
      setResolvingProgramId(null);
    }
  }, []);

  // Wire Android native MediaPlaybackService bridge on mount
  useEffect(() => {
    if (!useNativeAndroid) {
      // Restore last played track on desktop cold start so user can resume with 1 click
      const last = loadLastPlayed();
      if (last && last.position >= 3) {
        setCurrentProgram(last.program);
        setCurrentTime(last.position);
        setDuration(last.program.duration > 0 ? last.program.duration : 0);
      }
      return;
    }

    window.__qtfmNativeState = applyNativeState;

    // Pass local Rust proxy base URL so Android service can resolve next/prev tracks even while locked
    void getLocalProxyBaseUrl()
      .then((baseUrl) => {
        if (baseUrl) {
          nativeMedia.setProxyBaseUrl(baseUrl);
        }
      })
      .catch(() => {});

    // Hydrate state if audio is already active in background service; otherwise restore last played track
    const initial = nativeMedia.getState();
    if (initial && initial.hasTrack && initial.programId) {
      applyNativeState(initial);
    } else {
      const last = loadLastPlayed();
      if (last) {
        setCurrentProgram(last.program);
        setCurrentTime(last.position);
        setDuration(last.program.duration > 0 ? last.program.duration : 0);
      }
    }

    const handleSyncOnResume = () => {
      if (document.visibilityState === "visible") {
        const snapshot = nativeMedia.getState();
        if (snapshot && snapshot.hasTrack && snapshot.programId) {
          applyNativeState(snapshot);
        }
      }
    };

    document.addEventListener("visibilitychange", handleSyncOnResume);
    window.addEventListener("focus", handleSyncOnResume);
    return () => {
      delete window.__qtfmNativeState;
      document.removeEventListener("visibilitychange", handleSyncOnResume);
      window.removeEventListener("focus", handleSyncOnResume);
    };
  }, [applyNativeState, useNativeAndroid]);

  // Keep Android background queue synced with loaded playlist
  useEffect(() => {
    if (!useNativeAndroid || programs.length === 0) return;
    nativeMedia.syncPlaylist(programs, channel?.title ?? "QTFM NoAD");
  }, [channel?.title, programs, useNativeAndroid]);

  // Persist user preferences
  useEffect(() => {
    savePrefs({
      volume,
      muted,
      playbackRate,
      playMode,
      order,
      lastUrl: activeSourceUrl,
    });
  }, [volume, muted, playbackRate, playMode, order, activeSourceUrl]);

  // Sync audio element or Android native player volume / mute / rate / mode
  useEffect(() => {
    if (useNativeAndroid) {
      nativeMedia.setVolume(volume, muted);
      nativeMedia.setPlaybackRate(playbackRate);
      nativeMedia.setPlayMode(playMode);
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
    audio.playbackRate = playbackRate;
  }, [volume, muted, playbackRate, playMode, useNativeAndroid]);

  const startPlayingProgram = useCallback(
    async (program: ProgramItem, forceReload = false) => {
      const resumeSec = computeResumeSeconds(program);

      // Android native foreground playback service path (syncs Status Bar & Lock Screen!)
      if (useNativeAndroid) {
        const isSameTrack =
          currentProgram &&
          currentProgram.id === program.id &&
          currentProgram.channelId === program.channelId;

        if (!forceReload && isSameTrack && !audioError) {
          if (isPlaying) {
            nativeMedia.pause();
            return;
          }
          // Only call bare `play()` if the live background service still holds this exact track;
          // otherwise (e.g. after service killed, notification swiped, or app cold restart),
          // pass the full track + exact resumeSec so playback NEVER resets to 0:00!
          const nativeState = nativeMedia.getState();
          if (
            nativeState?.serviceRunning &&
            nativeState.hasTrack &&
            nativeState.programId === program.id &&
            !nativeState.error
          ) {
            nativeMedia.play();
            return;
          }
        }

        lastSavedSecRef.current = resumeSec;

        setCurrentProgram(program);
        setResolvingProgramId(program.id);
        setAudioError(null);
        setIsBuffering(false);
        setCurrentTime(resumeSec);
        setBufferedTime(0);
        setDuration(program.duration > 0 ? program.duration : 0);

        saveLastPlayed(
          program,
          channelRef.current?.title ?? "QTFM NoAD",
          resumeSec
        );

        // Ensure native queue & proxy URL are synced before starting playback
        if (programsRef.current.length > 0) {
          nativeMedia.syncPlaylist(
            programsRef.current,
            channelRef.current?.title ?? "QTFM NoAD"
          );
        }
        try {
          const baseUrl = await getLocalProxyBaseUrl();
          if (baseUrl) {
            nativeMedia.setProxyBaseUrl(baseUrl);
          }
        } catch {
          // Ignore if already configured
        }

        nativeMedia.playTrack(
          program,
          channelRef.current?.title ?? "QTFM NoAD",
          resumeSec
        );
        return;
      }

      // Desktop HTML <audio> playback path
      const audio = audioRef.current;
      if (!audio) return;

      if (
        !forceReload &&
        currentProgram &&
        currentProgram.id === program.id &&
        currentProgram.channelId === program.channelId &&
        audio.src &&
        !audioError
      ) {
        if (audio.paused) {
          try {
            await audio.play();
          } catch (err) {
            setAudioError(extractErrorMessage(err));
          }
        } else {
          audio.pause();
        }
        return;
      }

      const requestId = ++playRequestIdRef.current;
      setCurrentProgram(program);
      setResolvingProgramId(program.id);
      setAudioError(null);
      setIsBuffering(false);
      setCurrentTime(resumeSec);
      setBufferedTime(0);
      setDuration(program.duration > 0 ? program.duration : 0);

      pendingResumeTimeRef.current = resumeSec;
      lastSavedSecRef.current = resumeSec;
      saveLastPlayed(
        program,
        channelRef.current?.title ?? "QTFM NoAD",
        resumeSec
      );

      audio.pause();

      try {
        const resolved = await resolveProgramAudio(
          program.channelId,
          program.id
        );
        if (playRequestIdRef.current !== requestId) {
          return;
        }

        audio.src = resolved.streamUrl;
        audio.playbackRate = playbackRate;
        audio.volume = volume;
        audio.muted = muted;
        audio.load();

        await audio.play();
      } catch (err) {
        if (playRequestIdRef.current !== requestId) return;
        setIsPlaying(false);
        setIsBuffering(false);
        setAudioError(extractErrorMessage(err));
      } finally {
        if (playRequestIdRef.current === requestId) {
          setResolvingProgramId(null);
        }
      }
    },
    [
      audioError,
      computeResumeSeconds,
      currentProgram,
      isPlaying,
      muted,
      playbackRate,
      useNativeAndroid,
      volume,
    ]
  );

  const loadChannel = useCallback(
    async (targetUrl: string, targetOrder: SortOrder = order) => {
      const cleaned = targetUrl.trim() || DEFAULT_CHANNEL_URL;
      setLoadingPlaylist(true);
      setPlaylistError(null);
      setActiveSourceUrl(cleaned);

      try {
        const res = await fetchChannelPlaylist({
          url: cleaned,
          page: 1,
          pageSize: PAGE_SIZE,
          order: targetOrder,
        });

        setChannel(res.channel);
        setPrograms(res.programs);
        setPage(res.page);
        setTotal(res.total);
        setHasMore(res.hasMore);
        setOrder(res.order);
        setSearchQuery("");

        const nextRecent = saveRecentChannel({
          id: res.channel.id,
          title: res.channel.title,
          url: res.channel.sourceUrl,
          cover: res.channel.cover,
          lastVisited: Date.now(),
        });
        setRecentChannels(nextRecent);

        if (res.targetProgramId) {
          const matched =
            res.programs.find((p) => p.id === res.targetProgramId) ?? {
              id: res.targetProgramId,
              channelId: res.channel.id,
              title: `${res.channel.title} #${res.targetProgramId}`,
              duration: 0,
              updateTime: "",
              cover: res.channel.cover,
              isFree: true,
            };
          void startPlayingProgram(matched, true);
        }
      } catch (err) {
        setPlaylistError(extractErrorMessage(err));
      } finally {
        setLoadingPlaylist(false);
      }
    },
    [order, startPlayingProgram]
  );

  // Auto-load default channel on startup
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const defaultUrl = await getDefaultChannelUrl();
        if (!active) return;
        setUrlInput(defaultUrl);
        await loadChannel(defaultUrl, initialPrefs.order);
      } catch {
        if (!active) return;
        await loadChannel(DEFAULT_CHANNEL_URL, initialPrefs.order);
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLoadMore = useCallback(async () => {
    if (!channel || loadingMore || !hasMore) return;
    setLoadingMore(true);
    setPlaylistError(null);
    const nextPage = page + 1;

    try {
      const res = await fetchMorePrograms({
        channelId: channel.id,
        version: channel.version,
        cover: channel.cover,
        page: nextPage,
        pageSize: PAGE_SIZE,
        order,
      });

      setPrograms((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const uniqueNew = res.programs.filter((p) => !seen.has(p.id));
        return [...prev, ...uniqueNew];
      });
      setPage(res.page);
      if (res.total > 0) setTotal(res.total);
      setHasMore(res.hasMore);
    } catch (err) {
      setPlaylistError(extractErrorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  }, [channel, hasMore, loadingMore, order, page]);

  const handleToggleOrder = useCallback(() => {
    const nextOrder: SortOrder = order === "desc" ? "asc" : "desc";
    setOrder(nextOrder);
    void loadChannel(activeSourceUrl, nextOrder);
  }, [activeSourceUrl, loadChannel, order]);

  const currentIndex = useMemo(() => {
    if (!currentProgram) return -1;
    return programs.findIndex((p) => p.id === currentProgram.id);
  }, [currentProgram, programs]);

  const canPrev =
    currentIndex > 0 || (playMode === "loop-all" && programs.length > 1);
  const canNext =
    (currentIndex >= 0 && currentIndex < programs.length - 1) ||
    (playMode === "loop-all" && programs.length > 1);

  const handlePrev = useCallback(() => {
    if (programs.length === 0) return;
    if (useNativeAndroid) {
      nativeMedia.prev();
      return;
    }
    if (currentIndex > 0) {
      void startPlayingProgram(programs[currentIndex - 1], true);
    } else if (playMode === "loop-all") {
      void startPlayingProgram(programs[programs.length - 1], true);
    }
  }, [currentIndex, playMode, programs, startPlayingProgram, useNativeAndroid]);

  const handleNext = useCallback(() => {
    if (programs.length === 0) return;
    if (useNativeAndroid) {
      nativeMedia.next();
      return;
    }
    if (currentIndex >= 0 && currentIndex < programs.length - 1) {
      void startPlayingProgram(programs[currentIndex + 1], true);
    } else if (playMode === "loop-all") {
      void startPlayingProgram(programs[0], true);
    }
  }, [currentIndex, playMode, programs, startPlayingProgram, useNativeAndroid]);

  const handleTogglePlay = useCallback(() => {
    if (!currentProgram) {
      if (programs.length > 0) {
        void startPlayingProgram(programs[0], true);
      }
      return;
    }
    if (useNativeAndroid) {
      if (isPlaying) {
        nativeMedia.pause();
        return;
      }
      const nativeState = nativeMedia.getState();
      if (
        !audioError &&
        nativeState?.serviceRunning &&
        nativeState.hasTrack &&
        nativeState.programId === currentProgram.id &&
        !nativeState.error
      ) {
        nativeMedia.play();
      } else {
        void startPlayingProgram(currentProgram, true);
      }
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;
    if (audioError || !audio.src) {
      void startPlayingProgram(currentProgram, true);
      return;
    }
    if (audio.paused) {
      void audio.play().catch((err) => setAudioError(extractErrorMessage(err)));
    } else {
      audio.pause();
    }
  }, [
    audioError,
    currentProgram,
    isPlaying,
    programs,
    startPlayingProgram,
    useNativeAndroid,
  ]);

  const handleSeek = useCallback(
    (targetSeconds: number) => {
      if (!Number.isFinite(targetSeconds)) return;
      const curProg = currentProgramRef.current;
      if (useNativeAndroid) {
        const maxDur = duration > 0 ? duration : targetSeconds;
        const clamped = Math.min(maxDur, Math.max(0, targetSeconds));
        setCurrentTime(clamped);
        lastSavedSecRef.current = clamped;
        if (curProg) {
          setProgressMap(
            saveEpisodeProgress(
              curProg.channelId,
              curProg.id,
              clamped,
              maxDur > 0 ? maxDur : curProg.duration
            )
          );
          saveLastPlayed(curProg, channelRef.current?.title ?? "", clamped);
        }
        nativeMedia.seekTo(clamped);
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      const maxDur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : targetSeconds;
      const clamped = Math.min(maxDur, Math.max(0, targetSeconds));
      audio.currentTime = clamped;
      setCurrentTime(clamped);
      lastSavedSecRef.current = clamped;
      if (curProg) {
        setProgressMap(
          saveEpisodeProgress(
            curProg.channelId,
            curProg.id,
            clamped,
            maxDur > 0 ? maxDur : curProg.duration
          )
        );
        saveLastPlayed(curProg, channelRef.current?.title ?? "", clamped);
      }
    },
    [duration, useNativeAndroid]
  );

  const handleSkipRelative = useCallback(
    (delta: number) => {
      if (useNativeAndroid) {
        handleSeek(currentTime + delta);
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      handleSeek(audio.currentTime + delta);
    },
    [currentTime, handleSeek, useNativeAndroid]
  );

  // Desktop OS Media Session (Windows SMTC / lock screen controls)
  useEffect(() => {
    if (
      useNativeAndroid ||
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator)
    ) {
      return;
    }
    const ms = navigator.mediaSession;
    if (currentProgram) {
      const cover = currentProgram.cover || channel?.cover || "";
      ms.metadata = new MediaMetadata({
        title: currentProgram.title,
        artist:
          channel?.podcasters?.join(" · ") || channel?.title || "QTFM NoAD",
        album: channel?.title || "蜻蜓FM",
        artwork: cover
          ? [{ src: cover, sizes: "400x400", type: "image/jpeg" }]
          : [],
      });
    } else {
      ms.metadata = null;
    }
    ms.playbackState = isPlaying
      ? "playing"
      : currentProgram
        ? "paused"
        : "none";
  }, [channel, currentProgram, isPlaying, useNativeAndroid]);

  useEffect(() => {
    if (
      useNativeAndroid ||
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator)
    ) {
      return;
    }
    const ms = navigator.mediaSession;
    const safeSet = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported actions
      }
    };
    safeSet("play", () => handleTogglePlay());
    safeSet("pause", () => handleTogglePlay());
    safeSet("previoustrack", canPrev ? () => handlePrev() : null);
    safeSet("nexttrack", canNext ? () => handleNext() : null);
    safeSet("seekbackward", () => handleSkipRelative(-15));
    safeSet("seekforward", () => handleSkipRelative(30));
    safeSet("seekto", (details) => {
      if (typeof details.seekTime === "number") {
        handleSeek(details.seekTime);
      }
    });
  }, [
    canNext,
    canPrev,
    handleNext,
    handlePrev,
    handleSeek,
    handleSkipRelative,
    handleTogglePlay,
    useNativeAndroid,
  ]);

  // Desktop Audio DOM event handlers
  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      setDuration(audio.duration);
    }
    if (pendingResumeTimeRef.current > 0) {
      const target = pendingResumeTimeRef.current;
      pendingResumeTimeRef.current = 0;
      if (!Number.isFinite(audio.duration) || target < audio.duration - 5) {
        audio.currentTime = target;
        setCurrentTime(target);
      }
    }
  };

  const handleTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const t = audio.currentTime;
    setCurrentTime(t);

    if (audio.buffered.length > 0) {
      setBufferedTime(audio.buffered.end(audio.buffered.length - 1));
    }

    if (currentProgram && Math.abs(t - lastSavedSecRef.current) >= 4) {
      lastSavedSecRef.current = t;
      const totalDur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : currentProgram.duration;
      const updated = saveEpisodeProgress(
        currentProgram.channelId,
        currentProgram.id,
        t,
        totalDur
      );
      setProgressMap(updated);
      saveLastPlayed(currentProgram, channelRef.current?.title ?? "", t);
    }
  };

  const handleAudioEnded = () => {
    const audio = audioRef.current;
    if (currentProgram && audio) {
      const totalDur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : currentProgram.duration;
      setProgressMap(
        saveEpisodeProgress(
          currentProgram.channelId,
          currentProgram.id,
          totalDur,
          totalDur
        )
      );
      saveLastPlayed(currentProgram, channelRef.current?.title ?? "", 0);
    }

    if (playMode === "loop-one" && audio) {
      audio.currentTime = 0;
      void audio.play();
      return;
    }

    if (currentIndex >= 0 && currentIndex < programs.length - 1) {
      void startPlayingProgram(programs[currentIndex + 1], true);
    } else if (playMode === "loop-all" && programs.length > 0) {
      void startPlayingProgram(programs[0], true);
    } else {
      setIsPlaying(false);
    }
  };

  const handleAudioError = () => {
    const audio = audioRef.current;
    const mediaErr = audio?.error;
    setIsPlaying(false);
    setIsBuffering(false);
    if (!currentProgram) return;

    const reason =
      mediaErr?.code === 2
        ? "音频流网络中断，请点击重试"
        : mediaErr?.code === 3
          ? "音频解码失败"
          : mediaErr?.code === 4
            ? "音频源不可用或已失效，请点击重试"
            : "音频播放出错，请点击重试";
    setAudioError(reason);
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSkipRelative(-15);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSkipRelative(15);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setMuted(false);
        setVolume((v) => Math.min(1, Number((v + 0.05).toFixed(2))));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setVolume((v) => Math.max(0, Number((v - 0.05).toFixed(2))));
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSkipRelative, handleTogglePlay]);

  const handleCycleRate = () => {
    const idx = PLAYBACK_RATES.indexOf(playbackRate);
    setPlaybackRate(PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]);
  };

  const handleCyclePlayMode = () => {
    const idx = PLAY_MODES.indexOf(playMode);
    setPlayMode(PLAY_MODES[(idx + 1) % PLAY_MODES.length]);
  };

  const handleVolumeChange = (nextVol: number) => {
    setVolume(nextVol);
    if (nextVol > 0 && muted) {
      setMuted(false);
    }
  };

  return (
    <div className="app-shell">
      <ChannelBar
        urlInput={urlInput}
        activeChannelId={channel?.id ?? null}
        onUrlInputChange={setUrlInput}
        onSubmitUrl={(url) => void loadChannel(url, order)}
        onRefresh={() => void loadChannel(activeSourceUrl, order)}
        loading={loadingPlaylist}
        recentChannels={recentChannels}
        onRemoveRecent={(id) => setRecentChannels(removeRecentChannel(id))}
      />

      <main className="workspace-main">
        <ChannelSidebar
          channel={channel}
          loading={loadingPlaylist}
          totalPrograms={total}
          currentProgram={currentProgram}
          isPlaying={isPlaying}
          hasPrograms={programs.length > 0}
          onPlayFirst={() => {
            if (currentProgram) {
              handleTogglePlay();
            } else if (programs.length > 0) {
              void startPlayingProgram(programs[0], true);
            }
          }}
        />

        <PlaylistPanel
          channel={channel}
          programs={programs}
          total={total}
          hasMore={hasMore}
          loading={loadingPlaylist}
          loadingMore={loadingMore}
          error={playlistError}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          order={order}
          onToggleOrder={handleToggleOrder}
          onRetry={() => void loadChannel(activeSourceUrl, order)}
          onLoadMore={() => void handleLoadMore()}
          currentProgramId={currentProgram?.id ?? null}
          resolvingProgramId={resolvingProgramId}
          isPlaying={isPlaying}
          onSelectProgram={(prog) => void startPlayingProgram(prog)}
          progressMap={progressMap}
        />
      </main>

      <PlayerDock
        channel={channel}
        currentProgram={currentProgram}
        isPlaying={isPlaying}
        isLoadingAudio={resolvingProgramId !== null}
        isBuffering={isBuffering}
        audioError={audioError}
        currentTime={currentTime}
        duration={duration}
        bufferedTime={bufferedTime}
        volume={volume}
        muted={muted}
        playbackRate={playbackRate}
        playMode={playMode}
        canPrev={canPrev}
        canNext={canNext}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onSkipRelative={handleSkipRelative}
        onVolumeChange={handleVolumeChange}
        onToggleMute={() => setMuted((m) => !m)}
        onCyclePlaybackRate={handleCycleRate}
        onCyclePlayMode={handleCyclePlayMode}
        onRetryPlayback={() => {
          if (currentProgram) {
            void startPlayingProgram(currentProgram, true);
          }
        }}
      />

      {!useNativeAndroid && (
        <audio
          ref={audioRef}
          preload="metadata"
          onLoadedMetadata={handleLoadedMetadata}
          onTimeUpdate={handleTimeUpdate}
          onPlay={() => {
            setIsPlaying(true);
            setIsBuffering(false);
          }}
          onPause={() => {
            setIsPlaying(false);
            const audio = audioRef.current;
            if (currentProgram && audio) {
              const totalDur =
                Number.isFinite(audio.duration) && audio.duration > 0
                  ? audio.duration
                  : currentProgram.duration;
              setProgressMap(
                saveEpisodeProgress(
                  currentProgram.channelId,
                  currentProgram.id,
                  audio.currentTime,
                  totalDur
                )
              );
              saveLastPlayed(
                currentProgram,
                channelRef.current?.title ?? "",
                audio.currentTime
              );
            }
          }}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onPlaying={() => {
            setIsPlaying(true);
            setIsBuffering(false);
          }}
          onEnded={handleAudioEnded}
          onError={handleAudioError}
        />
      )}
    </div>
  );
}

export default App;
