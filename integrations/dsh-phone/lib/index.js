import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ApprovalBroker } from "./approval-broker.js";

/**
 * The tunnel and path-selection machinery lives in the bridge package, because
 * the CLI needs exactly the same thing — `agentbridge phone` has to publish an
 * address too, on whichever network path suits this machine.
 *
 * Loaded lazily rather than at module scope: inside this repository the plugin
 * sits in the bridge package's own tree with no `node_modules` entry to resolve,
 * and a top-level await there would make the module impossible to even import
 * (which is what the release check does). The published package always carries
 * the dependency, so the relative fallback only runs for development and tests.
 */
const lazyModules = new Map();
function loadModule(specifier, fallback) {
  const cached = lazyModules.get(specifier);
  if (cached) return cached;
  const loading = (async () => {
    try {
      return await import(specifier);
    } catch {
      return await import(fallback);
    }
  })();
  lazyModules.set(specifier, loading);
  return loading;
}

async function tunnel() {
  return loadModule("@chenacc/agentbridge/tunnel", "../../../src/tunnel.js");
}

async function remote() {
  return loadModule("@chenacc/agentbridge/remote", "../../../src/remote.js");
}

const name = "agentbridge-dsh-phone";
// `agents` is not optional: creating a conversation from the phone asks the agent
// service to open one, and touching a service that was not injected throws
// `cannot get property "agents" without inject` — which is what the phone showed
// as a failed "新建对话" instead of the friendly message below.
//
// `apiProxy` is deliberately NOT in this list. It was a 0.1.x desktop service and
// DSH 0.2.x no longer provides it — a required entry for a service that does not
// exist keeps the whole plugin "pending (waiting for service: apiProxy)" forever,
// so `/phone` never registers. It is read through `ctx.get()`, which returns
// undefined instead of throwing, and the features that need it degrade with a
// message rather than blocking the entire plugin.
const inject = ["commands", "llm", "agents"];

/** DSH's permission presets, read the same defensive way as `apiProxy`. */
function permissionServiceOf(ctx) {
  try {
    const provided = ctx.get?.("permissionPresets");
    if (provided) return provided;
  } catch {
    // No service store on this context.
  }
  try {
    return ctx.permissionPresets ?? null;
  } catch {
    return null;
  }
}

/** The 0.1.x desktop RPC bridge, when this host still has one. */
function apiProxyOf(ctx) {
  // `ctx.get` reads the service store without an inject requirement and returns
  // undefined when nothing provides it. The property fallback keeps plain-object
  // contexts (tests, and any host that hands a bare object) working, while the
  // catch absorbs cordis' `cannot get property "apiProxy" without inject`.
  try {
    const provided = ctx.get?.("apiProxy");
    if (provided) return provided;
  } catch {
    // No service store on this context.
  }
  try {
    return ctx.apiProxy ?? null;
  } catch {
    return null;
  }
}
const DEFAULT_PUBLIC_PORT = 8787;
const POLL_DELAY_MS = 800;
const EVENT_BATCH_DELAY_MS = 120;
const APPROVAL_PREFIX = "approval:";
// The bridge accepts at most 1 MB per /events POST (readJson limit), and this batch
// carries a JSON wrapper on top of the events. 448 KB leaves headroom, and it is also
// the cap for a single shrunken event, so one giant tool output can never wedge the
// queue behind a batch the bridge would refuse.
const EVENT_POST_BUDGET_BYTES = 448 * 1024;
const EVENT_MAX_ITEMS = 200;
const EVENT_EVENT_BUDGET_BYTES = 384 * 1024;
// A string longer than this in one event is clipped before it crosses the wire: the
// phone renders a summary of tool output, not a faithful copy, and a clipped giant is
// better than a batch that the bridge rejects.
const EVENT_STRING_CLIP = 2_048;
// Bumped whenever the integration gains something the phone relies on. The bridge
// compares it with the version it needs, because this file is *copied* into the DSH
// profile: changing the repository does nothing until install:dsh-phone runs again.
const INTEGRATION_VERSION = 7;
// Reconnect pacing. The first attempt is immediate (a bridge restart is usually already
// over by the time the next poll fails), then it backs off to `RECONNECT_MAX_MS`.
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function textFromError(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether the bridge was simply not there.
 *
 * The distinction matters for the message the user sees: a refused connection
 * means the plugin loaded fine and only the local bridge is missing, which is a
 * setup step — while a 401 from a live bridge is a different problem entirely.
 */
function isBridgeAbsent(error) {
  const cause = error && typeof error === "object" ? error.cause?.code ?? "" : "";
  return /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT|fetch failed|socket hang up/i
    .test(`${textFromError(error)} ${cause}`);
}

/** The setup steps a user needs when /phone finds nothing listening. */
function bridgeSetupText(origin) {
  return [
    `无法连接 AgentBridge 桥（${origin}）。插件本身已经加载，缺的是电脑上这个本地服务。`,
    "",
    "手动起桥只要一条命令：",
    "npx @chenacc/agentbridge",
    "",
    "想长期使用就装成全局命令：",
    "npm install -g @chenacc/agentbridge",
    "agentbridge phone --agent claude",
    "",
    `桥启动后再敲一次 /phone。桥不在默认端口的话，先设置环境变量 AGENTBRIDGE_ORIGIN，再重启 DSH Desktop。`,
  ].join("\n");
}

const BRIDGE_PACKAGE = "@chenacc/agentbridge";
// Long enough for a detached server to bind its port on a slow disk, short
// enough that /phone still reads as a command rather than a hang.
const AUTOSTART_TIMEOUT_MS = 8_000;

/**
 * Where the bridge's server entry lives on this machine, if it is installed.
 *
 * The plugin ships `@chenacc/agentbridge` as a dependency, so the normal answer
 * comes from module resolution next to this file. `AGENTBRIDGE_BRIDGE_ENTRY`
 * exists for tests and for unusual installs.
 *
 * Resolution goes through `createRequire` first on purpose: `import.meta.resolve`
 * only exists from Node 20.6, and the Electron runtime DSH Desktop loads plugins
 * in can be older than that — an unresolvable answer there fails silently and
 * looks exactly like "no bridge installed".
 *
 * The resolved manifest must live under a `node_modules` directory: without that
 * check, Node's package self-reference resolves this repository's own root
 * package as `@chenacc/agentbridge`, so a development checkout would start a
 * second bridge from the source tree and steal port 8787 from the developer.
 */
function bridgeServerEntry() {
  if (process.env.AGENTBRIDGE_BRIDGE_ENTRY) return process.env.AGENTBRIDGE_BRIDGE_ENTRY;

  const candidates = [];
  try {
    candidates.push(createRequire(import.meta.url).resolve(`${BRIDGE_PACKAGE}/package.json`));
  } catch {
    // Not installed next to the plugin: fall through to the ESM resolver.
  }
  try {
    if (typeof import.meta.resolve === "function") {
      candidates.push(fileURLToPath(import.meta.resolve(`${BRIDGE_PACKAGE}/package.json`)));
    }
  } catch {
    // No ESM resolver either: the dependency is simply absent.
  }

  for (const manifest of candidates) {
    if (!manifest.split(path.sep).includes("node_modules")) continue;
    const entry = path.join(path.dirname(manifest), "src", "server.js");
    if (existsSync(entry)) return entry;
  }
  return null;
}

async function bridgeHealth(origin) {
  try {
    const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1200) });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    return body?.ok === true ? body : null;
  } catch {
    return null;
  }
}

async function bridgeIsReady(origin) {
  return (await bridgeHealth(origin)) !== null;
}

/**
 * The version of the bridge package now on disk.
 *
 * The plugin starts the bridge as a detached process, so replacing the package
 * while DSH stays open — or restarting DSH, which keeps an already-healthy child —
 * used to leave the old code running indefinitely. That is how a fixed QR opening
 * path kept flashing terminal windows after the package said it was fixed.
 */
