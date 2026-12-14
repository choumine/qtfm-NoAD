import { beforeEach, describe, expect, it } from "vitest";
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
} from "./storage";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("storage helpers", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  it("saves and restores player preferences safely", () => {
    savePrefs({
      volume: 0.65,
      muted: true,
      playbackRate: 1.5,
      playMode: "loop-one",
      order: "asc",
      lastUrl: "https://www.qtfm.cn/channels/418553",
    });

    const loaded = loadPrefs();
    expect(loaded.volume).toBe(0.65);
    expect(loaded.muted).toBe(true);
    expect(loaded.playbackRate).toBe(1.5);
    expect(loaded.playMode).toBe("loop-one");
    expect(loaded.order).toBe("asc");
  });

  it("deduplicates and removes recent channels", () => {
    saveRecentChannel({
      id: "418553",
      title: "察话会",
      url: "https://www.qtfm.cn/channels/418553",
      cover: "",
      lastVisited: 100,
    });
    saveRecentChannel({
      id: "100001",
      title: "测试频道",
      url: "https://www.qtfm.cn/channels/100001",
      cover: "",
      lastVisited: 200,
    });
    saveRecentChannel({
      id: "418553",
      title: "察话会（更新）",
      url: "https://www.qtfm.cn/channels/418553",
      cover: "",
      lastVisited: 300,
    });

    const recent = loadRecentChannels();
    expect(recent).toHaveLength(2);
    expect(recent[0].id).toBe("418553");
    expect(recent[0].title).toBe("察话会（更新）");

    const afterRemove = removeRecentChannel("418553");
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].id).toBe("100001");
  });

  it("tracks episode resume progress and clears upon completion", () => {
    saveEpisodeProgress("418553", "999", 125, 1800);
    expect(loadProgressMap()["418553:999"]?.position).toBe(125);

    saveEpisodeProgress("418553", "999", 1798, 1800);
    expect(loadProgressMap()["418553:999"]).toBeUndefined();
  });

  it("persists and restores last played program and resume position", () => {
    saveLastPlayed(
      {
        id: "35709775",
        channelId: "418553",
        title: "察话会544",
        duration: 4382,
        updateTime: "2026-12-01 18:00:04",
        cover: "",
        isFree: true,
      },
      "察话会",
      642.8
    );

    const restored = loadLastPlayed();
    expect(restored?.program.id).toBe("35709775");
    expect(restored?.channelTitle).toBe("察话会");
    expect(restored?.position).toBe(642);
  });
});
