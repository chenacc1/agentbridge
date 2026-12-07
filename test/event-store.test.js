import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { EventStore } from "../src/event-store.js";

test("event store persists monotonic sequence and resumes", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-events-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "events.jsonl");
  const first = new EventStore({ filePath });
  await first.init();
  await first.append("one", { value: 1 }, { sessionId: "s1" });
  await first.append("two", { value: 2 }, { sessionId: "s2" });
  assert.deepEqual(first.listAfter(1).map((event) => event.kind), ["two"]);
  assert.deepEqual(first.listAfter(0, { sessionId: "s1" }).map((event) => event.kind), ["one"]);

  const restored = new EventStore({ filePath });
  await restored.init();
  const event = await restored.append("three", {});
  assert.equal(event.seq, 3);
});
test("an event store whose log was cut mid-line still opens and keeps appending", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-events-torn-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "events.jsonl");
  const first = new EventStore({ filePath });
  await first.init();
  await first.append("one", { value: 1 }, { sessionId: "s1" });
  await first.append("two", { value: 2 }, { sessionId: "s1" });
  // A bridge killed in the middle of an append leaves exactly this: a complete line
  // followed by half of the next one. Refusing to start would mean the log itself
  // keeps the bridge down, which is the worst possible failure mode.
  await appendFile(filePath, '{"v":1,"eventId":"torn-cut-by-kill","seq":3,"kind":"mess', "utf8");

  const restored = new EventStore({ filePath });
  await restored.init();
  assert.deepEqual(restored.listAfter(0).map((event) => event.kind), ["one", "two"]);
  const event = await restored.append("three", {});
  assert.equal(event.seq, 3, "the sequence resumes from the last complete event");
});
test("event store recovers its append queue after a transient write failure", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-events-retry-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "events.jsonl");
  let attempts = 0;
  const store = new EventStore({
    filePath,
    appendFileImpl: async (...args) => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary write failure");
      return appendFile(...args);
    },
  });
  await store.init();

  await assert.rejects(store.append("first", {}), /event log is temporarily unavailable/);
  const second = await store.append("second", {});

  assert.equal(second.seq, 2);
  assert.deepEqual(store.listAfter(0).map((event) => event.kind), ["second"]);
  const persisted = (await readFile(filePath, "utf8")).trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.deepEqual(persisted.map((event) => event.kind), ["second"]);
});

// The in-memory window folds a turn's deltas into one event. When the write of the
// next chunk fails, the merge must be undone: the previous chunk is no longer in
// the array (retain took it out), so a plain "remove the failed event" rollback
// erased text the phone had already been shown.
test("a failed delta write keeps the delta that was already in memory", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-events-delta-rollback-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let attempts = 0;
  const store = new EventStore({
    filePath: path.join(directory, "events.jsonl"),
    appendFileImpl: async (...args) => {
      attempts += 1;
      if (attempts === 2) throw new Error("disk hiccup");
      return appendFile(...args);
    },
  });
  await store.init();

  await store.append("message.delta", { role: "assistant", text: "first", offset: 0 }, { sessionId: "s1", turnId: "t1" });
  await assert.rejects(
    store.append("message.delta", { role: "assistant", text: "second", offset: 5 }, { sessionId: "s1", turnId: "t1" }),
    /event log is temporarily unavailable/,
  );

  const deltas = store.listAfter(0).filter((event) => event.kind === "message.delta");
  assert.equal(deltas.length, 1, "the delta already in memory must not disappear");
  assert.equal(deltas.at(-1).payload.text, "first");
});

// The mobile symptom: a phone opening a conversation received almost none of its
// replies, because one turn's token deltas filled the whole replay window. The
// window must hold real conversation, not tokens.
test("a flood of streamed deltas never evicts committed messages from the replay window", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-events-deltas-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new EventStore({ filePath: path.join(directory, "events.jsonl"), maxMemory: 500 });
  await store.init();

  const replies = [];
  for (let turn = 1; turn <= 8; turn += 1) {
    await store.append("turn.started", {}, { sessionId: "s1", turnId: `p:${turn}` });
    let text = "";
    for (let index = 1; index <= 900; index += 1) {
      const piece = `w${index} `;
      const offset = text.length;
      text += piece;
      await store.append("message.delta", { role: "assistant", text: piece, offset }, { sessionId: "s1", turnId: `p:${turn}` });
    }
    replies.push(text);
    await store.append("message.completed", { role: "assistant", text }, { sessionId: "s1", turnId: `p:${turn}` });
    await store.append("turn.completed", { status: "completed" }, { sessionId: "s1", turnId: `p:${turn}` });
  }

  const retained = store.listAfter(0, { sessionId: "s1" });
  const committed = retained.filter((event) => event.kind === "message.completed").map((event) => event.payload.text);
  assert.deepEqual(committed, replies, "streamed deltas evicted committed replies from the replay window");

  // Exactly one retained delta per turn, merged so a reconnecting phone still
  // receives the whole in-progress text.
  const deltas = retained.filter((event) => event.kind === "message.delta");
  assert.equal(deltas.length, 8);
  for (const delta of deltas) assert.equal(delta.payload.offset, 0);
  assert.equal(deltas.at(-1).payload.text, replies.at(-1));
  assert.ok(retained.length < 60, `replay window holds ${retained.length} events; tokens are still occupying it`);
});

