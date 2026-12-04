# VideoDownload（GitHub Pages 前端）

基于自托管 [YTPTube](https://github.com/arabcoders/ytptube)（`yt-dlp` + `FFmpeg` + `Deno` + `bgutil` PO-Token）后端的极简跨平台静态 Web 前端，托管于 GitHub Pages（`https://blademeng.github.io/videodownload/`）。

## 支持能力

- **跨平台**：iPhone / iPad / Mac / Windows / Android 浏览器即开即用，支持添加到主屏幕（PWA）。
- **多站点**：LinkedIn（含 `lnkd.in` 短链）、YouTube（支持 1080p/4K 服务端混流）、X.com（Twitter）及 `yt-dlp` 支持的 1,000+ 站点。
- **三模式下载（流量透明标注）**：
  - **源站直连（0 VPS 流量 · 推荐）**：调用 `GET /api/yt-dlp/url/info` 仅消耗 ~50 KB 解析流量，提取 LinkedIn（`dms.licdn.com`）/ X.com（`video.twimg.com`）等多档源站 CDN 直链，由你的手机/电脑直接从源站拉取视频，**不消耗 VPS 出站流量**；自动识别 YouTube 等 IP 绑定直链并提示切换混流。
  - **服务端高清下载（走 VPS 流量）**：调用 `POST /api/history/` 入队混流，支持 YouTube 1080p/4K 音视频合并，实时显示进度、速度与剩余时间，完成后可在线预览、保存到本地或一键删除服务器文件。
  - **VPS 代理直下（走 VPS 流量 · 不占硬盘）**：调用 `GET /api/yt-dlp/shortcut/info` 经 VPS 流式转发并通过同源 Blob 直接触发本地保存。
- **支持 URL 参数直达**：可通过 `https://blademeng.github.io/videodownload/?url=<视频链接>` 配合快捷指令或书签快速填入链接。

## 隐私与安全

- 本仓库为纯静态公开页面，**不包含任何后端地址或密钥**。
- 后端 HTTPS 地址与 YTPTube API Key（`ytp_...`）仅保存在你当前设备的浏览器 `localStorage` 中，经 HTTPS `Authorization: Bearer` 头直接请求你自己的后端，不经过任何第三方中转。
- 后端容器需设置 `YTP_CORS_ORIGINS=https://blademeng.github.io` 仅放行本前端来源。
