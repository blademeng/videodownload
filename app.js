// VideoDownload Frontend · Powered by YTPTube HTTP API
// Security note: backendUrl & API key live strictly in browser localStorage.

const STORAGE_KEY = "videodownload.config.v1";
const THEME_KEY = "videodownload.theme.v1";

// Default HTTPS backend URL (API key is NEVER stored in code; user enters it into localStorage).
const DEFAULT_BACKEND_URL = "https://ytp.alphalook.com";

const QUALITY_CLI = {
  best_mp4: '-f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b" --merge-output-format mp4',
  "1080p_mp4": '-f "bv*[height<=?1080][ext=mp4]+ba[ext=m4a]/b[height<=?1080][ext=mp4]/bv*[height<=?1080]+ba/b[height<=?1080]/b[ext=mp4]/b" --merge-output-format mp4',
  "720p_mp4": '-f "bv*[height<=?720][ext=mp4]+ba[ext=m4a]/b[height<=?720][ext=mp4]/bv*[height<=?720]+ba/b[height<=?720]/b[ext=mp4]/b" --merge-output-format mp4',
  best_raw: "",
  audio_mp3: "-x --audio-format mp3",
};

const state = {
  config: loadConfig(),
  activeTab: "queue",
  queueItems: [],
  doneItems: [],
  pollTimer: null,
  pollingInFlight: false,
  busy: {
    source: false,
    direct: false,
    queue: false,
    refresh: false,
    test: false,
  },
};

// DOM references
const el = {
  connectionPill: document.getElementById("connection-pill"),
  connectionText: document.getElementById("connection-text"),
  themeToggle: document.getElementById("theme-toggle"),
  openSettingsBtn: document.getElementById("open-settings-btn"),
  setupBanner: document.getElementById("setup-banner"),
  setupBannerTitle: document.getElementById("setup-banner-title"),
  setupBannerDesc: document.getElementById("setup-banner-desc"),
  bannerSetupBtn: document.getElementById("banner-setup-btn"),
  urlInput: document.getElementById("url-input"),
  platformBadge: document.getElementById("platform-badge"),
  pasteBtn: document.getElementById("paste-btn"),
  clearBtn: document.getElementById("clear-btn"),
  qualitySelect: document.getElementById("quality-select"),
  presetSelect: document.getElementById("preset-select"),
  sourceBtn: document.getElementById("source-btn"),
  directBtn: document.getElementById("direct-btn"),
  queueBtn: document.getElementById("queue-btn"),
  previewCard: document.getElementById("preview-card"),
  previewThumb: document.getElementById("preview-thumb"),
  previewExtractor: document.getElementById("preview-extractor"),
  previewDuration: document.getElementById("preview-duration"),
  previewTitle: document.getElementById("preview-title"),
  previewUploader: document.getElementById("preview-uploader"),
  previewDirectBox: document.getElementById("preview-direct-box"),
  tabQueue: document.getElementById("tab-queue"),
  tabDone: document.getElementById("tab-done"),
  queueCount: document.getElementById("queue-count"),
  doneCount: document.getElementById("done-count"),
  queuePanel: document.getElementById("queue-panel"),
  donePanel: document.getElementById("done-panel"),
  refreshBtn: document.getElementById("refresh-btn"),
  settingsDialog: document.getElementById("settings-dialog"),
  settingsForm: document.getElementById("settings-form"),
  closeSettingsBtn: document.getElementById("close-settings-btn"),
  cfgBackendUrl: document.getElementById("cfg-backend-url"),
  cfgApiKey: document.getElementById("cfg-api-key"),
  toggleKeyVis: document.getElementById("toggle-key-vis"),
  settingsTestResult: document.getElementById("settings-test-result"),
  testConnBtn: document.getElementById("test-conn-btn"),
  clearCfgBtn: document.getElementById("clear-cfg-btn"),
  saveCfgBtn: document.getElementById("save-cfg-btn"),
  playerDialog: document.getElementById("player-dialog"),
  playerTitle: document.getElementById("player-title"),
  playerVideo: document.getElementById("player-video"),
  playerDownloadLink: document.getElementById("player-download-link"),
  closePlayerBtn: document.getElementById("close-player-btn"),
  toastContainer: document.getElementById("toast-container"),
};

// ---------------- Config & Theme ----------------

function loadConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        backendUrl: normalizeBaseUrl(parsed.backendUrl || DEFAULT_BACKEND_URL),
        apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey.trim() : "",
      };
    }
  } catch {
    // ignore storage parse failure
  }
  return { backendUrl: normalizeBaseUrl(DEFAULT_BACKEND_URL), apiKey: "" };
}

function saveConfig(backendUrl, apiKey) {
  state.config = {
    backendUrl: normalizeBaseUrl(backendUrl),
    apiKey: (apiKey || "").trim(),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
  } catch {
    showToast("无法写入 localStorage（可能处于无痕模式）", "err");
  }
  syncConfigUI();
}

function normalizeBaseUrl(value) {
  const trimmed = (value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return trimmed;
  }
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") {
    document.documentElement.setAttribute("data-theme", saved);
  }
  el.themeToggle.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme");
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = current ? current === "dark" : systemDark;
    const next = isDark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // ignore
    }
  });
}

// ---------------- Bounded Network Helper (No UI Lock Deadlocks) ----------------

/**
 * Wraps fetch + body reading under one shared AbortController deadline.
 * Ensures UI locks NEVER depend on an unbounded promise settling.
 */
