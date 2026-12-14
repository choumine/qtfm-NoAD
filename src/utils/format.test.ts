import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHANNELS,
  DEFAULT_CHANNEL_URL,
  extractErrorMessage,
  formatDuration,
  formatPublishDate,
} from "./format";

describe("format utilities", () => {
  it("exposes expected default channel URLs including 418553 and 509883", () => {
    expect(DEFAULT_CHANNEL_URL).toBe("https://www.qtfm.cn/channels/418553");
    expect(DEFAULT_CHANNELS.map((c) => c.id)).toEqual(["418553", "509883"]);
    expect(DEFAULT_CHANNELS[1].url).toBe("https://www.qtfm.cn/channels/509883");
  });

  it("formats durations cleanly for seconds, minutes, and hours", () => {
    expect(formatDuration(0)).toBe("00:00");
    expect(formatDuration(-10)).toBe("00:00");
    expect(formatDuration(Number.NaN)).toBe("00:00");
    expect(formatDuration(9)).toBe("00:09");
    expect(formatDuration(65)).toBe("01:05");
    expect(formatDuration(3599)).toBe("59:59");
    expect(formatDuration(3600)).toBe("1:00:00");
    expect(formatDuration(3665.9)).toBe("1:01:05");
  });

  it("formats publish dates from Qingting timestamp strings", () => {
    expect(formatPublishDate("2026-11-30 18:00:00")).toBe("2026-11-30");
    expect(formatPublishDate("  2026-05-01  ")).toBe("2026-05-01");
    expect(formatPublishDate("")).toBe("");
  });

  it("extracts readable error messages", () => {
    expect(extractErrorMessage("网络错误")).toBe("网络错误");
    expect(extractErrorMessage(new Error("boom"))).toBe("boom");
    expect(extractErrorMessage({ message: "rpc failed" })).toBe("rpc failed");
    expect(extractErrorMessage(null)).toBe("发生未知错误，请重试");
  });
});