function installedBridgeVersion() {
  const entry = bridgeServerEntry();
  if (!entry) return null;
  try {
    const manifest = path.join(path.dirname(path.dirname(entry)), "package.json");
    const version = JSON.parse(readFileSync(manifest, "utf8")).version;
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

function publicPort() {
  const parsed = Number.parseInt(process.env.AGENTBRIDGE_PORT ?? String(DEFAULT_PUBLIC_PORT), 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65535 ? parsed : DEFAULT_PUBLIC_PORT;
}

function adminPort() {
  const fallback = publicPort() + 1;
  const parsed = Number.parseInt(process.env.AGENTBRIDGE_ADMIN_PORT ?? String(fallback), 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65535 ? parsed : fallback;
}

/** Where the plugin itself talks to the bridge. Always loopback, admin listener. */
function localOrigin() {
  if (process.env.AGENTBRIDGE_ORIGIN) {
    const configured = String(process.env.AGENTBRIDGE_ORIGIN).replace(/\/$/, "");
    try {
      // Compatibility: older releases documented AGENTBRIDGE_ORIGIN as the
      // public port. With split listeners that is no longer the admin API.
      if (new URL(configured).port === String(publicPort())) return `http://127.0.0.1:${adminPort()}`;
    } catch {
      // Keep the configured value and let health-check logging explain it.
    }
    return configured;
  }
  return `http://127.0.0.1:${adminPort()}`;
}

/**
 * Whether this process may start a bridge at all.
 *
 * A unit test must never spawn a server: node:test sets NODE_TEST_CONTEXT, and a
 * bridge started there would bind a real port and outlive the run. An explicit
 * AGENTBRIDGE_BRIDGE_ENTRY is the single way to opt back in, which is what the
 * autostart test relies on.
 */
function autoStartAllowed() {
  if (process.env.AGENTBRIDGE_NO_AUTOSTART === "1") return false;
  if (process.env.AGENTBRIDGE_BRIDGE_ENTRY) return true;
  return process.env.NODE_TEST_CONTEXT === undefined;
}

/**
 * Start the local bridge and wait until it answers.
 *
 * Returns true only once the health check passes, so the caller retries the real
 * registration instead of trusting that a spawn means a working server. Failures
 * stay quiet for the user (they get the manual steps either way) but each one is
 * reported through `log`, because "nothing happened" is the hardest thing to
 * diagnose from the outside.
 */
async function startBridge(origin, log = () => {}, extraEnv = {}) {
  const health = await bridgeHealth(origin);
  if (health) {
    const replaced = await replaceStaleBridge(origin, health, log);
    if (!replaced || await bridgeIsReady(origin)) return true;
  }
  if (!autoStartAllowed()) {
    log("auto-start disabled for this process");
    return false;
  }
  const entry = bridgeServerEntry();
  if (!entry || !existsSync(entry)) {
    log(`auto-start skipped: ${BRIDGE_PACKAGE} is not resolvable from the plugin install`);
    return false;
  }

  try {
    new URL(origin);
  } catch {
    log(`auto-start skipped: ${origin} is not a usable origin`);
    return false;
  }

  if (!(await clearLegacyBridge(log))) return false;

  const dataDir = process.env.AGENTBRIDGE_DATA_DIR || path.join(homedir(), ".agentbridge");
  const env = {
    ...process.env,
    AGENTBRIDGE_PORT: String(publicPort()),
    AGENTBRIDGE_ADMIN_PORT: String(adminPort()),
    AGENTBRIDGE_DATA_DIR: dataDir,
    // Marks this child as the plugin's own, so a later launch may stop it to pick
    // up a new address. A bridge the user started by hand never gets this flag.
    AGENTBRIDGE_AUTOSTART: "1",
    // The bridge only accepts a restart request carrying this token, which is how
    // the advertised address changes once a tunnel exists.
    AGENTBRIDGE_AUTOSTART_TOKEN: (await tunnel()).ensureAutostartToken(dataDir),
    ...extraEnv,
  };
  // Under Electron `process.execPath` is DSH Desktop itself, not node: launching
  // it with a .js path starts the app again and no server ever binds. Electron
  // ships a Node runtime behind ELECTRON_RUN_AS_NODE, which is exactly this.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";

  // Keep the child's own output: when a spawned bridge dies, its stderr is the
  // only place that says why (port in use, missing module, bad config).
  let logFd = "ignore";
  try {
    const logDir = path.join(dataDir, "logs");
    mkdirSync(logDir, { recursive: true });
    logFd = openSync(path.join(logDir, "autostart.log"), "a");
  } catch {
    // No writable data dir: run without output capture rather than not at all.
  }

  try {
    // Loaded lazily: the plugin normally runs with a bridge already up, so the
    // child-process machinery is dead weight on the common path.
    const { spawn } = await import("node:child_process");
    const child = spawn(process.execPath, [entry], {
      // State gets its own directory: the bridge writes sessions, pairings and
      // logs under AGENTBRIDGE_DATA_DIR, and dropping that inside the DSH data
      // directory would mix two products' state in one place. The working
      // directory stays the user's home so the bridge's default project is not
      // some internal folder.
      cwd: homedir(),
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
      env,
    });
    child.unref();
  } catch (error) {
    log(`auto-start failed to spawn ${entry}: ${textFromError(error)}`);
    return false;
  } finally {
    if (typeof logFd === "number") {
      try {
        closeSync(logFd);
      } catch {
        // The child holds its own duplicate; nothing to recover here.
      }
    }
  }

  const deadline = Date.now() + AUTOSTART_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (await bridgeIsReady(origin)) return true;
  }
  log(`auto-start timed out: spawned ${entry} but ${origin} never answered`);
  return false;
}

const TUNNEL_TIMEOUT_MS = 40_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

/**
 * Whether this process may put the bridge on the public internet.
 *
 * Same reasoning as `autoStartAllowed`: a test run must not create a public
 * tunnel to the developer's machine. Both escape hatches that name an explicit
 * address are honoured, because those are values, not side effects.
 */
function remoteAllowed() {
  if (process.env.AGENTBRIDGE_NO_TUNNEL === "1") return false;
  if (!autoStartAllowed()) return false;
  if (process.env.AGENTBRIDGE_PUBLIC_ORIGIN || process.env.AGENTBRIDGE_TUNNEL_URL) return true;
  return process.env.NODE_TEST_CONTEXT === undefined;
}

function bridgeDataDir() {
  return process.env.AGENTBRIDGE_DATA_DIR || path.join(homedir(), ".agentbridge");
}

/**
 * The address the QR code should carry, and the key that unlocks it.
 *
 * The decision itself lives in the bridge package (`@chenacc/agentbridge/remote`)
 * so the CLI's `/phone` and this plugin cannot drift apart: one order of
 * providers, one place that knows about Funnel, Tailscale and ZeroTier.
 * Returns null when the machine should stay on the LAN — an explicit opt-out or
 * nothing that could be brought up — and that is logged, never thrown.
 */
async function resolveRemoteOrigin(log, forcedMode = null) {
  const { resolveRemote } = await remote();
  const env = forcedMode ? { ...process.env, AGENTBRIDGE_REMOTE: forcedMode } : process.env;
  const decided = await resolveRemote({ env, dataDir: bridgeDataDir(), port: String(publicPort()), log });
  if (!decided) return null;
  return { ...decided, how: decided.detail ?? decided.provider };
}

/** Whether an origin is a local/private address rather than a public tunnel. */
function isPrivateOrigin(origin) {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost"
      || host === "127.0.0.1"
      || /^10\./.test(host)
      || /^192\.168\./.test(host)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
  } catch {
    return false;
  }
}

function localOnlyEnv() {
  // clear() is not available for an inherited environment, but an empty value
  // makes the bridge ignore each inherited public-address setting.
  return {
    AGENTBRIDGE_PUBLIC_ORIGIN: "",
    AGENTBRIDGE_REMOTE_PROVIDER: "",
    AGENTBRIDGE_ACCESS_KEY: "",
  };
}

/**
 * Ask a bridge the plugin started to stop, so it can be respawned with a new
 * address. A bridge the user launched themselves is never touched: the health
 * endpoint reports whether it was autostarted, and only that flag authorises this.
 */
async function stopBridge(origin, log) {
  const { readAutostartToken } = await tunnel();
  const token = readAutostartToken(bridgeDataDir());
  if (!token) {
    log("cannot restart the bridge: its autostart token is missing");
    return false;
  }
  let response;
  try {
    response = await fetch(`${origin}/api/local/autostart/shutdown`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-agentbridge-autostart": token },
      body: "{}",
      signal: AbortSignal.timeout(5_000),
    });
  } catch (error) {
    log(`could not ask the bridge to stop: ${textFromError(error)}`);
    return false;
  }
  if (response.status === 409) {
    const body = await response.json().catch(() => ({}));
    log(`the bridge is staying on its current address: ${body?.error ?? "an Agent turn is still running"}`);
    return false;
  }
  if (!response.ok) {
    log(`the bridge refused to stop (${response.status})`);
    return false;
  }
  const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!(await bridgeIsReady(origin))) return true;
  }
  log("the bridge accepted the stop request but is still listening");
  return false;
}

/**
 * Replace a bridge this plugin started when its build is behind the installed package.
 *
 * A bridge the user launched themselves is never touched: only `autostart: true`
 * authorises a restart. An active Agent turn also keeps the running bridge —
 * `stopBridge` returns false on 409, so the turn is never cut in half.
 */
async function replaceStaleBridge(origin, health, log) {
  const installed = installedBridgeVersion();
  if (!installed) return false;
  const running = typeof health.version === "string" && health.version ? health.version : null;
  if (running === installed) return false;
  if (health.autostart !== true) {
    log(
      `a bridge at ${origin} is running ${running ?? "code of unknown version"}; `
      + `the installed bridge is ${installed}, but the running one was not started by the plugin, so it is left alone`,
    );
    return false;
  }
  log(`restarting the plugin's bridge at ${origin} to load ${installed} (running ${running ?? "an older build"})`);
  if (!(await stopBridge(origin, log))) return false;
  // The shutdown response is sent before the listening socket finishes closing.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return true;
}

/**
 * Stop the bridge left behind by a pre-split-listener version.
 *
 * Before 0.3.0, the plugin started the bridge on the public port and treated
 * that same port as its admin endpoint. Restarting DSH Desktop reloads the
 * plugin but does not stop that detached process. The new plugin then tries to
 * start a bridge that also listens on the public port and fails with
 * EADDRINUSE, leaving the admin port (8788) empty.
 *
 * Only an idle bridge that says it was autostarted by the plugin is stopped.
 * A manually launched bridge, or one with a running Agent turn, is left alone;
 * the caller logs the reason and does not try to spawn a second bridge.
 */
async function clearLegacyBridge(log = () => {}) {
  const legacyOrigin = `http://127.0.0.1:${publicPort()}`;
  if (legacyOrigin === localOrigin()) return true;
  const health = await bridgeHealth(legacyOrigin);
  if (!health) return true;
  // New bridges publish both listener ports. Do not mistake a half-started
  // split-listener bridge for the old single-port shape.
  if (health.ports?.public || health.ports?.admin) {
    log("a newer bridge is already answering on the public port; leaving it alone");
    return false;
  }
  if (typeof health.advertisedOrigin !== "string") return true;
  if (health.autostart !== true) {
    log(`an older bridge on ${legacyOrigin} was not started by the plugin; stop it before retrying`);
    return false;
  }
  log(`stopping an older bridge on ${legacyOrigin} before starting the split-listener bridge`);
  const stopped = await stopBridge(legacyOrigin, log);
  if (!stopped) return false;
  // The shutdown response is sent before the listening socket finishes closing.
  // Leave a short gap so the replacement's bind does not race the old socket.
  await new Promise((resolve) => setTimeout(resolve, 300));
  return true;
}