async function apiFetchJson(path, { method = "GET", body = null, timeoutMs = 20000, configOverride = null } = {}) {
  const cfg = configOverride || state.config;
  if (!cfg.backendUrl) {
    throw new Error("请先在右上角配置后端 HTTPS 地址");
  }
  if (window.location.protocol === "https:" && cfg.backendUrl.startsWith("http://")) {
    throw new Error("当前页面为 HTTPS，后端地址必须使用 https://（否则会被浏览器混合内容策略拦截）");
  }

  const controller = new AbortController();
  const headers = { Accept: "application/json" };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  if (body !== null) {
    headers["Content-Type"] = "application/json";
  }

  let timeoutId = null;
  const deadlinePromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s），请检查后端网络或稍后重试`));
    }, timeoutMs);
  });

  const requestPromise = (async () => {
    const response = await fetch(`${cfg.backendUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
      mode: "cors",
      credentials: "omit",
      signal: controller.signal,
    });

    const text = await response.text();
    let json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
    }

    if (!response.ok) {
      const detail =
        (json && (json.error || json.message || json.detail)) ||
        `HTTP ${response.status} ${response.statusText}`;
      const err = new Error(String(detail));
      err.status = response.status;
      err.payload = json;
      throw err;
    }
    return json;
  })();

  try {
    return await Promise.race([requestPromise, deadlinePromise]);
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`请求已超时（>${Math.round(timeoutMs / 1000)}s）`);
    }
    if (err instanceof TypeError) {
      throw new Error("网络请求失败：请检查后端是否在线、HTTPS 证书是否有效，以及 YTP_CORS_ORIGINS 是否放行了当前域名");
    }
    throw err;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

/**
 * Single-claim lock guard: arms an upper-bound watchdog at lock acquisition time
 * so busy buttons can never become permanently stuck.
 */
async function runWithUiLock(lockKey, buttonEl, watchdogMs, taskFn) {
  if (state.busy[lockKey]) return;
  state.busy[lockKey] = true;
  if (buttonEl) buttonEl.disabled = true;

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(watchdog);
    state.busy[lockKey] = false;
    if (buttonEl) buttonEl.disabled = false;
  };
  const watchdog = setTimeout(release, watchdogMs);

  try {
    return await taskFn();
  } finally {
    release();
  }
}

// ---------------- Platform & Formatting Helpers ----------------

function detectPlatform(rawUrl) {
  const value = (rawUrl || "").trim();
  if (!value) return null;
  try {
    const host = new URL(value).hostname.toLowerCase();
    if (host === "lnkd.in" || host.endsWith(".linkedin.com") || host === "linkedin.com") return "LinkedIn";
    if (host === "youtu.be" || host.endsWith(".youtube.com") || host === "youtube.com") return "YouTube";
    if (host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com") || host === "t.co") return "X.com";
    if (host.includes("tiktok.com")) return "TikTok";
    if (host.includes("instagram.com") || host === "instagr.am") return "Instagram";
    if (host.includes("bilibili.com") || host === "b23.tv") return "Bilibili";
    return host.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function formatDuration(seconds) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return "";
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = Math.floor(n % 60);
  const pad = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function encodePathSegments(relPath) {
  return String(relPath || "")
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function buildDownloadUrl(item, { includeApiKey = true } = {}) {
  const rel = item.folder ? `${item.folder.replace(/\/+$/, "")}/${item.filename}` : item.filename;
  const encoded = encodePathSegments(rel);
  const qs = includeApiKey && state.config.apiKey ? `?apikey=${encodeURIComponent(state.config.apiKey)}` : "";
  return `${state.config.backendUrl}/api/download/${encoded}${qs}`;
}

function getBasename(pathStr) {
  const parts = String(pathStr || "").split("/");
  return parts[parts.length - 1] || "video.mp4";
}

function buildShortcutDownloadUrl(downloadPath, { includeApiKey = false } = {}) {
  const normalized = downloadPath.startsWith("/") ? downloadPath : `/${downloadPath}`;
  if (!includeApiKey || !state.config.apiKey) {
    return `${state.config.backendUrl}${normalized}`;
  }
  const sep = normalized.includes("?") ? "&" : "?";
  return `${state.config.backendUrl}${normalized}${sep}apikey=${encodeURIComponent(state.config.apiKey)}`;
}

/**
 * Fetches a media file via CORS with Authorization: Bearer (so browser sends
 * Origin: https://blademeng.github.io, satisfying YTPTube's Sec-Fetch-Site check
 * without leaking apikey in URLs) and triggers a same-origin Blob file save.
 */
async function downloadViaCorsBlob({ fetchUrl, fallbackDirectUrl, filename, expectedBytes = 0, buttonEl = null, defaultLabel = "保存文件" }) {
  const maxBlobBytes = 500 * 1024 * 1024;
  if (expectedBytes > maxBlobBytes) {
    try {
      await navigator.clipboard.writeText(fallbackDirectUrl);
      showToast("文件超过 500 MB，已复制直链：请新建空白标签页粘贴地址栏直接下载", "ok");
    } catch {
      showToast("文件超过 500 MB，请改用桌面端或本机命令行下载", "err");
    }
    return false;
  }

  const origText = buttonEl ? buttonEl.textContent : "";
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.textContent = "拉取中...";
  }

  const controller = new AbortController();
  const timeoutMs = 240000;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.textContent = origText || defaultLabel;
    }
  };
  const timer = setTimeout(() => {
    controller.abort();
    release();
  }, timeoutMs);

  try {
    const headers = {};
    if (state.config.apiKey) {
      headers.Authorization = `Bearer ${state.config.apiKey}`;
    }
    const resp = await fetch(fetchUrl, {
      method: "GET",
      headers,
      mode: "cors",
      credentials: "omit",
      signal: controller.signal,
    });

    if (!resp.ok) {
      let detail = `HTTP ${resp.status} ${resp.statusText}`;
      try {
        const errJson = await resp.json();
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore non-json error body
      }
      throw new Error(detail);
    }

    const contentType = resp.headers.get("Content-Type") || "application/octet-stream";
    const totalHeader = Number(resp.headers.get("Content-Length") || expectedBytes || 0);
    let blob;

    if (resp.body && typeof resp.body.getReader === "function") {
      const reader = resp.body.getReader();
      const chunks = [];
      let received = 0;
      let lastUpdate = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        const now = Date.now();
        if (buttonEl && now - lastUpdate > 200) {
          lastUpdate = now;
          const pct = totalHeader > 0 ? ` ${Math.min(99, Math.round((received / totalHeader) * 100))}%` : "";
          buttonEl.textContent = `下载中 ${formatBytes(received)}${pct}`;
        }
      }
      blob = new Blob(chunks, { type: contentType });
    } else {
      blob = await resp.blob();
    }

    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = filename || "video.mp4";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
    showToast(`下载完成，已保存：${filename || "video.mp4"}`, "ok");
    return true;
  } catch (err) {
    const msg = err?.name === "AbortError" ? "下载超时（>4 分钟）" : (err?.message || "未知错误");
    showToast(`下载失败：${msg}`, "err");
    return false;
  } finally {
    release();
  }
}

