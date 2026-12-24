import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { apply } from "../integrations/dsh-phone/lib/index.js";

/**
 * A stand-in bridge that behaves like the real one where the remote switch cares:
 * it reports what address it advertises, whether it was autostarted, and it can be
 * asked to stop on loopback.
 */
const STUB = `
import { createServer } from "node:http";
const port = Number(process.env.AGENTBRIDGE_ADMIN_PORT);
const server = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/api/health") {
    return res.end(JSON.stringify({
      ok: true,
      pid: process.pid,
      advertisedOrigin: process.env.AGENTBRIDGE_PUBLIC_ORIGIN || "http://127.0.0.1:" + port,
      accessKeyRequired: Boolean(process.env.AGENTBRIDGE_ACCESS_KEY),
      autostart: process.env.AGENTBRIDGE_AUTOSTART === "1",
    }));
  }
  if (req.url === "/api/local/autostart/shutdown") {
    // The real bridge only accepts this with the token it was spawned with, so the
    // stub refuses anything else: a permissive stub would hide a broken handshake.
    if (req.headers["x-agentbridge-autostart"] !== process.env.AGENTBRIDGE_AUTOSTART_TOKEN) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: "Autostart token required" }));
    }
    res.end(JSON.stringify({ accepted: true }));
    setImmediate(() => { server.close(); process.exit(0); });
    return;
  }
  res.end(JSON.stringify({ ok: true }));
});
server.listen(port, "127.0.0.1");
setTimeout(() => process.exit(0), 30_000).unref();
`;

function context() {
  return {
    on() {},
    commands: { register() {} },
    apiProxy: { sessions: { async models() { throw new Error("unused"); } } },
    logger: { warn() {} },
  };
}

async function waitForHealth(port, predicate, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(500) });
      last = await response.json();
      if (predicate(last)) return last;
    } catch {
      // Bridge is mid-restart.
    }
  }
  throw new Error(`bridge never reached the expected state; last health was ${JSON.stringify(last)}`);
}