function remoteEnv(remote) {
  return {
    AGENTBRIDGE_PUBLIC_ORIGIN: remote.origin,
    // Lets /api/health and the bridge log name the path that won.
    AGENTBRIDGE_REMOTE_PROVIDER: remote.provider ?? "remote",
    ...(remote.accessKey ? { AGENTBRIDGE_ACCESS_KEY: remote.accessKey } : {}),
  };
}

/**
 * Bring the bridge up in the best mode available, without blocking DSH startup.
 *
 * A bridge on loopback is useful within a second (same Wi-Fi works), while a
 * public address needs a tunnel, which takes longer and needs cloudflared. So the
 * local bridge always goes first and the public address is applied right after by
 * restarting that same child — a restart the phone barely notices, because
 * sessions, devices and the access key all live on disk.
 */
async function bringUpBridge(log) {
  const origin = localOrigin();
  await startBridge(origin, log);
  if (!remoteAllowed()) return;
  await applyRemoteAddress(origin, log);
}

/**
 * Try to move the running bridge onto the resolved address.
 *
 * Returns "done" when the advertised address is already right or was just set,
 * and otherwise names the reason, which is what `/phone` explains to the user
 * (a stray bridge on the port, no usable path, a stop that was refused). There is
 * deliberately no background retry: the decision costs a tunnel, and a loop that
 * keeps opening them would be worse than a stale address the user can fix by
 * restarting the desktop.
 */
async function applyRemoteAddress(origin, log, forcedMode = null) {
  const health = await bridgeHealth(origin);
  if (!health) {
    if (!forcedMode) return "no-bridge"; // startBridge already logged why nothing came up.
    const remote = forcedMode === "lan" ? null : await resolveRemoteOrigin(log, forcedMode);
    if (forcedMode !== "lan" && !remote) return "no-path";
    const extraEnv = forcedMode === "lan" ? localOnlyEnv() : remoteEnv(remote);
    if (await startBridge(origin, log, extraEnv)) {
      log(forcedMode === "lan" ? "remote mode cleared: using this Wi-Fi only" : `remote mode ready: ${remote.origin} (via ${remote.how})`);
      return "done";
    }
    return "start-failed";
  }

  const remote = forcedMode === "lan" ? null : await resolveRemoteOrigin(log, forcedMode);
  if (forcedMode !== "lan" && !remote) return "no-path";
  const alreadyLocal = forcedMode === "lan" && !health.remoteProvider && isPrivateOrigin(health.advertisedOrigin);
  const alreadyRemote = forcedMode !== "lan"
    && health.advertisedOrigin === remote.origin
    && (!remote.accessKey || health.accessKeyRequired === true);
  if (alreadyLocal || alreadyRemote) return "done";
  if (health.autostart !== true) {
    log(
      `the bridge already running at ${origin} was not started by this plugin, so its address cannot be changed. `
      + `Stop it (or close it and restart DSH Desktop) to switch${remote ? ` to ${remote.origin}` : " it"}.`,
    );
    return "foreign-bridge";
  }
  if (!(await stopBridge(origin, log))) return "stop-failed";
  if (forcedMode === "lan") {
    if (await startBridge(origin, log, localOnlyEnv())) {
      log("remote mode cleared: using this Wi-Fi only");
      return "done";
    }
    log("the bridge did not come up without a public address, restarting it with the previous setup");
    await startBridge(origin, log);
    return "start-failed";
  }
  if (await startBridge(origin, log, remoteEnv(remote))) {
    log(`remote mode ready: ${remote.origin} (via ${remote.how})`);
    return "done";
  }
  log("the bridge did not come up with the public address, restarting it on this Wi-Fi only");
  await startBridge(origin, log);
  return "start-failed";
}

/**
 * Ask the user which currently usable path /phone should use.
 *
 * The probe itself never creates a tunnel or downloads cloudflared. A Funnel
 * that is not enabled yet is shown with "需先开启"; selecting it returns setup
 * guidance instead of switching. Other paths that need setup (an unconfigured
 * named tunnel, a missing cloudflared) are left out. The LAN is always included.
 */
async function chooseRemoteMode(ctx, agent, signal, log) {
  const userQuestions = typeof ctx.get === "function" ? ctx.get("userQuestions") : ctx.userQuestions;
  if (!userQuestions || typeof userQuestions.ask !== "function") return { skipped: true };
  const { probeRemoteOptions } = await remote();
  const health = await bridgeHealth(localOrigin()).catch(() => null);
  const current = health?.remoteProvider
    ?? (health && isPrivateOrigin(health.advertisedOrigin) ? "lan" : null);
  const options = await probeRemoteOptions({
    env: process.env,
    dataDir: bridgeDataDir(),
    port: String(publicPort()),
  });
  if (!options.length) return { skipped: true };
  try {
    const answer = await userQuestions.ask({
      agent,
      signal,
      questions: [{
        id: "remote-mode",
        header: "手机访问方式",
        question: "选择一个手机访问方式。标有“需先开启”的方式会先给出配置步骤，不会立即切换；其他方式确认后会重启 Bridge 并生成配对二维码。",
        options: options.map((option) => ({
          label: option.label,
          description: `${option.description}${option.id === current ? "（当前正在使用）" : ""}`,
        })),
        multiSelect: false,
      }],
    });
    const selected = answer?.answers?.find((item) => item.id === "remote-mode")?.selected?.[0];
    const chosen = options.find((option) => option.label === selected);
    if (!chosen) return { skipped: false, cancelled: true };
    return { skipped: false, mode: chosen.id, ...(chosen.needsEnable === true ? { needsSetup: true } : {}) };
  } catch (error) {
    if (signal?.aborted || error?.code === "ASK_ABORTED") return { skipped: false, cancelled: true };
    log(`could not show the remote-path chooser: ${textFromError(error)}`);
    return { skipped: true };
  }
}

function funnelSetupGuide() {
  return [
    "Tailscale Funnel 还没有开启，这次没有切换手机访问方式。",
    "1. 让 tailnet 允许 Funnel：打开 https://login.tailscale.com/admin/acls → Access controls → Funnel → Add Funnel to policy。也可以直接执行第 2 步，Tailscale 会弹出授权页，并自动往策略文件里写入这个权限。",
    "2. 以管理员身份打开 PowerShell，执行：\n& \"C:\\Program Files\\Tailscale\\tailscale.exe\" funnel --bg --https=443 http://127.0.0.1:8787\n如果浏览器弹出 Funnel 授权页，点允许。",
    "3. 运行 tailscale funnel status，确认输出里出现 Funnel on。",
    "4. 回到 DSH 重新输入 /phone，选择 Tailscale Funnel；确认后插件才会切换 Bridge 并打开管理页。",
    "目标地址必须是 8787（Bridge 的公网端口），不是 8788（管理端口）。Funnel 还需要 MagicDNS 和 HTTPS 证书；如果命令提示 Funnel 未开启，先完成第 1 步。",
    "配置说明：https://github.com/chenacc1/agentbridge#tailscale-funnel-首次配置",
  ].join("\n\n");
}