async function handleSaveCompletedFile(item, buttonEl) {
  if (!item?.filename) return;
  const sizeBytes = Number(item.file_size || item.total_bytes || 0);
  const basename = getBasename(item.filename);
  await downloadViaCorsBlob({
    fetchUrl: buildDownloadUrl(item, { includeApiKey: false }),
    fallbackDirectUrl: buildDownloadUrl(item, { includeApiKey: true }),
    filename: basename,
    expectedBytes: sizeBytes,
    buttonEl,
    defaultLabel: "保存到本地",
  });
}

function showToast(message, kind = "info") {
  const div = document.createElement("div");
  div.className = `toast ${kind}`;
  div.textContent = message;
  el.toastContainer.appendChild(div);
  setTimeout(() => {
    div.remove();
  }, 4200);
}

// ---------------- Backend Sync ----------------

function setConnectionStatus(kind, text) {
  el.connectionPill.classList.remove("ok", "warn", "err");
  if (kind) el.connectionPill.classList.add(kind);
  el.connectionText.textContent = text;
}

function syncConfigUI() {
  const hasUrl = Boolean(state.config.backendUrl);
  const hasKey = Boolean(state.config.apiKey);
  const needsSetup = !hasUrl || !hasKey;
  el.setupBanner.classList.toggle("hidden", !needsSetup);

  if (hasUrl && !hasKey) {
    el.setupBannerTitle.textContent = "还差一步：填入 YTPTube API Key";
    el.setupBannerDesc.textContent = `已默认指向 ${state.config.backendUrl}，请点击右侧按钮粘贴你在后端创建的 ytp_... API Key（仅存当前浏览器本地）。`;
  } else if (!hasUrl) {
    el.setupBannerTitle.textContent = "尚未连接到 YTPTube 后端";
    el.setupBannerDesc.textContent = "请先配置 HTTPS 后端域名与 API Key（仅保存在当前浏览器本地，不上传任何第三方）。";
  }

  if (!hasUrl) {
    setConnectionStatus("warn", "未配置后端");
  }
}

async function verifyAndBootstrap() {
  if (!state.config.backendUrl) {
    syncConfigUI();
    renderLists();
    return;
  }

  if (!state.config.apiKey) {
    syncConfigUI();
    setConnectionStatus("warn", "待填 API Key");
    renderLists();
    return;
  }

  setConnectionStatus("warn", "连接中...");
  try {
    await apiFetchJson("/api/ping/", { timeoutMs: 10000 });
    const authStatus = await apiFetchJson("/api/auth/status", { timeoutMs: 10000 });
    if (!authStatus?.disabled && !authStatus?.authenticated && !authStatus?.user) {
      // Double check via presets to confirm Bearer auth works
      await apiFetchJson("/api/presets?per_page=50", { timeoutMs: 10000 });
    }
    const hostLabel = new URL(state.config.backendUrl).hostname;
    setConnectionStatus("ok", hostLabel);
    await Promise.all([loadPresets(), refreshLists({ silent: true })]);
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      setConnectionStatus("err", "API Key 无效");
      showToast("后端鉴权失败：请在设置里核对 ytp_... API Key", "err");
    } else {
      setConnectionStatus("err", "连接失败");
      showToast(err.message || "无法连接到后端", "err");
    }
    renderLists();
  }
}

async function loadPresets() {
  try {
    const data = await apiFetchJson("/api/presets?per_page=100", { timeoutMs: 12000 });
    const items = Array.isArray(data?.items) ? data.items : [];
    const currentVal = el.presetSelect.value || "default";
    el.presetSelect.textContent = "";

    const seen = new Set();
    const addOption = (name, label) => {
      if (!name || seen.has(name)) return;
      seen.add(name);
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = label || name;
      el.presetSelect.appendChild(opt);
    };

    addOption("default", "default（默认）");
    for (const preset of items) {
      if (preset?.name) {
        const desc = preset.description ? ` — ${preset.description}` : "";
        addOption(preset.name, `${preset.name}${desc}`);
      }
    }
    el.presetSelect.value = seen.has(currentVal) ? currentVal : "default";
  } catch {
    // keep default preset if presets fetch fails
  }
}

