import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PhoneConnections, apply, chooseRemoteMode, interactionRecord } from "../integrations/dsh-phone/lib/index.js";

// `apply` starts a command-poll loop per conversation; a loop keeps a timer alive
// forever, which is exactly what the plugin wants in a desktop and what a test
// runner must not inherit. Track every instance and stop them when the file ends.
const startedConnections = [];
function trackedConnections(...args) {
  const connections = new PhoneConnections(...args);
  startedConnections.push(connections);
  return connections;
}
function trackedApply(context) {
  const result = apply(context);
  if (result?.connections) startedConnections.push(result.connections);
  return result;
}
test.after(() => {
  for (const connections of startedConnections) connections.disposeAll?.();
});

test("/phone asks the user to choose from the paths usable right now", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/api/health")) {
      return Response.json({
        ok: true,
        advertisedOrigin: "http://192.168.1.20:8787",
        remoteProvider: null,
        autostart: true,
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  let asked = null;
  const ctx = {
    get(name) {
      if (name !== "userQuestions") return undefined;
      return {
        async ask(request) {
          asked = request;
          return { answers: [{ id: "remote-mode", selected: ["仅局域网"], custom: "" }] };
        },
      };
    },
  };
  const agent = { session: { id: "dsh-path-choice", header: { cwd: "D:\\work", title: "Choose path" } }, options: {} };

  const choice = await chooseRemoteMode(ctx, agent, undefined, () => {});

  assert.equal(asked.agent, agent);
  assert.equal(asked.questions[0].multiSelect, false);
  assert.equal(asked.questions[0].options.some((option) => option.label === "仅局域网"), true);
  assert.equal(asked.questions[0].options.find((option) => option.label === "仅局域网").description.includes("当前正在使用"), true);
  assert.deepEqual(choice, { skipped: false, mode: "lan" });
});

test("/phone reads the live DSH model directory even when agent.options omits provider and model", async (t) => {
  let command;
  let disposed;
  let modelsCalls = 0;
  const registrations = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/register")) {
      registrations.push(JSON.parse(options.body));
      return Response.json({
        channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: "test-token" },
        pairing: { url: "http://127.0.0.1:8787/pair?code=test" },
        project: { cwd: "D:\\work" },
        qrImageUrl: "http://127.0.0.1:8787/qr.svg",
      });
    }
    return Response.json({ commands: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  trackedApply({
    on(name, listener) {
      if (name === "agent/disposed") disposed = listener;
    },
    commands: { register(value) { command = value; } },
    apiProxy: {
      sessions: {
        async models({ payload }) {
          modelsCalls += 1;
          assert.equal(payload.sessionId, "dsh-session-without-options");
          return {
            result: {
              ok: true,
              value: {
                current: { provider: "deepseek", model: "deepseek-chat" },
                routable: true,
                groups: [{ id: "deepseek", name: "DeepSeek", models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] }],
                failures: [],
              },
            },
          };
        },
      },
    },
    logger: { warn() {} },
  });

  const agent = {
    session: { id: "dsh-session-without-options", header: { cwd: "D:\\work", title: "Untitled" } },
    options: {},
  };
  await command.handler({ agent });
  disposed({ agent });

  assert.equal(modelsCalls, 1);
  assert.deepEqual(registrations[0].modelDirectory.current, { provider: "deepseek", model: "deepseek-chat" });
});

