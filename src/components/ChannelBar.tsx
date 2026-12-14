import React, { useEffect, useRef, useState } from "react";
import {
  Clock,
  Link2,
  Loader2,
  Radio,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type { RecentChannel } from "../types";
import { DEFAULT_CHANNELS, DEFAULT_CHANNEL_URL } from "../utils/format";

interface ChannelBarProps {
  urlInput: string;
  activeChannelId: string | null;
  onUrlInputChange: (val: string) => void;
  onSubmitUrl: (url: string) => void;
  onRefresh: () => void;
  loading: boolean;
  recentChannels: RecentChannel[];
  onRemoveRecent: (id: string) => void;
}

export const ChannelBar: React.FC<ChannelBarProps> = ({
  urlInput,
  activeChannelId,
  onUrlInputChange,
  onSubmitUrl,
  onRefresh,
  loading,
  recentChannels,
  onRemoveRecent,
}) => {
  const [historyOpen, setHistoryOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!historyOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(event.target as Node)
      ) {
        setHistoryOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [historyOpen]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const target = urlInput.trim() || DEFAULT_CHANNEL_URL;
    onSubmitUrl(target);
  };

  const handleSelectPreset = (presetUrl: string) => {
    onUrlInputChange(presetUrl);
    onSubmitUrl(presetUrl);
  };

  const isPresetUrl = DEFAULT_CHANNELS.some(
    (preset) => urlInput.trim() === preset.url || urlInput.trim() === preset.id
  );

  return (
    <header className="channel-bar">
      <div className="bar-brand-row">
        <div className="brand-block" title="QTFM NoAD - 蜻蜓FM 纯净音频播放器">
          <div className="brand-icon">
            <Radio size={18} strokeWidth={2.2} />
          </div>
          <div className="brand-text">
            <span className="brand-name">QTFM</span>
            <span className="brand-tag">NoAD</span>
          </div>
        </div>

        <div className="preset-channels" role="group" aria-label="默认频道">
          {DEFAULT_CHANNELS.map((preset) => {
            const isActive =
              activeChannelId === preset.id ||
              (!activeChannelId &&
                (urlInput.trim() === preset.url ||
                  urlInput.trim() === preset.id));
            return (
              <button
                key={preset.id}
                type="button"
                className={`preset-pill ${isActive ? "active" : ""}`}
                onClick={() => handleSelectPreset(preset.url)}
                disabled={loading && isActive}
                title={`切换到默认频道：${preset.title} (${preset.id})`}
              >
                {preset.title}
              </button>
            );
          })}
        </div>
      </div>

      <form className="url-form" onSubmit={handleSubmit}>
        <div className="url-input-wrap">
          <Link2 size={15} className="url-input-icon" />
          <input
            type="text"
            className="url-input"
            value={urlInput}
            onChange={(e) => onUrlInputChange(e.target.value)}
            placeholder="输入蜻蜓FM 频道链接或 ID，如 418553 / 509883"
            aria-label="蜻蜓FM 频道链接"
            spellCheck={false}
          />
          {!isPresetUrl && (
            <button
              type="button"
              className="url-reset-btn"
              onClick={() => handleSelectPreset(DEFAULT_CHANNEL_URL)}
              title="恢复默认频道 (418553)"
            >
              <RotateCcw size={13} />
              <span>默认</span>
            </button>
          )}
        </div>

        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? (
            <>
              <Loader2 size={15} className="spin" />
              <span>加载中</span>
            </>
          ) : (
            <span>获取列表</span>
          )}
        </button>

        <button
          type="button"
          className="btn-icon"
          onClick={onRefresh}
          disabled={loading}
          title="刷新当前播放列表"
          aria-label="刷新当前播放列表"
        >
          <RefreshCw size={15} className={loading ? "spin" : ""} />
        </button>

        <div className="recent-wrap" ref={popoverRef}>
          <button
            type="button"
            className={`btn-icon ${historyOpen ? "active" : ""}`}
            onClick={() => setHistoryOpen((v) => !v)}
            title="默认与最近频道"
            aria-label="默认与最近频道"
          >
            <Clock size={15} />
          </button>

          {historyOpen && (
            <div className="recent-popover">
              <div className="recent-section-label">默认频道</div>
              <div className="recent-presets">
                {DEFAULT_CHANNELS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`recent-preset-chip ${activeChannelId === preset.id ? "active" : ""}`}
                    onClick={() => {
                      setHistoryOpen(false);
                      handleSelectPreset(preset.url);
                    }}
                  >
                    <span>{preset.title}</span>
                    <small>{preset.id}</small>
                  </button>
                ))}
              </div>

              <div className="recent-header">
                <span>最近访问的频道</span>
              </div>
              {recentChannels.length === 0 ? (
                <div className="recent-empty">暂无历史频道记录</div>
              ) : (
                <ul className="recent-list">
                  {recentChannels.map((item) => (
                    <li key={item.id} className="recent-item">
                      <button
                        type="button"
                        className="recent-item-btn"
                        onClick={() => {
                          setHistoryOpen(false);
                          onUrlInputChange(item.url);
                          onSubmitUrl(item.url);
                        }}
                      >
                        <div className="recent-item-title">{item.title}</div>
                        <div className="recent-item-url">ID: {item.id}</div>
                      </button>
                      <button
                        type="button"
                        className="recent-remove-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveRecent(item.id);
                        }}
                        title="移除记录"
                      >
                        <Trash2 size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </form>
    </header>
  );
};
