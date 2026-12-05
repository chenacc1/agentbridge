import test from "node:test";
import assert from "node:assert/strict";
import { parseFunnelStatus, verifyOriginReachable } from "../src/remote.js";
import { resolveRemote } from "../src/remote.js";

// Reported as "扫码后手机打不开": the QR code carried a ts.net name that resolved to
// nothing. Two reasons, both here — a torn-down Funnel was read as enabled, and an
// address was advertised without ever being asked whether it answers.

test("a torn-down funnel is not reported as ready", () => {
  // The exact wording this machine printed while it was advertising a dead address.
  assert.deepEqual(parseFunnelStatus("No serve config"), { enabled: false });
  assert.deepEqual(parseFunnelStatus("No funnel configuration"), { enabled: false });
  assert.deepEqual(parseFunnelStatus("tailscale: Funnel is not enabled for this tailnet"), { enabled: false });
  assert.deepEqual(parseFunnelStatus(""), { enabled: false });
});

test("an enabled funnel yields the URL it actually publishes", () => {
  const parsed = parseFunnelStatus("https://desktop-mq3a4tb.tailb07ca7.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:8787");
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.url, "https://desktop-mq3a4tb.tailb07ca7.ts.net");
});

test("an address that does not answer is reported, not assumed good", async () => {
  const failing = await verifyOriginReachable("https://dead.example", {
    attempts: 1,
    fetch: async () => { throw new Error("getaddrinfo ENOTFOUND"); },
  });
  assert.equal(failing.ok, false);
  assert.match(failing.reason, /ENOTFOUND/);

  const notOk = await verifyOriginReachable("https://busy.example", { attempts: 1, fetch: async () => ({ ok: false, status: 502 }) });
  assert.deepEqual(notOk, { ok: false, reason: "HTTP 502" });

  const good = await verifyOriginReachable("https://good.example/", { fetch: async () => ({ ok: true, status: 200 }) });
  assert.equal(good.ok, true);
});

test("a tunnel that needs a moment is given one before it is rejected", async () => {
  let attempts = 0;
  const result = await verifyOriginReachable("https://fresh.trycloudflare.com", {
    attempts: 3,
    delayMs: 0,
    sleep: async () => {},
    fetch: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("getaddrinfo ENOTFOUND");
      return { ok: true, status: 200 };
    },
  });
  assert.equal(result.ok, true, "a just-created quick tunnel is not judged on its first second");
  assert.equal(attempts, 2);
});

function provider(id, origin) {
  return {
    id,
    label: id,
    isPublic: false,
    async probe() { return { ready: true, detail: {} }; },
    async ensure() { return { origin }; },
  };
}

test("a provider whose address is dead loses to the next one that answers", async () => {
  const decided = await resolveRemote({
    env: {},
    dataDir: "unused",
    providers: {
      named: provider("named", "https://dead-funnel.ts.net"),
      cloudflare: provider("cloudflare", "https://alive.trycloudflare.com"),
    },
    verifyOrigin: (origin) => (origin.includes("dead") ? { ok: false, reason: "fetch failed" } : { ok: true }),
    log: () => {},
  });
  assert.equal(decided.provider, "cloudflare", "the answering address is the one that gets used");
});

test("when nothing answers, no address is handed out", async () => {
  const decided = await resolveRemote({
    env: {},
    dataDir: "unused",
    providers: { named: provider("named", "https://dead.ts.net") },
    verifyOrigin: () => ({ ok: false, reason: "fetch failed" }),
    log: () => {},
  });
  assert.equal(decided, null, "the phone falls back to the LAN instead of a dead link");
});