test("/phone falls back to the host catalog and switches the held live agent when session lookup misses", async (t) => {
  let command;
  let disposed;
  let pollCount = 0;
  let finishResult;
  const commandResult = new Promise((resolve) => { finishResult = resolve; });
  const registrations = [];
  const agentHooks = new Map();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      registrations.push(JSON.parse(options.body));
      return Response.json({
        channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: "test-token" },
        pairing: { url: "http://127.0.0.1:8787/pair?code=test" },
        project: { cwd: "D:\\work" },
        qrImageUrl: "http://127.0.0.1:8787/qr.svg",
      });
    }
    if (target.includes("/poll")) {
      pollCount += 1;
      return Response.json({ commands: pollCount === 1 ? [{
        seq: 1,
        kind: "select-model",
        requestId: "model-request-1",
        selection: { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high" },
      }] : [] });
    }
    if (target.endsWith("/results")) {
      finishResult(JSON.parse(options.body).result);
      return Response.json({ accepted: true });
    }
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const missing = (rpcId) => ({
    rpcId,
    result: { ok: false, error: { code: "session-not-found", message: "live UI session is not in the API registry", details: {} } },
  });
  trackedApply({
    on(name, listener) {
      if (name === "agent/disposed") disposed = listener;
    },
    commands: { register(value) { command = value; } },
    apiProxy: {
      sessions: {
        async models({ rpcId }) { return missing(rpcId); },
        async selectModel({ rpcId }) { return missing(rpcId); },
      },
      llm: {
        async models({ rpcId }) {
          return {
            rpcId,
            result: {
              ok: true,
              value: {
                groups: [{
                  id: "deepseek-official",
                  name: "DeepSeek",
                  models: [{ id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", reasoning: { efforts: [{ id: "high", name: "High" }] } }],
                }],
                failures: [],
              },
            },
          };
        },
      },
    },
    llm: {
      async resolveCallConfig(selection) { return selection; },
    },
    logger: { warn() {} },
  });

  const agent = {
    session: {
      id: "dsh-live-ui-session",
      header: { cwd: "D:\\work", title: "Live UI session" },
      requestHeader() { return { config: { provider: "deepseek-official", model: "deepseek-v4-flash", reasoningEffort: "high" } }; },
    },
    options: {},
    ctx: {
      on(name, listener) {
        agentHooks.set(name, listener);
        return () => agentHooks.delete(name);
      },
    },
  };
  await command.handler({ agent });
  const result = await Promise.race([
    commandResult,
    new Promise((_, reject) => setTimeout(() => reject(new Error("model result timeout")), 2_000)),
  ]);
  disposed({ agent });

  assert.deepEqual(registrations[0].modelDirectory.current, {
    provider: "deepseek-official",
    model: "deepseek-v4-flash",
    reasoningEffort: "high",
  });
  assert.equal(registrations[0].modelDirectory.groups[0].models[0].id, "deepseek-v4-pro");
  assert.deepEqual(result, {
    ok: true,
    selected: { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high" },
  });
  const assembled = await agentHooks.get("system-prompt/assemble")({}, {}, async () => ({ variables: {} }));
  assert.deepEqual(assembled.variables, { provider: "deepseek-official", model: "deepseek-v4-pro" });
  const request = await agentHooks.get("agent/request")({}, async () => ({ provider: "old", model: "old", reasoningEffort: "low" }));
  assert.deepEqual(request, { provider: "deepseek-official", model: "deepseek-v4-pro", reasoningEffort: "high" });
});

test("DSH interaction frames are projected to this session only", () => {
  const questions = interactionRecord({
    rpcId: "rpc-1",
    payload: {
      type: "question/requested",
      sessionId: "dsh-session-a",
      questions: [{
        id: "mode",
        header: "Choose Mode",
        question: "Which storage?",
        options: [{ label: "SQLite", description: "single file" }, { label: "Postgres" }],
        multiSelect: true,
      }],
    },
  }, "dsh-session-a");
  assert.equal(questions.kind, "question-requested");
  assert.equal(questions.requestId, "rpc-1");
  assert.deepEqual(questions.questions[0].options, [
    { label: "SQLite", description: "single file" },
    { label: "Postgres" },
  ]);
  assert.equal(questions.questions[0].multiSelect, true);

  assert.equal(interactionRecord({ rpcId: "rpc-1", payload: { type: "question/requested", sessionId: "other", questions: [{ question: "x" }] } }, "dsh-session-a"), null);
  assert.equal(interactionRecord({ rpcId: "rpc-1", payload: { type: "session/event", sessionId: "dsh-session-a" } }, "dsh-session-a"), null);

  const approval = interactionRecord({
    rpcId: "rpc-2",
    payload: { type: "approval/requested", sessionId: "dsh-session-a", approvalId: "approval-1", toolName: "bash", reason: "network access", callId: "call-1" },
  }, "dsh-session-a");
  assert.deepEqual(approval, {
    kind: "approval-requested",
    requestId: "rpc-2",
    dshApprovalId: "approval-1",
    toolName: "bash",
    reason: "network access",
    callId: "call-1",
  });

  const resolved = interactionRecord({
    rpcId: "rpc-3",
    payload: { type: "question/resolved", sessionId: "dsh-session-a", questionRpcId: "rpc-1", outcome: "answered" },
  }, "dsh-session-a");
  assert.deepEqual(resolved, { kind: "question-resolved", requestId: "rpc-1", outcome: "answered" });
});

test("/phone relays a DSH question and approval to AgentBridge and answers them", async (t) => {
  let command;
  let disposed;
  const interactions = [];
  const results = [];
  const responded = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      return Response.json({
        channel: {
          id: "channel-1",
          pollPath: "/poll",
          eventsPath: "/events",
          interactionsPath: "/interactions",
          resultsPath: "/results",
          token: "test-token",
        },
        pairing: { url: "http://127.0.0.1:8787/pair?code=test" },
        project: { cwd: "D:\\work" },
        qrImageUrl: "http://127.0.0.1:8787/qr.svg",
      });
    }
    if (target.endsWith("/interactions")) {
      interactions.push(...JSON.parse(options.body).interactions);
      return Response.json({ handled: 1 });
    }
    if (target.includes("/poll")) {
      return Response.json({
        commands: polled
          ? []
          : [
            { seq: 1, kind: "answer-question", requestId: "bridge-question-1", rpcId: "rpc-question", answers: [{ id: "mode", selected: ["SQLite"] }] },
            { seq: 2, kind: "answer-approval", requestId: "bridge-approval-1", rpcId: "rpc-approval", dshApprovalId: "approval-1", outcome: "allowed-once" },
          ],
      });
    }
    if (target.endsWith("/results")) {
      results.push(JSON.parse(options.body));
      return Response.json({ accepted: true });
    }
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  let polled = false;

  trackedApply({
    on(name, listener) {
      if (name === "agent/disposed") disposed = listener;
    },
    commands: { register(value) { command = value; } },
    apiProxy: {
      sessions: {
        async models({ rpcId }) {
          return { rpcId, result: { ok: false, error: { code: "session-not-found", message: "no live UI session", details: {} } } };
        },
      },
      llm: {
        async models({ rpcId }) {
          return { rpcId, result: { ok: true, value: { groups: [{ id: "deepseek", name: "DeepSeek", models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] }], failures: [] } } };
        },
      },
      events: {
        async *mux(_request, signal) {
          await new Promise((resolve) => setTimeout(resolve, 30));
          yield {
            rpcId: "rpc-question",
            payload: {
              type: "question/requested",
              sessionId: "dsh-session-interactions",
              questions: [{ id: "mode", question: "Which storage?", options: [{ label: "SQLite" }] }],
            },
          };
          yield {
            rpcId: "rpc-approval",
            payload: { type: "approval/requested", sessionId: "dsh-session-interactions", approvalId: "approval-1", toolName: "bash" },
          };
          // A different conversation's question must never reach this bridge session.
          yield {
            rpcId: "rpc-foreign",
            payload: { type: "question/requested", sessionId: "another-session", questions: [{ id: "x", question: "foreign" }] },
          };
          await new Promise((resolve) => setTimeout(resolve, 120));
          // DSH's echo of an answer this phone already gave stays off the wire.
          yield {
            rpcId: "rpc-echo",
            payload: { type: "question/resolved", sessionId: "dsh-session-interactions", questionRpcId: "rpc-question", outcome: "answered" },
          };
          while (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 20));
        },
      },
      respond(message) {
        responded.push(message);
        return Promise.resolve({ accepted: true });
      },
    },
    llm: { async resolveCallConfig(selection) { return selection; } },
    logger: { warn() {} },
  });

  const agent = {
    session: { id: "dsh-session-interactions", header: { cwd: "D:\\work", title: "Live" }, requestHeader() { return { config: { provider: "deepseek", model: "deepseek-chat" } }; } },
    options: { provider: "deepseek", model: "deepseek-chat" },
    ctx: { on() { return () => {}; } },
  };
  await command.handler({ agent });
  polled = true;

  const deadline = Date.now() + 5_000;
  const settled = async () => interactions.length >= 2 && results.length >= 2 && responded.length >= 2;
  while (!settled() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 240));
  disposed({ agent });

  assert.deepEqual(interactions.map((record) => record.kind), ["question-requested", "approval-requested"]);
  assert.equal(interactions[0].questions[0].question, "Which storage?");
  assert.deepEqual(responded, [
    {
      type: "client-response",
      rpcId: "rpc-question",
      result: { ok: true, value: { sessionId: "dsh-session-interactions", answer: { answers: [{ id: "mode", selected: ["SQLite"] }] } } },
    },
    {
      type: "client-response",
      rpcId: "rpc-approval",
      result: { ok: true, value: { sessionId: "dsh-session-interactions", approvalId: "approval-1", outcome: "allowed-once" } },
    },
  ]);
  assert.deepEqual(results.map((entry) => entry.result), [{ ok: true }, { ok: true }]);
});

