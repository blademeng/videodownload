import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const MAX_CHALLENGES = 64;
const MAX_JSON_BODY = 128 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQ = 20;

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readOrCreateSecret(filePath, envSecret) {
  if (envSecret && envSecret.trim().length >= 32) return envSecret.trim();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, "utf8").trim();
    if (existing.length >= 32) return existing;
  }
  const generated = crypto.randomBytes(48).toString("base64url");
  fs.writeFileSync(filePath, generated + "\n", { mode: 0o600 });
  return generated;
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function loadPasskeys(filePath) {
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BODY) {
        reject(Object.assign(new Error("Request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

export function createPasskeyGate(opts = {}) {
  const config = {
    port: Number(opts.port ?? process.env.PORT ?? 8081),
    host: opts.host ?? process.env.HOST ?? "0.0.0.0",
    upstreamUrl: (opts.upstreamUrl ?? process.env.UPSTREAM_URL ?? "http://ytptube:8081").replace(/\/+$/, ""),
    ytpApiKey: (opts.ytpApiKey ?? process.env.YTP_API_KEY ?? "").trim(),
    allowedOrigin: (opts.allowedOrigin ?? process.env.ALLOWED_ORIGIN ?? "https://blademeng.github.io").replace(/\/+$/, ""),
    rpId: (opts.rpId ?? process.env.RP_ID ?? "blademeng.github.io").trim(),
    rpName: (opts.rpName ?? process.env.RP_NAME ?? "VideoDownload").trim(),
    dataDir: opts.dataDir ?? process.env.DATA_DIR ?? "/data",
    bootstrapToken: (opts.bootstrapToken ?? process.env.BOOTSTRAP_REGISTER_TOKEN ?? "").trim(),
    sessionTtlSec: Number(opts.sessionTtlSec ?? process.env.SESSION_TTL_SEC ?? 7200),
  };

  if (!config.ytpApiKey) {
    throw new Error("YTP_API_KEY environment variable is required");
  }

  const upstream = new URL(config.upstreamUrl);
  const passkeysFile = path.join(config.dataDir, "passkeys.json");
  const sessionSecret = readOrCreateSecret(path.join(config.dataDir, "session.secret"), opts.sessionSecret ?? process.env.SESSION_SECRET);

  let passkeys = loadPasskeys(passkeysFile);
  const challenges = new Map(); // challengeId -> { challenge, kind, expiresAt }
  const rateHits = new Map(); // ip -> { count, resetAt }

  function signSessionToken(credId) {
    const now = Math.floor(Date.now() / 1000);
    const payloadObj = {
      sub: "owner",
      cid: credId,
      iat: now,
      exp: now + config.sessionTtlSec,
    };
    const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
    const sig = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
    return `pg.${payload}.${sig}`;
  }

  function verifySessionToken(token) {
    if (typeof token !== "string" || !token.startsWith("pg.")) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [, payload, sig] = parts;
    const expected = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
    if (!safeEqual(sig, expected)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      const now = Math.floor(Date.now() / 1000);
      if (!parsed || typeof parsed.exp !== "number" || parsed.exp < now) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function storeChallenge(challenge, kind) {
    const now = Date.now();
    for (const [k, v] of challenges.entries()) {
      if (v.expiresAt <= now) challenges.delete(k);
    }
    if (challenges.size >= MAX_CHALLENGES) {
      const oldestKey = challenges.keys().next().value;
      if (oldestKey) challenges.delete(oldestKey);
    }
    const challengeId = crypto.randomBytes(18).toString("base64url");
    challenges.set(challengeId, { challenge, kind, expiresAt: now + CHALLENGE_TTL_MS });
    return challengeId;
  }

  function consumeChallenge(challengeId, expectedKind) {
    if (typeof challengeId !== "string") return null;
    const entry = challenges.get(challengeId);
    challenges.delete(challengeId);
    if (!entry || entry.kind !== expectedKind || entry.expiresAt <= Date.now()) return null;
    return entry.challenge;
  }

  function checkRateLimit(req) {
    const ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress || "unknown");
    const now = Date.now();
    const entry = rateHits.get(ip);
    if (!entry || entry.resetAt <= now) {
      rateHits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    entry.count += 1;
    return entry.count <= RATE_MAX_REQ;
  }

  function applyCors(req, res) {
    const origin = req.headers.origin;
    if (origin && origin === config.allowedOrigin) {
      res.setHeader("Access-Control-Allow-Origin", config.allowedOrigin);
      res.setHeader("Vary", "Origin");
    }
  }

  function sendJson(req, res, status, payload) {
    applyCors(req, res);
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(payload));
  }

  function extractAuth(req, parsedUrl) {
    const authHeader = String(req.headers.authorization || "");
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      const session = verifySessionToken(token);
      if (session) return { ok: true, mode: "passkey", session };
      if (safeEqual(token, config.ytpApiKey)) return { ok: true, mode: "apikey" };
    }
    // Allow short-lived Passkey JWT via query string ONLY on /api/download/* (for <video> playback)
    const isDownloadPath = parsedUrl.pathname.startsWith("/api/download/");
    if (isDownloadPath) {
      const pgToken = parsedUrl.searchParams.get("pg_token");
      if (pgToken) {
        const session = verifySessionToken(pgToken);
        if (session) return { ok: true, mode: "passkey", session };
      }
      const apiKeyParam = parsedUrl.searchParams.get("apikey");
      if (apiKeyParam && safeEqual(apiKeyParam, config.ytpApiKey)) {
        return { ok: true, mode: "apikey" };
      }
    }
    return { ok: false };
  }

  function proxyToUpstream(req, res, parsedUrl) {
    // Strip pg_token from query before forwarding upstream
    const cleanParams = new URLSearchParams(parsedUrl.searchParams);
    cleanParams.delete("pg_token");
    const qs = cleanParams.toString();
    const targetPath = `${parsedUrl.pathname}${qs ? `?${qs}` : ""}`;

    const outHeaders = {};
    const skipReqHeaders = new Set([
      "host",
      "origin",
      "referer",
      "sec-fetch-site",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "authorization",
      "cookie",
      "x-register-token",
    ]);
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || skipReqHeaders.has(k.toLowerCase())) continue;
      outHeaders[k] = v;
    }
    outHeaders.host = upstream.host;
    outHeaders.authorization = `Bearer ${config.ytpApiKey}`;

    const upReq = http.request(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || 80,
        method: req.method,
        path: targetPath,
        headers: outHeaders,
        timeout: 600_000,
      },
      (upRes) => {
        const skipResHeaders = new Set([
          "access-control-allow-origin",
          "access-control-allow-headers",
          "access-control-allow-methods",
          "access-control-allow-credentials",
          "access-control-max-age",
          "set-cookie",
        ]);
        for (const [k, v] of Object.entries(upRes.headers)) {
          if (v === undefined || skipResHeaders.has(k.toLowerCase())) continue;
          res.setHeader(k, v);
        }
        applyCors(req, res);
        res.statusCode = upRes.statusCode || 502;
        upRes.pipe(res);
      }
    );

    upReq.on("timeout", () => {
      upReq.destroy(new Error("Upstream timeout"));
    });

    upReq.on("error", (err) => {
      if (!res.headersSent) {
        sendJson(req, res, 502, { error: `Upstream error: ${err.message}`, code: "BAD_GATEWAY" });
      } else {
        res.end();
      }
    });

    req.on("aborted", () => {
      upReq.destroy();
    });

    req.pipe(upReq);
  }

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && origin !== config.allowedOrigin) {
      return sendJson(req, res, 403, { error: "Origin is not allowed.", code: "FORBIDDEN" });
    }

    if (req.method === "OPTIONS") {
      applyCors(req, res);
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Register-Token");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, PATCH, PUT, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Max-Age", "900");
      res.statusCode = 204;
      return res.end();
    }

    const parsedUrl = new URL(req.url || "/", "http://localhost");
    const pathname = parsedUrl.pathname;

    // Defense in depth: block raw login/setup endpoints at gateway too
    if (pathname.startsWith("/api/auth/login") || pathname.startsWith("/api/auth/setup")) {
      return sendJson(req, res, 403, { error: "Disabled", code: "FORBIDDEN" });
    }

    // Public ping
    if (req.method === "GET" && (pathname === "/api/ping" || pathname === "/api/ping/")) {
      return sendJson(req, res, 200, { status: "pong", gate: "passkey" });
    }

    // Passkey routes
    if (pathname.startsWith("/api/passkey/")) {
      if (!checkRateLimit(req)) {
        return sendJson(req, res, 429, { error: "Too many auth requests, please wait a minute.", code: "RATE_LIMITED" });
      }

      try {
        if (req.method === "GET" && pathname === "/api/passkey/status") {
          return sendJson(req, res, 200, {
            hasPasskey: passkeys.length > 0,
            registeredCount: passkeys.length,
            rpId: config.rpId,
          });
        }

        if (req.method === "POST" && pathname === "/api/passkey/register/options") {
          const auth = extractAuth(req, parsedUrl);
          if (passkeys.length === 0) {
            const token = String(req.headers["x-register-token"] || "").trim();
            if (!config.bootstrapToken || !safeEqual(token, config.bootstrapToken)) {
              return sendJson(req, res, 403, { error: "初始注册码错误或未配置", code: "FORBIDDEN" });
            }
          } else if (!auth.ok || auth.mode !== "passkey") {
            return sendJson(req, res, 403, { error: "已绑定通行密钥，新增备用设备须先用已有通行密钥解锁", code: "FORBIDDEN" });
          }

          const options = await generateRegistrationOptions({
            rpName: config.rpName,
            rpID: config.rpId,
            userName: "owner",
            userDisplayName: "VideoDownload Owner",
            userID: new TextEncoder().encode("videodownload-owner"),
            attestationType: "none",
            excludeCredentials: passkeys.map((p) => ({
              id: p.id,
              transports: p.transports,
            })),
            authenticatorSelection: {
              residentKey: "required",
              requireResidentKey: true,
              userVerification: "required",
            },
          });

          const challengeId = storeChallenge(options.challenge, "register");
          return sendJson(req, res, 200, { challengeId, options });
        }

        if (req.method === "POST" && pathname === "/api/passkey/register/verify") {
          const auth = extractAuth(req, parsedUrl);
          if (passkeys.length === 0) {
            const token = String(req.headers["x-register-token"] || "").trim();
            if (!config.bootstrapToken || !safeEqual(token, config.bootstrapToken)) {
              return sendJson(req, res, 403, { error: "初始注册码错误", code: "FORBIDDEN" });
            }
          } else if (!auth.ok || auth.mode !== "passkey") {
            return sendJson(req, res, 403, { error: "需先通过已有通行密钥解锁才能新增设备", code: "FORBIDDEN" });
          }

          const body = await readJsonBody(req);
          const expectedChallenge = consumeChallenge(body.challengeId, "register");
          if (!expectedChallenge) {
            return sendJson(req, res, 400, { error: "注册挑战已过期，请重试", code: "INVALID_CHALLENGE" });
          }

          const verification = await verifyRegistrationResponse({
            response: body.response,
            expectedChallenge,
            expectedOrigin: config.allowedOrigin,
            expectedRPID: config.rpId,
            requireUserVerification: true,
          });

          if (!verification.verified || !verification.registrationInfo) {
            return sendJson(req, res, 400, { error: "通行密钥校验失败", code: "VERIFICATION_FAILED" });
          }

          const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
          const record = {
            id: credential.id,
            publicKey: Buffer.from(credential.publicKey).toString("base64url"),
            counter: credential.counter,
            transports: credential.transports || [],
            deviceType: credentialDeviceType,
            backedUp: Boolean(credentialBackedUp),
            label: typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 48) : `Passkey #${passkeys.length + 1}`,
            createdAt: new Date().toISOString(),
          };

          passkeys = [...passkeys.filter((p) => p.id !== record.id), record];
          atomicWriteJson(passkeysFile, passkeys);

          const token = signSessionToken(record.id);
          return sendJson(req, res, 200, {
            verified: true,
            token,
            expiresIn: config.sessionTtlSec,
            registeredCount: passkeys.length,
          });
        }

        if (req.method === "POST" && pathname === "/api/passkey/login/options") {
          if (passkeys.length === 0) {
            return sendJson(req, res, 409, { error: "尚未注册通行密钥，请先完成首次绑定", code: "NOT_ENROLLED" });
          }

          const options = await generateAuthenticationOptions({
            rpID: config.rpId,
            userVerification: "required",
            allowCredentials: passkeys.map((p) => ({
              id: p.id,
              transports: p.transports,
            })),
          });

          const challengeId = storeChallenge(options.challenge, "login");
          return sendJson(req, res, 200, { challengeId, options });
        }

        if (req.method === "POST" && pathname === "/api/passkey/login/verify") {
          const body = await readJsonBody(req);
          const expectedChallenge = consumeChallenge(body.challengeId, "login");
          if (!expectedChallenge) {
            return sendJson(req, res, 400, { error: "验证挑战已过期，请重新刷指纹/扫脸", code: "INVALID_CHALLENGE" });
          }

          const credId = body?.response?.id;
          const saved = passkeys.find((p) => p.id === credId);
          if (!saved) {
            return sendJson(req, res, 401, { error: "未识别的通行密钥", code: "UNKNOWN_CREDENTIAL" });
          }

          const verification = await verifyAuthenticationResponse({
            response: body.response,
            expectedChallenge,
            expectedOrigin: config.allowedOrigin,
            expectedRPID: config.rpId,
            requireUserVerification: true,
            credential: {
              id: saved.id,
              publicKey: new Uint8Array(Buffer.from(saved.publicKey, "base64url")),
              counter: saved.counter,
              transports: saved.transports,
            },
          });

          if (!verification.verified) {
            return sendJson(req, res, 401, { error: "生物验证未通过", code: "UNAUTHORIZED" });
          }

          saved.counter = verification.authenticationInfo.newCounter;
          saved.lastUsedAt = new Date().toISOString();
          atomicWriteJson(passkeysFile, passkeys);

          const token = signSessionToken(saved.id);
          return sendJson(req, res, 200, {
            verified: true,
            token,
            expiresIn: config.sessionTtlSec,
          });
        }

        return sendJson(req, res, 404, { error: "Not found", code: "NOT_FOUND" });
      } catch (err) {
        const status = err?.status || 400;
        return sendJson(req, res, status, { error: err?.message || "Auth error", code: "AUTH_ERROR" });
      }
    }

    // All other /api/* requests require valid Passkey JWT (or explicit YTP_API_KEY for iOS Shortcuts)
    if (pathname.startsWith("/api/")) {
      const auth = extractAuth(req, parsedUrl);
      if (!auth.ok) {
        return sendJson(req, res, 401, { error: "请先通过指纹 / 扫脸解锁", code: "UNAUTHORIZED" });
      }
      return proxyToUpstream(req, res, parsedUrl);
    }

    // Everything outside /api/* rejected
    return sendJson(req, res, 404, { error: "Not found", code: "NOT_FOUND" });
  });

  return { server, config, signSessionToken, verifySessionToken };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const { server, config } = createPasskeyGate();
  server.listen(config.port, config.host, () => {
    console.log(`[passkey-gate] listening on http://${config.host}:${config.port} -> ${config.upstreamUrl} (rpId=${config.rpId}, origin=${config.allowedOrigin})`);
  });
}