async function refreshLists({ silent = false } = {}) {
  if (!state.config.backendUrl) return;
  if (state.pollingInFlight) return;
  state.pollingInFlight = true;

  try {
    const [liveData, doneData] = await Promise.all([
      apiFetchJson("/api/history/live?limit=100", { timeoutMs: 15000 }),
      apiFetchJson("/api/history/?type=done&page=1&per_page=30&order=DESC", { timeoutMs: 15000 }),
    ]);

    const rawQueue = liveData?.queue;
    if (Array.isArray(rawQueue)) {
      state.queueItems = rawQueue;
    } else if (rawQueue && typeof rawQueue === "object") {
      state.queueItems = Object.values(rawQueue);
    } else {
      state.queueItems = [];
    }

    state.doneItems = Array.isArray(doneData?.items) ? doneData.items : [];
    renderLists();
    schedulePolling();
  } catch (err) {
    if (!silent) {
      showToast(`刷新列表失败：${err.message}`, "err");
    }
    stopPolling();
  } finally {
    state.pollingInFlight = false;
  }
}

function schedulePolling() {
  stopPolling();
  if (document.hidden || state.queueItems.length === 0) return;
  state.pollTimer = setTimeout(() => {
    refreshLists({ silent: true });
  }, 2500);
}

function stopPolling() {
  if (state.pollTimer !== null) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

// ---------------- User Actions ----------------

function getValidatedUrl() {
  const url = el.urlInput.value.trim();
  if (!url) {
    showToast("请先粘贴视频链接", "err");
    el.urlInput.focus();
    return null;
  }
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("invalid protocol");
    }
    return parsed.href;
  } catch {
    showToast("请输入有效的 http/https 链接", "err");
    el.urlInput.focus();
    return null;
  }
}

/**
 * Extracts progressive, non-IP-locked upstream CDN direct video URLs from yt-dlp url/info payload.
 * Returns { formats: [...], ipLocked: boolean, cdnHost: string }.
 */
function extractDirectSourceFormats(info) {
  const rawList = Array.isArray(info?.formats) && info.formats.length > 0
    ? info.formats
    : (info?.url ? [info] : []);

  const manifestProtos = new Set(["m3u8", "m3u8_native", "http_dash_segments", "f4m", "ism", "rtmp", "rtsp"]);
  const seenUrls = new Set();
  const candidates = [];
  let sawIpLocked = false;

  for (const f of rawList) {
    if (!f || typeof f.url !== "string") continue;
    let parsed;
    try {
      parsed = new URL(f.url);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(parsed.protocol)) continue;

    const proto = String(f.protocol || "").toLowerCase();
    if (manifestProtos.has(proto) || proto.includes("m3u8") || proto.includes("dash")) continue;
    if (/\.(m3u8|mpd|f4m)(\?|$)/i.test(parsed.pathname)) continue;

    // Skip video-only or audio-only split streams (require muxed or unknown-codec progressive like LinkedIn)
    if (f.vcodec === "none" || f.acodec === "none") continue;

    const host = parsed.hostname.toLowerCase();
    const isIpLockedHost =
      host === "googlevideo.com" ||
      host.endsWith(".googlevideo.com") ||
      parsed.searchParams.has("ip");
    if (isIpLockedHost) {
      sawIpLocked = true;
      continue;
    }

    const ext = String(f.ext || "").toLowerCase();
    if (ext && !["mp4", "webm", "mov", "m4v", "mkv"].includes(ext)) continue;

    if (seenUrls.has(parsed.href)) continue;
    seenUrls.add(parsed.href);

    candidates.push({
      url: parsed.href,
      host,
      ext: ext || "mp4",
      height: Number(f.height || 0),
      width: Number(f.width || 0),
      tbr: Number(f.tbr || f.vbr || 0),
      filesize: Number(f.filesize || f.filesize_approx || 0),
      formatNote: f.format_note || "",
      formatId: f.format_id || "",
    });
  }

  candidates.sort((a, b) => {
    const mp4Delta = (b.ext === "mp4" ? 1 : 0) - (a.ext === "mp4" ? 1 : 0);
    if (mp4Delta !== 0) return mp4Delta;
    if (b.height !== a.height) return b.height - a.height;
    if (b.tbr !== a.tbr) return b.tbr - a.tbr;
    return b.filesize - a.filesize;
  });

  return {
    formats: candidates,
    ipLocked: sawIpLocked && candidates.length === 0,
    cdnHost: candidates[0]?.host || "",
  };
}

function formatSourceQualityLabel(fmt, idx) {
  const parts = [];
  if (fmt.height > 0) {
    parts.push(`${fmt.height}p`);
  } else if (fmt.formatNote) {
    parts.push(fmt.formatNote);
  } else if (fmt.tbr > 0) {
    parts.push(`${Math.round(fmt.tbr)} kbps`);
  } else {
    parts.push(idx === 0 ? "最高画质" : `档位 ${idx + 1}`);
  }
  if (fmt.height > 0 && fmt.tbr > 0) {
    parts.push(`${Math.round(fmt.tbr)} kbps`);
  }
  parts.push(fmt.ext.toUpperCase());
  if (fmt.filesize > 0) {
    parts.push(formatBytes(fmt.filesize));
  }
  return parts.join(" · ");
}

