import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createPasskeyGate } from "./server.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "passkey-gate-test-"));

// Mock YTPTube upstream
let lastUpstreamHeaders = null;
const mockUpstream = http.createServer((req, res) => {
  lastUpstreamHeaders = req.headers;
  // Simulate upstream also trying to set CORS (gateway must deduplicate!)
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ ok: true, path: req.url, authSeen: req.headers.authorization }));
});

await new Promise((resolve) => mockUpstream.listen(0, "127.0.0.1", resolve));
const upPort = mockUpstream.address().port;

const { server: gate, signSessionToken } = createPasskeyGate({
  port: 0,
  host: "127.0.0.1",
  upstreamUrl: `http://127.0.0.1:${upPort}`,
  ytpApiKey: "ytp_test_super_secret_key",
  allowedOrigin: "https://blademeng.github.io",
  rpId: "blademeng.github.io",
  dataDir: tmpDir,
  bootstrapToken: "bootstrap_secret_12345678",
  sessionTtlSec: 3600,
});

await new Promise((resolve) => gate.listen(0, "127.0.0.1", resolve));
const gatePort = gate.address().port;
const base = `http://127.0.0.1:${gatePort}`;

try {
  // 1. Ping is public
  const ping = await fetch(`${base}/api/ping/`);
  assert.equal(ping.status, 200);
  assert.deepEqual(await ping.json(), { status: "pong", gate: "passkey" });

  // 2. Wrong Origin blocked
  const badOrigin = await fetch(`${base}/api/passkey/status`, {
    headers: { Origin: "https://evil.example.com" },
  });
  assert.equal(badOrigin.status, 403);

  // 3. Unauthenticated /api/presets blocked (401)
  const unauth = await fetch(`${base}/api/presets`, {
    headers: { Origin: "https://blademeng.github.io" },
  });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("access-control-allow-origin"), "https://blademeng.github.io");

  // 4. Registration without bootstrap token rejected (403)
  const badReg = await fetch(`${base}/api/passkey/register/options`, {
    method: "POST",
    headers: { Origin: "https://blademeng.github.io" },
  });
  assert.equal(badReg.status, 403);

  // 5. Registration WITH valid bootstrap token returns WebAuthn options for blademeng.github.io
  const okReg = await fetch(`${base}/api/passkey/register/options`, {
    method: "POST",
    headers: {
      Origin: "https://blademeng.github.io",
      "X-Register-Token": "bootstrap_secret_12345678",
    },
  });
  assert.equal(okReg.status, 200);
  const regData = await okReg.json();
  assert.equal(regData.options.rp.id, "blademeng.github.io");
  assert.equal(regData.options.authenticatorSelection.userVerification, "required");
  assert.equal(regData.options.authenticatorSelection.residentKey, "required");

  // 6. Valid Passkey session token proxies to upstream with injected YTP_API_KEY and single ACAO header
  const jwt = signSessionToken("cred_test_1");
  const proxied = await fetch(`${base}/api/presets?per_page=10`, {
    headers: {
      Origin: "https://blademeng.github.io",
      Authorization: `Bearer ${jwt}`,
      "Sec-Fetch-Site": "cross-site",
    },
  });
  assert.equal(proxied.status, 200);
  assert.equal(proxied.headers.get("access-control-allow-origin"), "https://blademeng.github.io");
  const body = await proxied.json();
  assert.equal(body.authSeen, "Bearer ytp_test_super_secret_key");
  assert.equal(lastUpstreamHeaders.origin, undefined);
  assert.equal(lastUpstreamHeaders["sec-fetch-site"], undefined);

  // 7. Download path accepts pg_token query param for <video> and strips pg_token upstream
  const videoProxy = await fetch(`${base}/api/download/test.mp4?pg_token=${encodeURIComponent(jwt)}`, {
    headers: { Origin: "https://blademeng.github.io" },
  });
  assert.equal(videoProxy.status, 200);
  const videoBody = await videoProxy.json();
  assert.equal(videoBody.path, "/api/download/test.mp4");
  assert.equal(videoBody.authSeen, "Bearer ytp_test_super_secret_key");

  // 8. OPTIONS preflight allows X-Register-Token and Authorization
  const preflight = await fetch(`${base}/api/passkey/register/options`, {
    method: "OPTIONS",
    headers: { Origin: "https://blademeng.github.io" },
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers") || "", /X-Register-Token/);

  // 9. Login/setup raw endpoints blocked
  const loginBlocked = await fetch(`${base}/api/auth/login`, { method: "POST" });
  assert.equal(loginBlocked.status, 403);

  console.log("ALL 9 PASSKEY-GATE SECURITY & PROXY TESTS PASSED!");
} finally {
  gate.close();
  mockUpstream.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
