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
import { DEFAULT_CHANNEL_URL } from "../utils/format";

interface ChannelBarProps {
  urlInput: string;
  onUrlInputChange: (val: string) => void;
  onSubmitUrl: (url: string) => void;
  onRefresh: () => void;
  loading: boolean;
  recentChannels: RecentChannel[];
  onRemoveRecent: (id: string) => void;
}

export const ChannelBar: React.FC<ChannelBarProps> = ({
  urlInput,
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

  const handleResetDefault = () => {
    onUrlInputChange(DEFAULT_CHANNEL_URL);
    onSubmitUrl(DEFAULT_CHANNEL_URL);
  };

  return (
    <header className="channel-bar">
      <div className="brand-block" title="QTFM NoAD - 蜻蜓FM 纯净音频播放器">
        <div className="brand-icon">
          <Radio size={18} strokeWidth={2.2} />
        </div>
        <div className="brand-text">
          <span className="brand-name">QTFM</span>
          <span className="brand-tag">NoAD</span>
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
            placeholder="输入蜻蜓FM 频道链接或频道 ID，如 https://www.qtfm.cn/channels/418553"
            aria-label="蜻蜓FM 频道链接"
            spellCheck={false}
          />
          {urlInput.trim() !== DEFAULT_CHANNEL_URL && (
            <button
              type="button"
              className="url-reset-btn"
              onClick={handleResetDefault}
              title="恢复默认频道 (418553)"
            >
              <RotateCcw size={13} />
              <span>默认</span>
            </button>
          )}
        </div>

        <button
          type="submit"
          className="btn-primary"
          disabled={loading}
        >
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
            title="最近播放频道"
            aria-label="最近播放频道"
          >
            <Clock size={15} />
          </button>

          {historyOpen && (
            <div className="recent-popover">
              <div className="recent-header">
                <span>最近访问的频道</span>
                <button
                  type="button"
                  className="recent-default-link"
                  onClick={() => {
                    setHistoryOpen(false);
                    handleResetDefault();
                  }}
                >
                  默认频道 (418553)
                </button>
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
