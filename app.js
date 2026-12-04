// VideoDownload Frontend · Biometric Passkey Auth + YTPTube HTTP API
// Security model:
// - Backend YTPTube API key NEVER leaves the VPS.
// - Every page open requires hardware-backed WebAuthn Passkey (Touch ID / Face ID).
// - The short-lived session JWT lives strictly in JS memory (never written to localStorage).

const URL_STORAGE_KEY = "videodownload.backendUrl.v2";
const THEME_KEY = "videodownload.theme.v1";
const DEFAULT_BACKEND_URL = "https://ytp.alphalook.com";

const QUALITY_CLI = {
  best_mp4: '-f "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b" --merge-output-format mp4',
  "1080p_mp4": '-f "bv*[height<=?1080][ext=mp4]+ba[ext=m4a]/b[height<=?1080][ext=mp4]/bv*[height<=?1080]+ba/b[height<=?1080]/b[ext=mp4]/b" --merge-output-format mp4',
  "720p_mp4": '-f "bv*[height<=?720][ext=mp4]+ba[ext=m4a]/b[height<=?720][ext=mp4]/bv*[height<=?720]+ba/b[height<=?720]/b[ext=mp4]/b" --merge-output-format mp4',
  best_raw: "",
  audio_mp3: "-x --audio-format mp3",
};

const state = {
  backendUrl: loadBackendUrl(),
  sessionToken: "", // Strictly in-memory only -> fresh biometric check every visit
  registeredCount: 0,
  activeTab: "queue",
  queueItems: [],
  doneItems: [],
  pollTimer: null,
  pollingInFlight: false,
  busy: {
    unlock: false,
    register: false,
    backupKey: false,
    source: false,
    direct: false,
    queue: false,
    refresh: false,
    test: false,
  },
};

const el = {
  lockScreen: document.getElementById("lock-screen"),
  lockSubtitle: document.getElementById("lock-subtitle"),
  lockLoginView: document.getElementById("lock-login-view"),
  unlockPasskeyBtn: document.getElementById("unlock-passkey-btn"),
  lockRegisterForm: document.getElementById("lock-register-form"),
  bootstrapTokenInput: document.getElementById("bootstrap-token-input"),
  registerPasskeyBtn: document.getElementById("register-passkey-btn"),
  lockError: document.getElementById("lock-error"),
  lockRetryBtn: document.getElementById("lock-retry-btn"),
  lockSettingsBtn: document.getElementById("lock-settings-btn"),
  appShell: document.getElementById("app-shell"),
  connectionPill: document.getElementById("connection-pill"),
  connectionText: document.getElementById("connection-text"),
  lockNowBtn: document.getElementById("lock-now-btn"),
  themeToggle: document.getElementById("theme-toggle"),
  openSettingsBtn: document.getElementById("open-settings-btn"),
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
  passkeyManageBox: document.getElementById("passkey-manage-box"),
  passkeyCountDesc: document.getElementById("passkey-count-desc"),
  addBackupPasskeyBtn: document.getElementById("add-backup-passkey-btn"),
  settingsTestResult: document.getElementById("settings-test-result"),
  testConnBtn: document.getElementById("test-conn-btn"),
  saveCfgBtn: document.getElementById("save-cfg-btn"),
  playerDialog: document.getElementById("player-dialog"),
  playerTitle: document.getElementById("player-title"),
  playerVideo: document.getElementById("player-video"),
  playerDownloadLink: document.getElementById("player-download-link"),
  closePlayerBtn: document.getElementById("close-player-btn"),
  toastContainer: document.getElementById("toast-container"),
};

// ---------------- Config & Theme ----------------

function loadBackendUrl() {
  try {
    // Clean up any legacy plaintext apiKey stored by v1
    localStorage.removeItem("videodownload.config.v1");
    const saved = localStorage.getItem(URL_STORAGE_KEY);
    if (saved) return normalizeBaseUrl(saved);
  } catch {
    // ignore
  }
  return normalizeBaseUrl(DEFAULT_BACKEND_URL);
}

