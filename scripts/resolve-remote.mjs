// Resolve one remote provider for the Windows launchers without duplicating the
// provider table in PowerShell. Prints one JSON object on stdout.
//
// Usage: node scripts/resolve-remote.mjs --mode funnel --port 8787 --data-dir <dir> [--no-verify]

import path from "node:path";
import os from "node:os";
import { resolveRemote } from "../src/remote.js";

function arg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

const mode = arg("--mode");
const port = arg("--port", process.env.AGENTBRIDGE_PORT ?? "8787");
const dataDir = arg("--data-dir", process.env.AGENTBRIDGE_DATA_DIR ?? path.join(os.homedir(), ".agentbridge"));
const verify = !process.argv.includes("--no-verify");

const env = { ...process.env };
if (mode) env.AGENTBRIDGE_REMOTE = mode;

try {
  const decided = await resolveRemote({
    env,
    dataDir,
    port: String(port),
    verifyOrigin: verify ? undefined : false,
    log: (message) => process.stderr.write(`${message}\n`),
  });
  if (!decided) {
    console.error("no remote path could be brought up");
    process.exit(1);
  }
  process.stdout.write(`${JSON.stringify(decided)}\n`);
} catch (error) {
  console.error(error?.message ?? String(error));
  process.exit(1);
}
