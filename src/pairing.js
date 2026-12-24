import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ENROLLMENT_TTL_MS = 5 * 60 * 1000;

function digest(value) {
  return createHash("sha256").update(value).digest();
}

function inferDeviceKind(name) {
  return ["DSH Desktop /phone", "Desktop browser", "Local launcher"].includes(String(name))
    ? "desktop"
    : "phone";
}

export class PairingManager {
  #pairings = new Map();
  #sessions = new Map();
  #enrollmentTickets = new Map();
  #storePath;

  constructor({
    pairingTtlMs,
    sessionTtlMs,
    enrollmentTtlMs = ENROLLMENT_TTL_MS,
    now = () => Date.now(),
    storePath = null,
    accessKey = null,
  }) {
    this.pairingTtlMs = pairingTtlMs;
    this.sessionTtlMs = sessionTtlMs;
    this.enrollmentTtlMs = enrollmentTtlMs;
    this.now = now;
    this.accessKey = accessKey || null;
    this.#storePath = storePath;
    this.#load();
  }

  createPairing(origin, { targetSessionId = null } = {}) {
    const id = randomBytes(24).toString("base64url");
    const expiresAt = this.now() + this.pairingTtlMs;
    let url = `${origin}/pair?code=${encodeURIComponent(id)}`;
    if (this.accessKey) url += `&key=${encodeURIComponent(this.accessKey)}`;
    const pairing = {
      id,
      expiresAt,
      state: "pending",
      targetSessionId,
      url,
    };
    this.#pairings.set(id, pairing);
    return { ...pairing };
  }

  getPendingPairing(id) {
    const pairing = this.#pairings.get(id);
    if (!pairing || pairing.state !== "pending" || pairing.expiresAt <= this.now()) {
      throw Object.assign(new Error("Pairing code is invalid, expired, or already used"), { statusCode: 410 });
    }
    return { ...pairing };
  }

  exchange(id, deviceName = "WeChat device") {
    const pairing = this.getPendingPairing(id);
    const storedPairing = this.#pairings.get(id);
    storedPairing.state = "used";

    return {
      ...this.createSession(deviceName, { lastSessionId: pairing.targetSessionId }),
      targetSessionId: pairing.targetSessionId,
    };
  }

  /** Mark a one-time pairing as used without minting a device. */
  consumePairing(id) {
    const pairing = this.getPendingPairing(id);
    this.#pairings.get(id).state = "used";
    return { targetSessionId: pairing.targetSessionId };
  }

