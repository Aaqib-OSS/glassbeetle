#!/usr/bin/env node

/**
 * Builds the `@glassbeetle/api` self-contained sidecar binary for Tauri.
 *
 * This script:
 * 1. Resolves the host's target triple (e.g. `aarch64-apple-darwin`).
 * 2. Ensures the NestJS API is compiled (`tsc`).
 * 3. Collects production dependencies from `node_modules` (including `better-sqlite3`
 *    and its native `.node` binding) and the host Node.js runtime executable.
 * 4. Bundles them into a compressed archive (`payload.tar.gz`).
 * 5. Compiles the Rust sidecar runner (`apps/desktop/src-tauri/src/bin/sidecar.rs`)
 *    with the embedded payload using `rustc`.
 * 6. Writes the final self-contained executable to
 *    `apps/desktop/src-tauri/binaries/glassbeetle-api-<target-triple>`.
 *
 * The binary can only be built for the host: it embeds the Node runtime that
 * runs this script and is compiled by the host's `rustc`. `--target` is
 * accepted when it names the host and refused otherwise, and the build fails
 * if the staged Node runtime or the compiled binary is not the architecture
 * its triple names (`scripts/sidecar-target.mjs`).
 *
 * Usage:
 *   node scripts/build-sidecar.mjs
 *   node scripts/build-sidecar.mjs --target aarch64-apple-darwin  # on an arm64 Mac
 */

import { execFileSync, execSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  architectureMismatch,
  requestedTarget,
  resolveTargetTriple,
} from "./sidecar-target.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "..");

// ── Target Resolution ────────────────────────────────────────────────────────

/**
 * Stops the build with a message and no stack trace. Written synchronously:
 * a Windows console takes stderr asynchronously, and `process.exit()` would
 * not wait for it.
 * @param {string} message - What went wrong.
 */
function fail(message) {
  writeSync(2, `[build-sidecar] ${message}\n`);
  process.exit(1);
}

let targetTriple;
try {
  targetTriple = resolveTargetTriple(requestedTarget(process.argv.slice(2)));
} catch (err) {
  fail(err.message);
}

console.log(`[build-sidecar] Target: ${targetTriple}`);

// ── 1. Ensure API is built ──────────────────────────────────────────────────

const apiDistDir = join(REPO_ROOT, "apps", "api", "dist");
if (!existsSync(join(apiDistDir, "main.js"))) {
  console.log("[build-sidecar] Building @glassbeetle/api...");
  execSync("npm run build -w @glassbeetle/api", {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
} else {
  console.log("[build-sidecar] @glassbeetle/api dist already built.");
}

// ── 2. Collect Transitive Production Dependencies ───────────────────────────

console.log("[build-sidecar] Resolving production dependencies...");

const visitedPackages = new Set();

function collectDependencies(pkgJsonPath) {
  if (!existsSync(pkgJsonPath)) return;
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf-8"));
    const deps = Object.keys(pkg.dependencies || {});
    for (const dep of deps) {
      if (visitedPackages.has(dep)) continue;
      visitedPackages.add(dep);
      collectDependencies(join(REPO_ROOT, "node_modules", dep, "package.json"));
    }
  } catch (err) {
    console.warn(
      `[build-sidecar] Warning reading ${pkgJsonPath}:`,
      err.message,
    );
  }
}

collectDependencies(join(REPO_ROOT, "apps", "api", "package.json"));

console.log(
  `[build-sidecar] Found ${visitedPackages.size} production packages.`,
);

// ── 3. Stage Payload Directory ──────────────────────────────────────────────

const stagingDir = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "target",
  "sidecar-staging",
);
rmSync(stagingDir, { recursive: true, force: true });
mkdirSync(stagingDir, { recursive: true });

// Copy compiled API dist
console.log("[build-sidecar] Staging dist/ and package.json...");
cpSync(apiDistDir, join(stagingDir, "dist"), { recursive: true });
copyFileSync(
  join(REPO_ROOT, "apps", "api", "package.json"),
  join(stagingDir, "package.json"),
);

// Copy production node_modules
console.log("[build-sidecar] Staging production node_modules...");
const stagingNodeModules = join(stagingDir, "node_modules");
mkdirSync(stagingNodeModules, { recursive: true });