test("the plugin puts the bridge on the public address and keeps the access key on", async (t) => {
  const saved = {
    origin: process.env.AGENTBRIDGE_ORIGIN,
    port: process.env.AGENTBRIDGE_PORT,
    adminPort: process.env.AGENTBRIDGE_ADMIN_PORT,
    entry: process.env.AGENTBRIDGE_BRIDGE_ENTRY,
    dataDir: process.env.AGENTBRIDGE_DATA_DIR,
    tunnel: process.env.AGENTBRIDGE_TUNNEL_URL,
    noAutostart: process.env.AGENTBRIDGE_NO_AUTOSTART,
    noTunnel: process.env.AGENTBRIDGE_NO_TUNNEL,
  };
  delete process.env.AGENTBRIDGE_NO_AUTOSTART;
  delete process.env.AGENTBRIDGE_NO_TUNNEL;

  const port = 19300 + Math.floor(Math.random() * 80);
  const publicPort = port + 100;
  const adminPort = publicPort + 1;
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-remote-"));
  const stub = path.join(dir, "server.mjs");
  await writeFile(stub, STUB, "utf8");

  process.env.AGENTBRIDGE_ORIGIN = `http://127.0.0.1:${adminPort}`;
  process.env.AGENTBRIDGE_PORT = String(publicPort);
  process.env.AGENTBRIDGE_ADMIN_PORT = String(adminPort);
  process.env.AGENTBRIDGE_BRIDGE_ENTRY = stub;
  process.env.AGENTBRIDGE_DATA_DIR = path.join(dir, "state");
  process.env.AGENTBRIDGE_TUNNEL_URL = "https://first-tunnel.example";

  t.after(async () => {
    for (const [key, value] of Object.entries({
      AGENTBRIDGE_ORIGIN: saved.origin,
      AGENTBRIDGE_PORT: saved.port,
      AGENTBRIDGE_ADMIN_PORT: saved.adminPort,
      AGENTBRIDGE_BRIDGE_ENTRY: saved.entry,
      AGENTBRIDGE_DATA_DIR: saved.dataDir,
      AGENTBRIDGE_TUNNEL_URL: saved.tunnel,
      AGENTBRIDGE_NO_AUTOSTART: saved.noAutostart,
      AGENTBRIDGE_NO_TUNNEL: saved.noTunnel,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  });

  apply(context());

  const first = await waitForHealth(adminPort, (health) => health.advertisedOrigin === "https://first-tunnel.example");
  assert.equal(first.accessKeyRequired, true, "a public URL without the access key would be open to the internet");
  assert.equal(first.autostart, true);

  // A second load with a new address must move the bridge, which is the case a
  // desktop restart hits: the previous bridge is still running and healthy, but
  // it advertises an address that no longer exists.
  process.env.AGENTBRIDGE_TUNNEL_URL = "https://second-tunnel.example";
  apply(context());

  const second = await waitForHealth(adminPort, (health) => health.advertisedOrigin === "https://second-tunnel.example");
  assert.equal(second.accessKeyRequired, true);
  assert.equal(second.autostart, true);
});

test("a plugin load replaces its own bridge when the installed package version changed", async (t) => {
  const names = [
    "AGENTBRIDGE_ORIGIN",
    "AGENTBRIDGE_PORT",
    "AGENTBRIDGE_ADMIN_PORT",
    "AGENTBRIDGE_BRIDGE_ENTRY",
    "AGENTBRIDGE_DATA_DIR",
    "AGENTBRIDGE_TUNNEL_URL",
    "AGENTBRIDGE_NO_AUTOSTART",
    "AGENTBRIDGE_NO_TUNNEL",
    "AGENTBRIDGE_PUBLIC_ORIGIN",
    "AGENTBRIDGE_ACCESS_KEY",
  ];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.AGENTBRIDGE_NO_AUTOSTART;
  delete process.env.AGENTBRIDGE_PUBLIC_ORIGIN;
  delete process.env.AGENTBRIDGE_ACCESS_KEY;
  delete process.env.AGENTBRIDGE_TUNNEL_URL;
  process.env.AGENTBRIDGE_NO_TUNNEL = "1";

  const port = 19500 + Math.floor(Math.random() * 80);
  const publicPort = port + 100;
  const adminPort = publicPort + 1;
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-stale-"));
  const stub = path.join(dir, "src", "server.mjs");
  const dataDir = path.join(dir, "state");
  const token = "stale-bridge-token";
  await mkdir(path.dirname(stub), { recursive: true });
  await writeFile(stub, STUB, "utf8");
  // installedBridgeVersion() reads the manifest two levels above src/server.js.
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ version: "9.9.9" }), "utf8");
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, "autostart-token"), token, "utf8");

  process.env.AGENTBRIDGE_ORIGIN = `http://127.0.0.1:${adminPort}`;
  process.env.AGENTBRIDGE_PORT = String(publicPort);
  process.env.AGENTBRIDGE_ADMIN_PORT = String(adminPort);
  process.env.AGENTBRIDGE_BRIDGE_ENTRY = stub;
  process.env.AGENTBRIDGE_DATA_DIR = dataDir;

  const oldBridge = spawn(process.execPath, [stub], {
    env: {
      ...process.env,
      AGENTBRIDGE_ADMIN_PORT: String(adminPort),
      AGENTBRIDGE_AUTOSTART: "1",
      AGENTBRIDGE_AUTOSTART_TOKEN: token,
    },
    stdio: "ignore",
  });
  let newPid = null;
  t.after(async () => {
    try { oldBridge.kill(); } catch {}
    if (newPid) {
      try { process.kill(newPid); } catch {}
    }
    await rm(dir, { recursive: true, force: true });
  });

  const before = await waitForHealth(adminPort, (health) => Number.isInteger(health.pid));
  apply(context());
  const after = await waitForHealth(adminPort, (health) => Number.isInteger(health.pid) && health.pid !== before.pid);
  newPid = after.pid;
  assert.notEqual(after.pid, before.pid, "the plugin must replace the old bridge process, not keep reusing it");
});
