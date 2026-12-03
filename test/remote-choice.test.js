import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readRemoteChoice, resolveRemote, writeRemoteChoice } from "../src/remote.js";

// The problem this guards: two programs decide the phone's address. The DSH plugin
// walks AUTO_ORDER, so on a machine with Tailscale Funnel enabled it picks Funnel,
// while the user is asking the CLI launcher for a Cloudflare tunnel. The saved choice
// is what makes both read the same answer.

function provider(id) {
  return {
    id,
    label: id,
    isPublic: true,
    async probe() { return { ready: true, detail: { id } }; },
    async ensure() { return { origin: `https://${id}.example`, accessKey: null }; },
  };
}

const providers = {
  cloudflare: provider("cloudflare"),
  funnel: provider("funnel"),
  tailscale: provider("tailscale"),
};

test("a saved choice is written and read back", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-remote-choice-"));
  try {
    assert.equal(readRemoteChoice(dir), null, "no file means no choice");
    const file = writeRemoteChoice(dir, "Cloudflare");
    assert.ok(file.endsWith("remote.json"));
    assert.equal(readRemoteChoice(dir), "cloudflare");
    const written = JSON.parse(await readFile(file, "utf8"));
    assert.equal(written.provider, "cloudflare");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a broken or empty file is ignored instead of crashing the resolver", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-remote-choice-"));
  try {
    await writeFile(path.join(dir, "remote.json"), "{not json");
    assert.equal(readRemoteChoice(dir), null);
    await writeFile(path.join(dir, "remote.json"), JSON.stringify({ provider: "auto" }));
    assert.equal(readRemoteChoice(dir), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the saved choice beats auto order", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-remote-choice-"));
  try {
    writeRemoteChoice(dir, "cloudflare");
    const decided = await resolveRemote({
      env: {},                 // no AGENTBRIDGE_REMOTE: this is the auto case
      dataDir: dir,
      providers,
      verifyOrigin: false,
      log: () => {},
    });
    assert.equal(decided?.provider, "cloudflare");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an explicit AGENTBRIDGE_REMOTE still wins for one run", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bridge-remote-choice-"));
  try {
    writeRemoteChoice(dir, "cloudflare");
    const decided = await resolveRemote({
      env: { AGENTBRIDGE_REMOTE: "funnel" },
      dataDir: dir,
      providers,
      verifyOrigin: false,
      log: () => {},
    });
    assert.equal(decided?.provider, "funnel", "a one-run override must not be blocked by the file");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
