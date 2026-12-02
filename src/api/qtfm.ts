import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  PlaylistResponse,
  ProgramsPageResponse,
  ResolvedAudio,
  SortOrder,
} from "../types";
import { DEFAULT_CHANNEL_URL, isTauriRuntime } from "../utils/format";

export async function getDefaultChannelUrl(): Promise<string> {
  if (!isTauriRuntime()) {
    return DEFAULT_CHANNEL_URL;
  }
  return invoke<string>("get_default_channel_url");
}

export async function getLocalProxyBaseUrl(): Promise<string> {
  if (!isTauriRuntime()) {
    return "";
  }
  return invoke<string>("get_local_proxy_base_url");
}

export async function fetchChannelPlaylist(params: {
  url: string;
  page?: number;
  pageSize?: number;
  order?: SortOrder;
}): Promise<PlaylistResponse> {
  if (!isTauriRuntime()) {
    throw new Error("当前运行在纯浏览器预览模式，请通过 Tauri 桌面应用运行以加载蜻蜓FM接口。");
  }
  return invoke<PlaylistResponse>("fetch_channel_playlist", {
    url: params.url,
    page: params.page ?? 1,
    pageSize: params.pageSize ?? 30,
    order: params.order ?? "asc",
  });
}

export async function fetchMorePrograms(params: {
  channelId: string;
  version: string;
  cover: string;
  page: number;
  pageSize?: number;
  order?: SortOrder;
}): Promise<ProgramsPageResponse> {
  if (!isTauriRuntime()) {
    throw new Error("当前运行在纯浏览器预览模式，无法加载更多节目。");
  }
  return invoke<ProgramsPageResponse>("fetch_more_programs", {
    channelId: params.channelId,
    version: params.version,
    cover: params.cover,
    page: params.page,
    pageSize: params.pageSize ?? 30,
    order: params.order ?? "asc",
  });
}

export async function resolveProgramAudio(
  channelId: string,
  programId: string
): Promise<ResolvedAudio> {
  if (!isTauriRuntime()) {
    throw new Error("当前运行在纯浏览器预览模式，无法解析音频流。");
  }
  return invoke<ResolvedAudio>("resolve_program_audio", {
    channelId,
    programId,
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