function showPreview({
  title,
  uploader,
  duration,
  extractor,
  thumbnail,
  sourceDirect = null,
  directInfo = null,
  fallbackMsg = "",
}) {
  el.previewCard.classList.remove("hidden");
  el.previewCard.classList.toggle("no-thumb", !thumbnail);
  if (thumbnail) {
    el.previewThumb.src = thumbnail;
    el.previewThumb.classList.remove("hidden");
  } else {
    el.previewThumb.removeAttribute("src");
    el.previewThumb.classList.add("hidden");
  }
  el.previewExtractor.textContent = extractor || "视频";
  el.previewDuration.textContent = formatDuration(duration);
  el.previewTitle.textContent = title || "未命名视频";
  el.previewUploader.textContent = uploader ? `作者：${uploader}` : "";

  el.previewDirectBox.textContent = "";
  let directSaveBtn = null;

  if (sourceDirect && Array.isArray(sourceDirect.formats) && sourceDirect.formats.length > 0) {
    el.previewDirectBox.className = "source-panel";

    const banner = document.createElement("div");
    banner.className = "source-banner";
    const bannerStrong = document.createElement("strong");
    bannerStrong.textContent = `0 VPS 流量 · 直连源站 CDN（${sourceDirect.cdnHost}）`;
    const bannerCount = document.createElement("span");
    bannerCount.className = "mono-muted";
    bannerCount.textContent = `共 ${sourceDirect.formats.length} 档直链`;
    banner.append(bannerStrong, bannerCount);

    const hint = document.createElement("p");
    hint.className = "source-hint";
    hint.textContent = "点击「源站打开」直连视频源站（不消耗 VPS 出站流量），新页打开后右键存储或手机点共享即可保存。";

    const list = document.createElement("div");
    list.className = "source-formats";

    sourceDirect.formats.slice(0, 6).forEach((fmt, idx) => {
      const row = document.createElement("div");
      row.className = "source-format-row";

      const meta = document.createElement("div");
      meta.className = "source-format-meta";
      if (idx === 0) {
        const bestChip = document.createElement("span");
        bestChip.className = "chip";
        bestChip.textContent = "推荐最高";
        meta.appendChild(bestChip);
      }
      const label = document.createElement("span");
      label.textContent = formatSourceQualityLabel(fmt, idx);
      meta.appendChild(label);

      const actions = document.createElement("div");
      actions.className = "source-format-actions";

      const openLink = document.createElement("a");
      openLink.className = idx === 0 ? "btn btn-primary btn-sm" : "btn btn-secondary btn-sm";
      openLink.href = fmt.url;
      openLink.target = "_blank";
      openLink.rel = "noopener noreferrer";
      openLink.textContent = "源站打开（0 流量）";

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn btn-ghost btn-sm";
      copyBtn.textContent = "复制直链";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(fmt.url);
          showToast("已复制源站直链（不经过 VPS）", "ok");
        } catch {
          showToast("复制失败，请长按「源站打开」复制链接", "err");
        }
      });

      actions.append(openLink, copyBtn);
      row.append(meta, actions);
      list.appendChild(row);
    });

    const footerRow = document.createElement("div");
    footerRow.className = "source-footer-row";
    const footerTip = document.createElement("span");
    footerTip.className = "source-hint";
    footerTip.textContent = "若当前网络无法直连源站或想强制触发文件下载：";
    const vpsFallbackBtn = document.createElement("button");
    vpsFallbackBtn.type = "button";
    vpsFallbackBtn.className = "btn btn-ghost btn-sm";
    vpsFallbackBtn.textContent = "改用 VPS 代理保存（走 VPS 流量）";
    vpsFallbackBtn.addEventListener("click", () => handleDirectDownload());
    footerRow.append(footerTip, vpsFallbackBtn);

    el.previewDirectBox.append(banner, hint, list, footerRow);
  } else if (directInfo && directInfo.download_url) {
    el.previewDirectBox.className = "preview-direct-box";
    const infoSpan = document.createElement("span");
    const sizeText = formatBytes(directInfo.filesize);
    const metaParts = [directInfo.resolution || directInfo.format_note, directInfo.ext?.toUpperCase(), sizeText].filter(Boolean);
    infoSpan.textContent = `VPS 代理直下就绪${metaParts.length ? `（${metaParts.join(" · ")}）` : ""}`;

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn btn-primary btn-sm";
    saveBtn.textContent = "立即保存 MP4";
    saveBtn.addEventListener("click", () =>
      downloadViaCorsBlob({
        fetchUrl: buildShortcutDownloadUrl(directInfo.download_url, { includeApiKey: false }),
        fallbackDirectUrl: buildShortcutDownloadUrl(directInfo.download_url, { includeApiKey: true }),
        filename: directInfo.filename || "video.mp4",
        expectedBytes: Number(directInfo.filesize || 0),
        buttonEl: saveBtn,
        defaultLabel: "立即保存 MP4",
      })
    );
    directSaveBtn = saveBtn;

    el.previewDirectBox.append(infoSpan, saveBtn);
  } else if (fallbackMsg) {
    el.previewDirectBox.className = "preview-direct-box fallback";
    const span = document.createElement("span");
    span.textContent = fallbackMsg;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-primary btn-sm";
    btn.textContent = "改用服务端高清混流下载（走 VPS 流量）";
    btn.addEventListener("click", () => handleEnqueueDownload());

    el.previewDirectBox.append(span, btn);
  } else {
    el.previewDirectBox.className = "preview-direct-box hidden";
  }
  return { directSaveBtn };
}

