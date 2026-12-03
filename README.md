# VideoDownload（GitHub Pages 前端）

基于自托管 [YTPTube](https://github.com/arabcoders/ytptube)（`yt-dlp` + `FFmpeg` + `Deno` + `bgutil` PO-Token）后端的极简跨平台静态 Web 前端，托管于 GitHub Pages（`https://blademeng.github.io/videodownload/`）。

## 支持能力

- **跨平台**：iPhone / iPad / Mac / Windows / Android 浏览器即开即用，支持添加到主屏幕（PWA）。
- **多站点**：LinkedIn（含 `lnkd.in` 短链）、YouTube（支持 1080p/4K 服务端混流）、X.com（Twitter）及 `yt-dlp` 支持的 1,000+ 站点。
- **双模式下载**：
  - **极速直下 MP4**：调用 `GET /api/yt-dlp/shortcut/info` → `/api/yt-dlp/shortcut/download/{token}` 直接流式回传浏览器，不占服务器硬盘（适合 LinkedIn / X.com）。
  - **服务端高清下载**：调用 `POST /api/history/` 入队混流，实时显示进度、速度与剩余时间，完成后可在线预览、下载到本地或一键删除服务器文件。
- **支持 URL 参数直达**：可通过 `https://blademeng.github.io/videodownload/?url=<视频链接>` 配合快捷指令或书签快速填入链接。

## 隐私与安全

- 本仓库为纯静态公开页面，**不包含任何后端地址或密钥**。
- 后端 HTTPS 地址与 YTPTube API Key（`ytp_...`）仅保存在你当前设备的浏览器 `localStorage` 中，经 HTTPS `Authorization: Bearer` 头直接请求你自己的后端，不经过任何第三方中转。
- 后端容器需设置 `YTP_CORS_ORIGINS=https://blademeng.github.io` 仅放行本前端来源。