test("a create-session command opens a real DSH conversation and registers it against the phone's session", async (t) => {
  let command;
  let disposed;
  let pollCount = 0;
  let finishResult;
  const commandResult = new Promise((resolve) => { finishResult = resolve; });
  const registrations = [];
  const created = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      registrations.push(JSON.parse(options.body));
      return Response.json({
        created: true,
        sessionId: JSON.parse(options.body).bridgeSessionId,
        channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: "test-token" },
        project: { cwd: "D:\\work" },
      });
    }
    if (target.includes("/poll")) {
      pollCount += 1;
      return Response.json({ commands: pollCount === 1 ? [{
        seq: 1,
        kind: "create-session",
        requestId: "create-request-1",
        bridgeSessionId: "bs_pending_session",
        cwd: "D:\\projects\\new-app",
      }] : [] });
    }
    if (target.endsWith("/results")) {
      finishResult(JSON.parse(options.body).result);
      return Response.json({ accepted: true });
    }
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  trackedApply({
    on(name, listener) {
      if (name === "agent/disposed") disposed = listener;
    },
    commands: { register(value) { command = value; } },
    apiProxy: {
      sessions: {
        async models({ rpcId }) {
          return { rpcId, result: { ok: true, value: { current: { provider: "ds", model: "ds-chat" }, routable: true, groups: [], failures: [] } } };
        },
      },
    },
    agents: {
      async create(options) {
        created.push(options);
        return {
          agent: {
            session: { id: options.sessionId, header: { cwd: options.meta.cwd, title: "手机新建" } },
            options: { provider: "ds", model: "ds-chat" },
            followup() {},
            cancel() {},
          },
          dispose: async () => {},
        };
      },
    },
    logger: { warn() {} },
  });

  const carrier = {
    session: { id: "dsh-carrier-session", header: { cwd: "D:\\work", title: "Carrier" } },
    options: { provider: "ds", model: "ds-chat" },
  };
  await command.handler({ agent: carrier });
  const result = await Promise.race([
    commandResult,
    new Promise((_, reject) => setTimeout(() => reject(new Error("create result timeout")), 2_000)),
  ]);
  disposed({ agent: carrier });
  // The created conversation opened its own connection; close it too so the test
  // process has nothing left to poll.
  disposed({ agent: { session: { id: created[0].sessionId } } });

  assert.equal(created.length, 1);
  assert.equal(created[0].meta.cwd, "D:\\projects\\new-app");
  assert.match(created[0].sessionId, /^session-/);
  assert.deepEqual(created[0].agentOptions, { provider: "ds", model: "ds-chat" });
  // The new conversation registers against the session the phone already opened,
  // which is how the bridge binds it instead of minting a second pairing.
  assert.equal(registrations.at(-1).bridgeSessionId, "bs_pending_session");
  assert.equal(registrations.at(-1).sessionId, created[0].sessionId);
  assert.equal(result.ok, true);
  assert.equal(result.sessionId, created[0].sessionId);
});

