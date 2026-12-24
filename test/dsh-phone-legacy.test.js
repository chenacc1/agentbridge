import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearLegacyBridge } from "../integrations/dsh-phone/lib/index.js";

function saveEnv() {
  const names = ["AGENTBRIDGE_PORT", "AGENTBRIDGE_ADMIN_PORT", "AGENTBRIDGE_DATA_DIR", "AGENTBRIDGE_ORIGIN"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  return () => {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  };
}

async function startLegacyServer({ token, active = false, autostart = true, newShape = false }) {
  let shutdowns = 0;
  const server = createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/api/health") {
      return reply(200, {
        ok: true,
        advertisedOrigin: `http://127.0.0.1:${server.address().port}`,
        autostart,
        ...(newShape
          ? { ports: { public: server.address().port, admin: server.address().port + 1 } }
          : {}),
      });
    }
    if (req.method === "POST" && req.url === "/api/local/autostart/shutdown") {
      shutdowns += 1;
      if (req.headers["x-agentbridge-autostart"] !== token) {
        return reply(401, { error: "bad token" });
      }
      if (active) return reply(409, { error: "an Agent turn is still running" });
      reply(202, { accepted: true });
      setTimeout(() => {
        server.closeAllConnections?.();
        server.close();
      }, 30);
      return;
    }
    reply(404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, port: server.address().port, shutdowns: () => shutdowns };
}

async function withLegacyEnv(t, port, dataDir) {
  const restore = saveEnv();
  process.env.AGENTBRIDGE_PORT = String(port);
  process.env.AGENTBRIDGE_ADMIN_PORT = String(port + 1);
  process.env.AGENTBRIDGE_DATA_DIR = dataDir;
  delete process.env.AGENTBRIDGE_ORIGIN;
  t.after(restore);
}

test("a new plugin stops an idle bridge left behind by the old plugin", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "legacy-bridge-stop-"));
  const token = "legacy-autostart-token";
  await writeFile(path.join(dir, "autostart-token"), token, "utf8");
  const legacy = await startLegacyServer({ token });
  await withLegacyEnv(t, legacy.port, dir);
  t.after(async () => {
    legacy.server.closeAllConnections?.();
    await new Promise((resolve) => legacy.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const logs = [];
  const cleared = await clearLegacyBridge((message) => logs.push(message));

  assert.equal(cleared, true);
  assert.equal(legacy.shutdowns(), 1);
  assert.match(logs.join("\n"), /stopping an older bridge/);
});

test("a legacy bridge with a running turn is left alone and blocks the new start", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "legacy-bridge-busy-"));
  const token = "legacy-autostart-token";
  await writeFile(path.join(dir, "autostart-token"), token, "utf8");
  const legacy = await startLegacyServer({ token, active: true });
  await withLegacyEnv(t, legacy.port, dir);
  t.after(async () => {
    legacy.server.closeAllConnections?.();
    await new Promise((resolve) => legacy.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const logs = [];
  const cleared = await clearLegacyBridge((message) => logs.push(message));

  assert.equal(cleared, false);
  assert.equal(legacy.shutdowns(), 1);
  assert.match(logs.join("\n"), /still running/);
});

test("a manually started old bridge is never stopped automatically", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "legacy-bridge-manual-"));
  const token = "legacy-autostart-token";
  await writeFile(path.join(dir, "autostart-token"), token, "utf8");
  const legacy = await startLegacyServer({ token, autostart: false });
  await withLegacyEnv(t, legacy.port, dir);
  t.after(async () => {
    legacy.server.closeAllConnections?.();
    await new Promise((resolve) => legacy.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const logs = [];
  const cleared = await clearLegacyBridge((message) => logs.push(message));

  assert.equal(cleared, false);
  assert.equal(legacy.shutdowns(), 0);
  assert.match(logs.join("\n"), /was not started by the plugin/);
});

test("a new split-listener bridge on the public port is not mistaken for a legacy one", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "legacy-bridge-new-shape-"));
  const token = "legacy-autostart-token";
  await writeFile(path.join(dir, "autostart-token"), token, "utf8");
  const newer = await startLegacyServer({ token, newShape: true });
  await withLegacyEnv(t, newer.port, dir);
  t.after(async () => {
    newer.server.closeAllConnections?.();
    await new Promise((resolve) => newer.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  const logs = [];
  const cleared = await clearLegacyBridge((message) => logs.push(message));

  assert.equal(cleared, false);
  assert.equal(newer.shutdowns(), 0);
  assert.match(logs.join("\n"), /newer bridge/);
});
