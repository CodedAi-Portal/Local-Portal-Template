#!/usr/bin/env node
/**
 * CodedAI Local Portal Template — Safe One-Click Updater
 * Downloads the latest app code from the official GitHub repo and replaces ONLY
 * application files (src/, public/, launchers, README.md).
 * NEVER touches your private data/, workspace/, or .env files.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const REPO_ZIP_URL = "https://github.com/CodedAi-Portal/Local-Portal-Template/archive/refs/heads/main.zip";

const ALLOWED_DIRS = ["src", "public"];
const ALLOWED_FILES = [
  "package.json",
  ".gitignore",
  ".env.example",
  "Start-Room.bat",
  "start.command",
  "Create-New-Room.bat",
  "Update-Room.bat",
  "update.command",
  "README.md",
];

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function extractZip(zipPath, destDir) {
  if (process.platform === "win32") {
    const escapedZip = zipPath.replace(/'/g, "''");
    const escapedDest = destDir.replace(/'/g, "''");
    const res = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`],
      { stdio: "inherit" }
    );
    if (res.status !== 0) throw new Error("Failed to extract ZIP with PowerShell.");
    return;
  }
  const res = spawnSync("unzip", ["-oq", zipPath, "-d", destDir], { stdio: "inherit" });
  if (res.status !== 0) throw new Error("Failed to extract ZIP (is unzip installed?).");
}

async function main() {
  console.log("");
  console.log("  =========================================================");
  console.log("   CodedAI Local Portal — Safe One-Click Updater");
  console.log("  =========================================================");
  console.log("");
  console.log("  Source: https://github.com/CodedAi-Portal/Local-Portal-Template");
  console.log("  Updates: app code only (src/, public/, launchers, README.md)");
  console.log("  Protected: your private data/, workspace/, and .env are NEVER touched.");
  console.log("");
  console.log("  Before continuing, make sure your running Start-Room window is CLOSED.");
  console.log("");

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question("  Download and apply the latest update now? (Y/N): ")).trim().toLowerCase();
  rl.close();

  if (answer !== "y" && answer !== "yes") {
    console.log("\n  Cancelled — nothing was changed.\n");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codedai-update-"));
  const zipPath = path.join(tmpDir, "update.zip");
  const extractDir = path.join(tmpDir, "extracted");

  try {
    console.log("\n  Downloading latest release from GitHub...");
    const res = await fetch(REPO_ZIP_URL, {
      redirect: "follow",
      headers: { "User-Agent": "CodedAI-Local-Portal-Updater" },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      throw new Error(`GitHub returned HTTP ${res.status}. Check your internet connection or repo availability.`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(zipPath, buf);

    console.log("  Unpacking and verifying update...");
    fs.mkdirSync(extractDir, { recursive: true });
    extractZip(zipPath, extractDir);

    const topDirs = fs.readdirSync(extractDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    if (!topDirs.length) throw new Error("Downloaded archive was empty.");
    const repoRoot = path.join(extractDir, topDirs[0].name);

    if (!fs.existsSync(path.join(repoRoot, "src", "server.mjs")) || !fs.existsSync(path.join(repoRoot, "public", "index.html"))) {
      throw new Error("Archive did not contain expected room files — update aborted safely.");
    }

    console.log("  Updating app files (leaving data/, workspace/, and .env untouched)...");
    for (const dirName of ALLOWED_DIRS) {
      const fromDir = path.join(repoRoot, dirName);
      if (fs.existsSync(fromDir)) {
        copyDirRecursive(fromDir, path.join(ROOT, dirName));
      }
    }
    for (const fileName of ALLOWED_FILES) {
      const fromFile = path.join(repoRoot, fileName);
      if (fs.existsSync(fromFile)) {
        fs.copyFileSync(fromFile, path.join(ROOT, fileName));
      }
    }

    console.log("");
    console.log("  ✓ Update complete! Double-click Start-Room.bat (or start.command) to launch.");
    console.log("");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\n  ✗ Update failed:", err.message || err);
  console.error("  Your private data/, workspace/, and .env were not touched.\n");
  process.exit(1);
});
