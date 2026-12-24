import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { PairingManager } from "../src/pairing.js";
import { createBridge } from "../src/server.js";

// The DSH registration paths below open a pairing QR window in production.
// Tests delete their temporary data directory, so suppress the window here.
process.env.AGENTBRIDGE_NO_QR_WINDOW = "1";

function cookieFrom(response) {
  return response.headers.get("set-cookie").split(";", 1)[0];
}

test("enrollment tickets are one-time, expire, and die with their issuer", () => {
  let now = 1_000;
  const manager = new PairingManager({
    pairingTtlMs: 10_000,
    sessionTtlMs: 60_000,
    enrollmentTtlMs: 100,
    now: () => now,
  });
  const oldPhone = manager.createSession("WeChat mobile");
  const ticket = manager.createEnrollmentTicket(oldPhone.id);
  assert.equal(manager.listPairedPhones().length, 1);

  assert.throws(
    () => manager.redeemEnrollmentTicket(ticket.ticketId, "wrong-ticket", "New phone"),
    /invalid, expired, or already used/,
  );

  const fresh = manager.redeemEnrollmentTicket(ticket.ticketId, ticket.ticket, "New phone");
  assert.equal(fresh.enrolledBy, oldPhone.id);
  assert.equal(fresh.kind, "phone");
  assert.equal(manager.listPairedPhones().length, 2);
  assert.throws(
    () => manager.redeemEnrollmentTicket(ticket.ticketId, ticket.ticket, "Replay"),
    /invalid, expired, or already used/,
  );

  const expired = manager.createEnrollmentTicket(oldPhone.id);
  now += 101;
  assert.throws(
    () => manager.redeemEnrollmentTicket(expired.ticketId, expired.ticket, "Late phone"),
    /invalid, expired, or already used/,
  );

  const revokedIssuer = manager.createEnrollmentTicket(oldPhone.id);
  manager.revoke(oldPhone.id);
  assert.throws(
    () => manager.redeemEnrollmentTicket(revokedIssuer.ticketId, revokedIssuer.ticket, "After revoke"),
    /invalid, expired, or already used/,
  );
});

