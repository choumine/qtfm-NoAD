import type { PlayMode, ProgramItem, RecentChannel, SortOrder } from "../types";

const RECENT_KEY = "qtfm_noad_recent_channels_v1";
const PREFS_KEY = "qtfm_noad_player_prefs_v2";
const PROGRESS_KEY = "qtfm_noad_episode_progress_v1";
const LAST_PLAYED_KEY = "qtfm_noad_last_played_v1";

export interface PlayerPrefs {
  volume: number;
  muted: boolean;
  playbackRate: number;
  playMode: PlayMode;
  order: SortOrder;
  lastUrl: string;
}

const DEFAULT_PREFS: PlayerPrefs = {
  volume: 0.85,
  muted: false,
  playbackRate: 1,
  playMode: "sequence",
  order: "asc",
  lastUrl: "",
};

export function loadPrefs(): PlayerPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<PlayerPrefs>;
    return {
      volume:
        typeof parsed.volume === "number"
          ? Math.min(1, Math.max(0, parsed.volume))
          : DEFAULT_PREFS.volume,
      muted: Boolean(parsed.muted),
      playbackRate:
        typeof parsed.playbackRate === "number" &&
        [0.75, 1, 1.25, 1.5, 2].includes(parsed.playbackRate)
          ? parsed.playbackRate
          : DEFAULT_PREFS.playbackRate,
      playMode:
        parsed.playMode === "loop-one" ||
        parsed.playMode === "loop-all" ||
        parsed.playMode === "sequence"
          ? parsed.playMode
          : DEFAULT_PREFS.playMode,
      order: parsed.order === "desc" ? "desc" : "asc",
      lastUrl: typeof parsed.lastUrl === "string" ? parsed.lastUrl : "",
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(prefs: PlayerPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota errors
  }
}

export function loadRecentChannels(): RecentChannel[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.slice(0, 12);
  } catch {
    return [];
  }
}

export function saveRecentChannel(channel: RecentChannel): RecentChannel[] {
  const existing = loadRecentChannels().filter((c) => c.id !== channel.id);
  const next = [channel, ...existing].slice(0, 12);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
  return next;
}

export function removeRecentChannel(channelId: string): RecentChannel[] {
  const next = loadRecentChannels().filter((c) => c.id !== channelId);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
  return next;
}

export interface ProgressEntry {
  position: number;
  duration: number;
  updatedAt: number;
}

export function loadProgressMap(): Record<string, ProgressEntry> {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveEpisodeProgress(
  channelId: string,
  programId: string,
  position: number,
  duration: number
): Record<string, ProgressEntry> {
  const map = loadProgressMap();
  const key = `${channelId}:${programId}`;

  // Clear progress when finished (within last 4 seconds)
  if (duration > 10 && position >= duration - 4) {
    delete map[key];
  } else if (position >= 3) {
    map[key] = {
      position: Math.floor(position),
      duration: Math.floor(duration),
      updatedAt: Date.now(),
    };
  }

  // Keep most recent 200 entries
  const entries = Object.entries(map);
  if (entries.length > 200) {
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const trimmed = Object.fromEntries(entries.slice(0, 200));
    try {
      localStorage.setItem(PROGRESS_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore quota errors
    }
    return trimmed;
  }

  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota errors
  }
  return map;
}

export interface LastPlayedState {
  program: ProgramItem;
  channelTitle: string;
  position: number;
  updatedAt: number;
}

export function loadLastPlayed(): LastPlayedState | null {
  try {
    const raw = localStorage.getItem(LAST_PLAYED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastPlayedState>;
    if (!parsed?.program?.id || !parsed?.program?.channelId) return null;
    return {
      program: parsed.program,
      channelTitle:
        typeof parsed.channelTitle === "string" ? parsed.channelTitle : "",
      position:
        typeof parsed.position === "number" && Number.isFinite(parsed.position)
          ? Math.max(0, parsed.position)
          : 0,
      updatedAt:
        typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveLastPlayed(
  program: ProgramItem,
  channelTitle: string,
  position: number
): void {
  try {
    const payload: LastPlayedState = {
      program,
      channelTitle,
      position: Math.max(0, Math.floor(position)),
      updatedAt: Date.now(),
    };
    localStorage.setItem(LAST_PLAYED_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
}
