import http from "node:http";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, stat, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import QRCode from "qrcode";
import { loadConfig } from "./config.js";
import { announceOriginChange } from "./origin-announcer.js";
import { EventStore } from "./event-store.js";
import { PairingManager } from "./pairing.js";
import { AdapterRegistry } from "./adapter-registry.js";
import { SessionManager } from "./session-manager.js";
import { EchoAdapter } from "./adapters/echo.js";
import { CodexAdapter } from "./adapters/codex.js";
import { ClaudeAdapter } from "./adapters/claude.js";
import { DeepSeekHarnessAdapter } from "./adapters/deepseek-harness.js";
import { DshDesktopAdapter } from "./adapters/dsh-desktop.js";
import { ZCodeNativeAdapter } from "./adapters/zcode-native.js";
import { DshDesktopChannelManager } from "./dsh-desktop-channels.js";
import { WorkspaceCatalog } from "./workspaces/workspace-catalog.js";
import { ConversationCatalog } from "./conversations/conversation-catalog.js";
import { Notifier } from "./notifier.js";
import { AttachmentStore, isImage } from "./attachments.js";
import { notificationLink, writeNotifyConfig } from "./config.js";

const sourceDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(sourceDir, "../public");
const BRIDGE_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? null;
  } catch {
    return null;
  }
})();

// How much of the newest event stream a fresh page receives before it asks for
// one conversation's history on demand.
const INITIAL_REPLAY_EVENTS = 500;

function json(res, statusCode, value, headers = {}) {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    // A renewal cookie rides every authenticated JSON response when the session
    // was just extended; explicit per-handler cookies (logout, revoke) still win.
    ...(res.renewCookie ? { "set-cookie": res.renewCookie } : {}),
    ...headers,
  });
  res.end(JSON.stringify(value));
}

function errorResponse(res, error) {
  const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
  const payload = { error: statusCode === 500 ? "Internal server error" : error.message };
  if (statusCode !== 500 && typeof error.code === "string") payload.code = error.code;
  if (statusCode !== 500 && error.diagnostics && typeof error.diagnostics === "object") payload.diagnostics = error.diagnostics;
  json(res, statusCode, payload);
}

function parseCookies(header = "") {
  const cookies = {};
  for (const item of header.split(";")) {
    const index = item.indexOf("=");
    if (index > 0) cookies[item.slice(0, index).trim()] = decodeURIComponent(item.slice(index + 1).trim());
  }
  return cookies;
}

function requestToken(req) {
  const authorization = req.headers.authorization;
  if (authorization?.startsWith("Bearer ")) return authorization.slice(7);
  return parseCookies(req.headers.cookie).agentbridge_session ?? null;
}

/**
 * Write the pairing QR to disk and open it with the system image viewer.
 *
 * The desktop's command result panel is height-capped, so a text QR is clipped there,
 * and a markdown image is rendered as plain text. A PNG in its own window is the only
 * rendering that always survives, and the bridge can do it on its own — no cooperation
 * from the caller needed. Failures are silent: the link in the result still works.
 */
async function openPairingImage(url, dataDir) {
  try {
    if (process.env.AGENTBRIDGE_NO_QR_WINDOW === "1") return;
    const file = path.join(dataDir, "phone-qr.png");
    await mkdir(path.dirname(file), { recursive: true }).catch(() => undefined);
    await QRCode.toFile(file, url, { type: "png", margin: 2, width: 640, errorCorrectionLevel: "M" });
    const opener = process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", file]]
      : process.platform === "darwin" ? ["open", [file]] : ["xdg-open", [file]];
    const child = spawn(opener[0], opener[1], { detached: true, stdio: "ignore" });
    child.unref();
  } catch {
    // A QR that cannot open a window is not a reason to fail the pairing.
  }
}

/** Raw upload body: attachments are binary, so they get their own reader. */
async function readBinary(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Request body is too large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readJson(req, maxBytes = 64 * 1024) {
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
    throw Object.assign(new Error("Content-Type must be application/json"), { statusCode: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Request body is too large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { statusCode: 400 });
  }
}

function isAdminSurface(req) {
  return req.agentbridgeSurface === "admin";
}

function requireAdminSurface(req) {
  if (!isAdminSurface(req)) {
    throw Object.assign(new Error("Local access only"), { statusCode: 403 });
  }
}

function cookieSecure(req, config) {
  // A request arriving through Funnel/cloudflared on loopback is still a public
  // HTTPS request: decide Secure from the listener surface, never from the peer
  // address of the local proxy.
  return config.secureCookies === true && req.agentbridgeSurface === "public";
}

function resolveAdminPort(config) {
  if (Number.isInteger(config.adminPort)) return config.adminPort;
  return config.port === 65535 ? 65534 : config.port + 1;
}

function requireSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let originHost;
  try { originHost = new URL(origin).host; } catch { originHost = ""; }
  const allowed = new Set([String(req.headers.host ?? "")]);
  // Tailscale Funnel/cloudflared may rewrite Host to the local upstream. The
  // public origin is the only other host a public listener should accept.
  if (req.agentbridgeSurface === "public" && req.agentbridgePublicOrigin) {
    try { allowed.add(new URL(req.agentbridgePublicOrigin).host); } catch { /* ignore */ }
  }
  if (!allowed.has(originHost)) {
    throw Object.assign(new Error("Cross-origin state changes are not allowed"), { statusCode: 403 });
  }
}