async function handleSourceDirect() {
  const url = getValidatedUrl();
  if (!url) return;
  if (!state.config.backendUrl || !state.config.apiKey) {
    openSettingsDialog();
    showToast("请先粘贴 YTPTube API Key", "err");
    return;
  }

  await runWithUiLock("source", el.sourceBtn, 45000, async () => {
    const preset = el.presetSelect.value || "default";
    showToast("正在解析源站 CDN 直链（仅耗 ~50 KB VPS 解析流量）...");
    try {
      const qs = new URLSearchParams({ url, preset });
      const info = await apiFetchJson(`/api/yt-dlp/url/info?${qs.toString()}`, { timeoutMs: 40000 });
      const extracted = extractDirectSourceFormats(info);

      if (extracted.formats.length > 0) {
        showPreview({
          title: info?.title,
          uploader: info?.uploader || info?.channel,
          duration: info?.duration,
          extractor: info?.extractor || detectPlatform(url),
          thumbnail: info?.thumbnail,
          sourceDirect: extracted,
        });
        showToast(`解析成功：已获取 ${extracted.formats.length} 档源站直链（0 VPS 视频流量）`, "ok");
      } else if (extracted.ipLocked) {
        showPreview({
          title: info?.title,
          uploader: info?.uploader || info?.channel,
          duration: info?.duration,
          extractor: info?.extractor || detectPlatform(url),
          thumbnail: info?.thumbnail,
          fallbackMsg: "该平台源站直链绑定了服务器 IP（如 YouTube googlevideo.com），本机无法直接打开，请改用服务端高清混流下载。",
        });
        showToast("该平台直链绑定 IP，需走服务端高清混流", "err");
      } else {
        showPreview({
          title: info?.title,
          uploader: info?.uploader || info?.channel,
          duration: info?.duration,
          extractor: info?.extractor || detectPlatform(url),
          thumbnail: info?.thumbnail,
          fallbackMsg: "该视频无单文件 MP4 源站直链（可能为 HLS/DASH 分段流），请改用服务端高清混流下载。",
        });
        showToast("无单文件源站直链，已提示改用服务端混流", "err");
      }
    } catch (err) {
      showToast(`解析失败：${err.message}`, "err");
    }
  });
}

async function handleDirectDownload() {
  const url = getValidatedUrl();
  if (!url) return;
  if (!state.config.backendUrl || !state.config.apiKey) {
    openSettingsDialog();
    showToast("请先粘贴 YTPTube API Key", "err");
    return;
  }

  await runWithUiLock("direct", el.directBtn, 260000, async () => {
    const preset = el.presetSelect.value || "default";
    showToast("正在通过 VPS 代理拉取 MP4（不占硬盘，会消耗 VPS 出站流量）...");
    try {
      const qs = new URLSearchParams({ url, preset });
      const info = await apiFetchJson(`/api/yt-dlp/shortcut/info?${qs.toString()}`, { timeoutMs: 40000 });
      if (!info?.download_url) {
        throw new Error("该链接未返回单文件预合并流");
      }

      const { directSaveBtn } = showPreview({
        title: info.title || info.filename,
        duration: info.duration,
        extractor: detectPlatform(url) || "VPS 代理流",
        directInfo: info,
      });

      await downloadViaCorsBlob({
        fetchUrl: buildShortcutDownloadUrl(info.download_url, { includeApiKey: false }),
        fallbackDirectUrl: buildShortcutDownloadUrl(info.download_url, { includeApiKey: true }),
        filename: info.filename || "video.mp4",
        expectedBytes: Number(info.filesize || 0),
        buttonEl: directSaveBtn,
        defaultLabel: "立即保存 MP4",
      });
    } catch (err) {
      showPreview({
        title: url,
        extractor: detectPlatform(url) || "提示",
        fallbackMsg: `该视频无单文件直出流或解析失败（${err.message}），YouTube 高清视频建议走服务端混流。`,
      });
      showToast(`VPS 代理直下未命中：${err.message}`, "err");
    }
  });
}

async function handleEnqueueDownload() {
  const url = getValidatedUrl();
  if (!url) return;
  if (!state.config.backendUrl || !state.config.apiKey) {
    openSettingsDialog();
    showToast("请先粘贴 YTPTube API Key", "err");
    return;
  }

  await runWithUiLock("queue", el.queueBtn, 25000, async () => {
    const preset = el.presetSelect.value || "default";
    const cli = QUALITY_CLI[el.qualitySelect.value] ?? "";
    const payload = {
      url,
      preset,
      auto_start: true,
    };
    if (cli) payload.cli = cli;

    try {
      await apiFetchJson("/api/history/", {
        method: "POST",
        body: payload,
        timeoutMs: 20000,
      });
      showToast("已提交到服务端队列，开始高速下载与混流", "ok");
      switchTab("queue");
      await refreshLists({ silent: true });
    } catch (err) {
      showToast(`提交失败：${err.message}`, "err");
    }
  });
}

async function handleDeleteItem(storeType, item) {
  const id = item._id;
  if (!id) return;
  try {
    await apiFetchJson("/api/history/", {
      method: "DELETE",
      body: {
        type: storeType,
        ids: [id],
        remove_file: true,
      },
      timeoutMs: 15000,
    });
    showToast(storeType === "done" ? "已从服务器删除记录与文件" : "已取消并移除任务", "ok");
    await refreshLists({ silent: true });
  } catch (err) {
    showToast(`删除失败：${err.message}`, "err");
  }
}