test("a create-session command reports why the desktop build cannot create rather than failing silently", async (t) => {
  let command;
  let disposed;
  let pollCount = 0;
  let finishResult;
  const commandResult = new Promise((resolve) => { finishResult = resolve; });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      return Response.json({ channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: "t" }, project: { cwd: "D:\\work" } });
    }
    if (target.includes("/poll")) {
      pollCount += 1;
      return Response.json({ commands: pollCount === 1 ? [{
        seq: 1, kind: "create-session", requestId: "create-request-2", bridgeSessionId: "bs_pending", cwd: "D:\\work",
      }] : [] });
    }
    if (target.endsWith("/results")) {
      finishResult(JSON.parse(options.body).result);
      return Response.json({ accepted: true });
    }
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  trackedApply({
    on(name, listener) { if (name === "agent/disposed") disposed = listener; },
    commands: { register(value) { command = value; } },
    apiProxy: { sessions: { async models({ rpcId }) { return { rpcId, result: { ok: true, value: { current: null, groups: [], failures: [] } } }; } } },
    logger: { warn() {} },
  });

  const carrier = { session: { id: "dsh-carrier-session", header: { cwd: "D:\\work", title: "Carrier" } }, options: {} };
  await command.handler({ agent: carrier });
  const result = await Promise.race([
    commandResult,
    new Promise((_, reject) => setTimeout(() => reject(new Error("create result timeout")), 2_000)),
  ]);
  disposed({ agent: carrier });

  assert.equal(result.ok, false);
  assert.match(result.error, /ctx\.agents\.create/);
});
test("a bridge that forgot the channel makes the integration re-register instead of going quiet", async (t) => {
  let command;
  let disposed;
  const registrations = [];
  let pollCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      registrations.push(JSON.parse(options.body));
      return Response.json({
        channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: `token-${registrations.length}` },
        ...(registrations.length === 1 ? { pairing: { url: "http://127.0.0.1:8787/pair?code=x" }, project: { cwd: "D:\\work" } } : { reconnected: true, project: { cwd: "D:\\work" } }),
      });
    }
    if (target.includes("/poll")) {
      pollCount += 1;
      // The first channel is stale: exactly what a bridge restart looks like.
      if (pollCount === 1) return Response.json({ error: "Invalid DSH Desktop channel" }, { status: 401 });
      return Response.json({ commands: [] });
    }
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  trackedApply({
    on(name, listener) { if (name === "agent/disposed") disposed = listener; },
    commands: { register(value) { command = value; } },
    apiProxy: { sessions: { async models({ rpcId }) { return { rpcId, result: { ok: true, value: { current: { provider: "ds", model: "ds-chat" }, routable: true, groups: [], failures: [] } } }; } } },
    logger: { warn() {} },
  });

  const agent = { session: { id: "dsh-reconnect-session", header: { cwd: "D:\\work", title: "重连" } }, options: { provider: "ds", model: "ds-chat" } };
  await command.handler({ agent });

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && registrations.length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  disposed({ agent });

  assert.equal(registrations.length, 2, `expected a re-registration, got ${registrations.length}`);
  assert.equal(registrations[0].reconnect, undefined, "the first registration is not a reconnect");
  assert.equal(registrations[1].reconnect, true, "the reconnect has to be marked as such");
  assert.equal(registrations[1].sessionId, registrations[0].sessionId);
});

