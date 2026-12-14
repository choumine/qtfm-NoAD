export interface PresetChannel {
  id: string;
  title: string;
  url: string;
}

export const DEFAULT_CHANNEL_URL = "https://www.qtfm.cn/channels/418553";

export const DEFAULT_CHANNELS: PresetChannel[] = [
  {
    id: "418553",
    title: "察话会",
    url: "https://www.qtfm.cn/channels/418553",
  },
  {
    id: "509883",
    title: "圈里圈外",
    url: "https://www.qtfm.cn/channels/509883",
  },
];

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "00:00";
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(secs)}`;
  }
  return `${pad(minutes)}:${pad(secs)}`;
}

export function formatPublishDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Common Qingting format: "2026-11-30 18:00:00"
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    return match[1];
  }
  return trimmed;
}

export function extractErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    return String((err as { message: unknown }).message);
  }
  return "发生未知错误，请重试";
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