async function handleRetryItem(item) {
  if (!item._id) return;
  try {
    await apiFetchJson("/api/history/retry", {
      method: "POST",
      body: { ids: [item._id] },
      timeoutMs: 15000,
    });
    showToast("已重新加入下载队列", "ok");
    switchTab("queue");
    await refreshLists({ silent: true });
  } catch (err) {
    showToast(`重试失败：${err.message}`, "err");
  }
}

// ---------------- Rendering ----------------

function switchTab(tab) {
  state.activeTab = tab;
  const isQueue = tab === "queue";
  el.tabQueue.classList.toggle("active", isQueue);
  el.tabDone.classList.toggle("active", !isQueue);
  el.tabQueue.setAttribute("aria-selected", String(isQueue));
  el.tabDone.setAttribute("aria-selected", String(!isQueue));
  el.queuePanel.classList.toggle("hidden", !isQueue);
  el.donePanel.classList.toggle("hidden", isQueue);
}

function renderLists() {
  el.queueCount.textContent = String(state.queueItems.length);
  el.doneCount.textContent = String(state.doneItems.length);

  renderPanel(el.queuePanel, state.queueItems, "queue", "当前没有进行中的下载任务");
  renderPanel(el.donePanel, state.doneItems, "done", "暂无已完成记录（服务端每 3 天自动清理一次视频文件）");
}

function renderPanel(container, items, storeType, emptyText) {
  container.textContent = "";
  if (!state.config.backendUrl || !state.config.apiKey) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "填入 YTPTube API Key 后即可查看实时队列与已完成视频";
    container.appendChild(empty);
    return;
  }

  if (!items || items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = emptyText;
    container.appendChild(empty);
    return;
  }

  for (const item of items) {
    container.appendChild(createItemCard(item, storeType));
  }
}

function createItemCard(item, storeType) {
  const card = document.createElement("article");
  card.className = "item-card";

  const top = document.createElement("div");
  top.className = "item-top";

  const info = document.createElement("div");
  info.className = "item-info";

  const title = document.createElement("h3");
  title.className = "item-title";
  title.textContent = item.title || item.filename || item.url || "未命名任务";

  const meta = document.createElement("div");
  meta.className = "item-meta";

  const platform = detectPlatform(item.url);
  if (platform) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = platform;
    meta.appendChild(chip);
  }

  const sizeBytes = item.file_size || item.total_bytes || item.total_bytes_estimate;
  if (sizeBytes) {
    const sizeSpan = document.createElement("span");
    sizeSpan.className = "mono-muted";
    sizeSpan.textContent = formatBytes(sizeBytes);
    meta.appendChild(sizeSpan);
  }

  if (storeType === "queue") {
    const statsParts = [];
    if (item.percent !== null && item.percent !== undefined) statsParts.push(`${Math.round(Number(item.percent))}%`);
    if (item.speed) statsParts.push(item.speed);
    if (item.eta) statsParts.push(`ETA ${item.eta}`);
    if (item.msg) statsParts.push(item.msg);
    if (statsParts.length) {
      const statSpan = document.createElement("span");
      statSpan.className = "mono-muted";
      statSpan.textContent = statsParts.join(" · ");
      meta.appendChild(statSpan);
    }
  } else if (item.datetime) {
    const dt = document.createElement("span");
    dt.className = "mono-muted";
    dt.textContent = item.datetime;
    meta.appendChild(dt);
  }

  info.append(title, meta);

  const badge = document.createElement("span");
  const rawStatus = (item.status || (storeType === "queue" ? "queued" : "finished")).toLowerCase();
  badge.className = `item-status ${rawStatus}`;
  const statusMap = {
    downloading: "下载中",
    preparing: "准备中",
    postprocessing: "混流中",
    queued: "排队中",
    pending: "等待中",
    finished: "已完成",
    error: "失败",
    skip: "已跳过",
  };
  badge.textContent = statusMap[rawStatus] || rawStatus;

  top.append(info, badge);
  card.appendChild(top);

  if (storeType === "queue") {
    const pct = Math.max(0, Math.min(100, Number(item.percent || 0)));
    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = "progress-fill";
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
    card.appendChild(track);
  }

  if (item.error) {
    const errP = document.createElement("p");
    errP.className = "item-error";
    errP.textContent = item.error;
    card.appendChild(errP);
  }

  const actions = document.createElement("div");
  actions.className = "item-actions";

  if (storeType === "done" && item.filename && rawStatus === "finished") {
    const fileUrl = buildDownloadUrl(item, { includeApiKey: true });

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "btn btn-primary btn-sm";
    dlBtn.textContent = "保存到本地";
    dlBtn.addEventListener("click", () => handleSaveCompletedFile(item, dlBtn));

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-secondary btn-sm";
    playBtn.textContent = "在线预览";
    playBtn.addEventListener("click", () => openPlayerModal(item, fileUrl));

    actions.append(dlBtn, playBtn);
  }

  if (storeType === "done" && rawStatus === "error") {
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "btn btn-secondary btn-sm";
    retryBtn.textContent = "重试";
    retryBtn.addEventListener("click", () => handleRetryItem(item));
    actions.appendChild(retryBtn);
  }

  const delBtn = document.createElement("button");
  delBtn.type = "button";
  delBtn.className = "btn btn-danger-ghost btn-sm";
  delBtn.textContent = storeType === "done" ? "删除服务器文件" : "取消任务";
  delBtn.addEventListener("click", () => handleDeleteItem(storeType, item));
  actions.appendChild(delBtn);

  card.appendChild(actions);
  return card;
}

// ---------------- Modals ----------------