// Stopping the bridge by hand and starting it again is slower than the six attempts the
// integration used to allow, and every attempt costs a round-trip that tears the old
// channel down first. The conversation must still come back on its own afterwards.
test("a bridge that stays down for a while is still reconnected, without a /phone in between", async (t) => {
  const OUTAGE_ATTEMPTS = 9;
  let registrations = 0;
  let reconnectAttempts = 0;
  let pollCount = 0;
  const warnings = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      registrations += 1;
      const body = JSON.parse(options.body);
      if (body.reconnect === true) {
        reconnectAttempts += 1;
        // The bridge is still coming up: this is the window that used to be fatal.
        if (reconnectAttempts <= OUTAGE_ATTEMPTS) throw new Error("fetch failed");
      }
      return Response.json({
        channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: `token-${registrations}` },
        ...(body.reconnect === true ? { reconnected: true } : { pairing: { url: "http://127.0.0.1:8787/pair?code=x" } }),
        project: { cwd: "D:\\work" },
      });
    }
    if (target.includes("/poll")) {
      pollCount += 1;
      // Only the very first channel is stale: one bridge restart.
      if (pollCount === 1) return Response.json({ error: "Invalid DSH Desktop channel" }, { status: 401 });
      return Response.json({ commands: [] });
    }
    return Response.json({ accepted: true });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const connections = trackedConnections({
    on() {},
    commands: { register() {} },
    apiProxy: { sessions: { async models({ rpcId }) { return { rpcId, result: { ok: true, value: { current: { provider: "ds", model: "ds-chat" }, routable: true, groups: [], failures: [] } } }; } } },
    logger: { warn(message) { warnings.push(String(message)); } },
  }, { reconnectMinMs: 1, reconnectMaxMs: 2 });

  const agent = { session: { id: "dsh-long-outage", header: { cwd: "D:\\work", title: "长时间停机" } }, options: { provider: "ds", model: "ds-chat" } };
  await connections.connect(agent);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !warnings.some((line) => line.includes("reconnected"))) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const title = "长时间停机";
  connections.dispose(agent.session.id);

  assert.ok(reconnectAttempts > OUTAGE_ATTEMPTS, `expected the integration to keep retrying past ${OUTAGE_ATTEMPTS} failures, saw ${reconnectAttempts}`);
  assert.ok(
    warnings.some((line) => line.includes(`reconnected "${title}"`)),
    `expected a reconnected line, saw ${JSON.stringify(warnings)}`,
  );
  // A long outage must not fill the desktop log: one line per attempt, or every tenth.
  const attemptLines = warnings.filter((line) => line.includes("reconnect attempt"));
  assert.ok(attemptLines.length <= 3, `expected rate-limited reconnect logging, saw ${attemptLines.length} lines`);
});

// The desktop log used to fill with `event sync failed: Request body is too large`
// in a loop: one giant tool output wedged the 200-item batch behind itself, and every
// replay of that batch was refused again. The channel must keep making progress no
// matter how large one event is.
test("an oversized event is shrunken so the batch the bridge refuses never happens", async (t) => {
  const sent = [];
  let eventListener;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      return Response.json({ channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: "test-token" }, pairing: { url: "x" }, project: { cwd: "D:\\work" } });
    }
    if (target.includes("/events")) {
      sent.push(options.body);
      return Response.json({ accepted: true });
    }
    return Response.json({ commands: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const connections = trackedConnections({
    on(name, listener) { if (name === "session/event") eventListener = listener; },
    commands: { register() {} },
    apiProxy: { sessions: { async models({ rpcId }) { return { rpcId, result: { ok: true, value: { current: { provider: "ds", model: "ds-chat" }, routable: true, groups: [], failures: [] } } }; } } },
    logger: { warn() {} },
  });

  const agent = { session: { id: "dsh-oversized", header: { cwd: "D:\\work", title: "大事件" } }, options: { provider: "ds", model: "ds-chat" } };
  await connections.connect(agent);
  const session = { id: "dsh-oversized" };

  const giant = { type: "tool.completed", seq: 1, time: 0, data: { output: "x".repeat(1_000_000) } };
  eventListener(session, giant);
  eventListener(session, { type: "assistant/chunk", seq: 2, time: 0, data: { chunk: { type: "text-delta", text: "after the giant" } } });

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && sent.length < 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  connections.dispose(agent.session.id);

  assert.ok(sent.length >= 1, "the events were never delivered");
  const firstBatch = JSON.parse(sent[0]).events;
  const giantRecord = firstBatch.find((item) => item.event?.data?.output);
  assert.ok(giantRecord, "the giant event still arrives, in shrunken form");
  assert.ok(giantRecord.event.data.output.length < 5_000, `expected the giant string clipped, saw ${giantRecord.event.data.output.length} chars`);
  assert.ok(JSON.parse(sent[sent.length - 1]).events.some((item) => item.event?.data?.chunk?.text === "after the giant"), "the event after the giant still arrives in order");
  for (const body of sent) {
    assert.ok(body.length <= 448 * 1024 + 64, `a batch overran the bridge's limit: ${body.length}`);
  }
});