test("a restart compacts an on-disk delta flood instead of replaying it raw", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-events-compact-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "events.jsonl");
  const store = new EventStore({ filePath, maxMemory: 200 });
  await store.init();
  await store.append("message.completed", { role: "assistant", text: "answer one" }, { sessionId: "s1", turnId: "p:1" });
  await store.append("message.completed", { role: "assistant", text: "answer two" }, { sessionId: "s1", turnId: "p:2" });
  let streamed = "";
  for (let index = 1; index <= 400; index += 1) {
    const piece = `t${index} `;
    await store.append("message.delta", { role: "assistant", text: piece, offset: streamed.length }, { sessionId: "s1", turnId: "p:3" });
    streamed += piece;
  }
  await store.append("message.completed", { role: "assistant", text: "answer three" }, { sessionId: "s1", turnId: "p:3" });

  // The log must store each chunk once, not a growing merged prefix per line.
  const lines = (await readFile(filePath, "utf8")).trim().split(/\r?\n/);
  const persistedDeltaBytes = lines
    .map((line) => JSON.parse(line))
    .filter((event) => event.kind === "message.delta")
    .reduce((total, event) => total + event.payload.text.length, 0);
  assert.equal(persistedDeltaBytes, streamed.length, "the log stored merged prefixes instead of the original chunks");

  const restored = new EventStore({ filePath, maxMemory: 200 });
  await restored.init();
  const retained = restored.listAfter(0, { sessionId: "s1" });
  const committed = retained.filter((event) => event.kind === "message.completed").map((event) => event.payload.text);
  assert.deepEqual(committed, ["answer one", "answer two", "answer three"]);
  assert.equal(retained.filter((event) => event.kind === "message.delta").length, 1);
  assert.equal(retained.find((event) => event.kind === "message.delta").payload.text, streamed);
});

// The replay window is global: one busy conversation evicts a quiet one, and a
// phone that switches to it used to render an empty transcript because nothing
// could bring those events back. History is now read per session, from the log
// once the window has dropped anything.
test("per-session history survives eviction from the shared replay window", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-history-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "events.jsonl");
  const store = new EventStore({ filePath, maxMemory: 20 });
  await store.init();
  for (let index = 0; index < 5; index += 1) {
    await store.append("message.completed", { role: "assistant", text: `quiet ${index}` }, { sessionId: "quiet-session" });
  }
  for (let index = 0; index < 40; index += 1) {
    await store.append("tool.completed", { type: "bash", text: `chatty ${index}` }, { sessionId: "busy-session" });
  }

  // The quiet conversation is fully out of the window now.
  assert.equal(store.listAfter(0, { sessionId: "quiet-session" }).length, 0);

  const history = await store.readSessionHistory("quiet-session");
  assert.deepEqual(history.events.map((event) => event.payload.text), ["quiet 0", "quiet 1", "quiet 2", "quiet 3", "quiet 4"]);
  assert.equal(history.fromLog, true);
  assert.equal(history.truncated, false);
  assert.equal(history.lastSeq, history.events.at(-1).seq);
});

test("per-session history is bounded and coalesces a delta flood", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-history-limit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "events.jsonl");
  const store = new EventStore({ filePath, maxMemory: 10 });
  await store.init();
  for (let index = 0; index < 30; index += 1) {
    await store.append("message.delta", { role: "assistant", text: `t${index} `, offset: index * 4 }, { sessionId: "one", turnId: "turn-1" });
  }
  for (let index = 0; index < 25; index += 1) {
    await store.append("tool.completed", { type: "bash", text: `out ${index}` }, { sessionId: "one" });
  }

  const history = await store.readSessionHistory("one", { limit: 10 });
  assert.equal(history.events.length, 10);
  assert.equal(history.truncated, true);
  // The 30 streamed chunks fold into one event, exactly like the live window.
  assert.equal(history.events.filter((event) => event.kind === "message.delta").length, 0);
  assert.ok(history.events.every((event) => event.kind === "tool.completed"));
});

test("a session with no history anywhere reports an empty page instead of failing", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-history-empty-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new EventStore({ filePath: path.join(directory, "events.jsonl") });
  await store.init();
  const history = await store.readSessionHistory("never-seen");
  assert.deepEqual(history.events, []);
  assert.equal(history.lastSeq, 0);
  assert.equal(history.truncated, false);
});

test("history pages backwards so an older conversation can be walked window by window", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "agentbridge-history-paging-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new EventStore({ filePath: path.join(directory, "events.jsonl") });
  await store.init();
  for (let index = 1; index <= 25; index += 1) {
    await store.append("message.completed", { role: "assistant", text: `m${index}` }, { sessionId: "s1" });
  }

  const newest = await store.readSessionHistory("s1", { limit: 10 });
  assert.deepEqual(newest.events.map((event) => event.payload.text), ["m16", "m17", "m18", "m19", "m20", "m21", "m22", "m23", "m24", "m25"]);
  assert.equal(newest.hasMore, true);
  assert.equal(newest.oldestSeq, newest.events[0].seq);

  const older = await store.readSessionHistory("s1", { limit: 10, beforeSeq: newest.oldestSeq });
  assert.deepEqual(older.events.map((event) => event.payload.text), ["m6", "m7", "m8", "m9", "m10", "m11", "m12", "m13", "m14", "m15"]);
  assert.equal(older.hasMore, true);

  const oldest = await store.readSessionHistory("s1", { limit: 10, beforeSeq: older.oldestSeq });
  assert.deepEqual(oldest.events.map((event) => event.payload.text), ["m1", "m2", "m3", "m4", "m5"]);
  assert.equal(oldest.hasMore, false, "the first page must report that nothing precedes it");

  const beyond = await store.readSessionHistory("s1", { limit: 10, beforeSeq: oldest.oldestSeq });
  assert.deepEqual(beyond.events, []);
  assert.equal(beyond.hasMore, false);
  assert.equal(beyond.oldestSeq, null);
});