function openSettingsDialog() {
  el.cfgBackendUrl.value = state.config.backendUrl || "";
  el.cfgApiKey.value = state.config.apiKey || "";
  el.cfgApiKey.type = "password";
  el.toggleKeyVis.textContent = "显示";
  el.settingsTestResult.className = "test-result hidden";
  el.settingsDialog.showModal();
}

let activePlayerItem = null;

function openPlayerModal(item, streamUrl) {
  activePlayerItem = item;
  el.playerTitle.textContent = item.title || item.filename || "在线预览";
  el.playerVideo.src = streamUrl;
  el.playerDialog.showModal();
}

function closePlayerModal() {
  activePlayerItem = null;
  el.playerVideo.pause();
  el.playerVideo.removeAttribute("src");
  el.playerVideo.load();
  el.playerDialog.close();
}

// ---------------- Event Wiring ----------------

function bindEvents() {
  el.urlInput.addEventListener("input", () => {
    const val = el.urlInput.value.trim();
    el.clearBtn.classList.toggle("hidden", !val);
    const plat = detectPlatform(val);
    if (plat) {
      el.platformBadge.textContent = plat;
      el.platformBadge.classList.remove("hidden");
    } else {
      el.platformBadge.classList.add("hidden");
    }
  });

  el.urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSourceDirect();
    }
  });

  el.pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        el.urlInput.value = text.trim();
        el.urlInput.dispatchEvent(new Event("input"));
        showToast("已从剪贴板粘贴链接", "ok");
      } else {
        showToast("剪贴板为空", "err");
      }
    } catch {
      el.urlInput.focus();
      showToast("浏览器禁止自动读取剪贴板，请在输入框长按粘贴", "err");
    }
  });

  el.clearBtn.addEventListener("click", () => {
    el.urlInput.value = "";
    el.urlInput.dispatchEvent(new Event("input"));
    el.previewCard.classList.add("hidden");
    el.urlInput.focus();
  });

  el.sourceBtn.addEventListener("click", handleSourceDirect);
  el.queueBtn.addEventListener("click", handleEnqueueDownload);
  el.directBtn.addEventListener("click", handleDirectDownload);

  el.tabQueue.addEventListener("click", () => switchTab("queue"));
  el.tabDone.addEventListener("click", () => switchTab("done"));

  el.refreshBtn.addEventListener("click", () =>
    runWithUiLock("refresh", el.refreshBtn, 20000, () => refreshLists({ silent: false }))
  );

  el.connectionPill.addEventListener("click", openSettingsDialog);
  el.openSettingsBtn.addEventListener("click", openSettingsDialog);
  el.bannerSetupBtn.addEventListener("click", openSettingsDialog);
  el.closeSettingsBtn.addEventListener("click", () => el.settingsDialog.close());

  el.toggleKeyVis.addEventListener("click", () => {
    const show = el.cfgApiKey.type === "password";
    el.cfgApiKey.type = show ? "text" : "password";
    el.toggleKeyVis.textContent = show ? "隐藏" : "显示";
  });

  el.testConnBtn.addEventListener("click", () =>
    runWithUiLock("test", el.testConnBtn, 18000, async () => {
      const testCfg = {
        backendUrl: normalizeBaseUrl(el.cfgBackendUrl.value),
        apiKey: el.cfgApiKey.value.trim(),
      };
      el.settingsTestResult.className = "test-result";
      el.settingsTestResult.textContent = "正在检测后端连通性与鉴权...";
      try {
        await apiFetchJson("/api/ping/", { timeoutMs: 10000, configOverride: testCfg });
        const presets = await apiFetchJson("/api/presets?per_page=10", { timeoutMs: 10000, configOverride: testCfg });
        const count = Array.isArray(presets?.items) ? presets.items.length : 0;
        el.settingsTestResult.className = "test-result ok";
        el.settingsTestResult.textContent = `连接成功！鉴权通过，读取到 ${count} 个服务端预设。`;
      } catch (err) {
        el.settingsTestResult.className = "test-result err";
        el.settingsTestResult.textContent = `检测失败：${err.message}`;
      }
    })
  );

  el.clearCfgBtn.addEventListener("click", () => {
    saveConfig("", "");
    state.queueItems = [];
    state.doneItems = [];
    stopPolling();
    renderLists();
    el.settingsDialog.close();
    showToast("已清除本机保存的后端配置", "ok");
  });

  el.settingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = normalizeBaseUrl(el.cfgBackendUrl.value);
    const key = el.cfgApiKey.value.trim();
    if (!url) {
      showToast("请填写后端 HTTPS 地址", "err");
      return;
    }
    saveConfig(url, key);
    el.settingsDialog.close();
    await verifyAndBootstrap();
  });

  el.closePlayerBtn.addEventListener("click", closePlayerModal);
  el.playerDownloadLink.addEventListener("click", () => {
    if (activePlayerItem) handleSaveCompletedFile(activePlayerItem, el.playerDownloadLink);
  });
  el.playerDialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    closePlayerModal();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopPolling();
    } else if (state.config.backendUrl) {
      refreshLists({ silent: true });
    }
  });
}

function hydrateQueryUrl() {
  const params = new URLSearchParams(window.location.search);
  const sharedUrl = params.get("url");
  if (sharedUrl) {
    el.urlInput.value = sharedUrl.trim();
    el.urlInput.dispatchEvent(new Event("input"));
  }
}

// ---------------- Boot ----------------

initTheme();
bindEvents();
syncConfigUI();
hydrateQueryUrl();
verifyAndBootstrap();
