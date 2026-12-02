export interface ChannelInfo {
  id: string;
  title: string;
  description: string;
  cover: string;
  podcasters: string[];
  version: string;
  programCount: number;
  updateTime: string;
  isCharged: boolean;
  sourceUrl: string;
}

export interface ProgramItem {
  id: string;
  channelId: string;
  title: string;
  duration: number;
  updateTime: string;
  cover: string;
  isFree: boolean;
  description?: string | null;
}

export interface PlaylistResponse {
  channel: ChannelInfo;
  programs: ProgramItem[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  order: SortOrder;
  targetProgramId?: string | null;
}

export interface ProgramsPageResponse {
  programs: ProgramItem[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}

export interface ResolvedAudio {
  streamUrl: string;
  directUrl: string;
  channelId: string;
  programId: string;
}

export type SortOrder = "desc" | "asc";
export type PlayMode = "sequence" | "loop-all" | "loop-one";

export interface RecentChannel {
  id: string;
  title: string;
  url: string;
  cover: string;
  lastVisited: number;
}