function sessionCookie(token, secure, sessionTtlMs) {
  const maxAge = Math.max(1, Math.floor(sessionTtlMs / 1000));
  return `agentbridge_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function accessKeyCookie(key, secure) {
  return `agentbridge_key=${encodeURIComponent(key)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=7776000${secure ? "; Secure" : ""}`;
}

function keyMatches(presented, accessKey) {
  if (!presented) return false;
  const candidate = createHash("sha256").update(String(presented)).digest();
  const expected = createHash("sha256").update(accessKey).digest();
  return timingSafeEqual(candidate, expected);
}

// When AGENTBRIDGE_ACCESS_KEY is set, every public-listener request must carry the
// key (pairing-URL query param, x-agentbridge-key header, or the cookie set by
// /api/access). Only the scope of the local-admin listener is exempt.
export function hasAccessKey(req, url, config) {
  if (!config.accessKey) return true;
  // Only the local-admin listener is exempt. A Funnel/cloudflared request also
  // arrives from loopback, and must still present the key.
  if (isAdminSurface(req)) return true;
  const presented = url.searchParams.get("key")
    ?? req.headers["x-agentbridge-key"]
    ?? parseCookies(req.headers.cookie).agentbridge_key;
  return keyMatches(presented, config.accessKey);
}

function requireAccessKey(req, url, config) {
  if (!hasAccessKey(req, url, config)) {
    throw Object.assign(new Error("Access key required"), { statusCode: 401 });
  }
}

async function registerLocalProject(workspaceCatalog, projects, requestedPath) {
  const workspace = await workspaceCatalog.register({ requestedPath, source: "local" });
  projects.set(workspace.alias, workspace.canonicalPath);
  return {
    id: workspace.id,
    alias: workspace.alias,
    name: workspace.name,
    cwd: workspace.canonicalPath,
  };
}

// KaTeX ships its own CSS and fonts. Serving them from the installed package
// keeps formula rendering local: nothing about this bridge is fetched from a CDN.
const KATEX_DIR = path.resolve(sourceDir, "../node_modules/katex/dist");
const KATEX_TYPES = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};
const CONTENT_SECURITY_POLICY = "default-src 'self'; img-src 'self' data:; "
  // KaTeX positions every glyph with an inline style attribute, so formulas need
  // inline styles. Scripts stay restricted to same-origin files.
  + "style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";

async function serveKatex(res, pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice("/vendor/katex/".length));
  } catch {
    return false;
  }
  if (!relative || relative.includes("..") || relative.includes("\\") || relative.includes("\0")) return false;
  const type = KATEX_TYPES[path.extname(relative).toLowerCase()];
  if (!type) return false;
  const filePath = path.resolve(KATEX_DIR, relative);
  if (!filePath.startsWith(KATEX_DIR + path.sep)) return false;
  let content;
  try {
    content = await readFile(filePath);
  } catch {
    return false;
  }
  res.writeHead(200, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(content);
  return true;
}

/**
 * Immutable caching for the shell's own assets.
 *
 * Everything used to be `no-store`, which meant a phone re-downloaded the app and
 * the 456 KB background on every single visit — the most expensive part of opening
 * the console over a tunnel. Each asset now carries a content hash in its URL
 * (`/app.js?v=ab12cd34`), the HTML itself stays `no-store`, and a request whose
 * version matches is cached for a year. Changing a file changes its hash, so there
 * is no stale-asset failure mode: the shell always asks for the current one.
 */
const ASSET_VERSIONS = new Map();
// The rewritten shell is memoised, but keyed on the source files' mtime+size: editing a
// file under public/ must take effect on the next request, exactly as it did before
// versioning existed. Only a real content change pays for the rebuild.
const SHELL_SOURCES = [
  "index.html", "styles.css", "app.js", "skin.js", "liquid-engine.js", "adapter-capabilities.js",
  "workspace-navigation.js", "markdown.js", "highlight.js", "transcript.js", "command-id.js", "background.jpg",
];
let SHELL_HTML = null;
let SHELL_KEY = null;

async function currentShell() {
  const parts = await Promise.all(SHELL_SOURCES.map(async (file) => {
    const info = await stat(path.join(publicDir, file));
    return `${file}:${info.mtimeMs}:${info.size}`;
  }));
  const key = parts.join("|");
  if (SHELL_HTML && key === SHELL_KEY) return SHELL_HTML;
  SHELL_HTML = await buildShell();
  SHELL_KEY = key;
  return SHELL_HTML;
}

function assetVersion(content) {
  return createHash("sha256").update(content).digest("hex").slice(0, 10);
}

async function buildShell() {
  const read = (file) => readFile(path.join(publicDir, file));
  const [html, css, app, skin, engine, adapterCaps, navigation, markdown, highlight, transcript, commandId, background] = await Promise.all([
    read("index.html"), read("styles.css"), read("app.js"), read("skin.js"), read("liquid-engine.js"),
    read("adapter-capabilities.js"),
    read("workspace-navigation.js"), read("markdown.js"), read("highlight.js"),
    read("transcript.js"), read("command-id.js"), read("background.jpg"),
  ]);
  // One version for the whole JS bundle graph. Hashing each module separately would
  // need a transitive pass (a change in markdown.js must also invalidate transcript.js,
  // which imports it), and the modules are a few dozen KB — so one stamp is both
  // simpler and correct. The photo gets its own, because it is the only large asset
  // and the stylesheet can carry its version.
  const jsBundle = Buffer.concat([app, skin, engine, adapterCaps, navigation, markdown, highlight, transcript, commandId]);
  const jsVersion = assetVersion(jsBundle);
  const photoVersion = assetVersion(background);
  const cssText = css.toString("utf8").replace(/url\("\/background\.jpg"\)/g, `url("/background.jpg?v=${photoVersion}")`);
  const cssVersion = assetVersion(Buffer.from(cssText, "utf8"));
  for (const file of ["app.js", "skin.js", "liquid-engine.js", "adapter-capabilities.js", "workspace-navigation.js", "markdown.js", "highlight.js", "transcript.js", "command-id.js"]) {
    ASSET_VERSIONS.set(`/${file}`, jsVersion);
  }
  ASSET_VERSIONS.set("/styles.css", cssVersion);
  ASSET_VERSIONS.set("/background.jpg", photoVersion);

  let appText = app.toString("utf8");
  for (const file of ["adapter-capabilities.js", "workspace-navigation.js", "markdown.js", "highlight.js", "transcript.js", "command-id.js"]) {
    appText = appText.split(`from "/${file}"`).join(`from "/${file}?v=${jsVersion}"`);
  }
  // skin.js 引入玻璃球的 WebGL 引擎；这一步不加版本，浏览器会一直按 no-store 重取。
  const skinText = skin.toString("utf8")
    .split('from "/liquid-engine.js"').join(`from "/liquid-engine.js?v=${jsVersion}"`);
  // transcript.js imports markdown.js and highlight.js, which app.js never mentions.
  const transcriptText = transcript.toString("utf8")
    .split('from "/markdown.js"').join(`from "/markdown.js?v=${jsVersion}"`)
    .split('from "/highlight.js"').join(`from "/highlight.js?v=${jsVersion}"`);

  let shell = html.toString("utf8");
  shell = shell.split('"/styles.css"').join(`"/styles.css?v=${cssVersion}"`);
  shell = shell.split('"/app.js"').join(`"/app.js?v=${jsVersion}"`);
  shell = shell.split('"/skin.js"').join(`"/skin.js?v=${jsVersion}"`);
  return { shell, cssText, appText, skinText, transcriptText, jsVersion, cssVersion, photoVersion };
}
async function serveStatic(res, pathname, search) {
  if (pathname.startsWith("/vendor/katex/")) return serveKatex(res, pathname);
  const files = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/pair": ["index.html", "text/html; charset=utf-8"],
    "/enroll": ["enroll.html", "text/html; charset=utf-8"],
    "/enroll.js": ["enroll.js", "text/javascript; charset=utf-8"],
    "/app.js": ["app.js", "text/javascript; charset=utf-8"],
    "/skin.js": ["skin.js", "text/javascript; charset=utf-8"],
    "/liquid-engine.js": ["liquid-engine.js", "text/javascript; charset=utf-8"],
    "/adapter-capabilities.js": ["adapter-capabilities.js", "text/javascript; charset=utf-8"],
    "/workspace-navigation.js": ["workspace-navigation.js", "text/javascript; charset=utf-8"],
    "/markdown.js": ["markdown.js", "text/javascript; charset=utf-8"],
    "/highlight.js": ["highlight.js", "text/javascript; charset=utf-8"],
    "/transcript.js": ["transcript.js", "text/javascript; charset=utf-8"],
    "/command-id.js": ["command-id.js", "text/javascript; charset=utf-8"],
    "/styles.css": ["styles.css", "text/css; charset=utf-8"],
    "/background.jpg": ["background.jpg", "image/jpeg"],
  };
  const target = files[pathname];
  if (!target) return false;
  const version = new URLSearchParams(search ?? "").get("v");
  const currentVersion = ASSET_VERSIONS.get(pathname);
  const immutable = Boolean(version && currentVersion && version === currentVersion);
  // The stylesheet is rewritten so its own URL only changes when the photo does.
  const shell = await currentShell();
  const content = pathname === "/styles.css"
    ? Buffer.from(shell.cssText, "utf8")
    : pathname === "/app.js"
      ? Buffer.from(shell.appText, "utf8")
      : pathname === "/skin.js"
        ? Buffer.from(shell.skinText, "utf8")
        : pathname === "/transcript.js"
          ? Buffer.from(shell.transcriptText, "utf8")
          : pathname === "/" || pathname === "/pair"
            ? Buffer.from(shell.shell, "utf8")
            : await readFile(path.join(publicDir, target[0]));
  res.writeHead(200, {
    "content-type": target[1],
    "cache-control": immutable
      ? "public, max-age=31536000, immutable"
      : "no-store",
    "content-security-policy": CONTENT_SECURITY_POLICY,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  res.end(content);
  return true;
}

export async function createBridge(options = {}) {
  const config = options.config ?? loadConfig();
  const workspaceCatalog = options.workspaceCatalog ?? new WorkspaceCatalog({
    filePath: path.join(config.dataDir, "workspaces.json"),
    initialProjects: config.projects,
  });
  await workspaceCatalog.init();
  for (const workspace of workspaceCatalog.list()) {
    if (workspace.enabled) config.projects.set(workspace.alias, workspace.canonicalPath);
  }
  const eventStore = options.eventStore ?? new EventStore({ filePath: path.join(config.dataDir, "events.jsonl") });
  await eventStore.init();
  const conversationCatalog = options.conversationCatalog ?? new ConversationCatalog({
    filePath: path.join(config.dataDir, "bridge-sessions.json"),
  });
  await conversationCatalog.init();
  const pairing = options.pairing ?? new PairingManager({
    ...config,
    storePath: config.dataDir ? path.join(config.dataDir, "sessions.json") : null,
  });
  const registry = options.registry ?? new AdapterRegistry();
  const dshDesktopChannels = options.dshDesktopChannels ?? new DshDesktopChannelManager();
  if (!options.registry) {
    registry.register(new EchoAdapter());
    registry.register(new CodexAdapter());
    registry.register(new ClaudeAdapter());
    registry.register(new DeepSeekHarnessAdapter());
    registry.register(new DshDesktopAdapter({ channels: dshDesktopChannels }));
    registry.register(new ZCodeNativeAdapter());
  }
  // Notifications are optional: an unset webhook keeps the notifier inert.
  const notifier = options.notifier ?? new Notifier({
    webhookUrl: config.notifyWebhook,
    format: config.notifyFormat,
    chatId: config.notifyChatId,
    token: config.notifyToken,
    channel: config.notifyChannel,
    muted: config.notifyMuted,
    linkUrl: notificationLink(config),
    logger: console,
  });
  // One read of the shell per process; index.html and styles.css are rewritten from
  // it, so a deploy changes hashes without a build step.
  await currentShell();
  const attachments = options.attachments ?? new AttachmentStore({ dataDir: config.dataDir });
  await attachments.init();
  const sessions = options.sessions ?? new SessionManager({
    eventStore,
    registry,
    projects: config.projects,
    conversationCatalog,
    workspaceCatalog,
    notifier,
    attachments,
  });
  let currentPairing = pairing.createPairing(config.advertisedOrigin);
  const enrollmentUrlOf = (ticket, ticketId) => (
    `${config.advertisedOrigin}/enroll?ticket=${encodeURIComponent(ticket)}`
    + `&ticketId=${encodeURIComponent(ticketId)}`
    + (config.accessKey ? `&key=${encodeURIComponent(config.accessKey)}` : "")
  );
  const dshQrTargets = new Map();
  let shuttingDown = false;
  let shutdownPromise = null;

  const shutdown = () => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      await sessions.shutdown();
      const closeOne = (target) => new Promise((resolve, reject) => {
        if (!target?.listening) {
          resolve();
          return;
        }
        const forceClose = setTimeout(() => target.closeAllConnections?.(), 1_500);
        forceClose.unref?.();
        target.close((error) => {
          clearTimeout(forceClose);
          if (error) reject(error);
          else resolve();
        });
        target.closeIdleConnections?.();
      });
      await Promise.all([closeOne(server), closeOne(publicServer)]);
      await options.onShutdown?.();
    })();
    return shutdownPromise;
  };

  /**
   * A restart requested by the plugin must not cut a running Agent turn in half.
   *
   * The plugin retries on the next desktop launch in that case; refusing is the
   * safer answer than silently killing work the user is waiting on.
   */
  const refuseWhenBusy = () => {
    const active = sessions.list().filter((session) => ["starting", "running", "stopping"].includes(session.status));
    if (!active.length) return;
    throw Object.assign(new Error("仍有 Agent 任务正在运行，请先停止任务再关闭 Bridge"), {
      statusCode: 409,
      code: "ACTIVE_SESSIONS",
      diagnostics: {
        count: active.length,
        sessions: active.map(({ id, title, status, adapterId }) => ({ id, title, status, adapterId })),
      },
    });
  };

  const handleRequest = async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    try {
      if (req.method === "GET" && url.pathname === "/api/health") {
        // The advertised origin is public information (it is printed inside every
        // QR code), and exposing it here is what lets the DSH plugin notice that a
        // running bridge still advertises a stale address.
        return json(res, shuttingDown ? 503 : 200, {
          ok: !shuttingDown,
          shuttingDown,
          version: BRIDGE_VERSION,
          lastSeq: eventStore.lastSeq,
          advertisedOrigin: config.advertisedOrigin,
          accessKeyRequired: Boolean(config.accessKey),
          autostart: config.autostart === true,
          remoteProvider: config.remoteProvider,
          ports: {
            public: Number.isInteger(config.port) ? config.port : null,
            admin: resolveAdminPort(config),
          },
          // Why a notification did or did not arrive is otherwise invisible: the
          // console shows a button, the phone shows nothing, and the reason is a log
          // line nobody reads.
          notifications: {
            enabled: notifier.enabled,
            format: notifier.format,
            channel: notifier.channel ?? null,
            muted: notifier.muted,
            failures: notifier.failureCount ?? 0,
            lastResult: notifier.lastResult ?? null,
          },
        });
      }

      if (shuttingDown) throw Object.assign(new Error("AgentBridge is shutting down"), { statusCode: 503, code: "BRIDGE_SHUTTING_DOWN" });

      // Key-exchange endpoint: exempt from the gate itself, but rate-worthy of
      // the same-origin check so other sites cannot plant the key cookie.
      if (req.method === "POST" && url.pathname === "/api/access") {
        if (!config.accessKey) throw Object.assign(new Error("Access key gate is not enabled"), { statusCode: 404 });
        requireSameOrigin(req);
        const body = await readJson(req);
        if (!keyMatches(body.key, config.accessKey)) {
          throw Object.assign(new Error("Access key is incorrect"), { statusCode: 401 });
        }
        return json(res, 200, { ok: true }, { "set-cookie": accessKeyCookie(config.accessKey, cookieSecure(req, config)) });
      }

      let localMatch;
      if (req.method === "GET" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/poll$/))) {
        requireAdminSurface(req);
        return json(res, 200, dshDesktopChannels.poll(localMatch[1], requestToken(req), url.searchParams.get("after")));
      }

      if (req.method === "POST" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/events$/))) {
        requireAdminSurface(req);
        // 1 MB keeps a busy session's event batches under the cap: the companion picks
        // batches by byte budget, and the events the phone actually displays are small.
        const body = await readJson(req, 1024 * 1024);
        // The integration shrinks any single event that could not share a batch, so
        // the cap still bounds one batch instead of refusing it.
        return json(res, 202, await dshDesktopChannels.ingest(localMatch[1], requestToken(req), body.events));
      }

      if (req.method === "POST" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/interactions$/))) {
        requireAdminSurface(req);
        const body = await readJson(req, 256 * 1024);
        return json(res, 202, await dshDesktopChannels.ingestInteractions(localMatch[1], requestToken(req), body.interactions));
      }

      if (req.method === "POST" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/results$/))) {
        requireAdminSurface(req);
        const body = await readJson(req);
        return json(res, 202, dshDesktopChannels.complete(localMatch[1], requestToken(req), String(body.requestId ?? ""), body.result));
      }

      // A PNG of the same QR. The text version above is fine for a terminal, but the
      // desktop's result panel is height-capped, so a 16-line code gets clipped and
      // cannot be scanned. The plugin saves this file and opens it in the image viewer.
      if (req.method === "GET" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/qr\.png$/))) {
        requireAdminSurface(req);
        const pngTarget = dshQrTargets.get(localMatch[1]);
        if (!pngTarget || pngTarget.expiresAt <= Date.now()) throw Object.assign(new Error("Pairing QR has expired"), { statusCode: 410 });
        const png = await QRCode.toBuffer(pngTarget.url, { type: "png", margin: 2, width: 640, errorCorrectionLevel: "M" });
        res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
        return res.end(png);
      }

      // The same QR as text, so /phone can print it straight into the conversation
      // instead of leaving a markdown image link that the command output never renders.
      if (req.method === "GET" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/qr\.txt$/))) {
        requireAdminSurface(req);
        const asciiTarget = dshQrTargets.get(localMatch[1]);
        if (!asciiTarget || asciiTarget.expiresAt <= Date.now()) throw Object.assign(new Error("Pairing QR has expired"), { statusCode: 410 });
        // "utf8" renders with block characters and no ANSI escapes. The terminal
        // renderer wraps every row in colour codes, and the desktop panel prints the
        // command output literally — the reader saw `[47m[30m` inside the QR.
        const ascii = await QRCode.toString(asciiTarget.url, { type: "utf8", margin: 2, small: true, errorCorrectionLevel: "M" });
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        return res.end(ascii);
      }

      if (req.method === "GET" && (localMatch = url.pathname.match(/^\/api\/local\/dsh-desktop\/channels\/([^/]+)\/qr\.svg$/))) {
        requireAdminSurface(req);
        const target = dshQrTargets.get(localMatch[1]);
        if (!target || target.expiresAt <= Date.now()) throw Object.assign(new Error("Pairing QR has expired"), { statusCode: 410 });
        const svg = await QRCode.toString(target.url, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
        res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
        return res.end(svg);
      }

      if (req.method === "GET" && (localMatch = url.pathname.match(/^\/api\/local\/pairings\/([^/]+)\/qr\.svg$/))) {
        requireAdminSurface(req);
        const target = pairing.getPendingPairing(localMatch[1]);
        const svg = await QRCode.toString(target.url, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
        res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
        return res.end(svg);
      }

      if (req.method === "GET" && url.pathname === "/api/bootstrap") {
        requireAdminSurface(req);
        return json(res, 200, { machineName: config.machineName, pairing: currentPairing });
      }

      if (req.method === "GET" && url.pathname === "/api/pairing/qr.svg") {
        requireAdminSurface(req);
        const svg = await QRCode.toString(currentPairing.url, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
        res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
        return res.end(svg);
      }

      if (req.method === "POST" && url.pathname === "/api/pairing/rotate") {
        requireAdminSurface(req);
        requireSameOrigin(req);
        currentPairing = pairing.createPairing(config.advertisedOrigin);
        return json(res, 201, { pairing: currentPairing });
      }

      if (req.method === "POST" && url.pathname === "/api/local-session") {
        requireAdminSurface(req);
        requireSameOrigin(req);
        const local = pairing.createSession("Desktop browser");
        return json(res, 201, { device: { id: local.id, deviceName: local.deviceName, expiresAt: local.expiresAt } }, {
          // The desktop dashboard is intentionally opened over loopback HTTP,
          // even when the advertised phone origin is HTTPS (Cloudflare mode).
          // A Secure cookie would be discarded by the local browser.
          "set-cookie": sessionCookie(local.token, false, config.sessionTtlMs),
        });
      }

      if (req.method === "POST" && url.pathname === "/api/local/workspaces") {
        requireAdminSurface(req);
        requireSameOrigin(req);
        const body = await readJson(req);
        const project = await registerLocalProject(workspaceCatalog, config.projects, body.path);
        const workspace = workspaceCatalog.listPublic().find((item) => item.id === project.id);
        return json(res, 201, { workspace });
      }

      if (req.method === "POST" && url.pathname === "/api/local/phone") {
        requireAdminSurface(req);
        requireSameOrigin(req);
        const body = await readJson(req);
        const project = await registerLocalProject(workspaceCatalog, config.projects, body.cwd);
        const device = pairing.createSession("Local launcher");
        const sessionInput = {
          adapterId: String(body.adapterId || "claude"),
          projectAlias: project.alias,
          providerSessionId: body.providerSessionId,
          title: body.title,
          commandId: String(body.commandId || `local-${Date.now()}`),
          device,
        };
        const session = body.providerSessionId
          ? await sessions.attach(sessionInput)
          : await sessions.create(sessionInput);
        currentPairing = pairing.createPairing(config.advertisedOrigin, { targetSessionId: session.id });
        const address = server.address();
        const localPort = typeof address === "object" && address ? address.port : config.port;
        const qrImageUrl = `http://127.0.0.1:${localPort}/api/local/pairings/${encodeURIComponent(currentPairing.id)}/qr.svg`;
        return json(res, 201, { session, pairing: currentPairing, qrImageUrl, project: { alias: project.alias } });
      }

      if (req.method === "POST" && url.pathname === "/api/local/dsh-desktop/register") {
        requireAdminSurface(req);
        requireSameOrigin(req);
        const body = await readJson(req, 1024 * 1024);
        const providerSessionId = String(body.sessionId ?? "");
        if (providerSessionId.length < 8 || providerSessionId.length > 200) {
          throw Object.assign(new Error("A valid DSH session id is required"), { statusCode: 400 });
        }
        const project = await registerLocalProject(workspaceCatalog, config.projects, body.cwd);
        const title = String(body.title || `${path.basename(project.cwd)} · DSH Desktop`).slice(0, 100);
        // The DSH-side integration is a copy inside the DSH profile; a stale copy is
        // the classic "I changed it but nothing happened" trap, so the bridge records
        // what it was told and says so out loud.
        const integrationVersion = Number.isSafeInteger(body.integrationVersion) ? body.integrationVersion : 0;
        const registration = dshDesktopChannels.register({
          providerSessionId,
          cwd: project.cwd,
          title,
          provider: String(body.provider || "").slice(0, 100),
          model: String(body.model || "").slice(0, 160),
          modelDirectory: body.modelDirectory,
          integrationVersion,
        });
        const channel = {
          id: registration.id,
          token: registration.token,
          pollPath: `/api/local/dsh-desktop/channels/${registration.id}/poll`,
          eventsPath: `/api/local/dsh-desktop/channels/${registration.id}/events`,
          interactionsPath: `/api/local/dsh-desktop/channels/${registration.id}/interactions`,
          resultsPath: `/api/local/dsh-desktop/channels/${registration.id}/results`,
        };
        // A conversation the phone asked for: the bridge session already exists in
        // `starting`, so registration completes that request instead of minting a
        // second pairing. The waiting `adapter.start()` binds the provider session.
        const bridgeSessionId = typeof body.bridgeSessionId === "string" ? body.bridgeSessionId : "";
        if (bridgeSessionId) {
          const settled = dshDesktopChannels.settleCreate(bridgeSessionId, {
            providerSessionId,
            title,
            provider: String(body.provider || "").slice(0, 100),
            model: String(body.model || "").slice(0, 160),
            modelDirectory: dshDesktopChannels.metadata(providerSessionId)?.modelDirectory ?? null,
          });
          if (!settled) dshDesktopChannels.revoke(registration.id);
          if (!settled) throw Object.assign(new Error("That create request is no longer waiting"), { statusCode: 409 });
          return json(res, 201, {
            created: true,
            sessionId: bridgeSessionId,
            project: { alias: project.alias, cwd: project.cwd },
            channel,
          });
        }
        // A reconnect is the companion noticing the bridge forgot its channel. It
        // must not consume a pairing code, mint a device, or take the lease away
        // from the phone that is already driving this conversation.
        const reconnecting = body.reconnect === true;
        // An automatic restore (the desktop app just restarted and is opening a
        // conversation the phone already owns) passes `existingOnly`: it must bind
        // the bridge session that already exists and never create a new one, or
        // simply opening a never-paired conversation would fill the phone's
        // workspace drawer with sessions nobody asked for.
        if (reconnecting && body.existingOnly === true
          && !sessions.findByProvider("deepseek-harness-desktop", providerSessionId)) {
          dshDesktopChannels.revoke(registration.id);
          throw Object.assign(new Error("No AgentBridge session is bound to this conversation"), { statusCode: 404 });
        }
        const hasPairedPhone = !reconnecting && typeof pairing.listPairedPhones === "function"
          && pairing.listPairedPhones().length > 0;
        // A new desktop conversation does not need to re-enroll the phone that
        // already owns this computer. Leave the control lease empty so the
        // existing phone can claim it when it opens the session link.
        const device = reconnecting || hasPairedPhone ? null : pairing.createSession("DSH Desktop /phone");
        let session;
        try {
          session = await sessions.attach({
            adapterId: "deepseek-harness-desktop",
            projectAlias: project.alias,
            providerSessionId,
            title,
            commandId: `dsh-phone-${registration.id}`,
            device,
          });
        } catch (error) {
          dshDesktopChannels.revoke(registration.id);
          throw error;
        }
        if (reconnecting) {
          return json(res, 200, {
            session,
            reconnected: true,
            project: { alias: project.alias, cwd: project.cwd },
            channel,
          });
        }
        if (hasPairedPhone) {
          return json(res, 201, {
            session,
            paired: true,
            attachUrl: `${config.advertisedOrigin}/?session=${encodeURIComponent(session.id)}`,
            project: { alias: project.alias, cwd: project.cwd },
            channel,
          });
        }
        currentPairing = pairing.createPairing(config.advertisedOrigin, { targetSessionId: session.id });
        dshQrTargets.set(registration.id, { url: currentPairing.url, expiresAt: currentPairing.expiresAt });
        // The bridge opens the QR itself instead of relying on the caller: a plugin
        // that predates the image path would otherwise leave the reader with a QR that
        // the result panel clips. Best-effort — a headless bridge just skips it.
        void openPairingImage(currentPairing.url, config.dataDir);
        const address = server.address();
        const localPort = typeof address === "object" && address ? address.port : config.port;
        const qrImageUrl = `http://127.0.0.1:${localPort}/api/local/dsh-desktop/channels/${registration.id}/qr.svg`;
        return json(res, 201, {
          session,
          pairing: currentPairing,
          project: { alias: project.alias, cwd: project.cwd },
          qrImageUrl,
          channel,
        });
      }

      // Which conversations should a freshly started desktop companion re-attach?
      //
      // After DSH Desktop updates or restarts, the bridge still has the sessions
      // and history the phone was using, but the desktop-side channel is gone and
      // nothing re-registers it: the phone reads "桌面端未连接" until someone runs
      // /phone again. The companion asks this endpoint on startup and whenever a
      // conversation is opened, and re-registers only these — a never-paired
      // conversation stays silent instead of appearing as a new session.
      if (req.method === "GET" && url.pathname === "/api/local/dsh-desktop/expected") {
        requireAdminSurface(req);
        const providerSessionIds = [];
        for (const session of sessions.list()) {
          if (session.adapterId !== "deepseek-harness-desktop") continue;
          const providerSessionId = session.providerSessionId;
          if (!providerSessionId) continue;
          if (dshDesktopChannels.isOnline(providerSessionId)) continue;
          providerSessionIds.push(providerSessionId);
        }
        return json(res, 200, { providerSessionIds: [...new Set(providerSessionIds)] });
      }

      if (req.method === "POST" && url.pathname === "/api/pairings/exchange") {
        requireAccessKey(req, url, config);
        requireSameOrigin(req);
        const body = await readJson(req);
        const existing = pairing.authenticate(requestToken(req));
        let mobile;
        let reused = false;
        if (existing && existing.kind !== "desktop") {
          // The same already-paired phone scanned a fresh /phone QR. Keep its
          // device identity and credential; only move it to the requested session.
          const pending = pairing.getPendingPairing(body.code);
          pairing.consumePairing(body.code);
          mobile = { ...existing, targetSessionId: pending.targetSessionId };
          reused = true;
          if (pending.targetSessionId) pairing.setLastSession(existing.id, pending.targetSessionId);
        } else {
          mobile = pairing.exchange(body.code, String(body.deviceName || "WeChat mobile").slice(0, 80));
        }
        if (mobile.targetSessionId) {
          await sessions.claimControl({
            sessionId: mobile.targetSessionId,
            commandId: `pairing-${body.code}`,
            device: mobile,
            force: true,
          });
        }
        return json(res, reused ? 200 : 201, {
          device: { id: mobile.id, deviceName: mobile.deviceName, expiresAt: mobile.expiresAt },
          targetSessionId: mobile.targetSessionId,
          reused,
        }, {
          ...(reused ? {} : { "set-cookie": sessionCookie(mobile.token, cookieSecure(req, config), config.sessionTtlMs) }),
        });
      }

      // A new phone redeems a short-lived ticket created by an already-paired
      // phone. The ticket is the authorization; no old cookie is copied.
      if (req.method === "POST" && url.pathname === "/api/devices/enroll") {
        requireAccessKey(req, url, config);
        requireSameOrigin(req);
        const body = await readJson(req);
        const device = pairing.redeemEnrollmentTicket(
          String(body.ticketId ?? ""),
          String(body.ticket ?? ""),
          String(body.deviceName || "New phone").slice(0, 80),
        );
        return json(res, 201, {
          device: { id: device.id, deviceName: device.deviceName, expiresAt: device.expiresAt },
          targetSessionId: device.lastSessionId,
        }, {
          "set-cookie": sessionCookie(device.token, cookieSecure(req, config), config.sessionTtlMs),
        });
      }

      // This is deliberately not a pairing QR. It only opens the stable app
      // address, where an already-paired phone can use its existing cookie.
      if (req.method === "GET" && url.pathname === "/api/return-qr.svg") {
        requireAdminSurface(req);
        const entryUrl = `${config.advertisedOrigin}/${config.accessKey ? `?key=${encodeURIComponent(config.accessKey)}` : ""}`;
        const image = await QRCode.toString(entryUrl, { type: "svg", margin: 1, width: 320, errorCorrectionLevel: "M" });
        res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
        return res.end(image);
      }

      // The application shell is public so a newly scanned phone can render the
      // pairing screen before it owns a session cookie. All data APIs below this
      // point remain authenticated (and gated by the access key when enabled).
      if (req.method === "GET" && await serveStatic(res, url.pathname, url.search)) return;

      // The DSH plugin starts this bridge itself and sometimes has to restart it,
      // because the address it advertises (cloudflared hostname) only exists after
      // the tunnel is up. Restarting needs a stop, and a stop needs an
      // authorisation: loopback alone would let any local page POST here, so the
      // caller must also present the token the plugin generated when it spawned
      // this process. The token lives in the bridge's data directory, which keeps
      // it out of the command line and out of the logs.
      if (req.method === "POST" && url.pathname === "/api/local/autostart/shutdown") {
        requireAdminSurface(req);
        if (!config.autostartToken || !keyMatches(req.headers["x-agentbridge-autostart"], config.autostartToken)) {
          throw Object.assign(new Error("Autostart token required"), { statusCode: 401 });
        }
        refuseWhenBusy();
        shuttingDown = true;
        json(res, 202, { accepted: true, message: "AgentBridge is restarting to change its public address" });
        setImmediate(() => {
          void shutdown().catch((error) => {
            console.error("AgentBridge safe shutdown failed", error);
            shuttingDown = false;
            shutdownPromise = null;
          });
        });
        return;
      }

      requireAccessKey(req, url, config);
      const device = pairing.authenticate(requestToken(req));
      if (!device) throw Object.assign(new Error("Authentication required"), { statusCode: 401 });

      // Sliding renewal: a phone that keeps using the console is never asked to
      // scan a QR again merely because its original window ran out. The refreshed
      // cookie rides whichever response this request produces (JSON or SSE), so
      // opening the app once is enough for the device to stay paired. Idle
      // sessions still expire on the normal TTL.
      //
      // Guarded on the method: a store that predates this (or a mixed install) would
      // otherwise throw on every authenticated request and take the whole bridge down.
      if (typeof pairing.renewIfNeeded === "function" && pairing.renewIfNeeded(device.id)) {
        res.renewCookie = sessionCookie(
          requestToken(req),
          cookieSecure(req, config),
          config.sessionTtlMs,
        );
      }

      if (req.method === "GET" && url.pathname === "/api/devices") {
        return json(res, 200, { devices: pairing.listDevices(), currentDeviceId: device.id });
      }

      if (req.method === "GET" && url.pathname === "/api/devices/enroll-ticket/qr.svg") {
        const ticketId = String(url.searchParams.get("ticketId") ?? "");
        const entry = pairing.getEnrollmentTicket(ticketId, device.id);
        const image = await QRCode.toString(enrollmentUrlOf(entry.ticket, entry.ticketId), {
          type: "svg",
          margin: 1,
          width: 420,
          errorCorrectionLevel: "M",
        });
        res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store" });
        return res.end(image);
      }

      if (req.method === "POST" && url.pathname === "/api/devices/enroll-ticket") {
        requireSameOrigin(req);
        const ticket = pairing.createEnrollmentTicket(device.id);
        return json(res, 201, {
          ticketId: ticket.ticketId,
          url: enrollmentUrlOf(ticket.ticket, ticket.ticketId),
          qrImageUrl: `/api/devices/enroll-ticket/qr.svg?ticketId=${encodeURIComponent(ticket.ticketId)}`,
          expiresAt: ticket.expiresAt,
        });
      }

      if (req.method === "GET" && url.pathname === "/api/workspaces") {
        return json(res, 200, {
          revision: workspaceCatalog.revision,
          items: workspaceCatalog.listPublic(),
        });
      }

      if (req.method === "GET" && url.pathname === "/api/conversations") {
        const workspaceId = String(url.searchParams.get("workspaceId") ?? "");
        const adapterId = String(url.searchParams.get("adapterId") ?? "");
        const workspace = workspaceCatalog.get(workspaceId);
        if (!workspace || !workspace.enabled) throw Object.assign(new Error("Workspace not found"), { statusCode: 404 });
        const refresh = url.searchParams.get("refresh") === "1";
        let discovery = null;
        if (refresh) {
          requireSameOrigin(req);
          if (!adapterId) throw Object.assign(new Error("adapterId is required for provider discovery"), { statusCode: 400 });
          discovery = await sessions.discover({ workspaceId: workspace.id, adapterId });
        }
        return json(res, 200, {
          revision: conversationCatalog.revision,
          items: sessions.list({ workspaceId: workspace.id, adapterId: adapterId || null }),
          ...(discovery ? { discovery: {
            created: discovery.created,
            updated: discovery.updated,
            diagnostics: discovery.diagnostics,
          } } : {}),
        });
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        return json(res, 200, {
          machine: { id: "local", name: config.machineName },
          device,
          projects: workspaceCatalog.listPublic().map((workspace) => workspace.alias),
          workspaces: workspaceCatalog.listPublic(),
          adapters: await registry.describe(),
          sessions: sessions.list(),
          lastSeq: eventStore.lastSeq,
          notifications: { enabled: notifier.enabled, format: notifier.format, channel: notifier.channel, muted: notifier.muted },
          desktopIntegration: dshDesktopChannels.integrationStatus(),
        });
      }

      if (req.method === "GET" && url.pathname === "/api/search") {
        const query = String(url.searchParams.get("q") ?? "").slice(0, 200);
        const limit = Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30;
        const found = await eventStore.search(query, { limit });
        const titles = new Map(sessions.list().map((session) => [session.id, session]));
        return json(res, 200, {
          query,
          truncated: found.truncated,
          scanned: found.scanned,
          hits: found.hits.map((hit) => {
            const session = titles.get(hit.sessionId) ?? null;
            return {
              ...hit,
              sessionTitle: session?.title ?? null,
              adapterId: session?.adapterId ?? null,
            };
          }),
        }, { "cache-control": "no-store" });
      }

      // The mute switch lives on the phone, so this endpoint cannot be loopback-only.
      // It touches exactly one thing (the `muted` flag) and persists it, so the state
      // survives a restart and a double-clicked launcher.
      if (req.method === "POST" && url.pathname === "/api/notifications") {
        // This route is handled before the shared POST guard below, so it needs the
        // same-origin check explicitly: without it any page on this machine could
        // mute the phone's notifications.
        requireSameOrigin(req);
        const body = await readJson(req);
        if (typeof body.muted !== "boolean") throw Object.assign(new Error("muted must be true or false"), { statusCode: 400 });
        const muted = notifier.setMuted(body.muted);
        writeNotifyConfig(config.dataDir, { muted });
        return json(res, 200, { notifications: { enabled: notifier.enabled, format: notifier.format, channel: notifier.channel, muted } });
      }

      if (req.method === "POST" && url.pathname === "/api/recent-session") {
        requireSameOrigin(req);
        const body = await readJson(req);
        const sessionId = String(body.sessionId ?? "");
        if (!sessions.get(sessionId)) throw Object.assign(new Error("Session not found"), { statusCode: 404 });
        pairing.setLastSession(device.id, sessionId);
        return json(res, 200, { resumeSessionId: sessionId });
      }

      const historyMatch = req.method === "GET"
        ? url.pathname.match(/^\/api\/sessions\/([^/]+)\/history$/)
        : null;
      if (historyMatch) {
        const target = sessions.get(decodeURIComponent(historyMatch[1]));
        if (!target) throw Object.assign(new Error("Session not found"), { statusCode: 404 });
        const limit = Number.parseInt(url.searchParams.get("limit") ?? "300", 10);
        const beforeSeq = Number.parseInt(url.searchParams.get("before") ?? "", 10);
        const history = await eventStore.readSessionHistory(target.id, {
          limit,
          beforeSeq: Number.isSafeInteger(beforeSeq) ? beforeSeq : null,
        });
        return json(res, 200, { sessionId: target.id, ...history }, { "cache-control": "no-store" });
      }

      if (req.method === "GET" && url.pathname === "/api/events") {
        // A brand-new page has no cursor, and replaying the whole window made the
        // phone wait on megabytes over the tunnel before showing anything. A
        // fresh load gets the newest slice; older conversations are fetched per
        // session through /api/sessions/:id/history, which is what switching
        // conversations needs anyway. A reconnect still resumes from the
        // browser's own Last-Event-ID.
        const requested = Number.parseInt(url.searchParams.get("after") ?? req.headers["last-event-id"] ?? "0", 10) || 0;
        const after = requested || Math.max(0, eventStore.lastSeq - INITIAL_REPLAY_EVENTS);
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
          ...(res.renewCookie ? { "set-cookie": res.renewCookie } : {}),
        });
        res.write(": connected\n\n");
        const writeEvent = (event) => {
          res.write(`id: ${event.seq}\nevent: agent-event\ndata: ${JSON.stringify(event)}\n\n`);
        };
        for (const event of eventStore.listAfter(after)) writeEvent(event);
        const unsubscribe = eventStore.subscribe(writeEvent);
        const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20_000);
        req.on("close", () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
        return;
      }

      if (req.method === "POST") requireSameOrigin(req);
      let match;
      if (req.method === "POST" && url.pathname === "/api/local/shutdown") {
        requireAdminSurface(req);
        refuseWhenBusy();
        shuttingDown = true;
        json(res, 202, { accepted: true, message: "AgentBridge 正在安全停止" });
        setImmediate(() => {
          void shutdown().catch((error) => {
            console.error("AgentBridge safe shutdown failed", error);
            shuttingDown = false;
            shutdownPromise = null;
          });
        });
        return;
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/devices\/([^/]+)\/revoke$/))) {
        const targetId = decodeURIComponent(match[1]);
        if (!pairing.revoke(targetId)) throw Object.assign(new Error("Device not found"), { statusCode: 404 });
        const headers = targetId === device.id
          ? { "set-cookie": `agentbridge_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${cookieSecure(req, config) ? "; Secure" : ""}` }
          : {};
        return json(res, 200, { revoked: true }, headers);
      }
      if (req.method === "POST" && url.pathname === "/api/local/notify-test") {
        requireAdminSurface(req);
        const result = await notifier.send("notify.test", {}, {
          machineName: config.machineName,
          sessionTitle: "通知链路测试",
          adapterId: "agentbridge",
        });
        return json(res, result.sent ? 200 : 409, { enabled: notifier.enabled, format: notifier.format, channel: notifier.channel, muted: notifier.muted, ...result });
      }
      if (req.method === "POST" && url.pathname === "/api/sessions") {
        const body = await readJson(req);
        const session = await sessions.create({ ...body, device });
        return json(res, 201, { session });
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/attachments$/))) {
        const session = sessions.get(decodeURIComponent(match[1]));
        if (!session) throw Object.assign(new Error("Session not found"), { statusCode: 404 });
        sessions.requireControlFor(session.id, device);
        const name = decodeURIComponent(String(req.headers["x-attachment-name"] ?? "attachment"));
        const mimeType = String(req.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim();
        // Answer an oversized upload with a real 413 instead of letting the socket
        // reset: a phone has to be able to tell "too big" from "no connection".
        const declared = Number.parseInt(String(req.headers["content-length"] ?? ""), 10);
        if (Number.isSafeInteger(declared) && declared > attachments.maxBytes) {
          await new Promise((resolve) => {
            let drained = 0;
            const stop = () => { req.off("data", onData); req.off("end", stop); req.off("error", stop); resolve(); };
            const onData = (chunk) => {
              drained += chunk.length;
              if (drained > 32 * 1024 * 1024) { req.destroy(); stop(); }
            };
            req.on("data", onData);
            req.on("end", stop);
            req.on("error", stop);
          });
          throw Object.assign(new Error(`附件不能超过 ${Math.round(attachments.maxBytes / 1024 / 1024)} MB`), { statusCode: 413 });
        }
        const data = await readBinary(req, attachments.maxBytes);
        const stored = await attachments.save({ sessionId: session.id, name, mimeType, data });
        return json(res, 201, {
          attachment: {
            id: stored.id,
            name: stored.name,
            mimeType: stored.mimeType,
            bytes: stored.bytes,
            previewUrl: `/api/attachments/${stored.id}`,
            isImage: isImage(stored.mimeType),
          },
        });
      }
      if (req.method === "GET" && (match = url.pathname.match(/^\/api\/attachments\/([^/]+)$/))) {
        const entry = attachments.get(decodeURIComponent(match[1]));
        if (!entry) throw Object.assign(new Error("Attachment not found"), { statusCode: 404 });
        let file = null;
        try {
          file = await attachments.read(entry.id);
        } catch (error) {
          if (error?.code !== "ENOENT") throw error;
        }
        if (!file) throw Object.assign(new Error("Attachment file is missing"), { statusCode: 404 });
        res.writeHead(200, {
          "content-type": entry.mimeType || "application/octet-stream",
          "content-length": String(file.data.length),
          "content-security-policy": CONTENT_SECURITY_POLICY,
          "x-content-type-options": "nosniff",
          // An attachment is user data under a random id; it never changes, so it
          // can be cached by the phone for the life of the conversation.
          "cache-control": "private, max-age=86400",
        });
        res.end(file.data);
        return;
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/))) {
        const body = await readJson(req);
        return json(res, 202, await sessions.send({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/phone-approvals$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.setPhoneApprovals({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/permission$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.selectPermission({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/model$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.selectModel({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/queue\/cancel$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.cancelQueued({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/auto-approve$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.setAutoApproval({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/stop$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.stop({ sessionId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/sessions\/([^/]+)\/control$/))) {
        const body = await readJson(req);
        return json(res, 200, { controller: await sessions.claimControl({ sessionId: match[1], ...body, device }) });
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/approvals\/([^/]+)$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.resolveApproval({ approvalId: match[1], ...body, device }));
      }
      if (req.method === "POST" && (match = url.pathname.match(/^\/api\/requests\/([^/]+)$/))) {
        const body = await readJson(req);
        return json(res, 200, await sessions.resolveInput({ requestId: decodeURIComponent(match[1]), ...body, device }));
      }
      json(res, 404, { error: "Not found" });
    } catch (error) {
      if (!Number.isInteger(error.statusCode) || error.statusCode >= 500) console.error(error);
      if (!res.headersSent) errorResponse(res, error);
      else res.end();
    }
  };

  const handlerFor = (surface) => (req, res) => {
    req.agentbridgeSurface = surface;
    if (surface === "public") req.agentbridgePublicOrigin = config.advertisedOrigin;
    return handleRequest(req, res);
  };

  // `server` keeps the historical name for tests and embedders that only start
  // one listener. It is the loopback-only local-admin listener. Public traffic
  // uses `publicServer`, which refuses every admin-only route even when the
  // request arrives from 127.0.0.1 through a tunnel process.
  const server = http.createServer(handlerFor("admin"));
  const publicServer = http.createServer(handlerFor("public"));

  return {
    server,
    publicServer,
    adminServer: server,
    config,
    eventStore,
    pairing,
    registry,
    sessions,
    dshDesktopChannels,
    notifier,
    attachments,
    workspaceCatalog,
    conversationCatalog,
    getCurrentPairing: () => currentPairing,
    shutdown,
  };
}

export async function startBridge() {
  const bridge = await createBridge();
  const adminPort = resolveAdminPort(bridge.config);
  const listen = (server, port, host) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  // Start the public listener first so tunnel targets get an answer as soon as
  // they connect; the admin listener is always loopback-only.
  try {
    await listen(bridge.publicServer, bridge.config.port, bridge.config.host);
    await listen(bridge.server, adminPort, "127.0.0.1");
  } catch (error) {
    for (const target of [bridge.publicServer, bridge.server]) {
      if (!target.listening) continue;
      target.closeAllConnections?.();
      await new Promise((resolve) => target.close(() => resolve()));
    }
    throw error;
  }
  console.log(`AgentBridge public: http://${bridge.config.host}:${bridge.config.port}`);
  console.log(`AgentBridge admin:  http://127.0.0.1:${adminPort}`);
  if (bridge.config.remoteProvider) {
    console.log(`Remote path: ${bridge.config.remoteProvider} → ${bridge.config.advertisedOrigin}`);
  }
  console.log(`WeChat scan target: ${bridge.getCurrentPairing().url}`);
  // Notifications are silent by design, which once hid the fact that the config
  // was being read from a directory that did not have it (the data directory moved
  // when the DSH plugin started hosting the bridge). Say where it looked.
  if (bridge.notifier.enabled) {
    console.log(`Notifications: ${bridge.notifier.format}${bridge.notifier.channel ? `/${bridge.notifier.channel}` : ""}${bridge.notifier.muted ? " (muted)" : ""}`);
    // PushPlus answers 200 for a channel the account has not bound, so a wrong
    // channel looks exactly like a delivered message from here. Say it out loud,
    // once, where someone will see it while setting this up.
    if (bridge.notifier.channel) {
      console.log(
        `Notifications: channel "${bridge.notifier.channel}" is set — if messages never arrive, `
        + "remove the channel from notify.json to use the account's default channel",
      );
    }
  } else {
    console.log(
      `Notifications: off — no webhook configured in ${path.join(bridge.config.dataDir, "notify.json")} `
      + "(set it in the desktop console, or point AGENTBRIDGE_NOTIFY_IMPORT at an older .agentbridge folder)",
    );
  }
  // A quick tunnel gets a new hostname every time it is rebuilt, and the phone that
  // is already paired is sitting on the old one: its own page can no longer be told
  // anything, so the change goes out over the push channel instead.
  void announceOriginChange({
    dataDir: bridge.config.dataDir,
    origin: bridge.config.advertisedOrigin,
    notifier: bridge.notifier,
    deviceCount: bridge.pairing.listDevices().length,
    machineName: bridge.config.machineName,
    log: (message) => console.log(message),
  }).catch((error) => console.warn(`Address announcement skipped: ${error.message}`));
  // Silence here used to mean a QR encoding an address the phone could never reach.
  if (new URL(bridge.config.advertisedOrigin).hostname === "127.0.0.1") {
    console.warn(
      "No routable LAN address found, so the QR code points at loopback and a phone cannot open it. "
      + "Connect the machine to Wi-Fi/Ethernet, or set AGENTBRIDGE_PUBLIC_ORIGIN to the address the phone should use.",
    );
  }
  return bridge;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startBridge().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
