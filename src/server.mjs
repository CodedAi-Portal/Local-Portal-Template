import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn, execFile } from "node:child_process";
import { loadDotEnv, openDb, getSetting, setSetting, getAllSettings } from "./db.mjs";
import { indexArchiveFolder, searchLibrary, readArchiveExcerpt } from "./indexer.mjs";
import { ensureWorkspaceDirs, getWorkspaceListing } from "./tools.mjs";
import {
  DEFAULT_MODELS,
  parseModelList,
  runChatTurn,
  testProviderConnection,
  compactConversation,
  loadCoreFiles,
} from "./providers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
loadDotEnv(ROOT);

const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || "data");
const WORKSPACE_DIR = path.resolve(ROOT, process.env.WORKSPACE_DIR || "workspace");
const GENERATED_DIR = path.join(DATA_DIR, "generated");

ensureWorkspaceDirs(WORKSPACE_DIR);
const db = openDb(DATA_DIR);

// Seed clean defaults once if unset
const DEFAULTS = {
  room_name: "CodedAI Room",
  companion_name: "Companion",
  user_name: "You",
  provider: "openrouter",
  default_model: "openai/gpt-4o",
  model_list: DEFAULT_MODELS.openrouter.join("\n"),
  azure_api_version: "2024-10-21",
  image_model: "google/gemini-2.5-flash-image",
  temperature: "0.85",
  compact_threshold: "32",
  tools_enabled: "1",
  workspace_enabled: "1",
  image_gen_enabled: "1",
  fish_model: "s3-pro-free",
};
for (const [k, v] of Object.entries(DEFAULTS)) {
  if (!getSetting(db, k)) setSetting(db, k, v);
}

const PORT = Number(process.env.PORT || getSetting(db, "port")) || 3456;
const ALLOW_LAN_REQUESTED = process.env.ALLOW_LAN === "1" || process.env.HOST === "0.0.0.0";

/* ---------- Optional PIN lock (required for LAN/phone access) ---------- */
const validSessions = new Set();
const unlockAttempts = new Map();
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 60_000;

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString("hex");
}

function verifyPinHash(pin, salt, expectedHex) {
  try {
    const actual = crypto.scryptSync(String(pin), salt, 32);
    const expected = Buffer.from(String(expectedHex || ""), "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function isPinEnabled() {
  return Boolean(getSetting(db, "pin_hash"));
}

function isAuthed(req) {
  if (!isPinEnabled()) return true;
  const tok = req.headers["x-room-token"] || "";
  return validSessions.has(tok);
}

const ALLOW_LAN = ALLOW_LAN_REQUESTED && isPinEnabled();
const LAN_BLOCKED_NO_PIN = ALLOW_LAN_REQUESTED && !isPinEnabled();
const BIND_HOST = ALLOW_LAN
  ? "0.0.0.0"
  : process.env.HOST && process.env.HOST !== "0.0.0.0"
    ? process.env.HOST
    : "127.0.0.1";

/* ---------- Helpers ---------- */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }
  return urls;
}