function saveBackendUrl(url) {
  state.backendUrl = normalizeBaseUrl(url || DEFAULT_BACKEND_URL);
  try {
    localStorage.setItem(URL_STORAGE_KEY, state.backendUrl);
  } catch {
    // ignore
  }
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

// ---------------- Native WebAuthn Helpers (Zero CDN Dependencies) ----------------

function b64urlToUint8(b64url) {
  const base64 = String(b64url).replace(/-/g, "+").replace(/_/g, "/");
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(base64 + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bufToB64url(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function assertWebAuthnSupported() {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    throw new Error("当前浏览器不支持 WebAuthn 通行密钥（请使用 Safari / Chrome / Edge）");
  }
}

async function runBrowserPasskeyCreate(optionsJSON) {
  assertWebAuthnSupported();
  const publicKey =
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function"
      ? PublicKeyCredential.parseCreationOptionsFromJSON(optionsJSON)
      : {
          ...optionsJSON,
          challenge: b64urlToUint8(optionsJSON.challenge),
          user: {
            ...optionsJSON.user,
            id: b64urlToUint8(optionsJSON.user.id),
          },
          excludeCredentials: (optionsJSON.excludeCredentials || []).map((c) => ({
            ...c,
            id: b64urlToUint8(c.id),
          })),
        };

  const cred = await navigator.credentials.create({ publicKey });
  if (!cred) throw new Error("已取消指纹 / 扫脸绑定");

  if (typeof cred.toJSON === "function") {
    return cred.toJSON();
  }
  return {
    id: cred.id,
    rawId: bufToB64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufToB64url(cred.response.clientDataJSON),
      attestationObject: bufToB64url(cred.response.attestationObject),
      transports: typeof cred.response.getTransports === "function" ? cred.response.getTransports() : undefined,
    },
  };
}

async function runBrowserPasskeyGet(optionsJSON) {
  assertWebAuthnSupported();
  const publicKey =
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function"
      ? PublicKeyCredential.parseRequestOptionsFromJSON(optionsJSON)
      : {
          ...optionsJSON,
          challenge: b64urlToUint8(optionsJSON.challenge),
          allowCredentials: (optionsJSON.allowCredentials || []).map((c) => ({
            ...c,
            id: b64urlToUint8(c.id),
          })),
        };

  const cred = await navigator.credentials.get({ publicKey });
  if (!cred) throw new Error("已取消指纹 / 扫脸验证");

  if (typeof cred.toJSON === "function") {
    return cred.toJSON();
  }
  return {
    id: cred.id,
    rawId: bufToB64url(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment || undefined,
    clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
    response: {
      clientDataJSON: bufToB64url(cred.response.clientDataJSON),
      authenticatorData: bufToB64url(cred.response.authenticatorData),
      signature: bufToB64url(cred.response.signature),
      userHandle: cred.response.userHandle ? bufToB64url(cred.response.userHandle) : undefined,
    },
  };
}

// ---------------- Bounded Network Helper ----------------

async function apiFetchJson(
  path,
  { method = "GET", body = null, timeoutMs = 20000, extraHeaders = {}, baseUrlOverride = null, skipAuth = false } = {}
) {
  const base = baseUrlOverride || state.backendUrl;
  if (!base) throw new Error("请先配置后端 HTTPS 地址");
  if (window.location.protocol === "https:" && base.startsWith("http://")) {
    throw new Error("当前页面为 HTTPS，后端地址必须使用 https://");
  }

  const controller = new AbortController();
  const headers = { Accept: "application/json", ...extraHeaders };
  if (!skipAuth && state.sessionToken) {
    headers.Authorization = `Bearer ${state.sessionToken}`;
  }
  if (body !== null) {
    headers["Content-Type"] = "application/json";
  }

  let timeoutId = null;
  const deadlinePromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
  });

  const requestPromise = (async () => {
    const response = await fetch(`${base}${path}`, {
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
      if (response.status === 401 && !skipAuth && state.sessionToken) {
        lockApp("会话已过期，请重新刷指纹 / 扫脸解锁");
      }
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
      throw new Error("无法连接到后端，请检查网络或确认 passkey-gate 网关已启动");
    }
    throw err;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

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

// ---------------- Biometric Lock / Unlock Flow ----------------

function showLockError(msg) {
  if (!msg) {
    el.lockError.classList.add("hidden");
    el.lockError.textContent = "";
    return;
  }
  el.lockError.textContent = msg;
  el.lockError.classList.remove("hidden");
}

function lockApp(reason = "") {
  state.sessionToken = "";
  state.queueItems = [];
  state.doneItems = [];
  stopPolling();
  el.appShell.classList.add("hidden");
  el.lockScreen.classList.remove("hidden");
  el.passkeyManageBox.classList.add("hidden");
  if (reason) showToast(reason, "err");
  checkPasskeyGateStatus();
}

async function enterUnlockedApp(token, registeredCount) {
  state.sessionToken = token;
  if (typeof registeredCount === "number") {
    state.registeredCount = registeredCount;
  }
  el.lockScreen.classList.add("hidden");
  el.appShell.classList.remove("hidden");
  showLockError("");
  const hostLabel = new URL(state.backendUrl).hostname;
  el.connectionText.textContent = hostLabel;
  el.passkeyManageBox.classList.remove("hidden");
  el.passkeyCountDesc.textContent = `已绑定 ${Math.max(1, state.registeredCount)} 把通行密钥（Apple 设备经 iCloud 钥匙串自动同步）`;
  await Promise.all([loadPresets(), refreshLists({ silent: true })]);
}

async function checkPasskeyGateStatus() {
  showLockError("");
  el.lockLoginView.classList.add("hidden");
  el.lockRegisterForm.classList.add("hidden");
  el.lockSubtitle.textContent = `正在连接 ${state.backendUrl} ...`;

  try {
    const status = await apiFetchJson("/api/passkey/status", { timeoutMs: 10000, skipAuth: true });
    state.registeredCount = Number(status?.registeredCount || 0);
    if (status?.hasPasskey) {
      el.lockSubtitle.textContent = "私有下载终端 · 每次打开需通过生物验证";
      el.lockLoginView.classList.remove("hidden");
    } else {
      el.lockSubtitle.textContent = "首次使用 · 请绑定本机指纹 / 扫脸通行密钥";
      el.lockRegisterForm.classList.remove("hidden");
    }
  } catch (err) {
    if (err.status === 404) {
      el.lockSubtitle.textContent = "后端尚未启用 Passkey 生物验证网关";
      showLockError("检测到后端还未部署 passkey-gate 容器（/api/passkey/status 返回 404）。请先在 ssh-bladeai 运行部署命令后再点「重新检测」。");
    } else {
      el.lockSubtitle.textContent = "无法连接后端网关";
      showLockError(err.message || "连接失败");
    }
  }
}

async function handlePasskeyUnlock() {
  await runWithUiLock("unlock", el.unlockPasskeyBtn, 90000, async () => {
    showLockError("");
    try {
      const { challengeId, options } = await apiFetchJson("/api/passkey/login/options", {
        method: "POST",
        body: {},
        timeoutMs: 12000,
        skipAuth: true,
      });
      const assertion = await runBrowserPasskeyGet(options);
      const result = await apiFetchJson("/api/passkey/login/verify", {
        method: "POST",
        body: { challengeId, response: assertion },
        timeoutMs: 15000,
        skipAuth: true,
      });
      if (!result?.verified || !result?.token) {
        throw new Error("后端未签发有效会话令牌");
      }
      showToast("生物验证通过，已解锁", "ok");
      await enterUnlockedApp(result.token, state.registeredCount || 1);
    } catch (err) {
      const msg = err?.name === "NotAllowedError" ? "已取消或未完成指纹 / 扫脸验证" : (err?.message || "验证失败");
      showLockError(msg);
    }
  });
}

async function handleFirstPasskeyRegister(e) {
  e.preventDefault();
  const bootstrapToken = el.bootstrapTokenInput.value.trim();
  if (!bootstrapToken) {
    showLockError("请先粘贴服务器终端生成的一次性初始注册码");
    return;
  }

  await runWithUiLock("register", el.registerPasskeyBtn, 90000, async () => {
    showLockError("");
    try {
      const { challengeId, options } = await apiFetchJson("/api/passkey/register/options", {
        method: "POST",
        body: {},
        extraHeaders: { "X-Register-Token": bootstrapToken },
        timeoutMs: 15000,
        skipAuth: true,
      });
      const attestation = await runBrowserPasskeyCreate(options);
      const result = await apiFetchJson("/api/passkey/register/verify", {
        method: "POST",
        body: {
          challengeId,
          response: attestation,
          label: navigator.platform || "Primary Device",
        },
        extraHeaders: { "X-Register-Token": bootstrapToken },
        timeoutMs: 15000,
        skipAuth: true,
      });
      el.bootstrapTokenInput.value = "";
      if (!result?.verified || !result?.token) {
        throw new Error("绑定校验失败");
      }
      showToast("指纹 / 扫脸通行密钥绑定成功！首次注册口已自动永久锁定", "ok");
      await enterUnlockedApp(result.token, result.registeredCount || 1);
    } catch (err) {
      const msg = err?.name === "NotAllowedError" ? "已取消通行密钥创建" : (err?.message || "绑定失败");
      showLockError(msg);
    }
  });
}

async function handleAddBackupPasskey() {
  if (!state.sessionToken) return;
  await runWithUiLock("backupKey", el.addBackupPasskeyBtn, 90000, async () => {
    try {
      const { challengeId, options } = await apiFetchJson("/api/passkey/register/options", {
        method: "POST",
        body: {},
        timeoutMs: 15000,
      });
      const attestation = await runBrowserPasskeyCreate(options);
      const result = await apiFetchJson("/api/passkey/register/verify", {
        method: "POST",
        body: {
          challengeId,
          response: attestation,
          label: `Backup (${new Date().toISOString().slice(0, 10)})`,
        },
        timeoutMs: 15000,
      });
      if (result?.verified) {
        state.registeredCount = result.registeredCount || state.registeredCount + 1;
        el.passkeyCountDesc.textContent = `已绑定 ${state.registeredCount} 把通行密钥（Apple 设备经 iCloud 钥匙串自动同步）`;
        showToast("已新增备用通行密钥", "ok");
      }
    } catch (err) {
      const msg = err?.name === "NotAllowedError" ? "已取消添加备用通行密钥" : (err?.message || "添加失败");
      showToast(`添加失败：${msg}`, "err");
    }
  });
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

function buildDownloadUrl(item, { includeToken = false } = {}) {
  const rel = item.folder ? `${item.folder.replace(/\/+$/, "")}/${item.filename}` : item.filename;
  const encoded = encodePathSegments(rel);
  const qs = includeToken && state.sessionToken ? `?pg_token=${encodeURIComponent(state.sessionToken)}` : "";
  return `${state.backendUrl}/api/download/${encoded}${qs}`;
}

function buildShortcutDownloadUrl(downloadPath) {
  const normalized = downloadPath.startsWith("/") ? downloadPath : `/${downloadPath}`;
  return `${state.backendUrl}${normalized}`;
}

function getBasename(pathStr) {
  const parts = String(pathStr || "").split("/");
  return parts[parts.length - 1] || "video.mp4";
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

// ---------------- CORS Blob Download ----------------

async function downloadViaCorsBlob({ fetchUrl, fallbackDirectUrl, filename, expectedBytes = 0, buttonEl = null, defaultLabel = "保存文件" }) {
  const maxBlobBytes = 500 * 1024 * 1024;
  if (expectedBytes > maxBlobBytes) {
    if (fallbackDirectUrl) {
      try {
        await navigator.clipboard.writeText(fallbackDirectUrl);
        showToast("文件超过 500 MB，已复制临时直链：请新建空白标签页粘贴地址栏直接下载", "ok");
        return false;
      } catch {
        // fall through
      }
    }
    showToast("文件超过 500 MB，请改用桌面端或本机命令行下载", "err");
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
    if (state.sessionToken) {
      headers.Authorization = `Bearer ${state.sessionToken}`;
    }
    const resp = await fetch(fetchUrl, {
      method: "GET",
      headers,
      mode: "cors",
      credentials: "omit",
      signal: controller.signal,
    });

    if (!resp.ok) {
      if (resp.status === 401) {
        lockApp("会话已过期，请重新刷指纹 / 扫脸解锁");
      }
      let detail = `HTTP ${resp.status} ${resp.statusText}`;
      try {
        const errJson = await resp.json();
        if (errJson?.error) detail = errJson.error;
      } catch {
        // ignore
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
    fetchUrl: buildDownloadUrl(item, { includeToken: false }),
    fallbackDirectUrl: buildDownloadUrl(item, { includeToken: true }),
    filename: basename,
    expectedBytes: sizeBytes,
    buttonEl,
    defaultLabel: "保存到本地",
  });
}

// ---------------- Presets & Queue Sync ----------------

async function loadPresets() {
  if (!state.sessionToken) return;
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
    // keep default preset
  }
}

async function refreshLists({ silent = false } = {}) {
  if (!state.sessionToken) return;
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
    if (!silent) showToast(`刷新列表失败：${err.message}`, "err");
    stopPolling();
  } finally {
    state.pollingInFlight = false;
  }
}

function schedulePolling() {
  stopPolling();
  if (document.hidden || !state.sessionToken || state.queueItems.length === 0) return;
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

// ---------------- Source Direct Extraction & Download Actions ----------------

function getValidatedUrl() {
  const url = el.urlInput.value.trim();
  if (!url) {
    showToast("请先粘贴视频链接", "err");
    el.urlInput.focus();
    return null;
  }
  try {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("invalid");
    return parsed.href;
  } catch {
    showToast("请输入有效的 http/https 链接", "err");
    el.urlInput.focus();
    return null;
  }
}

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
  if (fmt.height > 0) parts.push(`${fmt.height}p`);
  else if (fmt.formatNote) parts.push(fmt.formatNote);
  else if (fmt.tbr > 0) parts.push(`${Math.round(fmt.tbr)} kbps`);
  else parts.push(idx === 0 ? "最高画质" : `档位 ${idx + 1}`);
  if (fmt.height > 0 && fmt.tbr > 0) parts.push(`${Math.round(fmt.tbr)} kbps`);
  parts.push(fmt.ext.toUpperCase());
  if (fmt.filesize > 0) parts.push(formatBytes(fmt.filesize));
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
        fetchUrl: buildShortcutDownloadUrl(directInfo.download_url),
        fallbackDirectUrl: "",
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
  if (!url || !state.sessionToken) return;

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
  if (!url || !state.sessionToken) return;

  await runWithUiLock("direct", el.directBtn, 260000, async () => {
    const preset = el.presetSelect.value || "default";
    showToast("正在通过 VPS 代理拉取 MP4（不占硬盘，会消耗 VPS 出站流量）...");
    try {
      const qs = new URLSearchParams({ url, preset });
      const info = await apiFetchJson(`/api/yt-dlp/shortcut/info?${qs.toString()}`, { timeoutMs: 40000 });
      if (!info?.download_url) throw new Error("该链接未返回单文件预合并流");

      const { directSaveBtn } = showPreview({
        title: info.title || info.filename,
        duration: info.duration,
        extractor: detectPlatform(url) || "VPS 代理流",
        directInfo: info,
      });

      await downloadViaCorsBlob({
        fetchUrl: buildShortcutDownloadUrl(info.download_url),
        fallbackDirectUrl: "",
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
  if (!url || !state.sessionToken) return;

  await runWithUiLock("queue", el.queueBtn, 25000, async () => {
    const preset = el.presetSelect.value || "default";
    const cli = QUALITY_CLI[el.qualitySelect.value] ?? "";
    const payload = { url, preset, auto_start: true };
    if (cli) payload.cli = cli;

    try {
      await apiFetchJson("/api/history/", { method: "POST", body: payload, timeoutMs: 20000 });
      showToast("已提交到服务端队列，开始高速下载与混流", "ok");
      switchTab("queue");
      await refreshLists({ silent: true });
    } catch (err) {
      showToast(`提交失败：${err.message}`, "err");
    }
  });
}

async function handleDeleteItem(storeType, item) {
  if (!item?._id || !state.sessionToken) return;
  try {
    await apiFetchJson("/api/history/", {
      method: "DELETE",
      body: { type: storeType, ids: [item._id], remove_file: true },
      timeoutMs: 15000,
    });
    showToast(storeType === "done" ? "已从服务器删除记录与文件" : "已取消并移除任务", "ok");
    await refreshLists({ silent: true });
  } catch (err) {
    showToast(`删除失败：${err.message}`, "err");
  }
}

async function handleRetryItem(item) {
  if (!item?._id || !state.sessionToken) return;
  try {
    await apiFetchJson("/api/history/retry", { method: "POST", body: { ids: [item._id] }, timeoutMs: 15000 });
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
  if (!items || items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = emptyText;
    container.appendChild(empty);
    return;
  }
  for (const item of items) container.appendChild(createItemCard(item, storeType));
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
    const streamUrl = buildDownloadUrl(item, { includeToken: true });

    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "btn btn-primary btn-sm";
    dlBtn.textContent = "保存到本地";
    dlBtn.addEventListener("click", () => handleSaveCompletedFile(item, dlBtn));

    const playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "btn btn-secondary btn-sm";
    playBtn.textContent = "在线预览";
    playBtn.addEventListener("click", () => openPlayerModal(item, streamUrl));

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

let activePlayerItem = null;

function openSettingsDialog() {
  el.cfgBackendUrl.value = state.backendUrl || DEFAULT_BACKEND_URL;
  el.settingsTestResult.className = "test-result hidden";
  el.passkeyManageBox.classList.toggle("hidden", !state.sessionToken);
  el.settingsDialog.showModal();
}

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

// ---------------- Events ----------------

function bindEvents() {
  el.unlockPasskeyBtn.addEventListener("click", handlePasskeyUnlock);
  el.lockRegisterForm.addEventListener("submit", handleFirstPasskeyRegister);
  el.lockRetryBtn.addEventListener("click", checkPasskeyGateStatus);
  el.lockSettingsBtn.addEventListener("click", openSettingsDialog);
  el.lockNowBtn.addEventListener("click", () => lockApp("已手动锁定"));
  el.addBackupPasskeyBtn.addEventListener("click", handleAddBackupPasskey);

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
  el.closeSettingsBtn.addEventListener("click", () => el.settingsDialog.close());

  el.testConnBtn.addEventListener("click", () =>
    runWithUiLock("test", el.testConnBtn, 15000, async () => {
      const testUrl = normalizeBaseUrl(el.cfgBackendUrl.value);
      el.settingsTestResult.className = "test-result";
      el.settingsTestResult.textContent = "正在检测后端网关状态...";
      try {
        const status = await apiFetchJson("/api/passkey/status", {
          timeoutMs: 10000,
          baseUrlOverride: testUrl,
          skipAuth: true,
        });
        el.settingsTestResult.className = "test-result ok";
        el.settingsTestResult.textContent = `网关在线！rpId=${status.rpId}，已绑定 ${status.registeredCount} 把通行密钥。`;
      } catch (err) {
        el.settingsTestResult.className = "test-result err";
        el.settingsTestResult.textContent = `检测失败：${err.message}`;
      }
    })
  );

  el.settingsForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = normalizeBaseUrl(el.cfgBackendUrl.value);
    if (!url) {
      showToast("请填写后端 HTTPS 地址", "err");
      return;
    }
    const changed = url !== state.backendUrl;
    saveBackendUrl(url);
    el.settingsDialog.close();
    if (changed || !state.sessionToken) {
      lockApp();
    }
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
    } else if (state.sessionToken) {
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
hydrateQueryUrl();
checkPasskeyGateStatus();
