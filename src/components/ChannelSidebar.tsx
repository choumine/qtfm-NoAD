import React, { useEffect, useState } from "react";
import {
  Calendar,
  Disc3,
  ExternalLink,
  ListMusic,
  Mic2,
  Play,
} from "lucide-react";
import type { ChannelInfo, ProgramItem } from "../types";
import { formatPublishDate } from "../utils/format";
import { openExternalUrl } from "../api/qtfm";

interface ChannelSidebarProps {
  channel: ChannelInfo | null;
  loading: boolean;
  totalPrograms: number;
  currentProgram: ProgramItem | null;
  isPlaying: boolean;
  onPlayFirst: () => void;
  hasPrograms: boolean;
}

export const ChannelSidebar: React.FC<ChannelSidebarProps> = ({
  channel,
  loading,
  totalPrograms,
  currentProgram,
  isPlaying,
  onPlayFirst,
  hasPrograms,
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [channel?.cover]);

  if (loading && !channel) {
    return (
      <aside className="channel-sidebar">
        <div className="cover-skeleton shimmer" />
        <div className="line-skeleton title-line shimmer" />
        <div className="line-skeleton short-line shimmer" />
        <div className="line-skeleton desc-line shimmer" />
        <div className="line-skeleton desc-line shimmer" />
      </aside>
    );
  }

  if (!channel) {
    return (
      <aside className="channel-sidebar sidebar-empty">
        <div className="cover-stage">
          <div className="cover-placeholder">
            <Disc3 size={56} strokeWidth={1.5} />
          </div>
        </div>
        <h2 className="channel-title">等待加载频道</h2>
        <p className="channel-desc">
          可在顶部一键切换默认频道（418553 察话会 / 509883 圈里圈外），或输入任意蜻蜓FM 频道链接点击「获取列表」开始收听。
        </p>
      </aside>
    );
  }

  const displayCount = totalPrograms > 0 ? totalPrograms : channel.programCount;

  return (
    <aside className="channel-sidebar">
      <div className={`cover-stage ${isPlaying ? "playing" : ""}`}>
        {channel.cover && !imgFailed ? (
          <img
            src={channel.cover}
            alt={channel.title}
            className="channel-cover"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <div className="cover-placeholder">
            <Disc3 size={56} strokeWidth={1.4} />
          </div>
        )}
        {isPlaying && <div className="cover-glow" aria-hidden="true" />}
      </div>

      <div className="channel-meta-block">
        <div className="channel-title-row">
          <h1 className="channel-title" title={channel.title}>
            {channel.title}
          </h1>
          <span className="channel-id-pill">#{channel.id}</span>
        </div>

        {channel.podcasters.length > 0 && (
          <div className="channel-hosts">
            <Mic2 size={13} />
            <span>{channel.podcasters.join(" · ")}</span>
          </div>
        )}

        <div className="channel-stats">
          {displayCount > 0 && (
            <span className="stat-chip">
              <ListMusic size={13} />
              <span>共 {displayCount} 期</span>
            </span>
          )}
          {channel.updateTime && (
            <span className="stat-chip">
              <Calendar size={13} />
              <span>{formatPublishDate(channel.updateTime)}</span>
            </span>
          )}
        </div>

        <div className="channel-actions">
          <button
            type="button"
            className="btn-play-all"
            onClick={onPlayFirst}
            disabled={!hasPrograms}
          >
            <Play size={14} fill="currentColor" />
            <span>{currentProgram ? "继续播放" : "开始播放"}</span>
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => {
              void openExternalUrl(channel.sourceUrl);
            }}
            title="在系统浏览器中打开蜻蜓FM原页面"
          >
            <ExternalLink size={14} />
            <span>原网页</span>
          </button>
        </div>

        {channel.description && (
          <div className="channel-desc-wrap">
            <div className="channel-desc-label">频道简介</div>
            <p className="channel-desc">{channel.description}</p>
          </div>
        )}
      </div>
    </aside>
  );
};
