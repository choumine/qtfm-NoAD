# QTFM NoAD

基于 **Tauri v2 + React + TypeScript + Rust** 构建的蜻蜓FM（`qtfm.cn`）跨平台纯净音频播放器，同时支持 **Windows 桌面端** 与 **Android 移动端**。

## 核心功能

- **默认频道自动加载与一键切换**：内置默认频道 `418553`（《察话会》）与 `509883`（《圈里圈外》），启动自动加载默认列表，顶栏与历史弹窗均支持一键切换。
- **手动输入链接 / ID**：支持在顶部地址栏输入任意蜻蜓FM 频道链接（`qtfm.cn/channels/{id}`、`qingting.fm/channels/{id}`、`m.qtfm.cn/vchannels/{id}`）、单期节目链接（自动定位并播放该期）或纯数字频道 ID。
- **即点即播与流畅拖拽**：Rust 后端动态解析音频播放流，并通过本地 `127.0.0.1` 流式代理转发 HTTP `Range` 请求与必需请求头，自动修正 `.m4a` 的 MIME 类型并代理 HTTP 封面图，支持无缝拖动进度条。
- **Android 原生后台播放与系统同步**：
  - 内置原生 `MediaPlaybackService`（`ForegroundService` + `MediaPlayer` + `MediaSessionCompat`），支持**状态栏通知栏**与**锁屏界面**同步显示专辑封面、节目标题、播放进度条与「上一期 / 播放暂停 / 下一期」控制按钮。
  - 支持锁屏切歌、后台自动连播、音频焦点管理（来电自动暂停）以及耳机/蓝牙断开自动暂停。
- **完整播放器体验**：
  - 上一期 / 下一期、快退 15 秒 / 快进 30 秒
  - 倍速播放（`0.75x` / `1.0x` / `1.25x` / `1.5x` / `2.0x`）
  - 播放模式切换（顺序播放 / 列表循环 / 单曲循环）
  - 列表关键字筛选、最新/最早排序切换、分页加载更多、VIP/付费单期标识
  - 自动记忆最近访问的频道与单期收听进度
  - 桌面端支持系统媒体控制（Windows SMTC）及键盘快捷键（`Space` 播放/暂停，`←`/`→` 快退/快进 15 秒，`↑`/`↓` 调节音量）

## 开发与构建

### 安装依赖

```bash
npm install
```

### Windows 桌面端

```bash
# 开发模式
npm run tauri dev

# 构建 Release 可执行文件
npm run tauri build -- --no-bundle
```

### Android 移动端

需要配置 JDK 17+、Android SDK / NDK 及 Rust Android 编译目标（`rustup target add aarch64-linux-android`）：

```bash
# 首次初始化（如尚未生成 android 工程）
npx tauri android init

# 构建 ARM64 Release APK
npx tauri android build --apk --target aarch64
```

> 若需生成已签名可安装的 Release APK，可在 `src-tauri/gen/android/keystore.properties` 中配置本地签名密钥（该文件及 `*.keystore` 已被 `.gitignore` 忽略，不会提交到仓库）。

### 测试

```bash
# 前端单元测试
npm test

# Rust 后端单元测试（URL 解析、HMAC-MD5 签名、JSON/SSR 解析、本地 Range 代理）
cd src-tauri && cargo test

# 可选：针对 418553 频道的实时端到端联调测试
cd src-tauri && cargo test live_channel_418553_playlist_cover_and_audio_stream -- --ignored --nocapture
```

## 网络说明

如果本机启用了全局代理/VPN 导致无法访问 `qtfm.cn` 或 `qingting.fm`（出现连接被重置/关闭），请将 `qtfm.cn` 与 `qingting.fm` 加入直连规则后重试。