function sendJson(res, obj, status = 200) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function readBody(req, maxBytes = 10 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error("Request body too large.");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function getLibraryStats() {
  const total = db.prepare("SELECT COUNT(*) AS n FROM library_docs").get()?.n || 0;
  const active = db.prepare("SELECT COUNT(*) AS n FROM library_docs WHERE excluded = 0").get()?.n || 0;
  return { total, active, hidden: total - active };
}

function sumWindowTokens(whereClause = "") {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(prompt_tokens), 0) AS p,
              COALESCE(SUM(cached_tokens), 0) AS c,
              COALESCE(SUM(completion_tokens), 0) AS o
       FROM usage_log
       ${whereClause}`
    )
    .get();
  return { prompt: r.p, cached: r.c, completion: r.o };
}

function getUsageStats() {
  return {
    today: sumWindowTokens("WHERE date(created_at) = date('now')"),
    month: sumWindowTokens("WHERE strftime('%Y-%m', created_at) = strftime('%Y-%m', 'now')"),
    total: sumWindowTokens(""),
  };
}

function maskKey(k) {
  if (!k) return "";
  if (k.length <= 8) return "••••";
  return k.slice(0, 4) + "••••" + k.slice(-4);
}

function cleanFishVoiceId(raw) {
  const v = String(raw || "").trim();
  const m = v.match(/([a-f0-9]{32})/i);
  return m ? m[1] : v;
}

function isLocalClient(req) {
  const ip = req.socket?.remoteAddress || "";
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function sanitizeShortcutLabel(name) {
  const cleaned = String(name || "CodedAI Room")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return cleaned || "CodedAI Room";
}

function createDesktopShortcut(roomName) {
  const safeName = sanitizeShortcutLabel(roomName);
  const label = `Start ${safeName}`;

  return new Promise((resolve, reject) => {
    if (process.platform === "win32") {
      const targetPath = path.join(ROOT, "Start-Room.bat");
      if (!fs.existsSync(targetPath)) {
        return reject(new Error("Start-Room.bat not found in this room folder."));
      }
      const psScript = [
        "$ErrorActionPreference = 'Stop'",
        "$ws = New-Object -ComObject WScript.Shell",
        "$desktop = [Environment]::GetFolderPath('Desktop')",
        "if (-not $desktop) { $desktop = $ws.SpecialFolders.Item('Desktop') }",
        "if (-not $desktop -and $env:USERPROFILE) { $od = Join-Path $env:USERPROFILE 'OneDrive\\Desktop'; $ld = Join-Path $env:USERPROFILE 'Desktop'; if (Test-Path $od) { $desktop = $od } elseif (Test-Path $ld) { $desktop = $ld } }",
        "if (-not $desktop) { throw 'Could not locate Windows Desktop folder.' }",
        "$lnkPath = Join-Path $desktop ($env:CODEDAI_SHORTCUT_LABEL + '.lnk')",
        "$sc = $ws.CreateShortcut($lnkPath)",
        "$sc.TargetPath = $env:CODEDAI_SHORTCUT_TARGET",
        "$sc.WorkingDirectory = $env:CODEDAI_SHORTCUT_DIR",
        "$sc.Description = $env:CODEDAI_SHORTCUT_DESC",
        "$sc.IconLocation = 'shell32.dll,43'",
        "$sc.Save()",
        "Write-Output $lnkPath",
      ].join("; ");

      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
        {
          env: {
            ...process.env,
            CODEDAI_SHORTCUT_LABEL: label,
            CODEDAI_SHORTCUT_TARGET: targetPath,
            CODEDAI_SHORTCUT_DIR: ROOT,
            CODEDAI_SHORTCUT_DESC: `Start ${safeName} (CodedAI Local Room)`,
          },
          timeout: 15000,
        },
        (err, stdout, stderr) => {
          if (err) return reject(new Error((stderr || err.message || "Failed to create shortcut.").trim()));
          const outPath = String(stdout || "").trim();
          resolve({ name: `${label}.lnk`, path: outPath });
        }
      );
      return;
    }

    const desktopDir = path.join(os.homedir(), "Desktop");
    if (!fs.existsSync(desktopDir)) {
      return reject(new Error("Could not find a Desktop folder on this computer."));
    }

    if (process.platform === "darwin") {
      const filePath = path.join(desktopDir, `${label}.command`);
      const escapedRoot = ROOT.replace(/'/g, "'\\''");
      const content = `#!/bin/bash\ncd '${escapedRoot}' || exit 1\nexec ./start.command\n`;
      fs.writeFileSync(filePath, content, { mode: 0o755 });
      return resolve({ name: `${label}.command`, path: filePath });
    }

    // Linux desktop entry
    const filePath = path.join(desktopDir, `${label.replace(/\s+/g, "-")}.desktop`);
    const content = [
      "[Desktop Entry]",
      "Type=Application",
      `Name=${label}`,
      `Comment=Start ${safeName} (CodedAI Local Room)`,
      `Path=${ROOT}`,
      `Exec=node "${path.join(ROOT, "src", "server.mjs")}" --open`,
      "Terminal=true",
      "",
    ].join("\n");
    fs.writeFileSync(filePath, content, { mode: 0o755 });
    return resolve({ name: path.basename(filePath), path: filePath });
  });
}