test("an oversized assistant message keeps its seq and reply text after stream data is dropped", async (t) => {
  const sent = [];
  let eventListener;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      return Response.json({ channel: { pollPath: "/poll", eventsPath: "/events", resultsPath: "/results", token: "test-token" }, pairing: { url: "x" }, project: { cwd: "D:\\work" } });
    }
    if (target.includes("/events")) {
      sent.push(options.body);
      return Response.json({ accepted: true });
    }
    return Response.json({ commands: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const connections = trackedConnections({
    on(name, listener) { if (name === "session/event") eventListener = listener; },
    commands: { register() {} },
    apiProxy: { sessions: { async models({ rpcId }) { return { rpcId, result: { ok: true, value: { current: { provider: "ds", model: "ds-chat" }, routable: true, groups: [], failures: [] } } }; } } },
    logger: { warn() {} },
  });

  const agent = { session: { id: "dsh-oversized-message", header: { cwd: "D:\\work", title: "最终回复" } }, options: { provider: "ds", model: "ds-chat" } };
  await connections.connect(agent);
  const session = { id: "dsh-oversized-message" };

  eventListener(session, {
    type: "assistant/message",
    seq: 276,
    time: 0,
    data: {
      turn: 1,
      step: 29,
      message: {
        role: "assistant",
        content: [
          { type: "reasoning", text: "r".repeat(100_000) },
          { type: "text", text: "final reply" },
        ],
      },
      stream: [{ dt: Array.from({ length: 150_000 }, (_, index) => index % 1000) }],
    },
  });
  eventListener(session, {
    type: "assistant/message",
    seq: 277,
    time: 0,
    data: {
      turn: 1,
      message: { role: "assistant", content: [{ type: "text", text: "stub reply" }] },
      blob: Array.from({ length: 150_000 }, (_, index) => index % 1000),
    },
  });

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && sent.length < 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  connections.dispose(agent.session.id);

  assert.ok(sent.length >= 1, "the events were never delivered");
  const records = JSON.parse(sent[0]).events;
  const finalRecord = records.find((item) => item.event?.seq === 276);
  assert.ok(finalRecord, "the oversized assistant message must keep its sequence number");
  assert.equal(finalRecord.event.type, "assistant/message");
  assert.equal(finalRecord.event.data.stream, undefined);
  assert.equal(finalRecord.event.data.message.content.find((block) => block.type === "text").text, "final reply");
  const stubRecord = records.find((item) => item.event?.seq === 277);
  assert.ok(stubRecord, "even the pathological fallback keeps its sequence number");
  assert.match(stubRecord.event.data.note, /事件过大/);
});

// A question card whose POST fails once used to be dropped forever: the desktop
// kept showing it, the phone showed nothing and could not select. It must be kept in
// a queue that survives even a reconnect, and delivered when the channel comes back.
test("a question card that fails to post is retried instead of dropped", async (t) => {
  let interactionsPosts = 0;
  const delivered = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/register")) {
      return Response.json({ channel: { pollPath: "/poll", eventsPath: "/events", interactionsPath: "/interactions", resultsPath: "/results", token: "test-token" }, pairing: { url: "x" }, project: { cwd: "D:\\work" } });
    }
    if (target.includes("/interactions")) {
      interactionsPosts += 1;
      if (interactionsPosts === 1) return Response.json({ error: "network blip" }, { status: 503 });
      delivered.push(JSON.parse(options.body).interactions[0]);
      return Response.json({ accepted: true });
    }
    return Response.json({ commands: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const connections = trackedConnections({
    on() {},
    commands: { register() {} },
    apiProxy: {
      sessions: { async models({ rpcId }) { return { rpcId, result: { ok: true, value: { current: { provider: "ds", model: "ds-chat" }, routable: true, groups: [], failures: [] } } }; } },
      events: {
        mux: async function* () {
          yield { rpcId: "rpc-question-1", payload: {
            sessionId: "dsh-question-card",
            type: "question/requested",
            questions: [{ id: "q1", question: "要继续吗？", options: [{ label: "继续" }, { label: "停止" }] }],
          } };
        },
      },
    },
    logger: { warn() {} },
  });

  const agent = { session: { id: "dsh-question-card", header: { cwd: "D:\\work", title: "提问" } }, options: { provider: "ds", model: "ds-chat" } };
  await connections.connect(agent);

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && delivered.length < 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  connections.dispose(agent.session.id);

  assert.equal(delivered.length, 1, `expected the card to be delivered after its retry, saw ${delivered.length}`);
  assert.equal(delivered[0].kind, "question-requested");
  assert.equal(delivered[0].questions.length, 1);
  assert.equal(interactionsPosts, 2, "the first attempt failed and the second succeeded");
});

test("/phone tells the user how to start the bridge when nothing is listening", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalOrigin = process.env.AGENTBRIDGE_ORIGIN;
  // Node's fetch wraps the socket error, exactly like a bridge that is not running.
  globalThis.fetch = async () => {
    const error = new TypeError("fetch failed");
    error.cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), { code: "ECONNREFUSED" });
    throw error;
  };
  delete process.env.AGENTBRIDGE_ORIGIN;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalOrigin === undefined) delete process.env.AGENTBRIDGE_ORIGIN;
    else process.env.AGENTBRIDGE_ORIGIN = originalOrigin;
  });

  let command;
  trackedApply({
    on() {},
    commands: { register(value) { command = value; } },
    apiProxy: { sessions: { async models() { throw new Error("unused"); } } },
    logger: { warn() {} },
  });

  const result = await command.handler({
    agent: { session: { id: "dsh-no-bridge", header: { cwd: "D:\\work", title: "Untitled" } }, options: {} },
  });

  assert.equal(result.kind, "error");
  // The point of the message: it must say the plugin loaded and name the missing
  // service, then hand over commands the user can paste as-is.
  assert.match(result.text, /插件本身已经加载/);
  assert.match(result.text, /http:\/\/127\.0\.0\.1:8788/);
  assert.match(result.text, /npx @chenacc\/agentbridge/);
  assert.match(result.text, /npm install -g @chenacc\/agentbridge/);
  assert.match(result.text, /AGENTBRIDGE_ORIGIN/);
});

