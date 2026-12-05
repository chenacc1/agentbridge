import test from "node:test";
import assert from "node:assert/strict";
import { PairingManager } from "../src/pairing.js";

test("pairing code is short-lived and single-use", () => {
  let now = 1000;
  const manager = new PairingManager({ pairingTtlMs: 100, sessionTtlMs: 1000, now: () => now });
  const pairing = manager.createPairing("https://example.test");
  const session = manager.exchange(pairing.id, "phone");
  assert.equal(manager.authenticate(session.token).deviceName, "phone");
  assert.throws(() => manager.exchange(pairing.id), /already used/);
  manager.revoke(session.id);
  assert.equal(manager.authenticate(session.token), null);

  const expired = manager.createPairing("https://example.test");
  now += 101;
  assert.throws(() => manager.exchange(expired.id), /expired/);
});

test("pairing can be bound to one bridge session", () => {
  const manager = new PairingManager({ pairingTtlMs: 1000, sessionTtlMs: 1000 });
  const pairing = manager.createPairing("https://example.test", { targetSessionId: "bridge-session-1" });
  const device = manager.exchange(pairing.id, "phone");

  assert.equal(pairing.targetSessionId, "bridge-session-1");
  assert.equal(device.targetSessionId, "bridge-session-1");
  assert.equal(manager.authenticate(device.token).lastSessionId, "bridge-session-1");
  assert.equal(manager.setLastSession(device.id, "bridge-session-2"), true);
  assert.equal(manager.authenticate(device.token).lastSessionId, "bridge-session-2");
});

test("a pairing QR target is available only while that pairing is pending", () => {
  let now = 1000;
  const manager = new PairingManager({ pairingTtlMs: 100, sessionTtlMs: 1000, now: () => now });
  const pairing = manager.createPairing("https://example.test", { targetSessionId: "bridge-session-1" });

  assert.deepEqual(manager.getPendingPairing(pairing.id), pairing);
  manager.exchange(pairing.id, "phone");
  assert.throws(() => manager.getPendingPairing(pairing.id), /invalid, expired, or already used/);

  const expired = manager.createPairing("https://example.test");
  now += 101;
  assert.throws(() => manager.getPendingPairing(expired.id), /invalid, expired, or already used/);
});

test("a used session is renewed at its halfway point and still expires when idle", () => {
  let now = 1_000;
  const manager = new PairingManager({ pairingTtlMs: 100, sessionTtlMs: 1_000, now: () => now });
  const pairing = manager.createPairing("https://example.test");
  const session = manager.exchange(pairing.id, "phone");

  // Still in the first half: nothing to renew.
  assert.equal(manager.renewIfNeeded(session.id), null);

  now += 600; // 400 ms left, less than half the TTL
  assert.deepEqual(manager.renewIfNeeded(session.id), { expiresAt: now + 1_000 });
  assert.equal(manager.authenticate(session.token).expiresAt, now + 1_000);

  // Renewal is a window, not a permanent pass: idle for a full TTL and it is gone.
  now += 1_001;
  assert.equal(manager.authenticate(session.token), null);
  assert.equal(manager.renewIfNeeded(session.id), null);
});

test("an expired or revoked session cannot be renewed", () => {
  let now = 1_000;
  const manager = new PairingManager({ pairingTtlMs: 100, sessionTtlMs: 1_000, now: () => now });
  const session = manager.createSession("phone");
  manager.revoke(session.id);
  now += 600;
  assert.equal(manager.renewIfNeeded(session.id), null);

  const past = manager.createSession("other phone");
  now += 1_001;
  assert.equal(manager.renewIfNeeded(past.id), null);
});