/* ---------- HTTP Server ---------- */
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = urlObj.pathname;
    const method = req.method;

    // 1. Public status & unlock
    if (pathname === "/api/status" && method === "GET") {
      const s = getAllSettings(db);
      const apiReady = Boolean(
        (s.api_key || "").trim() && (s.provider !== "azure" || (s.azure_endpoint || "").trim())
      );
      return sendJson(res, {
        locked: isPinEnabled() && !isAuthed(req),
        pinEnabled: isPinEnabled(),
        setupComplete: s.setup_complete === "1" || apiReady,
        apiConfigured: apiReady,
        roomName: s.room_name || "CodedAI Room",
        companionName: s.companion_name || "Companion",
        userName: s.user_name || "You",
        provider: s.provider || "openrouter",
        defaultModel: s.default_model || "openai/gpt-4o",
        models: parseModelList(s),
        fishConfigured: Boolean((s.fish_api_key || "").trim() && (s.fish_voice_id || "").trim()),
        port: PORT,
        allowLan: ALLOW_LAN,
        lanUrls: ALLOW_LAN ? getLanUrls(PORT) : [],
        library: getLibraryStats(),
        usage: getUsageStats(),
      });
    }

    if (pathname === "/api/auth/unlock" && method === "POST") {
      const clientIp = req.socket?.remoteAddress || "local";
      const now = Date.now();
      const rec = unlockAttempts.get(clientIp) || { count: 0, blockedUntil: 0 };
      if (rec.blockedUntil > now) {
        const waitSec = Math.ceil((rec.blockedUntil - now) / 1000);
        return sendJson(res, { error: `Too many failed PIN attempts. Wait ${waitSec}s and try again.` }, 429);
      }

      const { pin } = await readBody(req);
      const salt = getSetting(db, "pin_salt");
      const hash = getSetting(db, "pin_hash");
      if (!hash || !verifyPinHash(pin || "", salt, hash)) {
        rec.count += 1;
        if (rec.count >= MAX_PIN_ATTEMPTS) {
          rec.blockedUntil = now + PIN_LOCKOUT_MS;
          rec.count = 0;
        }
        unlockAttempts.set(clientIp, rec);
        return sendJson(res, { error: "Incorrect PIN." }, 401);
      }
      unlockAttempts.delete(clientIp);
      const token = crypto.randomBytes(24).toString("hex");
      validSessions.add(token);
      return sendJson(res, { ok: true, token });
    }

    // 2. Protected /api/* routes
    if (pathname.startsWith("/api/")) {
      if (!isAuthed(req)) return sendJson(res, { error: "Locked. Enter your PIN first." }, 401);

      // Generated images
      const genMatch = pathname.match(/^\/api\/generated\/([a-zA-Z0-9._-]+)$/);
      if (genMatch && method === "GET") {
        const filePath = path.resolve(GENERATED_DIR, genMatch[1]);
        if (!filePath.startsWith(GENERATED_DIR) || !fs.existsSync(filePath)) {
          return sendJson(res, { error: "Image not found." }, 404);
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] || "image/png", "Cache-Control": "private, max-age=86400" });
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      // First-run Setup Wizard
      if (pathname === "/api/setup" && method === "POST") {
        const b = await readBody(req);
        const provider = ["openrouter", "openai", "azure"].includes(b.provider) ? b.provider : "openrouter";
        const roomName = String(b.room_name || "My Room").trim() || "My Room";
        const companionName = String(b.companion_name || "Companion").trim() || "Companion";
        const userName = String(b.user_name || "You").trim() || "You";
        const defaultModel =
          String(b.default_model || "").trim() || DEFAULT_MODELS[provider]?.[0] || "openai/gpt-4o";

        setSetting(db, "room_name", roomName);
        setSetting(db, "companion_name", companionName);
        setSetting(db, "user_name", userName);
        setSetting(db, "provider", provider);
        setSetting(db, "default_model", defaultModel);

        const defaultList = [...(DEFAULT_MODELS[provider] || [])];
        if (!defaultList.includes(defaultModel)) defaultList.unshift(defaultModel);
        setSetting(db, "model_list", defaultList.join("\n"));

        if (provider === "openai") setSetting(db, "image_model", "gpt-image-2.5-flare");
        else if (provider === "openrouter") setSetting(db, "image_model", "google/gemini-2.5-flash-image");

        if (b.api_key && String(b.api_key).trim()) {
          setSetting(db, "api_key", String(b.api_key).trim());
        }
        if (b.azure_endpoint !== undefined) {
          setSetting(db, "azure_endpoint", String(b.azure_endpoint).trim());
        }
        if (b.fish_api_key && String(b.fish_api_key).trim()) {
          setSetting(db, "fish_api_key", String(b.fish_api_key).trim());
        }
        if (b.fish_voice_id && String(b.fish_voice_id).trim()) {
          setSetting(db, "fish_voice_id", cleanFishVoiceId(b.fish_voice_id));
        }
        if (typeof b.soul === "string" && b.soul.trim()) {
          fs.writeFileSync(path.join(DATA_DIR, "SOUL.md"), b.soul.trim(), "utf8");
        }
        setSetting(db, "setup_complete", "1");

        let shortcut = null;
        if (b.create_desktop_shortcut && isLocalClient(req)) {
          try {
            shortcut = await createDesktopShortcut(roomName);
          } catch (err) {
            shortcut = { error: err.message };
          }
        }
        return sendJson(res, { ok: true, shortcut });
      }

      if (pathname === "/api/desktop-shortcut" && method === "POST") {
        if (!isLocalClient(req)) {
          return sendJson(res, { error: "Desktop shortcuts can only be created from the host computer." }, 403);
        }
        const b = await readBody(req);
        const roomName = String(b.room_name || getSetting(db, "room_name") || "CodedAI Room").trim();
        const info = await createDesktopShortcut(roomName);
        return sendJson(res, { ok: true, ...info });
      }

      if (pathname === "/api/auth/set-pin" && method === "POST") {
        const { pin } = await readBody(req);
        const clean = String(pin || "").trim();
        if (!clean) {
          if (ALLOW_LAN) {
            return sendJson(res, { error: "Cannot disable PIN while ALLOW_LAN=1 is active. Remove ALLOW_LAN=1 from .env and restart first." }, 400);
          }
          setSetting(db, "pin_hash", "");
          setSetting(db, "pin_salt", "");
          validSessions.clear();
          return sendJson(res, { ok: true, pinEnabled: false });
        }
        if (clean.length < 4) return sendJson(res, { error: "Choose a PIN of at least 4 characters." }, 400);
        const salt = crypto.randomBytes(16).toString("hex");
        setSetting(db, "pin_salt", salt);
        setSetting(db, "pin_hash", hashPin(clean, salt));
        const token = crypto.randomBytes(24).toString("hex");
        validSessions.add(token);
        return sendJson(res, { ok: true, pinEnabled: true, token });
      }

      // Settings
      if (pathname === "/api/settings" && method === "GET") {
        const s = getAllSettings(db);
        return sendJson(res, {
          room_name: s.room_name || "CodedAI Room",
          companion_name: s.companion_name || "Companion",
          user_name: s.user_name || "You",
          provider: s.provider || "openrouter",
          default_model: s.default_model || "openai/gpt-4o",
          model_list: s.model_list || DEFAULT_MODELS[s.provider || "openrouter"].join("\n"),
          custom_base_url: s.custom_base_url || "",
          azure_endpoint: s.azure_endpoint || "",
          azure_api_version: s.azure_api_version || "2024-10-21",
          api_key_masked: maskKey(s.api_key || ""),
          has_api_key: Boolean(s.api_key),
          image_model: s.image_model || "google/gemini-2.5-flash-image",
          reasoning_effort: s.reasoning_effort || "default",
          temperature: s.temperature || "0.85",
          compact_threshold: s.compact_threshold || "32",
          tools_enabled: s.tools_enabled !== "0",
          workspace_enabled: s.workspace_enabled !== "0",
          image_gen_enabled: s.image_gen_enabled !== "0",
          archive_dir: s.archive_dir || "",
          fish_voice_id: s.fish_voice_id || "",
          fish_model: s.fish_model || "s3-pro-free",
          fish_api_key_masked: maskKey(s.fish_api_key || ""),
          has_fish_key: Boolean(s.fish_api_key),
          port: PORT,
          allowLan: ALLOW_LAN,
          lanBlockedNoPin: LAN_BLOCKED_NO_PIN,
          pinEnabled: isPinEnabled(),
          lanUrls: ALLOW_LAN ? getLanUrls(PORT) : [],
          workspaceDir: WORKSPACE_DIR,
        });
      }

      if (pathname === "/api/settings" && method === "POST") {
        const b = await readBody(req);
        const textFields = [
          "room_name",
          "companion_name",
          "user_name",
          "provider",
          "default_model",
          "model_list",
          "custom_base_url",
          "azure_endpoint",
          "azure_api_version",
          "image_model",
          "reasoning_effort",
          "temperature",
          "compact_threshold",
          "archive_dir",
          "fish_model",
        ];
        for (const f of textFields) {
          if (b[f] !== undefined) setSetting(db, f, String(b[f]).trim());
        }
        if (b.fish_voice_id !== undefined) {
          setSetting(db, "fish_voice_id", cleanFishVoiceId(b.fish_voice_id));
        }
        if (typeof b.tools_enabled === "boolean") setSetting(db, "tools_enabled", b.tools_enabled ? "1" : "0");
        if (typeof b.workspace_enabled === "boolean") setSetting(db, "workspace_enabled", b.workspace_enabled ? "1" : "0");
        if (typeof b.image_gen_enabled === "boolean") setSetting(db, "image_gen_enabled", b.image_gen_enabled ? "1" : "0");
        if (b.api_key && String(b.api_key).trim()) {
          setSetting(db, "api_key", String(b.api_key).trim());
        }
        if (b.fish_api_key && String(b.fish_api_key).trim()) {
          setSetting(db, "fish_api_key", String(b.fish_api_key).trim());
        }
        setSetting(db, "setup_complete", "1");
        return sendJson(res, { ok: true, models: parseModelList(getAllSettings(db)) });
      }

      if (pathname === "/api/test-connection" && method === "POST") {
        const b = await readBody(req);
        const s = getAllSettings(db);
        const result = await testProviderConnection(s, b.model || "");
        return sendJson(res, result);
      }

      // Workspace overview
      if (pathname === "/api/workspace" && method === "GET") {
        return sendJson(res, { dir: WORKSPACE_DIR, ...getWorkspaceListing(WORKSPACE_DIR) });
      }

      // Core files (SOUL.md, CONTINUITY.md, DIALOGUE.md / DIALOGUE.json)
      if (pathname === "/api/core-files" && method === "GET") {
        return sendJson(res, loadCoreFiles(DATA_DIR));
      }
      if (pathname === "/api/core-files" && method === "PUT") {
        const b = await readBody(req);
        if (typeof b.soul === "string") fs.writeFileSync(path.join(DATA_DIR, "SOUL.md"), b.soul, "utf8");
        if (typeof b.continuity === "string") fs.writeFileSync(path.join(DATA_DIR, "CONTINUITY.md"), b.continuity, "utf8");

        const dialMdPath = path.join(DATA_DIR, "DIALOGUE.md");
        const dialJsonPath = path.join(DATA_DIR, "DIALOGUE.json");

        if (Array.isArray(b.dialogue)) {
          fs.writeFileSync(dialJsonPath, JSON.stringify(b.dialogue, null, 2), "utf8");
          if (fs.existsSync(dialMdPath)) fs.unlinkSync(dialMdPath);
        } else if (typeof b.dialogue === "string") {
          const raw = b.dialogue.trim();
          if (!raw || raw === "[]") {
            fs.writeFileSync(dialJsonPath, "[]", "utf8");
            if (fs.existsSync(dialMdPath)) fs.unlinkSync(dialMdPath);
          } else {
            let parsedJson = null;
            if (raw.startsWith("[")) {
              try {
                const candidate = JSON.parse(raw);
                if (Array.isArray(candidate) && candidate.every((x) => x && typeof x === "object" && "user" in x && "assistant" in x)) {
                  parsedJson = candidate;
                }
              } catch { /* treat as plain text below */ }
            }
            if (parsedJson) {
              fs.writeFileSync(dialJsonPath, JSON.stringify(parsedJson, null, 2), "utf8");
              if (fs.existsSync(dialMdPath)) fs.unlinkSync(dialMdPath);
            } else {
              const cleanedText = raw.replace(/^\[\s*\]\s*/, "");
              fs.writeFileSync(dialMdPath, cleanedText, "utf8");
              fs.writeFileSync(dialJsonPath, "[]", "utf8");
            }
          }
        }
        return sendJson(res, { ok: true });
      }

      // Conversations
      if (pathname === "/api/conversations" && method === "GET") {
        const rows = db
          .prepare(
            "SELECT id, title, mode, model, summary, compacted_until_id, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT 100"
          )
          .all();
        return sendJson(res, { conversations: rows });
      }

      const convMatch = pathname.match(/^\/api\/conversations\/([^/]+)$/);
      if (convMatch && method === "GET") {
        const id = decodeURIComponent(convMatch[1]);
        const conv = db.prepare("SELECT * FROM conversations WHERE id = ?").get(id);
        if (!conv) return sendJson(res, { error: "Conversation not found." }, 404);
        const messages = db
          .prepare(
            "SELECT id, role, content, has_image, generated_images, tool_notes, model, prompt_tokens, cached_tokens, completion_tokens, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC"
          )
          .all(id);
        const volumes = db
          .prepare("SELECT id, volume_num, message_count, summary, created_at FROM volumes WHERE conversation_id = ? ORDER BY volume_num ASC")
          .all(id);
        return sendJson(res, { conversation: conv, messages, volumes });
      }

      if (convMatch && method === "PATCH") {
        const id = decodeURIComponent(convMatch[1]);
        const b = await readBody(req);
        if (typeof b.title === "string" && b.title.trim()) {
          db.prepare("UPDATE conversations SET title = ?, updated_at = datetime('now') WHERE id = ?").run(
            b.title.trim().slice(0, 80),
            id
          );
        }
        if (b.mode === "room" || b.mode === "quiet") {
          db.prepare("UPDATE conversations SET mode = ?, updated_at = datetime('now') WHERE id = ?").run(b.mode, id);
        }
        if (typeof b.model === "string" && b.model.trim()) {
          db.prepare("UPDATE conversations SET model = ?, updated_at = datetime('now') WHERE id = ?").run(b.model.trim(), id);
        }
        return sendJson(res, { ok: true });
      }

      if (convMatch && method === "DELETE") {
        const id = decodeURIComponent(convMatch[1]);
        db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
        return sendJson(res, { ok: true });
      }

      // Edit Last Message support: removes the last user message (+ assistant reply after it)
      const lastExMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/last-exchange$/);
      if (lastExMatch && method === "DELETE") {
        const id = decodeURIComponent(lastExMatch[1]);
        const lastUser = db
          .prepare("SELECT id, content FROM messages WHERE conversation_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1")
          .get(id);
        if (!lastUser) return sendJson(res, { error: "No message to edit." }, 404);
        db.prepare("DELETE FROM messages WHERE conversation_id = ? AND id >= ?").run(id, lastUser.id);
        db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(id);
        return sendJson(res, { ok: true, text: lastUser.content });
      }

      const compactMatch = pathname.match(/^\/api\/conversations\/([^/]+)\/compact$/);
      if (compactMatch && method === "POST") {
        const id = decodeURIComponent(compactMatch[1]);
        const s = getAllSettings(db);
        const out = await compactConversation(db, s, id, true);
        return sendJson(res, out);
      }

      // Memories
      if (pathname === "/api/memories" && method === "GET") {
        const rows = db
          .prepare("SELECT id, content, pinned, source, created_at FROM memories ORDER BY pinned DESC, id DESC LIMIT 200")
          .all();
        return sendJson(res, { memories: rows });
      }
      if (pathname === "/api/memories" && method === "POST") {
        const b = await readBody(req);
        const content = String(b.content || "").trim();
        if (!content) return sendJson(res, { error: "Memory cannot be empty." }, 400);
        const info = db
          .prepare("INSERT INTO memories (content, pinned, source) VALUES (?, ?, 'manual')")
          .run(content, b.pinned ? 1 : 0);
        return sendJson(res, { ok: true, id: Number(info.lastInsertRowid) });
      }
      if (pathname === "/api/memories/bulk" && method === "POST") {
        const b = await readBody(req);
        const raw = String(b.text || "").replace(/\r\n?/g, "\n").trim();
        if (!raw) return sendJson(res, { error: "Paste one or more memories first." }, 400);

        const rawLines = raw.split("\n");
        const parsed = [];
        for (const line of rawLines) {
          const cleaned = line
            .trim()
            .replace(/^(?:[-*•–—]|\d+[.)])\s+/, "")
            .trim();
          if (!cleaned || cleaned.length < 3) continue;
          if (/^(?:saved memories|manage memories|memories)$/i.test(cleaned)) continue;
          parsed.push(cleaned);
        }
        if (!parsed.length) return sendJson(res, { error: "No memories found to import." }, 400);

        const existing = new Set(
          db.prepare("SELECT content FROM memories").all().map((r) => r.content.trim().toLowerCase())
        );
        const ins = db.prepare("INSERT INTO memories (content, pinned, source) VALUES (?, ?, 'import')");
        const pinFlag = b.pinned ? 1 : 0;
        let added = 0;
        let skipped = 0;

        db.exec("BEGIN");
        try {
          for (const item of parsed) {
            const key = item.toLowerCase();
            if (existing.has(key)) {
              skipped++;
              continue;
            }
            existing.add(key);
            ins.run(item, pinFlag);
            added++;
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        return sendJson(res, { ok: true, added, skipped });
      }
      const memMatch = pathname.match(/^\/api\/memories\/(\d+)$/);
      if (memMatch && method === "PATCH") {
        const id = Number(memMatch[1]);
        const b = await readBody(req);
        if (typeof b.pinned === "boolean") {
          db.prepare("UPDATE memories SET pinned = ? WHERE id = ?").run(b.pinned ? 1 : 0, id);
        }
        if (typeof b.content === "string" && b.content.trim()) {
          db.prepare("UPDATE memories SET content = ? WHERE id = ?").run(b.content.trim(), id);
        }
        return sendJson(res, { ok: true });
      }
      if (memMatch && method === "DELETE") {
        db.prepare("DELETE FROM memories WHERE id = ?").run(Number(memMatch[1]));
        return sendJson(res, { ok: true });
      }

      // Optional Archive Library
      if (pathname === "/api/library" && method === "GET") {
        const q = (urlObj.searchParams.get("q") || "").trim();
        const showHidden = urlObj.searchParams.get("hidden") === "1";

        if (q) {
          const matches = searchLibrary(db, q, { limit: 25 });
          return sendJson(res, { stats: getLibraryStats(), docs: matches });
        }

        const where = showHidden ? "" : "WHERE excluded = 0";
        const docs = db
          .prepare(
            `SELECT id, title, chat_date, model, char_count, excluded
             FROM library_docs ${where}
             ORDER BY chat_date DESC, id DESC
             LIMIT 150`
          )
          .all();
        return sendJson(res, { stats: getLibraryStats(), docs });
      }

      if (pathname === "/api/library/index" && method === "POST") {
        const b = await readBody(req);
        const dir = String(b.archive_dir || getSetting(db, "archive_dir") || "").trim();
        if (!dir) return sendJson(res, { error: "Enter a folder path containing .md or .txt chat exports." }, 400);
        setSetting(db, "archive_dir", dir);
        const stats = indexArchiveFolder(db, dir, { cutoffDate: b.cutoff_date || "" });
        return sendJson(res, { ok: true, result: stats, stats: getLibraryStats() });
      }

      const libMatch = pathname.match(/^\/api\/library\/(\d+)$/);
      if (libMatch && method === "GET") {
        const ex = readArchiveExcerpt(db, Number(libMatch[1]), urlObj.searchParams.get("q") || "", 6000);
        if (!ex) return sendJson(res, { error: "Not found" }, 404);
        return sendJson(res, ex);
      }
      if (libMatch && method === "PATCH") {
        const b = await readBody(req);
        db.prepare("UPDATE library_docs SET excluded = ? WHERE id = ?").run(b.excluded ? 1 : 0, Number(libMatch[1]));
        return sendJson(res, { ok: true, stats: getLibraryStats() });
      }

      // Fish Audio Read Aloud endpoint
      if (pathname === "/api/speak" && method === "POST") {
        const s = getAllSettings(db);
        const fishKey = (s.fish_api_key || "").trim();
        const voiceId = cleanFishVoiceId(s.fish_voice_id || "");
        const fishModel = (s.fish_model || "s3-pro-free").trim();
        if (!fishKey || !voiceId) {
          return sendJson(res, { error: "Add your Fish Audio API key and Voice Reference ID in Settings first." }, 400);
        }
        const { text } = await readBody(req);
        const clean = String(text || "")
          .replace(/```[\s\S]*?```/g, " ")
          .replace(/`([^`]+)`/g, "$1")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/[*_~>#]+/g, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 4000);
        if (!clean) return sendJson(res, { error: "Nothing to speak." }, 400);

        const upstream = await fetch("https://api.fish.audio/v1/tts", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fishKey}`,
            "Content-Type": "application/json",
            model: fishModel,
          },
          body: JSON.stringify({ text: clean, reference_id: voiceId, format: "mp3" }),
        });
        if (!upstream.ok) {
          const errTxt = await upstream.text().catch(() => "");
          return sendJson(res, { error: `Fish Audio error (${upstream.status}): ${errTxt.slice(0, 160)}` }, 502);
        }
        const audioBuf = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
        res.end(audioBuf);
        return;
      }

      // Streaming Chat endpoint (SSE)
      if (pathname === "/api/chat" && method === "POST") {
        const b = await readBody(req);
        const cleanText = String(b.message || "").trim();
        const hasImage = typeof b.image === "string" && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(b.image);
        const mode = b.mode === "quiet" ? "quiet" : "room";
        const chosenModel = typeof b.model === "string" ? b.model.trim() : "";
        const webEnabled = b.web_enabled !== false;

        if (!cleanText && !hasImage) {
          return sendJson(res, { error: "Empty message." }, 400);
        }

        const settings = getAllSettings(db);
        const effectiveModel = chosenModel || settings.default_model || "openai/gpt-4o";

        let convId = b.conversation_id || "";
        let conv = convId ? db.prepare("SELECT * FROM conversations WHERE id = ?").get(convId) : null;
        if (!conv) {
          convId = crypto.randomUUID();
          const title = (cleanText || "Photo").slice(0, 48);
          db.prepare("INSERT INTO conversations (id, title, mode, model) VALUES (?, ?, ?, ?)").run(
            convId,
            title,
            mode,
            effectiveModel
          );
          conv = db.prepare("SELECT * FROM conversations WHERE id = ?").get(convId);
        } else {
          db.prepare("UPDATE conversations SET mode = ?, model = ?, updated_at = datetime('now') WHERE id = ?").run(
            mode,
            effectiveModel,
            convId
          );
          conv.mode = mode;
          conv.model = effectiveModel;
        }

        const storedUserText = hasImage
          ? cleanText
            ? `${cleanText}\n\n[Image attached]`
            : "[Image attached]"
          : cleanText;

        const userInsert = db
          .prepare("INSERT INTO messages (conversation_id, role, content, has_image) VALUES (?, 'user', ?, ?)")
          .run(convId, storedUserText, hasImage ? 1 : 0);

        const recentRows = db
          .prepare("SELECT id, role, content FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC")
          .all(convId, conv.compacted_until_id || 0);

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        });

        const sendSse = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        const nowIso = new Date().toISOString();
        sendSse({
          type: "meta",
          conversation_id: convId,
          title: conv.title,
          user_msg_id: Number(userInsert.lastInsertRowid),
          created_at: nowIso,
        });

        try {
          const out = await runChatTurn({
            db,
            dataDir: DATA_DIR,
            workspaceDir: WORKSPACE_DIR,
            settings,
            conv,
            recentRows,
            mode,
            modelOverride: effectiveModel,
            webEnabled,
            image: hasImage ? b.image : null,
            rawUserText: cleanText,
            onEvent: (ev) => sendSse(ev),
          });

          if (out.reply || out.generatedImages.length) {
            db.prepare(
              `INSERT INTO messages
                (conversation_id, role, content, generated_images, tool_notes, model, prompt_tokens, cached_tokens, completion_tokens)
               VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              convId,
              out.reply || "",
              JSON.stringify(out.generatedImages || []),
              out.toolNotes.join(" · "),
              out.model || effectiveModel,
              out.usage.prompt_tokens,
              out.usage.cached_tokens,
              out.usage.completion_tokens
            );
            db.prepare("UPDATE conversations SET updated_at = datetime('now') WHERE id = ?").run(convId);
          }

          let didCompact = false;
          try {
            const cmp = await compactConversation(db, settings, convId, false);
            didCompact = Boolean(cmp.compacted);
          } catch {
            /* keep chat smooth even if compaction skips */
          }

          sendSse({
            type: "done",
            model: out.model,
            created_at: new Date().toISOString(),
            usage: out.usage,
            totals: getUsageStats(),
            compacted: didCompact,
          });
        } catch (err) {
          sendSse({ type: "error", error: err.message || "Chat failed." });
        } finally {
          res.end();
        }
        return;
      }

      return sendJson(res, { error: "Not found." }, 404);
    }

    // 3. Static files from public/
    const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": "no-store" });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, { error: err.message || "Server error." }, 500);
    } else {
      res.end();
    }
  }
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error("");
    console.error(`  ⚠️  Port ${PORT} is ALREADY IN USE by another running room!`);
    console.error("  Close the other room's terminal window first, OR set a different port in .env (e.g. PORT=3457).");
    console.error("");
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, BIND_HOST, () => {
  const lan = ALLOW_LAN ? getLanUrls(PORT) : [];
  const roomName = getSetting(db, "room_name", "CodedAI Room");
  const localUrl = `http://localhost:${PORT}`;
  console.log("");
  console.log(`  ✦  ${roomName} is running (local & private)`);
  console.log(`  Laptop:  ${localUrl}  (bound to ${BIND_HOST})`);
  if (LAN_BLOCKED_NO_PIN) {
    console.log("  ⚠️  ALLOW_LAN=1 ignored until you set a PIN in Settings → Voice & Phone, then restart.");
  } else if (lan.length) {
    console.log(`  Phone:   ${lan[0]}  (LAN enabled + PIN lock active)`);
  }
  console.log("");

  if (process.argv.includes("--open")) {
    try {
      if (process.platform === "win32") {
        spawn("cmd", ["/c", "start", "", localUrl], { detached: true, stdio: "ignore" }).unref();
      } else if (process.platform === "darwin") {
        spawn("open", [localUrl], { detached: true, stdio: "ignore" }).unref();
      } else {
        spawn("xdg-open", [localUrl], { detached: true, stdio: "ignore" }).unref();
      }
    } catch { /* ignore */ }
  }
});