  createSession(deviceName, { lastSessionId = null, enrolledBy = null, kind = inferDeviceKind(deviceName) } = {}) {
    const token = randomBytes(32).toString("base64url");
    const id = randomUUID();
    const createdAt = this.now();
    const expiresAt = createdAt + this.sessionTtlMs;
    this.#sessions.set(id, {
      id,
      digest: digest(token),
      deviceName,
      createdAt,
      expiresAt,
      lastSessionId,
      enrolledBy,
      kind,
      revoked: false,
    });
    this.#persist();
    return { id, token, deviceName, expiresAt, lastSessionId, enrolledBy, kind };
  }

  authenticate(token) {
    if (!token) return null;
    const candidate = digest(token);
    for (const session of this.#sessions.values()) {
      if (!session.revoked && session.expiresAt > this.now() && timingSafeEqual(candidate, session.digest)) {
        return {
          id: session.id,
          deviceName: session.deviceName,
          expiresAt: session.expiresAt,
          lastSessionId: session.lastSessionId ?? null,
          enrolledBy: session.enrolledBy ?? null,
          kind: session.kind ?? inferDeviceKind(session.deviceName),
        };
      }
    }
    return null;
  }

  /**
   * Push a still-valid session's expiry back to a full TTL once it is past the
   * halfway point of its window.
   *
   * A phone that opens the console regularly should not be asked to scan a QR
   * again just because the original idle window ran out: renewal keeps a used
   * device paired for as long as it keeps being used, while an idle session
   * still dies on schedule. Only the holder of a valid token reaches this
   * (callers authenticate first), and the extension never exceeds one TTL from
   * now, so it cannot be banked up.
   *
   * Returns `{ expiresAt }` when the session was extended, `null` when it is
   * still in its first half (or no longer valid).
   */
  renewIfNeeded(id) {
    const session = this.#sessions.get(id);
    if (!session || session.revoked) return null;
    const now = this.now();
    if (session.expiresAt <= now) return null;
    if (session.expiresAt - now > this.sessionTtlMs / 2) return null;
    session.expiresAt = now + this.sessionTtlMs;
    this.#persist();
    return { expiresAt: session.expiresAt };
  }

  #issuerLive(id) {
    const issuer = this.#sessions.get(id);
    return Boolean(issuer && !issuer.revoked && issuer.expiresAt > this.now());
  }

  #pruneEnrollmentTickets() {
    const now = this.now();
    for (const [id, ticket] of this.#enrollmentTickets) {
      if (ticket.expiresAt <= now) this.#enrollmentTickets.delete(id);
    }
  }

  /**
   * A paired phone asks the host for a short-lived ticket another phone can
   * redeem. The ticket is a bearer secret, single-use, and dies with its issuer.
   */
  createEnrollmentTicket(issuedBy) {
    this.#pruneEnrollmentTickets();
    const issuer = this.#sessions.get(issuedBy);
    if (!issuer || issuer.revoked || issuer.expiresAt <= this.now()) {
      throw Object.assign(new Error("This device is no longer paired"), { statusCode: 401 });
    }
    const ticketId = randomBytes(16).toString("base64url");
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + this.enrollmentTtlMs;
    this.#enrollmentTickets.set(ticketId, {
      ticketId,
      ticket,
      ticketDigest: digest(ticket),
      issuedBy,
      expiresAt,
      lastSessionId: issuer.lastSessionId ?? null,
    });
    return { ticketId, ticket, expiresAt };
  }

  /** Let the issuing phone render the QR for a still-pending ticket. */
  getEnrollmentTicket(ticketId, issuedBy) {
    this.#pruneEnrollmentTickets();
    const entry = this.#enrollmentTickets.get(ticketId);
    if (!entry || entry.expiresAt <= this.now() || entry.issuedBy !== issuedBy || !this.#issuerLive(issuedBy)) {
      throw Object.assign(new Error("Enrollment ticket is invalid or expired"), { statusCode: 410 });
    }
    return { ...entry };
  }

  redeemEnrollmentTicket(ticketId, ticket, deviceName, { lastSessionId = null } = {}) {
    this.#pruneEnrollmentTickets();
    const entry = this.#enrollmentTickets.get(ticketId);
    const invalid = () => Object.assign(new Error("Enrollment ticket is invalid, expired, or already used"), { statusCode: 410 });
    if (!entry || entry.expiresAt <= this.now() || !this.#issuerLive(entry.issuedBy)) throw invalid();
    const candidate = digest(String(ticket ?? ""));
    if (!timingSafeEqual(candidate, entry.ticketDigest)) throw invalid();
    this.#enrollmentTickets.delete(ticketId);
    return this.createSession(deviceName, {
      lastSessionId: lastSessionId ?? entry.lastSessionId ?? null,
      enrolledBy: entry.issuedBy,
    });
  }

  revoke(id) {
    const session = this.#sessions.get(id);
    if (!session || session.revoked) return false;
    session.revoked = true;
    for (const [ticketId, ticket] of this.#enrollmentTickets) {
      if (ticket.issuedBy === id) this.#enrollmentTickets.delete(ticketId);
    }
    this.#persist();
    return true;
  }

  listDevices() {
    const now = this.now();
    return [...this.#sessions.values()]
      .filter((session) => !session.revoked && session.expiresAt > now)
      .map((session) => ({
        id: session.id,
        deviceName: session.deviceName,
        createdAt: session.createdAt ?? null,
        expiresAt: session.expiresAt,
        lastSessionId: session.lastSessionId ?? null,
        enrolledBy: session.enrolledBy ?? null,
        kind: session.kind ?? inferDeviceKind(session.deviceName),
      }));
  }

  listPairedPhones() {
    return this.listDevices().filter((device) => device.kind === "phone");
  }

  setLastSession(id, lastSessionId) {
    const session = this.#sessions.get(id);
    if (!session || session.revoked || session.expiresAt <= this.now()) return false;
    session.lastSessionId = lastSessionId;
    this.#persist();
    return true;
  }

  // Only digests are stored, never raw tokens. Revoked and expired sessions are
  // dropped from the file entirely: absence from disk means "not authenticated".
  #persist() {
    if (!this.#storePath) return;
    const now = this.now();
    const sessions = [...this.#sessions.values()]
      .filter((session) => !session.revoked && session.expiresAt > now)
      .map((session) => ({
        id: session.id,
        digest: session.digest.toString("hex"),
        deviceName: session.deviceName,
        createdAt: session.createdAt ?? null,
        expiresAt: session.expiresAt,
        lastSessionId: session.lastSessionId ?? null,
        enrolledBy: session.enrolledBy ?? null,
        kind: session.kind ?? inferDeviceKind(session.deviceName),
      }));
    try {
      mkdirSync(path.dirname(this.#storePath), { recursive: true });
      const tempPath = `${this.#storePath}.tmp`;
      writeFileSync(tempPath, JSON.stringify({ version: 1, sessions }), "utf8");
      renameSync(tempPath, this.#storePath);
    } catch (error) {
      console.error(`Failed to persist pairing sessions: ${error.message}`);
    }
  }

  #load() {
    if (!this.#storePath) return;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(this.#storePath, "utf8"));
    } catch {
      return;
    }
    if (!parsed || !Array.isArray(parsed.sessions)) return;
    const now = this.now();
    for (const record of parsed.sessions) {
      try {
        if (!record || record.revoked || !(record.expiresAt > now) || typeof record.id !== "string") continue;
        const digestBuffer = Buffer.from(String(record.digest), "hex");
        if (digestBuffer.length !== 32) continue;
        this.#sessions.set(record.id, {
          id: record.id,
          digest: digestBuffer,
          deviceName: String(record.deviceName ?? "Paired device"),
          createdAt: record.createdAt ?? null,
          expiresAt: record.expiresAt,
          lastSessionId: record.lastSessionId ?? null,
          enrolledBy: record.enrolledBy ?? null,
          kind: record.kind ?? inferDeviceKind(record.deviceName),
          revoked: false,
        });
      } catch {
        // Skip malformed records rather than refusing to start.
      }
    }
  }
}