test("a paired phone reuses its device identity when it scans a new pairing code", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-reuse-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    advertisedOrigin: "http://127.0.0.1:0",
    accessKey: null,
    secureCookies: false,
    dataDir: directory,
    projects: new Map([["demo", directory]]),
    pairingTtlMs: 10_000,
    sessionTtlMs: 60_000,
    machineName: "reuse test",
  };
  const bridge = await createBridge({ config });
  await new Promise((resolve) => bridge.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${bridge.server.address().port}`;
  t.after(async () => {
    bridge.server.closeAllConnections?.();
    await new Promise((resolve) => bridge.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const bootstrap = await (await fetch(`${origin}/api/bootstrap`)).json();
  const first = await fetch(`${origin}/api/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ code: bootstrap.pairing.id, deviceName: "WeChat mobile" }),
  });
  assert.equal(first.status, 201);
  const phoneCookie = cookieFrom(first);
  const phone = (await first.json()).device;

  const rotate = await fetch(`${origin}/api/pairing/rotate`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(rotate.status, 201);
  const code = (await rotate.json()).pairing.id;

  const reuse = await fetch(`${origin}/api/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie: phoneCookie },
    body: JSON.stringify({ code, deviceName: "WeChat mobile" }),
  });
  assert.equal(reuse.status, 200);
  const reused = await reuse.json();
  assert.equal(reused.reused, true);
  assert.equal(reused.device.id, phone.id);
  assert.equal(reuse.headers.get("set-cookie"), null);
  assert.equal((await (await fetch(`${origin}/api/devices`, { headers: { cookie: phoneCookie } })).json()).devices.filter((d) => d.kind === "phone").length, 1);
});

test("an old phone can issue a ticket and a new phone gets its own device", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-enroll-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    advertisedOrigin: "http://127.0.0.1:0",
    accessKey: null,
    secureCookies: false,
    dataDir: directory,
    projects: new Map([["demo", directory]]),
    pairingTtlMs: 10_000,
    sessionTtlMs: 60_000,
    machineName: "enroll test",
  };
  const bridge = await createBridge({ config });
  await new Promise((resolve) => bridge.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${bridge.server.address().port}`;
  t.after(async () => {
    bridge.server.closeAllConnections?.();
    await new Promise((resolve) => bridge.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const bootstrap = await (await fetch(`${origin}/api/bootstrap`)).json();
  const first = await fetch(`${origin}/api/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ code: bootstrap.pairing.id, deviceName: "WeChat mobile" }),
  });
  const oldCookie = cookieFrom(first);
  const oldDevice = (await first.json()).device;

  const mint = await fetch(`${origin}/api/devices/enroll-ticket`, {
    method: "POST",
    headers: { origin, cookie: oldCookie, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(mint.status, 201);
  const ticket = await mint.json();
  assert.match(ticket.url, /\/enroll\?ticket=/);
  assert.ok(ticket.qrImageUrl.includes("ticketId="));

  const qr = await fetch(`${origin}${ticket.qrImageUrl}`, { headers: { cookie: oldCookie } });
  assert.equal(qr.status, 200);
  assert.match(qr.headers.get("content-type"), /image\/svg\+xml/);

  const enroll = await fetch(`${origin}/api/devices/enroll`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ ticketId: ticket.ticketId, ticket: new URL(ticket.url, origin).searchParams.get("ticket"), deviceName: "新手机" }),
  });
  assert.equal(enroll.status, 201);
  const newDevice = (await enroll.json()).device;
  assert.notEqual(newDevice.id, oldDevice.id);
  const newCookie = cookieFrom(enroll);
  assert.match(newCookie, /agentbridge_session=/);

  const devices = await (await fetch(`${origin}/api/devices`, { headers: { cookie: oldCookie } })).json();
  assert.equal(devices.devices.filter((d) => d.kind === "phone").length, 2);

  const replay = await fetch(`${origin}/api/devices/enroll`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ ticketId: ticket.ticketId, ticket: new URL(ticket.url, origin).searchParams.get("ticket"), deviceName: "Replay" }),
  });
  assert.equal(replay.status, 410);
});

test("a new desktop conversation reuses a paired phone instead of issuing a new QR", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-paired-phone-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    advertisedOrigin: "http://127.0.0.1:0",
    accessKey: null,
    secureCookies: false,
    dataDir: directory,
    projects: new Map(),
    pairingTtlMs: 10_000,
    sessionTtlMs: 60_000,
    machineName: "paired phone test",
  };
  const bridge = await createBridge({ config });
  await new Promise((resolve) => bridge.server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${bridge.server.address().port}`;
  t.after(async () => {
    bridge.server.closeAllConnections?.();
    await new Promise((resolve) => bridge.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });

  const first = await (await fetch(`${origin}/api/local/dsh-desktop/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sessionId: "desktop-paired-1",
      cwd: directory,
      title: "First conversation",
      provider: "deepseek",
      model: "deepseek-chat",
    }),
  })).json();
  const exchange = await fetch(`${origin}/api/pairings/exchange`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ code: first.pairing.id, deviceName: "WeChat mobile" }),
  });
  assert.equal(exchange.status, 201);

  const second = await fetch(`${origin}/api/local/dsh-desktop/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sessionId: "desktop-paired-2",
      cwd: directory,
      title: "Second conversation",
      provider: "deepseek",
      model: "deepseek-chat",
    }),
  });
  assert.equal(second.status, 201);
  const registered = await second.json();
  assert.equal(registered.paired, true);
  assert.match(registered.attachUrl, /\/\?session=/);
  assert.equal(registered.pairing, undefined);
});