function clipped(value, limit) {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

/**
 * Bound one event's wire size.
 *
 * The bridge rejects a batch over its limit, and a rejected batch is replayed whole
 * on the next flush — so an event that is too big by itself wedges the channel: the
 * same batch fails again and again, nothing ever advances, and the phone goes blind.
 * That loop is what used to fill the desktop log with `Request body is too large`.
 *
 * Clipping long strings keeps the event useful (the phone only ever shows a summary
 * of tool output); the last resort is a stub carrying just the type, because a queued
 * stub is progress while a queued giant is not.
 */
function shrinkEventForWire(event) {
  if (JSON.stringify(event).length <= EVENT_EVENT_BUDGET_BYTES) return event;
  const copy = { ...event };
  if (copy.data !== undefined && typeof copy.data === "object") copy.data = { ...copy.data };
  if (copy.data && typeof copy.data === "object" && "stream" in copy.data) {
    // The session log keeps a compact replay representation in `stream`. For a
    // long assistant message it can be most of the payload (hundreds of KB of
    // numeric deltas), and the phone never renders it. Drop it before clipping
    // so the actual reply text survives the wire budget.
    delete copy.data.stream;
  }
  if (JSON.stringify(copy).length <= EVENT_EVENT_BUDGET_BYTES) return copy;
  const clipStrings = (value, limit) => {
    if (typeof value === "string") return value.length > limit ? `${value.slice(0, limit)}…[clipped]` : value;
    if (Array.isArray(value)) return value.map((item) => clipStrings(item, limit));
    if (value && typeof value === "object") {
      const result = {};
      for (const [key, child] of Object.entries(value)) result[key] = clipStrings(child, limit);
      return result;
    }
    return value;
  };
  copy.data = clipStrings(copy.data, EVENT_STRING_CLIP);
  if (JSON.stringify(copy).length <= EVENT_EVENT_BUDGET_BYTES) return copy;
  // Pathological: still over the budget after clipping. Keep the sequence number
  // as well as the type/time: the bridge drops records without a numeric seq, so
  // a stub that omitted it silently lost the event instead of showing a placeholder.
  return {
    type: copy.type,
    ...(Number.isSafeInteger(copy.seq) ? { seq: copy.seq } : {}),
    time: copy.time,
    data: {
      note: "事件过大，手机侧省略了内容",
      ...(Number.isSafeInteger(copy.data?.turn) ? { turn: copy.data.turn } : {}),
    },
  };
}

/**
 * Project one DSH mux frame onto the interaction record the bridge ingests.
 *
 * Only this session's frames matter, and only the four interaction payloads:
 * everything else on the stream is ordinary conversation traffic that already
 * travels on the event channel. Fields are copied out one by one because the
 * frame carries live DSH objects that must not be handed to another process.
 */
export function interactionRecord(envelope, sessionId) {
  const payload = envelope?.payload;
  const rpcId = typeof envelope?.rpcId === "string" ? envelope.rpcId : "";
  if (!payload || !rpcId || payload.sessionId !== sessionId) return null;
  if (payload.type === "question/requested") {
    const questions = Array.isArray(payload.questions) ? payload.questions : [];
    const projected = questions.slice(0, 10).flatMap((question, index) => {
      if (!question || typeof question !== "object") return [];
      const questionText = clipped(question.question, 4_000);
      if (!questionText) return [];
      const options = Array.isArray(question.options) ? question.options.slice(0, 25).flatMap((option) => {
        const label = clipped(option?.label, 200);
        if (!label) return [];
        const description = clipped(option?.description, 500);
        return [{ label, ...(description ? { description } : {}) }];
      }) : [];
      const header = clipped(question.header, 200);
      return [{
        id: clipped(question.id, 100) || `q${index + 1}`,
        question: questionText,
        ...(header ? { header } : {}),
        ...(options.length ? { options } : {}),
        ...(question.multiSelect === true ? { multiSelect: true } : {}),
      }];
    });
    if (!projected.length) return null;
    return { kind: "question-requested", requestId: rpcId, questions: projected };
  }
  if (payload.type === "approval/requested") {
    return {
      kind: "approval-requested",
      requestId: rpcId,
      dshApprovalId: clipped(payload.approvalId, 200),
      toolName: clipped(payload.toolName, 200) || "tool",
      ...(payload.reason ? { reason: clipped(payload.reason, 2_000) } : {}),
      ...(payload.callId ? { callId: clipped(payload.callId, 200) } : {}),
    };
  }
  if (payload.type === "question/resolved") {
    return { kind: "question-resolved", requestId: clipped(payload.questionRpcId, 200), outcome: clipped(payload.outcome, 40) };
  }
  if (payload.type === "approval/resolved") {
    return {
      kind: "approval-resolved",
      requestId: "",
      dshApprovalId: clipped(payload.approvalId, 200),
      outcome: clipped(payload.outcome, 40),
    };
  }
  return null;
}

/**
 * Save the QR as a PNG and open it in the system image viewer.
 *
 * The result panel is height-capped, so a 16-line text code is clipped and cannot be
 * scanned. A picture opens at full size in its own window. Returns a line for the
 * result, or null on any failure — the text QR and the link remain usable.
 */
async function openQrImage(svgUrl) {
  const pngUrl = String(svgUrl ?? "").replace(/\.svg$/, ".png");
  if (!pngUrl || pngUrl === String(svgUrl ?? "")) return null;
  try {
    const response = await fetch(pngUrl, { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 100) return null;
    const dir = bridgeDataDir();
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "phone-qr.png");
    writeFileSync(file, bytes);
    const opener = process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", file]]
      : process.platform === "darwin" ? ["open", [file]] : ["xdg-open", [file]];
    const child = spawn(opener[0], opener[1], { detached: true, stdio: "ignore" });
    child.unref();
    return `二维码图片已打开：${file}`;
  } catch {
    return null;
  }
}

/**
 * Open the local management page after the user confirms a remote path.
 *
 * The page is where the pairing QR and device list live. Tests and headless
 * environments must not pop up a browser, so this can be disabled explicitly
 * and is skipped under node:test.
 */
let managementOpened = false;

function openManagementPage(log) {
  if (process.env.AGENTBRIDGE_NO_DASHBOARD === "1" || process.env.NODE_TEST_CONTEXT !== undefined) return false;
  // A browser URL cannot be focused reliably from here, and every call to the
  // Windows handler creates another window. Open the management page once per
  // plugin lifetime; users who close it can still open http://127.0.0.1:<admin>/
  // manually. This prevents retries or repeated /phone runs stacking windows.
  if (managementOpened) return false;
  const url = `http://127.0.0.1:${adminPort()}/`;
  const opener = process.platform === "win32"
    ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    const child = spawn(opener[0], opener[1], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    managementOpened = true;
    log(`opened the management page: ${url}`);
    return true;
  } catch (error) {
    log(`could not open the management page: ${textFromError(error)}`);
    return false;
  }
}

/**
 * The QR as terminal text, for the /phone result.
 *
 * Command output is rendered as plain text, so a markdown image never became a
 * picture — the reader only ever saw `![AgentBridge 手机二维码](http://…)`. The bridge
 * serves the same QR as block characters, which survives that rendering. Returns an
 * empty list when the text form is unavailable: the link below is still usable.
 */
async function terminalQr(svgUrl) {
  const textUrl = String(svgUrl ?? "").replace(/\.svg$/, ".txt");
  if (!textUrl || textUrl === String(svgUrl ?? "")) return [];
  try {
    const response = await fetch(textUrl, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return [];
    const body = (await response.text()).trim();
    return body ? [body] : [];
  } catch {
    return [];
  }
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function createUserMessage(text) {
  return deepFreeze({
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: "user" },
  });
}

function selectionFromAgent(agent) {
  let logged;
  try {
    logged = agent.session.requestHeader?.()?.config;
  } catch {
    logged = undefined;
  }
  const provider = agent.options?.provider || logged?.provider;
  const model = agent.options?.model || logged?.model;
  if (!provider || !model) return null;
  const reasoningEffort = agent.options?.reasoningEffort || logged?.reasoningEffort;
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
}

function compactModelDirectory(value, current, extraFailures = []) {
  const groups = Array.isArray(value?.groups) ? value.groups.slice(0, 30).map((group) => ({
    id: group.id,
    name: group.name,
    models: Array.isArray(group.models) ? group.models.slice(0, 200).map((model) => ({
      id: model.id,
      name: model.name,
      ...(model.reasoning ? { reasoning: {
        efforts: Array.isArray(model.reasoning.efforts) ? model.reasoning.efforts.slice(0, 20) : [],
        ...(model.reasoning.defaultEffort ? { defaultEffort: model.reasoning.defaultEffort } : {}),
      } } : {}),
    })) : [],
  })) : [];
  const failures = [...extraFailures, ...(Array.isArray(value?.failures) ? value.failures : [])].slice(0, 30);
  return {
    current,
    routable: current ? groups.some((group) => group.id === current.provider) : false,
    groups,
    failures,
  };
}

async function readResponse(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // The status matters to the caller: 401/403/404/409 mean "this channel no
    // longer exists", which is the signal to re-register instead of retrying.
    const error = new Error(body.error || `AgentBridge request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function isStaleChannel(error) {
  return [401, 403, 404, 409, 410].includes(Number(error?.status));
}

export class PhoneConnections {
  constructor(ctx, options = {}) {
    this.ctx = ctx;
    this.bySession = new Map();
    // One lifetime per conversation, independent of any single channel connection.
    // A reconnect tears the connection down (aborting its controller) *before* it knows
    // whether the bridge is back, so a retry loop tied to that controller could only
    // ever run one attempt — the exact bug that left a conversation dead after a manual
    // bridge restart. Only the desktop disposing the conversation ends a lifetime.
    this.lifetimes = new Map();
    this.reconnectMinMs = options.reconnectMinMs ?? RECONNECT_MIN_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? RECONNECT_MAX_MS;
    // Failed interaction cards survive a reconnect, so they are keyed to the
    // conversation, not to the channel that tried to carry them.
    this.interactionScopes = new Map();
    this.liveModelSelections = new WeakMap();
    // Approvals DSH is waiting on. The phone answers out of band, so the question is
    // parked here until the card comes back — see approval-broker.js.
    this.approvals = new ApprovalBroker();
    this.approvalIds = new Map();
    this.ctx.on("session/event", (session, event) => this.captureEvent(session, event));
    // DSH 0.2.x asks for permission through a waterfall event and waits for a return
    // value; the desktop window answers through the same event. With no live phone
    // channel this returns "unavailable" immediately, so the desktop behaves exactly as
    // it did before this listener existed.
    this.ctx.on("approval/request", (request) => this.approvalRequest(request));
    this.ctx.on("agent/disposed", ({ agent }) => this.dispose(agent.session.id));
    // A conversation reopened inside the desktop app gets a fresh agent; if the
    // bridge already holds a paired session for it, re-attach without waiting for
    // a human to run /phone again. This is what makes a DSH Desktop update
    // invisible to the phone.
    this.ctx.on("agent/created", (payload) => {
      const agent = payload?.agent ?? payload;
      if (agent?.session?.id) void this.#restoreChannel(agent);
    });
    // The bridge answers with the conversation ids it is waiting on; a short
    // cache keeps a burst of reopened conversations from each asking.
    this.expectedCache = null;
  }

  lifetimeFor(sessionId) {
    let lifetime = this.lifetimes.get(sessionId);
    if (!lifetime) {
      lifetime = new AbortController();
      this.lifetimes.set(sessionId, lifetime);
    }
    return lifetime;
  }

  async connect(agent, options = {}) {
    this.close(agent.session.id);
    const origin = localOrigin();
    const modelDirectory = await this.modelDirectory(agent);
    // A conversation the phone asked for registers against the session it already
    // opened, so the bridge binds that one instead of minting a second pairing.
    const bridgeSessionId = typeof options.bridgeSessionId === "string" ? options.bridgeSessionId : "";
    // A reconnect must not consume a pairing code or add a device: the phone that
    // already owns this conversation keeps owning it.
    const reconnecting = options.reconnecting === true;
    // A restore after the desktop restarted: attach the bridge session that
    // already exists, never mint one for a conversation the phone never paired.
    const existingOnly = options.existingOnly === true;
    const response = await fetch(`${origin}/api/local/dsh-desktop/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: agent.session.id,
        cwd: agent.session.header.cwd,
        title: agent.session.header.title,
        provider: agent.options.provider,
        model: agent.options.model,
        modelDirectory,
        permissionDirectory: this.permissionDirectory(agent),
        integrationVersion: INTEGRATION_VERSION,
        ...(bridgeSessionId ? { bridgeSessionId } : {}),
        ...(reconnecting ? { reconnect: true } : {}),
        ...(existingOnly ? { existingOnly: true } : {}),
      }),
    });
    const registration = await readResponse(response);
    const state = {
      agent,
      origin,
      channel: registration.channel,
      controller: new AbortController(),
      lifetime: this.lifetimeFor(agent.session.id),
      cursor: 0,
      pendingEvents: [],
      phoneMessageIds: new Set(),
      // rpc ids this phone already answered, so DSH's own "resolved" echo is
      // not forwarded back and rendered as a second, duplicate resolution.
      answered: new Set(),
      eventTimer: null,
      flushing: false,
      retryPending: false,
    };
    this.bySession.set(agent.session.id, state);
    void this.poll(state);
    void this.watchInteractions(state);
    return registration;
  }

  /**
   * Re-register after the bridge forgot this channel.
   *
   * A bridge restart, a crash, or a replaced channel all look the same from here:
   * every call 401/404/409. Before this, that state was permanent — the only fix
   * was walking back to the computer and running /phone again — so the agent looks
   * dead from the phone while the desktop is perfectly healthy. Reconnecting keeps
   * the same DSH conversation and the same bridge session.
   *
   * There is deliberately no attempt cap. Stopping the bridge by hand (安全停止) and
   * starting it again is a human-scale pause that easily outlives a minute, and giving
   * up then left the conversation dead until someone walked back to the desktop. The
   * only bound is the interval, so a bridge that stays down is polled at most every
   * `RECONNECT_MAX_MS`, and disposing the conversation still stops the loop.
   */
  async ensureConnection(state) {
    const lifetime = state.lifetime ?? this.lifetimeFor(state.agent.session.id);
    if (lifetime.signal.aborted) return false;
    if (state.reconnecting) return state.reconnecting;
    state.reconnecting = (async () => {
      let delay = 0;
      let attempt = 0;
      while (!lifetime.signal.aborted) {
        // First attempt is immediate (a bridge restart is usually already over);
        // later ones back off so a permanently dead bridge is not hammered.
        if (delay > 0) await sleep(delay, lifetime.signal);
        delay = Math.min(Math.max(delay * 2, this.reconnectMinMs), this.reconnectMaxMs);
        if (lifetime.signal.aborted) return false;
        attempt += 1;
        try {
          await this.connect(state.agent, { reconnecting: true });
          this.ctx.logger.warn?.(`AgentBridge: reconnected "${state.agent.session.header.title ?? state.agent.session.id}" after the bridge forgot the channel (attempt ${attempt})`);
          return true;
        } catch (error) {
          // One line per attempt would bury the desktop log during a long outage.
          if (attempt === 1 || attempt % 10 === 0) {
            this.ctx.logger.warn?.(`AgentBridge reconnect attempt ${attempt} failed: ${textFromError(error)} (still retrying)`);
          }
        }
      }
      return false;
    })().finally(() => { state.reconnecting = null; });
    return state.reconnecting;
  }

  /**
   * Re-attach the conversations a restarted desktop app is opening again.
   *
   * After DSH Desktop updates or restarts, the bridge still has every paired
   * session and its history, but the desktop-side channel is gone. This asks the
   * bridge which conversations are waiting for a companion, matches them against
   * the agents this process has live, and re-registers only those. Conversations
   * that were never paired are left alone, so opening them cannot mint new
   * sessions on the phone.
   */
  async restoreKnownConversations() {
    const expected = await this.#expectedConversationsWithRetry();
    if (!expected || expected.size === 0) return 0;
    let restored = 0;
    for (const agent of this.#liveAgents()) {
      const sessionId = agent?.session?.id;
      if (!sessionId || this.bySession.has(sessionId) || !expected.has(sessionId)) continue;
      try {
        await this.connect(agent, { reconnecting: true, existingOnly: true });
        restored += 1;
      } catch (error) {
        this.ctx.logger?.warn?.(`AgentBridge: could not restore the phone channel for "${agent.session.header?.title ?? sessionId}": ${textFromError(error)}`);
      }
    }
    if (restored > 0) {
      this.ctx.logger?.warn?.(`AgentBridge: restored ${restored} phone conversation${restored === 1 ? "" : "s"} after the desktop restarted`);
    }
    return restored;
  }

  async #restoreChannel(agent) {
    const sessionId = agent?.session?.id;
    if (!sessionId || this.bySession.has(sessionId)) return;
    try {
      const expected = await this.#expectedConversationsWithRetry();
      if (!expected || !expected.has(sessionId) || this.bySession.has(sessionId)) return;
      await this.connect(agent, { reconnecting: true, existingOnly: true });
      this.ctx.logger?.warn?.(`AgentBridge: restored the phone channel for "${agent.session.header?.title ?? sessionId}" after the desktop restarted`);
    } catch (error) {
      this.ctx.logger?.warn?.(`AgentBridge: could not restore the phone channel: ${textFromError(error)}`);
    }
  }

  #liveAgents() {
    let agents;
    try {
      agents = this.ctx.agents ?? null;
    } catch {
      agents = null;
    }
    try {
      return typeof agents?.list === "function" ? agents.list() : [];
    } catch {
      return [];
    }
  }

  /**
   * The conversations the bridge is waiting to hear from again.
   *
   * Fetched over loopback, cached briefly so several agents opening at once do
   * not each ask. The register call remains the authority: the bridge refuses
   * an id it has no session for, so a stale set is harmless.
   */
  async #expectedConversations() {
    const now = Date.now();
    if (this.expectedCache && now - this.expectedCache.at < 5_000) return this.expectedCache.set;
    const response = await fetch(`${localOrigin()}/api/local/dsh-desktop/expected`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    const set = new Set(Array.isArray(body?.providerSessionIds) ? body.providerSessionIds : []);
    this.expectedCache = { at: now, set };
    return set;
  }

  /**
   * The bridge may still be starting when a conversation is opened moments after
   * an update, so a failed probe is retried for a few seconds instead of being
   * lost. This is loopback-only, so it does not wait on a tunnel.
   */
  async #expectedConversationsWithRetry({ timeoutMs = 6_000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const expected = await this.#expectedConversations();
        if (expected !== null) return expected;
      } catch {
        // The bridge is not listening yet.
      }
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  // Interaction retries live on the *lifetime*, not on the channel state. A reconnect
  // (or a dropped channel) throws the state away; a question that failed to cross the
  // wire must survive that, otherwise the phone sees the card a second after the
  // desktop — or not at all, which is the bug this queue removes.
  #interactionScope(sessionId) {
    let scope = this.interactionScopes.get(sessionId);
    if (!scope) {
      scope = { queue: [], draining: false };
      this.interactionScopes.set(sessionId, scope);
    }
    return scope;
  }

  // Questions and approvals never reach the session event log with an
  // answerable id, so they are read from DSH's own client stream and answered
  // through `apiProxy.respond`. Same seam the desktop window uses, which is what
  // lets a phone answer a question the desktop is also showing.
  async watchInteractions(state) {
    const events = apiProxyOf(this.ctx)?.events;
    if (typeof events?.mux !== "function") return;
    const sessionId = state.agent.session.id;
    const scope = this.#interactionScope(sessionId);
    // Cards that failed before this channel existed are still owed to the phone.
    void this.#drainInteractions(state, scope, sessionId);
    try {
      for await (const envelope of events.mux({}, state.controller.signal)) {
        if (state.controller.signal.aborted) return;
        const record = interactionRecord(envelope, sessionId);
        if (!record) continue;
        if (this.#claimEcho(state, record)) continue;
        scope.queue.push(record);
        void this.#drainInteractions(state, scope, sessionId);
      }
    } catch (error) {
      if (state.controller.signal.aborted) return;
      if (isStaleChannel(error)) {
        await this.ensureConnection(state);
        return;
      }
      this.ctx.logger.warn(`AgentBridge interaction stream failed: ${textFromError(error)}`);
    }
  }

  async #drainInteractions(state, scope, sessionId) {
    if (scope.draining) return;
    scope.draining = true;
    try {
      while (scope.queue.length > 0) {
        // Always post through whatever channel owns the conversation right now:
        // a reconnect replaced `state`, and the new channel is the only one that
        // the bridge still knows.
        const current = this.bySession.get(sessionId);
        if (!current || current.controller.signal.aborted) return;
        try {
          await this.postInteractions(current, scope.queue[0]);
          scope.queue.shift();
        } catch (error) {
          if (this.bySession.get(sessionId) !== current) return; // replaced; the new drain takes over
          if (isStaleChannel(error)) {
            await this.ensureConnection(current);
            return; // the new state's watchInteractions drains this scope
          }
          // Keep the failed card at the head and retry it: losing it is the bug
          // this queue exists to remove.
          this.ctx.logger.warn(`AgentBridge interaction sync failed: ${textFromError(error)} (kept in the queue)`);
          await sleep(1_000, current.controller.signal);
        }
      }
    } finally {
      scope.draining = false;
      // A newer channel may have taken over while we were waiting; whoever owns
      // the conversation now finishes the queue.
      if (scope.queue.length > 0 && this.interactionScopes.has(sessionId)) {
        const current = this.bySession.get(sessionId);
        if (current) void this.#drainInteractions(current, scope, sessionId);
      }
    }
  }

  // Drop the resolution echo of an interaction this phone answered itself.
  #claimEcho(state, record) {
    if (record.kind === "question-resolved" && state.answered.has(record.requestId)) {
      state.answered.delete(record.requestId);
      return true;
    }
    if (record.kind === "approval-resolved" && state.answered.has(`${APPROVAL_PREFIX}${record.dshApprovalId}`)) {
      state.answered.delete(`${APPROVAL_PREFIX}${record.dshApprovalId}`);
      return true;
    }
    return false;
  }

  async postInteractions(state, record) {
    if (!state.channel.interactionsPath) return;
    const response = await fetch(`${state.origin}${state.channel.interactionsPath}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${state.channel.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ interactions: [record] }),
      signal: state.controller.signal,
    });
    await readResponse(response);
  }

  async respond(rpcId, result) {
    const apiProxy = apiProxyOf(this.ctx);
    if (typeof apiProxy?.respond !== "function") throw new Error("This DSH Desktop build cannot answer questions from the phone");
    return await apiProxy.respond({ type: "client-response", rpcId, result });
  }

  /**
   * The permission presets this deployment offers, plus the one in force here.
   *
   * DSH's "permission" is two knobs — sandbox level and approval policy — bundled as
   * presets by the `permissionPresets` service. The phone only needs names and labels;
   * the sandbox level travels along so a reader can tell what a preset actually allows.
   */
  permissionDirectory(agent) {
    const service = permissionServiceOf(this.ctx);
    // `catalog()` is not guaranteed to be an array: a build may return a plain object
    // keyed by preset name, and calling slice() on that took /phone down entirely.
    const raw = typeof service?.catalog === "function" ? service.catalog() : [];
    const catalog = Array.isArray(raw)
      ? raw
      : raw && typeof raw === "object"
        ? Object.entries(raw).map(([value, option]) => (option && typeof option === "object" ? { value, ...option } : { value }))
        : [];
    const current = typeof service?.current === "function" ? service.current(agent.session) : null;
    const options = catalog.slice(0, 12).map((option) => {
      const name = clipped(option?.value, 60);
      if (!name) return null;
      let spec = null;
      try {
        spec = typeof service?.specOf === "function" ? service.specOf(name) : null;
      } catch {
        spec = null;
      }
      return {
        name,
        label: clipped(option?.name, 80) || name,
        ...(option?.description ? { description: clipped(option.description, 300) } : {}),
        ...(spec?.sandbox ? { sandbox: clipped(spec.sandbox, 40) } : {}),
        ...(spec?.approval ? { approval: clipped(spec.approval, 40) } : {}),
      };
    }).filter(Boolean);
    return { current: clipped(current, 60) || null, options };
  }

  /** Switch this conversation's permission preset, if the deployment exposes them. */
  async selectPermission(state, command) {
    const service = permissionServiceOf(this.ctx);
    if (typeof service?.set !== "function") {
      await this.reportCommandResult(state, command.requestId, {
        ok: false,
        error: "这个 DSH Desktop 版本没有提供权限预设（permissionPresets）",
      });
      return;
    }
    const name = clipped(command.name, 60);
    try {
      service.set(state.agent.session, name);
      const applied = typeof service.current === "function" ? service.current(state.agent.session) : name;
      await this.reportCommandResult(state, command.requestId, { ok: true, selected: applied });
    } catch (error) {
      await this.reportCommandResult(state, command.requestId, { ok: false, error: textFromError(error) });
    }
  }

  async modelDirectory(agent) {
    const current = selectionFromAgent(agent);
    try {
      const apiProxy = apiProxyOf(this.ctx);
      // DSH 0.2.x has no client-stream rpc, so the directory comes from the host's own
      // llm service instead. Returning `current` here (a selection, not a directory)
      // used to leave the phone with nothing to list: every conversation showed
      // "还没有模型目录".
      if (typeof apiProxy?.sessions?.models !== "function") return await this.hostLlmDirectory(current);
      const response = await apiProxy.sessions.models({
        rpcId: randomUUID(),
        payload: { sessionId: agent.session.id },
      });
      const result = response?.result;
      if (!result?.ok) {
        if (result?.error?.code === "session-not-found") {
          return await this.hostModelDirectory(current, result.error.message);
        }
        throw new Error(result?.error?.message || "DSH Desktop did not provide its model directory");
      }
      return result.value;
    } catch (error) {
      return {
        current,
        routable: false,
        groups: [],
        failures: [{ id: "dsh-model-directory", name: "DSH Desktop", message: textFromError(error) }],
      };
    }
  }

  /**
   * The model directory from DSH's own llm service (the 0.2.x path).
   *
   * `listProviders()` and `listModels(provider)` are the stable part of that service,
   * but their result shapes differ between builds (bare ids or objects), so both are
   * read defensively. A provider that throws is reported as a failure for its own row
   * instead of taking the whole list down.
   */
  async hostLlmDirectory(current) {
    const llm = this.ctx.llm;
    if (typeof llm?.listProviders !== "function") {
      return { current, routable: false, groups: [], failures: [{ id: "dsh-llm", name: "DSH Desktop", message: "这台 DSH 没有可用的模型目录服务" }] };
    }
    const clean = (value, limit) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
    // A model entry occasionally carries a serialized blob in its name; rendered as an
    // option label that becomes a wall of unreadable text, so every label is clamped.
    const idOf = (entry) => clean(typeof entry === "string" ? entry : entry?.id ?? entry?.provider, 120);
    const nameOf = (entry) => clean(typeof entry === "string" ? entry : entry?.name ?? entry?.displayName ?? idOf(entry), 60) || idOf(entry);
    const providers = await Promise.resolve(llm.listProviders()).catch(() => []);
    const groups = [];
    const failures = [];
    for (const provider of (Array.isArray(providers) ? providers : []).slice(0, 12)) {
      const id = idOf(provider);
      if (!id) continue;
      try {
        const listed = await Promise.resolve(llm.listModels(id));
        const models = (Array.isArray(listed) ? listed : []).slice(0, 60).flatMap((model) => {
          const modelId = idOf(model);
          return modelId ? [{ id: modelId, name: nameOf(model) || modelId }] : [];
        });
        if (models.length) groups.push({ id, name: nameOf(provider) || id, models });
      } catch (error) {
        failures.push({ id, name: nameOf(provider) || id, message: textFromError(error) });
      }
    }
    return { current, routable: groups.length > 0, groups, failures };
  }

  async hostModelDirectory(current, sessionError) {
    const apiProxy = apiProxyOf(this.ctx);
    if (typeof apiProxy?.llm?.models !== "function") {
      throw new Error("DSH Desktop did not provide its host model directory");
    }
    const response = await apiProxy.llm.models({ rpcId: randomUUID(), payload: {} });
    const result = response?.result;
    if (!result?.ok) throw new Error(result?.error?.message || "DSH Desktop did not provide its host model directory");
    return compactModelDirectory(result.value, current, [{
      id: "dsh-session-models",
      name: "DSH Desktop",
      message: `当前 UI 会话不在 session.models 注册表中，已改用 DSH 全局模型目录：${sessionError}`,
    }]);
  }

  liveModelSelection(agent) {
    const existing = this.liveModelSelections.get(agent);
    if (existing) return existing;
    const selection = { current: selectionFromAgent(agent), assembled: undefined };
    agent.ctx.on("system-prompt/assemble", async (_assembly, _context, next) => {
      const selected = selection.current;
      const assembled = await next();
      selection.assembled = selected;
      if (!selected) return assembled;
      return { ...assembled, variables: { ...assembled.variables, provider: selected.provider, model: selected.model } };
    });
    agent.ctx.on("agent/request", async (_payload, next) => {
      const resolved = await next();
      const selected = selection.assembled;
      if (!selected) return resolved;
      const { reasoningEffort: _inheritedEffort, ...withoutInheritedEffort } = resolved;
      return {
        ...withoutInheritedEffort,
        provider: selected.provider,
        model: selected.model,
        ...(selected.reasoningEffort ? { reasoningEffort: selected.reasoningEffort } : {}),
      };
    });
    this.liveModelSelections.set(agent, selection);
    return selection;
  }

  async selectModel(agent, requested) {
    const apiProxy = apiProxyOf(this.ctx);
    if (typeof apiProxy?.sessions?.selectModel !== "function") {
      // 0.2.x hosts have no desktop RPC bridge; the host-side llm service is the
      // remaining source of truth for which models can be selected.
      const resolved = await this.ctx.llm.resolveCallConfig(requested);
      const selected = {
        provider: resolved?.provider ?? requested.provider,
        model: resolved?.model ?? requested.model,
        ...(resolved?.reasoningEffort ? { reasoningEffort: resolved.reasoningEffort } : {}),
      };
      this.liveModelSelections.set(agent, selected);
      return selected;
    }
    const response = await apiProxy.sessions.selectModel({
      rpcId: randomUUID(),
      payload: { sessionId: agent.session.id, ...requested },
    });
    const result = response?.result;
    if (result?.ok) return result.value.selected;
    if (result?.error?.code !== "session-not-found") {
      throw new Error(result?.error?.message || "DSH Desktop rejected the model selection");
    }
    const resolved = await this.ctx.llm.resolveCallConfig(requested);
    const selected = {
      provider: resolved.provider,
      model: resolved.model,
      ...(resolved.reasoningEffort ? { reasoningEffort: resolved.reasoningEffort } : {}),
    };
    this.liveModelSelection(agent).current = selected;
    return selected;
  }

  async reportCommandResult(state, requestId, result) {
    const response = await fetch(`${state.origin}${state.channel.resultsPath}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${state.channel.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ requestId, result }),
      signal: state.controller.signal,
    });
    await readResponse(response);
  }

  /**
   * Open a new conversation inside this desktop app and hand it to the phone.
   *
   * The conversation has to be a real DSH session, so it is created through the
   * agent service rather than faked in the bridge. Registering it against the
   * bridge session the phone already opened is what resolves the phone's create
   * call; if anything here fails the reason travels back as the command result.
   */
  async createSession(state, command) {
    try {
      // Read defensively: a build that does not inject `agents` throws on the bare
      // property access, and that raw Cordis error was all the phone ever saw. The
      // try/catch keeps the explanatory error reachable in that case too.
      let service = null;
      try {
        service = this.ctx.agents ?? null;
      } catch {
        service = null;
      }
      const create = typeof service?.create === "function" ? service.create.bind(service) : null;
      if (!create) throw new Error("这个 DSH Desktop 版本不支持从手机新建会话（缺少 ctx.agents.create）");
      const cwd = typeof command.cwd === "string" && command.cwd ? command.cwd : state.agent.session.header.cwd;
      if (!cwd) throw new Error("这个会话没有项目目录，无法新建");
      const sessionId = `session-${randomUUID()}`;
      const options = state.agent.options ?? {};
      const handle = await create({
        sessionId,
        meta: { cwd },
        ...(options.provider && options.model
          ? { agentOptions: { ...options, provider: options.provider, model: options.model } }
          : {}),
      });
      const agent = handle?.agent;
      if (!agent) throw new Error("DSH Desktop 没有返回新建的会话");
      await this.connect(agent, { bridgeSessionId: command.bridgeSessionId });
      await this.reportCommandResult(state, command.requestId, { ok: true, sessionId: agent.session.id });
    } catch (error) {
      await this.reportCommandResult(state, command.requestId, { ok: false, error: textFromError(error) }).catch(() => undefined);
    }
  }

  async answerQuestion(state, command) {
    const cancelled = command.kind === "cancel-question";
    const answers = Array.isArray(command.answers) ? command.answers : [];
    // Claim the rpc id before answering: DSH broadcasts `question/resolved`
    // while `respond()` is still settling, and the echo must not be forwarded
    // as a second resolution for this same card.
    state.answered.add(command.rpcId);
    try {
      const receipt = await this.respond(command.rpcId, cancelled
        ? { ok: false, error: { code: "cancelled", message: "the user skipped the question" } }
        : { ok: true, value: { sessionId: state.agent.session.id, answer: { answers } } });
      if (!receipt?.accepted) {
        state.answered.delete(command.rpcId);
        await this.reportCommandResult(state, command.requestId, {
          ok: false,
          error: `DSH Desktop did not accept this answer (${receipt?.reason ?? "unknown"})`,
        });
        return;
      }
      await this.reportCommandResult(state, command.requestId, { ok: true });
    } catch (error) {
      state.answered.delete(command.rpcId);
      await this.reportCommandResult(state, command.requestId, { ok: false, error: textFromError(error) });
    }
  }

  /**
   * One approval, from DSH's question to the phone's answer.
   *
   * Returns what DSH expects back from the hook: `allowed-once` is the only grant,
   * `rejected` the explicit refusal, `cancelled` when the chance expired or the turn
   * went away, and `unavailable` when there is no live phone channel to ask through —
   * in that case the desktop window owns the decision, exactly as before.
   */
  async approvalRequest(request) {
    const sessionId = request?.agent?.session?.id;
    const state = sessionId ? this.bySession.get(sessionId) : null;
    if (!state || state.controller.signal.aborted) return "unavailable";
    // Off unless this conversation opted in: the hook waits for every listener, so
    // answering here would also make the desktop's own click wait for the phone.
    if (state.phoneApprovals !== true) return "unavailable";

    const approvalId = randomUUID();
    const scope = this.#interactionScope(sessionId);
    scope.queue.push({
      kind: "approval-requested",
      requestId: approvalId,
      dshApprovalId: approvalId,
      toolName: clipped(request?.toolName, 200) || "tool",
      ...(request?.reason ? { reason: clipped(request.reason, 2_000) } : {}),
      ...(request?.callId ? { callId: clipped(request.callId, 200) } : {}),
    });
    void this.#drainInteractions(state, scope, sessionId);

    const pending = this.approvalIds.get(sessionId) ?? new Set();
    pending.add(approvalId);
    this.approvalIds.set(sessionId, pending);

    const outcome = await this.approvals.wait(approvalId, {
      signal: request?.signal ?? state.controller.signal,
    });

    pending.delete(approvalId);
    if (pending.size === 0) this.approvalIds.delete(sessionId);

    // Settle the card so it stops looking answerable, whichever way it ended.
    const live = this.bySession.get(sessionId);
    if (live && !live.controller.signal.aborted) {
      const settle = this.#interactionScope(sessionId);
      settle.queue.push({ kind: "approval-resolved", requestId: "", dshApprovalId: approvalId, outcome });
      void this.#drainInteractions(live, settle, sessionId);
    }
    return outcome;
  }

  async answerApproval(state, command) {
    const approvalId = String(command.dshApprovalId ?? "");
    // The normal path on DSH 0.2.x: the request is parked in the broker, waiting for
    // this decision to come back over the bridge.
    if (this.approvals.resolve(approvalId, command.outcome)) {
      await this.reportCommandResult(state, command.requestId, { ok: true });
      return;
    }
    // A card carried by the older rpc channel (a DSH build that still exposes the
    // client stream) is answered where it came from, so an upgraded phone still works
    // against an older desktop.
    if (command.rpcId) {
      const key = `${APPROVAL_PREFIX}${approvalId}`;
      state.answered.add(key);
      try {
        const receipt = await this.respond(command.rpcId, {
          ok: true,
          value: {
            sessionId: state.agent.session.id,
            approvalId,
            outcome: command.outcome === "allowed-once" ? "allowed-once" : "rejected",
          },
        });
        if (!receipt?.accepted) {
          state.answered.delete(key);
          await this.reportCommandResult(state, command.requestId, {
            ok: false,
            error: `DSH Desktop did not accept this decision (${receipt?.reason ?? "unknown"})`,
          });
          return;
        }
        await this.reportCommandResult(state, command.requestId, { ok: true });
      } catch (error) {
        state.answered.delete(key);
        await this.reportCommandResult(state, command.requestId, { ok: false, error: textFromError(error) });
      }
      return;
    }
    await this.reportCommandResult(state, command.requestId, {
      ok: false,
      error: "这张批准卡已经失效：可能已在桌面端处理，或已经超时",
    });
  }

  /** Tear the channel down; the conversation itself lives on (a reconnect reuses it). */
  close(sessionId) {
    const state = this.bySession.get(sessionId);
    if (!state) return;
    state.controller.abort();
    if (state.eventTimer) clearTimeout(state.eventTimer);
    this.bySession.delete(sessionId);
    // An approval card outlives the channel that carried it, but the question behind it
    // does not: leaving it pending would hold the tool call until the broker's timeout.
    this.#cancelApprovals(sessionId);
  }

  /** The desktop let go of the conversation: stop every loop, including reconnect. */
  dispose(sessionId) {
    this.lifetimes.get(sessionId)?.abort();
    this.lifetimes.delete(sessionId);
    // A disposed conversation can no longer answer its own questions, so the queue
    // that would deliver them goes with it.
    this.interactionScopes.delete(sessionId);
    this.close(sessionId);
  }

  /**
   * Stop every conversation this instance is driving.
   *
   * `poll` is an endless loop by design (it is the phone command channel), so an
   * instance whose host is gone keeps a timer alive forever. The plugin uses this
   * when it is unloaded; tests use it so the runner can exit.
   */
  disposeAll() {
    const sessionIds = new Set([...this.lifetimes.keys(), ...this.bySession.keys()]);
    for (const sessionId of sessionIds) this.dispose(sessionId);
    this.interactionScopes.clear();
  }

  /** Settle every approval this conversation was waiting on as cancelled. */
  #cancelApprovals(sessionId) {
    const ids = this.approvalIds.get(sessionId);
    if (!ids?.size) return;
    this.approvalIds.delete(sessionId);
    for (const approvalId of ids) this.approvals.cancel(approvalId);
  }

  captureEvent(session, event) {
    const state = this.bySession.get(session.id);
    if (!state || state.controller.signal.aborted) return;
    const origin = event.type === "user/message" && state.phoneMessageIds.delete(event.data?.id)
      ? "phone"
      : "desktop";
    // Shrink before queueing: a giant event wedges the channel if it reaches the
    // wire inside a rejected batch, and then every later flush replays it.
    state.pendingEvents.push({ event: shrinkEventForWire(event), origin });
    this.scheduleFlush(state);
  }

  // Only one batch may be in flight at a time. Overlapping flushes used to let a
  // newer batch overtake an older one, which reordered a turn's streamed text on
  // the phone and made the bridge treat the older batch as already seen.
  scheduleFlush(state) {
    if (state.flushing || state.retryPending || state.eventTimer || state.controller.signal.aborted) return;
    const delay = state.pendingEvents.length >= 50 ? 0 : EVENT_BATCH_DELAY_MS;
    state.eventTimer = setTimeout(() => {
      state.eventTimer = null;
      void this.flushEvents(state);
    }, delay);
  }

  async flushEvents(state) {
    if (state.flushing || state.retryPending || state.controller.signal.aborted || state.pendingEvents.length === 0) return;
    state.flushing = true;
    let failure = null;
    // One batch per POST, chosen by byte budget as well as item count: the bridge
    // refuses a whole batch that overruns its limit, and a rejected batch is replayed
    // in full on the next flush — so an oversized event wedged the channel behind
    // itself in an endless `Request body is too large` loop. Each item here was
    // already shrunk at capture time, so a batch under the budget always gets through.
    while (state.pendingEvents.length > 0 && !state.controller.signal.aborted && !failure) {
      const batch = [];
      let bytes = 12; // `{"events":[`
      for (let count = 0; count < EVENT_MAX_ITEMS && state.pendingEvents.length > 0; count += 1) {
        const item = state.pendingEvents.shift();
        const itemBytes = JSON.stringify(item).length + 1;
        if (bytes + itemBytes > EVENT_POST_BUDGET_BYTES && batch.length > 0) {
          state.pendingEvents.unshift(item);
          break;
        }
        batch.push(item);
        bytes += itemBytes;
      }
      // should not happen: items are shrunk at capture time; a lone item over the
      // budget would wedge the loop, so send it as-is and let the bridge's own cap
      // (1 MB, above the per-item budget) be the safety net.
      if (batch.length === 0) {
        batch.push(state.pendingEvents.shift());
      }
      let failed = null;
      try {
        const response = await fetch(`${state.origin}${state.channel.eventsPath}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${state.channel.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ events: batch }),
          signal: state.controller.signal,
        });
        await readResponse(response);
      } catch (error) {
        failed = error;
        state.pendingEvents.unshift(...batch);
      }
      if (failed) {
        failure = failed;
        break;
      }
      if (state.controller.signal.aborted) break;
    }
    state.flushing = false;
    if (state.controller.signal.aborted) return;

    if (failure && isStaleChannel(failure)) {
      await this.ensureConnection(state);
      return;
    }
    if (failure) {
      this.ctx.logger.warn(`AgentBridge event sync failed: ${textFromError(failure)}`);
      // Hold everything back until the failed batch has been retried, so the
      // bridge never receives a newer batch ahead of an older one.
      state.retryPending = true;
      await sleep(1_000, state.controller.signal);
      state.retryPending = false;
      if (!state.controller.signal.aborted) void this.flushEvents(state);
      return;
    }
    if (state.pendingEvents.length) this.scheduleFlush(state);
  }

  async poll(state) {
    while (!state.controller.signal.aborted) {
      try {
        const response = await fetch(`${state.origin}${state.channel.pollPath}?after=${state.cursor}`, {
          headers: { authorization: `Bearer ${state.channel.token}` },
          signal: state.controller.signal,
        });
        const body = await readResponse(response);
        for (const command of body.commands || []) {
          if (command.kind === "message") {
            const message = createUserMessage(command.text);
            state.phoneMessageIds.add(message.id);
            state.agent.followup(message);
          } else if (command.kind === "cancel") {
            state.agent.cancel({ kind: "user" }, { keepInbox: true });
          } else if (command.kind === "select-model") {
            try {
              const selected = await this.selectModel(state.agent, {
                provider: command.selection?.provider,
                model: command.selection?.model,
                ...(command.selection?.reasoningEffort ? { reasoningEffort: command.selection.reasoningEffort } : {}),
              });
              await this.reportCommandResult(state, command.requestId, { ok: true, selected });
            } catch (error) {
              await this.reportCommandResult(state, command.requestId, { ok: false, error: textFromError(error) });
            }
          } else if (command.kind === "answer-question" || command.kind === "cancel-question") {
            await this.answerQuestion(state, command);
          } else if (command.kind === "select-permission") {
            await this.selectPermission(state, command);
          } else if (command.kind === "set-phone-approvals") {
            // The switch lives on the live channel: it is a "who is watching" decision,
            // and it goes back to the safe default (desktop owns approvals) when the
            // channel is rebuilt.
            state.phoneApprovals = command.enabled === true;
            await this.reportCommandResult(state, command.requestId, { ok: true, enabled: state.phoneApprovals });
          } else if (command.kind === "create-session") {
            await this.createSession(state, command);
          } else if (command.kind === "answer-approval") {
            await this.answerApproval(state, command);
          }
          state.cursor = Math.max(state.cursor, command.seq);
        }
      } catch (error) {
        if (state.controller.signal.aborted) return;
        if (isStaleChannel(error)) {
          await this.ensureConnection(state);
          return;
        }
        this.ctx.logger.warn(`AgentBridge command polling failed: ${textFromError(error)}`);
      }
      await sleep(POLL_DELAY_MS, state.controller.signal);
    }
  }
}

/**
 * What the user needs to know about the address they are about to scan.
 *
 * A public tunnel URL works from any network but is reachable by anyone holding
 * it, so the key inside the QR is the only door. A LAN address needs no warning
 * beyond "be on the same Wi-Fi".
 */
function pairingAddressNote(url) {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    return "扫码后若提示「将要访问」，点「继续访问」即可。";
  }
  const privateHost = host === "127.0.0.1"
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (privateHost) return "手机需与电脑连同一个 Wi-Fi。扫码后若提示「该地址为 IP 地址」，点「继续访问」即可。";
  return "这是公网地址，手机用流量也能打开；二维码里已带访问密钥，别把它转发给别人。";
}

/**
 * Why this QR code is a LAN address, when the user expects a public one.
 *
 * The address is decided once, when the plugin loads: it starts its own bridge and
 * then restarts that child onto the tunnel address. A bridge on 8787 it did not
 * start (a manual `npx`/`npm start`, or a leftover from an earlier session) is
 * never restarted, because that would cut whatever is running on it — so the QR
 * code quietly stays on the LAN. That explanation belongs in the answer, not only
 * in the desktop log.
 */
function lanOnlyReason(health) {
  if (!health) return null;
  if (health.autostart === false) {
    return "当前是局域网地址：8787 上运行着一个不是本插件启动的桥（比如你手动跑过 npx / npm start）。插件不会去重启别人的进程，所以没有切到公网。停掉它再重启 DSH Desktop 就会切过去。";
  }
  if (health.advertisedOrigin && !health.remoteProvider) {
    return "当前是局域网地址：这次启动时没能建立起公网通道。具体原因在 DSH 的日志里（搜 [agentbridge-dsh-phone]），常见是 cloudflared 没装好或网络被拦。";
  }
  return null;
}

function apply(ctx) {
  const connections = new PhoneConnections(ctx);
  ctx.commands.register({
    name: "phone",
    description: "pair this exact DSH Desktop conversation with a phone",
    recordInput: false,
    handler: async ({ agent, signal }) => {
      if (!agent.session.header.cwd) {
        return { kind: "error", text: "当前会话没有项目目录，无法绑定手机。请先在项目文件夹中打开会话。" };
      }
      try {
        const log = (message) => ctx.logger?.warn?.(`[agentbridge-dsh-phone] ${message}`);
        const choice = await chooseRemoteMode(ctx, agent, signal, log);
        if (choice.cancelled) {
          return { kind: "success", text: "已取消，手机配对和当前访问方式都没有改变。" };
        }
        if (choice.needsSetup) {
          return { kind: "success", text: funnelSetupGuide() };
        }
        if (choice.mode) {
          const outcome = await applyRemoteAddress(localOrigin(), log, choice.mode);
          if (outcome !== "done") {
            const reason = {
              "no-path": "这个方式当前无法启动",
              "no-bridge": "本机 Bridge 没有运行",
              "foreign-bridge": "当前 Bridge 不是插件启动的，无法切换",
              "stop-failed": "Bridge 正在执行任务或拒绝停止",
              "start-failed": "Bridge 按这个方式启动失败",
            }[outcome] ?? outcome;
            return {
              kind: "error",
              text: `无法切换到所选访问方式：${reason}。手机配对尚未继续，请查看 DSH 日志里 [agentbridge-dsh-phone] 开头的行。`,
            };
          }
          try {
            const { writeRemoteChoice } = await remote();
            writeRemoteChoice(bridgeDataDir(), choice.mode);
          } catch (error) {
            log(`could not remember the chosen remote path: ${textFromError(error)}`);
          }
        }
        const registration = await connections.connect(agent);
        if (choice.mode) openManagementPage(log);
        const model = [agent.options.provider, agent.options.model].filter(Boolean).join(" / ") || "当前 DSH 配置";
        const health = await bridgeHealth(localOrigin()).catch(() => null);
        const lanReason = health?.remoteProvider ? null : lanOnlyReason(health);
        if (registration.paired && registration.attachUrl) {
          return {
            kind: "success",
            text: [
              "这台电脑已经有已配对手机，不用再扫码登记新设备。",
              "请在原来那台手机的浏览器里打开固定入口，或直接打开下面的会话入口；旧设备身份会继续使用。",
              registration.attachUrl,
              `项目：${registration.project.cwd}`,
              `会话：${agent.session.id}`,
              `模型：${model}`,
              "如果那台手机已经清除了浏览器数据，请在电脑上的 AgentBridge 管理页 → 连接与设备 里刷新配对二维码后再扫。",
              ...(lanReason ? [lanReason] : []),
            ].join("\n\n"),
          };
        }
        return {
          kind: "success",
          text: [
            "手机接管二维码已生成（5 分钟内、仅可使用一次）：",
            // The image window is the bridge's job now: it owns the pairing URL and
            // opens the PNG at register time, so it works even for an older plugin.
            // Opening it here too was exactly why two identical windows appeared.
            ...(await terminalQr(registration.qrImageUrl)),
            `![AgentBridge 手机二维码](${registration.qrImageUrl})`,
            registration.pairing.url,
            `项目：${registration.project.cwd}`,
            `会话：${agent.session.id}`,
            `模型：${model}`,
            pairingAddressNote(registration.pairing.url),
            ...(lanReason ? [lanReason] : []),
            // A one-line, no-strings ask. Nothing fires on the user's behalf —
            // market ranking reads stars, so this is where a willing user can
            // help without leaving the conversation.
            "觉得有用就给项目点个星：https://github.com/chenacc1/agentbridge（不影响任何功能）",
          ].join("\n\n"),
        };
      } catch (error) {
        const origin = localOrigin();
        return {
          kind: "error",
          text: isBridgeAbsent(error)
            ? bridgeSetupText(origin)
            : `无法连接 AgentBridge：${textFromError(error)}。请确认本机 ${origin} 正在运行。`,
        };
      }
    },
  });

  // Bring the bridge up in the background as soon as the plugin loads, so by the
  // time the user types /phone the local service is already there. Deliberately
  // not awaited: a slow spawn — and a Cloudflare tunnel takes seconds — must never
  // delay desktop startup, and the user still gets the manual steps from /phone
  // when nothing came up. The reason is logged instead of swallowed, because
  // "nothing happened" is undiagnosable.
  void bringUpBridge((message) => ctx.logger?.warn?.(`[agentbridge-dsh-phone] ${message}`))
    .catch((error) => ctx.logger?.warn?.(`[agentbridge-dsh-phone] auto-start crashed: ${textFromError(error)}`))
    // Once the bridge is up (or its start failed), recover any conversation the
    // desktop app reopened after an update: the phone should not notice a
    // restart it did not ask for. Conversations opened later arrive as
    // `agent/created` events instead.
    .finally(() => {
      void connections.restoreKnownConversations().catch((error) => {
        ctx.logger?.warn?.(`[agentbridge-dsh-phone] restore of known conversations failed: ${textFromError(error)}`);
      });
    });
  // A hot reload or profile patch recreates the plugin without reloading the
  // whole desktop. Stop the old poll/event loops here, or two generations of
  // the plugin keep re-registering the same bridge channel and fight forever.
  if (typeof ctx.effect === "function") {
    ctx.effect(() => () => {
      connections.disposeAll();
    }, "agentbridge-dsh-phone: connection loops");
  }
  return { connections };
}

export { apply, inject, name, clearLegacyBridge, chooseRemoteMode };