for (const pkgName of visitedPackages) {
  const src = join(REPO_ROOT, "node_modules", pkgName);
  const dest = join(stagingNodeModules, pkgName);
  if (!existsSync(src)) continue;
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true, dereference: true });
}

// Copy Node runtime executable
console.log("[build-sidecar] Staging Node.js runtime binary...");
const nodeBinStagingDir = join(stagingDir, "bin");
mkdirSync(nodeBinStagingDir, { recursive: true });

const realNodePath = realpathSync(process.execPath);
const destNodeName = process.platform === "win32" ? "node.exe" : "node";
const destNodePath = join(nodeBinStagingDir, destNodeName);

copyFileSync(realNodePath, destNodePath);
if (process.platform !== "win32") {
  chmodSync(destNodePath, 0o755);
}

const nodeMismatch = architectureMismatch(
  destNodePath,
  targetTriple,
  "The Node runtime being embedded",
);
if (nodeMismatch) {
  rmSync(stagingDir, { recursive: true, force: true });
  fail(nodeMismatch);
}

// ── 4. Create Archive ───────────────────────────────────────────────────────

console.log("[build-sidecar] Packaging payload archive...");
const archivePath = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "sidecar_payload.tar.gz",
);
mkdirSync(dirname(archivePath), { recursive: true });

// Use system tar for speed and native fidelity
execFileSync("tar", ["-czf", archivePath, "-C", stagingDir, "."], {
  stdio: "inherit",
});

const archiveStat = statSync(archivePath);
console.log(
  `[build-sidecar] Archive size: ${(archiveStat.size / (1024 * 1024)).toFixed(1)} MB`,
);

// ── 5. Compile Rust Sidecar Binary ──────────────────────────────────────────

const binariesDir = join(REPO_ROOT, "apps", "desktop", "src-tauri", "binaries");
mkdirSync(binariesDir, { recursive: true });

const binaryName =
  process.platform === "win32"
    ? `glassbeetle-api-${targetTriple}.exe`
    : `glassbeetle-api-${targetTriple}`;
const outputBinaryPath = join(binariesDir, binaryName);

const sidecarSourcePath = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "src",
  "bin",
  "sidecar.rs",
);

console.log(
  `[build-sidecar] Compiling Rust sidecar runner to ${outputBinaryPath}...`,
);

const rustcCmd = process.env.RUSTC || "rustc";
const compileCommand = `"${rustcCmd}" --cfg has_payload -O "${sidecarSourcePath}" -o "${outputBinaryPath}"`;

execSync(compileCommand, {
  stdio: "inherit",
  env: {
    ...process.env,
    SIDECAR_PAYLOAD_PATH: archivePath,
  },
});

if (process.platform !== "win32") {
  chmodSync(outputBinaryPath, 0o755);
}

// `rustc` builds for its own default target, which is not always the one this
// Node process reports (a Node running under Rosetta, a `RUSTC` from another
// toolchain). Tauri finds the sidecar by its filename alone, so a mismatched
// binary is removed rather than left for the next bundle to pick up.
const binaryMismatch = architectureMismatch(
  outputBinaryPath,
  targetTriple,
  "The compiled sidecar",
);
if (binaryMismatch) {
  rmSync(outputBinaryPath, { force: true });
  rmSync(stagingDir, { recursive: true, force: true });
  fail(binaryMismatch);
}

// Cleanup staging directory (leave archivePath so Cargo build.rs can embed it)
rmSync(stagingDir, { recursive: true, force: true });

// If target/release directory exists, also copy binary there to ensure Tauri bundle uses it
const targetReleaseDir = join(
  REPO_ROOT,
  "apps",
  "desktop",
  "src-tauri",
  "target",
  "release",
);
if (existsSync(targetReleaseDir)) {
  const releaseDest = join(
    targetReleaseDir,
    process.platform === "win32" ? "glassbeetle-api.exe" : "glassbeetle-api",
  );
  copyFileSync(outputBinaryPath, releaseDest);
}

const binStat = statSync(outputBinaryPath);
console.log(
  `[build-sidecar] Successfully built sidecar binary: ${outputBinaryPath} (${(binStat.size / (1024 * 1024)).toFixed(1)} MB)`,
);
