import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createBridge } from "../src/server.js";

const packageVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function cookieFrom(response) {
  return response.headers.get("set-cookie").split(";", 1)[0];
}

async function makeBridge(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-listeners-"));
  const config = {
    host: "127.0.0.1",
    port: 8787,
    adminPort: 8788,
    advertisedOrigin: "https://bridge.example.ts.net",
    accessKey: "test-key",
    secureCookies: true,
    dataDir: directory,
    projects: new Map([["demo", directory]]),
    pairingTtlMs: 10_000,
    sessionTtlMs: 60_000,
    machineName: "listener test",
  };
  const bridge = await createBridge({ config });
  await new Promise((resolve) => bridge.publicServer.listen(0, "127.0.0.1", resolve));
  await new Promise((resolve) => bridge.server.listen(0, "127.0.0.1", resolve));
  const publicOrigin = `http://127.0.0.1:${bridge.publicServer.address().port}`;
  const adminOrigin = `http://127.0.0.1:${bridge.server.address().port}`;
  t.after(async () => {
    for (const server of [bridge.publicServer, bridge.server]) {
      server.closeAllConnections?.();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
    await rm(directory, { recursive: true, force: true });
  });
  return { bridge, publicOrigin, adminOrigin };
}

test("public listener refuses local-admin routes even when the socket comes from loopback", async (t) => {
  const { publicOrigin, adminOrigin } = await makeBridge(t);

  for (const [method, pathname] of [
    ["GET", "/api/bootstrap"],
    ["GET", "/api/pairing/qr.svg"],
    ["POST", "/api/local-session"],
    ["GET", "/api/return-qr.svg"],
    ["GET", "/api/local/dsh-desktop/expected"],
    ["POST", "/api/local/autostart/shutdown"],
  ]) {
    const response = await fetch(`${publicOrigin}${pathname}`, { method });
    assert.equal(response.status, 403, `${method} ${pathname} must be admin-only on the public listener`);
  }

  const adminBootstrap = await fetch(`${adminOrigin}/api/bootstrap`);
  assert.equal(adminBootstrap.status, 200);
});

test("public listener requires the access key even when the tunnel reaches it from loopback", async (t) => {
  const { publicOrigin, adminOrigin } = await makeBridge(t);

  const unauth = await fetch(`${publicOrigin}/api/state`);
  assert.equal(unauth.status, 401);

  const wrong = await fetch(`${publicOrigin}/api/access`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: publicOrigin },
    body: JSON.stringify({ key: "wrong" }),
  });
  assert.equal(wrong.status, 401);

  const right = await fetch(`${publicOrigin}/api/access`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: publicOrigin },
    body: JSON.stringify({ key: "test-key" }),
  });
  assert.equal(right.status, 200);
  assert.match(right.headers.get("set-cookie"), /; Secure/i);

  // The local-admin listener is exempt and keeps its local (non-Secure) cookie.
  const adminBootstrap = await fetch(`${adminOrigin}/api/bootstrap`);
  assert.equal(adminBootstrap.status, 200);
  const adminLogin = await fetch(`${adminOrigin}/api/local-session`, {
    method: "POST",
    headers: { origin: adminOrigin },
  });
  assert.equal(adminLogin.status, 201);
  assert.doesNotMatch(adminLogin.headers.get("set-cookie"), /; Secure/i);
});

test("public listener still serves pairing and authenticated phone APIs", async (t) => {
  const { publicOrigin, adminOrigin } = await makeBridge(t);

  const enrollPage = await fetch(`${publicOrigin}/enroll`);
  assert.equal(enrollPage.status, 200);
  assert.match(await enrollPage.text(), /登记这台新手机/);
  const enrollScript = await fetch(`${publicOrigin}/enroll.js`);
  assert.equal(enrollScript.status, 200);

  const bootstrap = await (await fetch(`${adminOrigin}/api/bootstrap`)).json();
  const exchange = await fetch(`${publicOrigin}/api/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: publicOrigin, "x-agentbridge-key": "test-key" },
    body: JSON.stringify({ code: bootstrap.pairing.id, deviceName: "Phone" }),
  });
  assert.equal(exchange.status, 201);
  const setCookie = exchange.headers.get("set-cookie");
  assert.match(setCookie, /agentbridge_session=/);
  assert.match(setCookie, /; Secure/i);
  const cookie = cookieFrom(exchange);
  const state = await fetch(`${publicOrigin}/api/state`, {
    headers: { cookie, "x-agentbridge-key": "test-key" },
  });
  assert.equal(state.status, 200);
  assert.equal((await state.json()).device.deviceName, "Phone");
});

test("health reports both listener ports", async (t) => {
  const { publicOrigin } = await makeBridge(t);
  const health = await (await fetch(`${publicOrigin}/api/health`)).json();
  assert.equal(health.ports.public, 8787);
  assert.equal(health.ports.admin, 8788);
  assert.equal(health.version, packageVersion);
});