test("/phone keeps the raw error when the bridge is up but rejects the request", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: "Invalid DSH Desktop pairing" }, { status: 400 });
  t.after(() => { globalThis.fetch = originalFetch; });

  let command;
  trackedApply({
    on() {},
    commands: { register(value) { command = value; } },
    apiProxy: { sessions: { async models() { throw new Error("unused"); } } },
    logger: { warn() {} },
  });

  const result = await command.handler({
    agent: { session: { id: "dsh-bridge-rejects", header: { cwd: "D:\\work", title: "Untitled" } }, options: {} },
  });

  assert.equal(result.kind, "error");
  // A live bridge that refuses is not a setup problem, so the setup guide must
  // not be shown — the message has to carry what the bridge actually said.
  assert.doesNotMatch(result.text, /npx @chenacc\/agentbridge/);
  assert.match(result.text, /Invalid DSH Desktop pairing|无法连接 AgentBridge/);
});

test("the plugin starts a local bridge when it loads and none is running", async (t) => {
  const realFetch = globalThis.fetch;
  const saved = {
    origin: process.env.AGENTBRIDGE_ORIGIN,
    port: process.env.AGENTBRIDGE_PORT,
    adminPort: process.env.AGENTBRIDGE_ADMIN_PORT,
    entry: process.env.AGENTBRIDGE_BRIDGE_ENTRY,
    noAutostart: process.env.AGENTBRIDGE_NO_AUTOSTART,
  };
  delete process.env.AGENTBRIDGE_NO_AUTOSTART;

  // A stand-in bridge: real HTTP on a real port, answering the one endpoint the
  // autostart path needs, and exiting on its own so the run leaves nothing bound.
  const publicPort = 19100 + Math.floor(Math.random() * 80);
  const adminPort = publicPort + 100;
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-autostart-"));
  const stub = path.join(dir, "server.mjs");
  await writeFile(stub, `
import { createServer } from "node:http";
const port = Number(process.env.AGENTBRIDGE_ADMIN_PORT);
createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(req.url === "/api/health" ? { ok: true } : { accepted: true }));
}).listen(port, "127.0.0.1");
setTimeout(() => process.exit(0), 20_000).unref();
`, "utf8");

  process.env.AGENTBRIDGE_ORIGIN = `http://127.0.0.1:${adminPort}`;
  process.env.AGENTBRIDGE_PORT = String(publicPort);
  process.env.AGENTBRIDGE_ADMIN_PORT = String(adminPort);
  process.env.AGENTBRIDGE_BRIDGE_ENTRY = stub;
  t.after(async () => {
    if (saved.origin === undefined) delete process.env.AGENTBRIDGE_ORIGIN;
    else process.env.AGENTBRIDGE_ORIGIN = saved.origin;
    if (saved.port === undefined) delete process.env.AGENTBRIDGE_PORT;
    else process.env.AGENTBRIDGE_PORT = saved.port;
    if (saved.adminPort === undefined) delete process.env.AGENTBRIDGE_ADMIN_PORT;
    else process.env.AGENTBRIDGE_ADMIN_PORT = saved.adminPort;
    if (saved.entry === undefined) delete process.env.AGENTBRIDGE_BRIDGE_ENTRY;
    else process.env.AGENTBRIDGE_BRIDGE_ENTRY = saved.entry;
    if (saved.noAutostart !== undefined) process.env.AGENTBRIDGE_NO_AUTOSTART = saved.noAutostart;
    globalThis.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  });

  // Loading the plugin is the whole trigger: no /phone, no user action.
  trackedApply({
    on() {},
    commands: { register() {} },
    apiProxy: { sessions: { async models() { throw new Error("unused"); } } },
    logger: { warn() {} },
  });

  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      const response = await realFetch(`http://127.0.0.1:${adminPort}/api/health`, { signal: AbortSignal.timeout(300) });
      ready = response.ok && (await response.json()).ok === true;
    } catch {
      // Not listening yet.
    }
  }

  assert.ok(ready, `expected the plugin to bring a bridge up on admin port ${adminPort}`);
});

