import test from "node:test";
import assert from "node:assert/strict";
import { ApprovalBroker, normalizeApprovalOutcome } from "../integrations/dsh-phone/lib/approval-broker.js";

// DSH 0.2.x asks for permission through a hook that waits for a return value. The
// phone answers minutes later, so the plugin parks a promise. These tests pin the
// three ways that promise may end, and the one thing that must never happen: a card
// answered after the fact.

test("a decision from the phone closes the wait with that outcome", async () => {
  const broker = new ApprovalBroker();
  const pending = broker.wait("a1");
  assert.equal(broker.size, 1);
  assert.equal(broker.resolve("a1", "allowed-once"), true);
  assert.equal(await pending, "allowed-once");
  assert.equal(broker.size, 0, "a settled card is forgotten");
  assert.equal(broker.resolve("a1", "rejected"), false, "the same card cannot be answered twice");
});

test("only the documented outcomes are allowed through", async () => {
  assert.equal(normalizeApprovalOutcome("allowed-once"), "allowed-once");
  assert.equal(normalizeApprovalOutcome("rejected"), "rejected");
  assert.equal(normalizeApprovalOutcome("yes please"), "rejected", "an unknown answer must fail closed");
  assert.equal(normalizeApprovalOutcome(undefined), "rejected");

  const broker = new ApprovalBroker();
  const pending = broker.wait("a2");
  broker.resolve("a2", "ALLOW EVERYTHING");
  assert.equal(await pending, "rejected");
});

test("an unanswered card expires as cancelled instead of hanging the turn", async () => {
  const broker = new ApprovalBroker({ timeoutMs: 20 });
  const outcome = await broker.wait("a3");
  assert.equal(outcome, "cancelled");
  assert.equal(broker.size, 0);
});

test("aborting the turn cancels its pending cards", async () => {
  const broker = new ApprovalBroker({ timeoutMs: 60_000 });
  const controller = new AbortController();
  const pending = broker.wait("a4", { signal: controller.signal });
  controller.abort();
  assert.equal(await pending, "cancelled");
  assert.equal(broker.size, 0);
});

test("a turn that is already gone never waits at all", async () => {
  const broker = new ApprovalBroker({ timeoutMs: 60_000 });
  const controller = new AbortController();
  controller.abort();
  assert.equal(await broker.wait("a5", { signal: controller.signal }), "cancelled");
});

test("closing the conversation cancels everything it was holding", async () => {
  const broker = new ApprovalBroker({ timeoutMs: 60_000 });
  const first = broker.wait("a6");
  const second = broker.wait("a7");
  broker.cancelAll();
  assert.deepEqual(await Promise.all([first, second]), ["cancelled", "cancelled"]);
  assert.equal(broker.size, 0);
});
