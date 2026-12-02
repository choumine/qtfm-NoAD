import React from "react";
import {
  AlertCircle,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Crown,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { ChannelInfo, ProgramItem, SortOrder } from "../types";
import { formatDuration, formatPublishDate } from "../utils/format";
import type { ProgressEntry } from "../utils/storage";

interface PlaylistPanelProps {
  channel: ChannelInfo | null;
  programs: ProgramItem[];
  total: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  order: SortOrder;
  onToggleOrder: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  currentProgramId: string | null;
  resolvingProgramId: string | null;
  isPlaying: boolean;
  onSelectProgram: (program: ProgramItem) => void;
  progressMap: Record<string, ProgressEntry>;
}

export const PlaylistPanel: React.FC<PlaylistPanelProps> = ({
  channel,
  programs,
  total,
  hasMore,
  loading,
  loadingMore,
  error,
  searchQuery,
  onSearchChange,
  order,
  onToggleOrder,
  onRetry,
  onLoadMore,
  currentProgramId,
  resolvingProgramId,
  isPlaying,
  onSelectProgram,
  progressMap,
}) => {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredPrograms = normalizedQuery
    ? programs.filter((p) => p.title.toLowerCase().includes(normalizedQuery))
    : programs;

  // Infer actual chronological display order from loaded episodes because Qingting's
  // `order=asc` follows the channel's native sequence (newest-first for podcasts, chapter-1-first for books).
  const isNewestFirst = (() => {
    if (programs.length >= 2) {
      const first = programs[0].updateTime;
      const last = programs[programs.length - 1].updateTime;
      if (first && last && first !== last) {
        return first > last;
      }
    }
    return order === "asc";
  })();

  return (
    <section className="playlist-panel">
      <div className="playlist-toolbar">
        <div className="playlist-heading">
          <h2>播放列表</h2>
          {programs.length > 0 && (
            <span className="playlist-count">
              {normalizedQuery
                ? `匹配 ${filteredPrograms.length} / 已加载 ${programs.length}`
                : total > programs.length
                  ? `已加载 ${programs.length} / 共 ${total} 期`
                  : `共 ${programs.length} 期`}
            </span>
          )}
        </div>

        <div className="playlist-controls">
          <div className="search-box">
            <Search size={14} className="search-icon" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="筛选节目名称..."
              aria-label="筛选节目名称"
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                onClick={() => onSearchChange("")}
                aria-label="清除搜索"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="btn-sort"
            onClick={onToggleOrder}
            disabled={loading}
            title={
              isNewestFirst
                ? "当前：最新一期在前，点击切换为逆序"
                : "当前：最早一期在前，点击切换为正序"
            }
          >
            {isNewestFirst ? (
              <>
                <ArrowDownWideNarrow size={14} />
                <span>最新优先</span>
              </>
            ) : (
              <>
                <ArrowUpNarrowWide size={14} />
                <span>最早优先</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="playlist-body">
        {loading && programs.length === 0 ? (
          <div className="playlist-skeletons">
            {Array.from({ length: 10 }).map((_, idx) => (
              <div key={idx} className="row-skeleton">
                <div className="row-skel-idx shimmer" />
                <div className="row-skel-main">
                  <div className="row-skel-title shimmer" />
                  <div className="row-skel-sub shimmer" />
                </div>
                <div className="row-skel-dur shimmer" />
              </div>
            ))}
          </div>
        ) : error && programs.length === 0 ? (
          <div className="state-card error-card">
            <AlertCircle size={32} className="error-icon" />
            <h3>获取播放列表失败</h3>
            <p className="error-message">{error}</p>
            <p className="error-hint">
              提示：如果本机开启了代理/VPN，蜻蜓FM 部分节点可能会断开境外连接，建议将{" "}
              <code>qtfm.cn</code> 和 <code>qingting.fm</code> 加入直连规则后重试。
            </p>
            <button type="button" className="btn-primary" onClick={onRetry}>
              <RefreshCw size={14} />
              <span>重新获取</span>
            </button>
          </div>
        ) : filteredPrograms.length === 0 ? (
          <div className="state-card">
            <p className="empty-text">
              {normalizedQuery
                ? `没有找到包含「${searchQuery}」的已加载节目`
                : "当前频道暂无可显示的节目列表"}
            </p>
          </div>
        ) : (
          <>
            {error && (
              <div className="inline-error-banner">
                <AlertCircle size={15} />
                <span>{error}</span>
                <button type="button" onClick={onRetry}>
                  重试
                </button>
              </div>
            )}

            <ul className="episode-list" role="listbox" aria-label="节目播放列表">
              {filteredPrograms.map((program, idx) => {
                const isActive = currentProgramId === program.id;
                const isResolving = resolvingProgramId === program.id;
                const isActivePlaying = isActive && isPlaying;
                const progKey = `${program.channelId}:${program.id}`;
                const saved = progressMap[progKey];
                const savedRatio =
                  saved && saved.duration > 0
                    ? Math.min(1, Math.max(0, saved.position / saved.duration))
                    : 0;
                const isVipOnly = !program.isFree && Boolean(channel?.isCharged);

                return (
                  <li key={program.id}>
                    <button
                      type="button"
                      className={`episode-row ${isActive ? "active" : ""}`}
                      onClick={() => onSelectProgram(program)}
                      aria-current={isActive ? "true" : undefined}
                    >
                      <div className="episode-index">
                        {isResolving ? (
                          <Loader2 size={15} className="spin accent-text" />
                        ) : isActivePlaying ? (
                          <span className="eq-bars" aria-label="正在播放">
                            <i />
                            <i />
                            <i />
                          </span>
                        ) : (
                          <>
                            <span className="index-num">{idx + 1}</span>
                            <span className="index-play-icon">
                              {isActive ? (
                                <Play size={14} fill="currentColor" />
                              ) : (
                                <Play size={14} fill="currentColor" />
                              )}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="episode-main">
                        <div className="episode-title-line">
                          <span className="episode-title" title={program.title}>
                            {program.title}
                          </span>
                          {isVipOnly && (
                            <span className="vip-badge" title="该期节目可能需要蜻蜓FM会员权限">
                              <Crown size={11} />
                              <span>VIP</span>
                            </span>
                          )}
                        </div>

                        <div className="episode-sub">
                          {program.updateTime && (
                            <span>{formatPublishDate(program.updateTime)}</span>
                          )}
                          {savedRatio > 0 && !isActive && (
                            <span className="resume-tag">
                              已听至 {formatDuration(saved.position)}
                            </span>
                          )}
                          {isActive && (
                            <span className="now-playing-tag">
                              {isResolving
                                ? "正在解析音频流..."
                                : isPlaying
                                  ? "正在播放"
                                  : "已暂停"}
                            </span>
                          )}
                        </div>

                        {savedRatio > 0 && !isActive && (
                          <div className="episode-mini-progress">
                            <div
                              className="episode-mini-progress-fill"
                              style={{ width: `${Math.round(savedRatio * 100)}%` }}
                            />
                          </div>
                        )}
                      </div>

                      <div className="episode-right">
                        <span className="episode-duration">
                          {program.duration > 0
                            ? formatDuration(program.duration)
                            : "--:--"}
                        </span>
                        {isActive && !isResolving && (
                          <span className="active-state-icon">
                            {isPlaying ? (
                              <Pause size={14} />
                            ) : (
                              <Play size={14} fill="currentColor" />
                            )}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>

            {hasMore && !normalizedQuery && (
              <div className="load-more-wrap">
                <button
                  type="button"
                  className="btn-load-more"
                  onClick={onLoadMore}
                  disabled={loadingMore}
                >
                  {loadingMore ? (
                    <>
                      <Loader2 size={14} className="spin" />
                      <span>正在加载更多节目...</span>
                    </>
                  ) : (
                    <span>加载更多节目</span>
                  )}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
};