test("a desktop restart re-attaches only the conversations the phone already paired", async (t) => {
  const registrations = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/api/local/dsh-desktop/expected")) {
      return Response.json({ providerSessionIds: ["dsh-restore-session"] });
    }
    if (target.endsWith("/register")) {
      registrations.push(JSON.parse(options.body));
      return Response.json({
        reconnected: true,
        session: { id: "bridge-session-1" },
        project: { cwd: "D:\\work" },
        channel: {
          id: "channel-1",
          token: "test-token",
          pollPath: "/api/local/dsh-desktop/channels/channel-1/poll",
          eventsPath: "/api/local/dsh-desktop/channels/channel-1/events",
          resultsPath: "/api/local/dsh-desktop/channels/channel-1/results",
        },
      });
    }
    return Response.json({ commands: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const paired = { session: { id: "dsh-restore-session", header: { cwd: "D:\\work", title: "Paired before the update" } }, options: {} };
  const unpaired = { session: { id: "dsh-never-paired-session", header: { cwd: "D:\\work", title: "Never paired" } }, options: {} };
  const connections = trackedConnections({
    on() {},
    apiProxy: {
      sessions: {
        async models() {
          return { result: { ok: false, error: { code: "session-not-found", message: "not in the UI registry" } } };
        },
      },
      llm: {
        async models() {
          return { result: { ok: true, value: { groups: [], failures: [] } } };
        },
      },
    },
    logger: { warn() {} },
    agents: { list: () => [paired, unpaired] },
  });
  t.after(() => connections.dispose("dsh-restore-session"));

  const restored = await connections.restoreKnownConversations();
  assert.equal(restored, 1);
  assert.equal(registrations.length, 1, "a never-paired conversation must not reach the bridge");
  assert.equal(registrations[0].sessionId, "dsh-restore-session");
  assert.equal(registrations[0].reconnect, true, "restoring must not consume a pairing code");
  assert.equal(registrations[0].existingOnly, true, "restoring must not mint a bridge session");

  // Restoring twice is a no-op: the conversation is already attached.
  const again = await connections.restoreKnownConversations();
  assert.equal(again, 0);
  assert.equal(registrations.length, 1);
});

test("opening a paired conversation later re-attaches it as it is created", async (t) => {
  const registrations = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith("/api/local/dsh-desktop/expected")) {
      return Response.json({ providerSessionIds: ["dsh-late-open-session"] });
    }
    if (target.endsWith("/register")) {
      registrations.push(JSON.parse(options.body));
      return Response.json({
        reconnected: true,
        session: { id: "bridge-session-2" },
        project: { cwd: "D:\\work" },
        channel: {
          id: "channel-2",
          token: "test-token",
          pollPath: "/api/local/dsh-desktop/channels/channel-2/poll",
          eventsPath: "/api/local/dsh-desktop/channels/channel-2/events",
          resultsPath: "/api/local/dsh-desktop/channels/channel-2/results",
        },
      });
    }
    return Response.json({ commands: [] });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  let created;
  const agent = { session: { id: "dsh-late-open-session", header: { cwd: "D:\\work", title: "Opened after the update" } }, options: {} };
  const connections = trackedConnections({
    on(name, listener) {
      if (name === "agent/created") created = listener;
    },
    apiProxy: {
      sessions: {
        async models() {
          return { result: { ok: false, error: { code: "session-not-found", message: "not in the UI registry" } } };
        },
      },
      llm: {
        async models() {
          return { result: { ok: true, value: { groups: [], failures: [] } } };
        },
      },
    },
    logger: { warn() {} },
    agents: { list: () => [] },
  });
  t.after(() => connections.dispose("dsh-late-open-session"));

  assert.equal(typeof created, "function", "the plugin must listen for reopened conversations");
  created({ agent });
  const deadline = Date.now() + 3_000;
  while (!registrations.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].sessionId, "dsh-late-open-session");
  assert.equal(registrations[0].reconnect, true);
  assert.equal(registrations[0].existingOnly, true);
});
