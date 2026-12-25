import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolveCodexBinary, resolveCommand } from "../src/adapters/process-utils.js";

test("resolveCommand finds a user npm shim when a background PATH omits it", () => {
  const userProfile = "C:\\Users\\AgentBridgeTest";
  const npmBin = path.join(userProfile, "AppData", "Roaming", "npm");
  const expected = path.join(npmBin, "claude.ps1");
  const resolved = resolveCommand("claude", {
    platform: "win32",
    env: { USERPROFILE: userProfile, PATH: "C:\\Windows\\System32" },
    fileExists: (candidate) => candidate === expected,
  });

  assert.equal(resolved, expected);
});

test("resolveCodexBinary targets the native executable instead of the JS wrapper", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "agentbridge-codex-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const npmBin = path.join(directory, "npm");
  const codexRoot = path.join(npmBin, "node_modules", "@openai", "codex");
  const platformRoot = path.join(codexRoot, "node_modules", "@openai", "codex-win32-x64");
  const executable = path.join(platformRoot, "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
  await mkdir(path.dirname(executable), { recursive: true });
  await writeFile(path.join(codexRoot, "package.json"), JSON.stringify({ name: "@openai/codex" }), "utf8");
  await writeFile(path.join(platformRoot, "package.json"), JSON.stringify({ name: "@openai/codex-win32-x64" }), "utf8");
  await writeFile(executable, "", "utf8");

  assert.equal(resolveCodexBinary(npmBin, { platform: "win32", arch: "x64" }), executable);
});
