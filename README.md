# VideoDownload（GitHub Pages 前端 + Passkey 生物验证网关）

基于自托管 [YTPTube](https://github.com/arabcoders/ytptube)（`yt-dlp` + `FFmpeg` + `Deno` + `bgutil` PO-Token）后端的个人私有跨平台视频下载器：
- **前端**：纯静态零依赖托管于 GitHub Pages（`https://blademeng.github.io/videodownload/`）
- **认证网关**：`passkey-gate/`（单用户硬件级 WebAuthn 通行密钥代理，Mac Touch ID / iPhone Face ID 一键生物解锁）

## 核心能力

- **生物验证解锁（告别 API Key）**：
  - 每次打开网页需通过 Mac Touch ID（指纹）或 iPhone Face ID（扫脸）验证，通过 iCloud 钥匙串自动跨 Apple 设备同步。
  - 后端 YTPTube API Key 永远留在服务器环境变量中，**永不离开 VPS、永不写入浏览器或仓库**。
  - 解锁会话令牌仅存于当前页面内存，关闭/刷新标签页即自动重新锁定。
  - 首次使用一次性随机注册码绑定第一把 Passkey 后，公开注册口自动永久锁死。
- **三模式下载（流量透明标注）**：
  - **源站直连（0 VPS 流量 · 推荐）**：仅耗 ~50 KB 解析流量提取 LinkedIn / X.com 源站 CDN 直链，不经过 VPS 转发视频。
  - **服务端高清下载（走 VPS 流量）**：支持 YouTube 1080p/4K 音视频混流与队列进度。
  - **VPS 代理直下（走 VPS 流量 · 不占硬盘）**：经服务器流式转发并用同源 Blob 触发本地保存。
