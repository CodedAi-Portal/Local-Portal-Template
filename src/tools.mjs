import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { searchLibrary, readArchiveExcerpt, browseLibraryByDate } from "./indexer.mjs";
import { generateImageViaProvider } from "./providers.mjs";

const ALLOWED_TEXT_EXT = new Set([".md", ".txt", ".json", ".csv"]);

export function ensureWorkspaceDirs(workspaceDir) {
  fs.mkdirSync(path.join(workspaceDir, "readonly"), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, "notes"), { recursive: true });
  fs.mkdirSync(path.join(workspaceDir, "notes", "journal"), { recursive: true });
}

/**
 * Strictly confines a relative path inside a target base directory.
 * Blocks path traversal (..), absolute paths, symlinks, and Windows junctions.
 */
function resolveSafePath(baseDir, relPath) {
  const cleanRel = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleanRel || cleanRel.includes("\0")) {
    throw new Error("Invalid file path.");
  }
  const baseResolved = path.resolve(baseDir);
  const full = path.resolve(baseResolved, cleanRel);
  if (full !== baseResolved && !full.startsWith(baseResolved + path.sep)) {
    throw new Error("Access denied: path must stay inside the allowed workspace folder.");
  }

  const realBase = fs.realpathSync(baseResolved);
  const segments = cleanRel.split("/").filter(Boolean);
  let cursor = baseResolved;
  let deepestExisting = baseResolved;

  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    if (!fs.existsSync(cursor)) break;
    const lst = fs.lstatSync(cursor);
    if (lst.isSymbolicLink()) {
      throw new Error("Access denied: symbolic links and junctions are blocked inside workspace.");
    }
    const realCursor = fs.realpathSync(cursor);
    if (realCursor !== realBase && !realCursor.startsWith(realBase + path.sep)) {
      throw new Error("Access denied: path resolves outside the allowed workspace folder.");
    }
    deepestExisting = cursor;
  }

  const realDeepest = fs.realpathSync(deepestExisting);
  if (realDeepest !== realBase && !realDeepest.startsWith(realBase + path.sep)) {
    throw new Error("Access denied: path resolves outside the allowed workspace folder.");
  }

  return { full, cleanRel };
}

function listFilesRecursive(dir, prefix = "", maxFiles = 80) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const realRoot = fs.realpathSync(dir);
  const walk = (current, rel) => {
    if (results.length >= maxFiles) return;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const e of entries) {
      if (results.length >= maxFiles) break;
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const full = path.join(current, e.name);
      const nextRel = rel ? `${rel}/${e.name}` : e.name;
      let realFull;
      try {
        realFull = fs.realpathSync(full);
      } catch {
        continue;
      }
      if (realFull !== realRoot && !realFull.startsWith(realRoot + path.sep)) continue;
      if (e.isDirectory()) {
        walk(full, nextRel);
      } else if (e.isFile()) {
        const st = fs.statSync(full);
        results.push({ path: `${prefix}/${nextRel}`, bytes: st.size, modified: st.mtime.toISOString().slice(0, 10) });
      }
    }
  };
  walk(dir, "");
  return results;
}

export function getWorkspaceListing(workspaceDir) {
  ensureWorkspaceDirs(workspaceDir);
  return {
    readonly: listFilesRecursive(path.join(workspaceDir, "readonly"), "readonly"),
    notes: listFilesRecursive(path.join(workspaceDir, "notes"), "notes"),
  };
}

export function buildToolDefinitions({
  hasLibrary = false,
  webEnabled = true,
  workspaceEnabled = true,
  imageGenEnabled = true,
} = {}) {
  const tools = [];

  if (hasLibrary) {
    tools.push(
      {
        type: "function",
        function: {
          name: "search_library",
          description:
            "Search the local indexed archive of past conversations when a specific memory, person, story, inside joke, or past event comes up.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Keywords or phrase to search for" },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "browse_library_dates",
          description: "List archive chat titles and dates within a specific YYYY-MM-DD date range.",
          parameters: {
            type: "object",
            properties: {
              from_date: { type: "string", description: "Start date YYYY-MM-DD" },
              to_date: { type: "string", description: "End date YYYY-MM-DD" },
            },
            required: ["from_date", "to_date"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "read_archive_excerpt",
          description: "Read a bounded excerpt (~3,200 characters) from a specific archive document returned by search_library.",
          parameters: {
            type: "object",
            properties: {
              doc_id: { type: "integer", description: "Numeric id from search_library" },
              keyword: { type: "string", description: "Optional keyword to centre the excerpt around" },
            },
            required: ["doc_id"],
          },
        },
      }
    );
  }

  tools.push(
    {
      type: "function",
      function: {
        name: "save_memory",
        description:
          "Save a concise, durable memory to the private local memories list—use when the user says 'keep that' or shares something worth holding onto.",
        parameters: {
          type: "object",
          properties: {
            content: { type: "string", description: "Concise memory in clear, natural wording" },
            pinned: { type: "boolean", description: "True only for core always-present anchors (max 12)" },
          },
          required: ["content"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "list_memories",
        description: "Review saved local memories (pinned and unpinned).",
        parameters: { type: "object", properties: {} },
      },
    },
    {
      type: "function",
      function: {
        name: "save_journal",
        description: "Append a short dated continuity note to this month's local journal.",
        parameters: {
          type: "object",
          properties: {
            note: { type: "string", description: "Brief, honest note (1-4 sentences)" },
          },
          required: ["note"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_recent_journal",
        description: "Read this month's local journal entries.",
        parameters: { type: "object", properties: {} },
      },
    }
  );

  if (workspaceEnabled) {
    tools.push(
      {
        type: "function",
        function: {
          name: "list_workspace_files",
          description:
            "List files inside this room's private local workspace/readonly (read-only) and workspace/notes (editable) folders.",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "read_workspace_file",
          description:
            "Read a text or markdown file from workspace/readonly/ or workspace/notes/ (e.g. 'readonly/background.md' or 'notes/projects.md').",
          parameters: {
            type: "object",
            properties: {
              file_path: { type: "string", description: "Relative path starting with 'readonly/' or 'notes/'" },
            },
            required: ["file_path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "write_workspace_note",
          description:
            "Create, overwrite, or append to a .md or .txt note strictly inside workspace/notes/ (cannot edit workspace/readonly/ or anywhere else on the laptop).",
          parameters: {
            type: "object",
            properties: {
              file_path: { type: "string", description: "Relative path inside notes/, e.g. 'ideas.md' or 'journal/notes.md'" },
              content: { type: "string", description: "Markdown or plain text content to write" },
              mode: { type: "string", enum: ["append", "overwrite"], description: "Whether to append (default) or overwrite" },
            },
            required: ["file_path", "content"],
          },
        },
      }
    );
  }

  if (webEnabled) {
    tools.push(
      {
        type: "function",
        function: {
          name: "web_search",
          description:
            "Search the live public web for current events, news, facts, or articles. Returns titles, snippets, dates, and URLs.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Clear search query" },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "read_webpage",
          description: "Fetch and read a clean text excerpt (~4,500 chars) from a public http(s) URL.",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string", description: "Full https:// URL to read" },
            },
            required: ["url"],
          },
        },
      }
    );
  }

  if (imageGenEnabled) {
    tools.push({
      type: "function",
      function: {
        name: "generate_image",
        description:
          "Generate an image from a rich visual description when the user asks you to create, draw, illustrate, or imagine a picture.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", description: "Detailed visual prompt describing the scene, lighting, mood, and style" },
            aspect: {
              type: "string",
              enum: ["square", "landscape", "portrait"],
              description: "Optional orientation: 'landscape' for wide backgrounds, 'portrait', or 'square' (default).",
            },
          },
          required: ["prompt"],
        },
      },
    });
  }

  return tools;
}

/* ---------- Web Search & Extraction Helpers ---------- */
function decodeXml(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const gnewsTitleCache = new Map();

function unwrapLink(rawLink) {
  const s = String(rawLink || "").trim();
  try {
    const u = new URL(s);
    if (/bing\.com$/i.test(u.hostname) && u.searchParams.get("url")) {
      return u.searchParams.get("url");
    }
  } catch { /* ignore */ }
  return s;
}

function parseRssItems(xml, max = 6) {
  const items = [];
  const matches = xml.match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const block of matches) {
    if (items.length >= max) break;
    const tag = (name) => {
      const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, "i"));
      return m ? decodeXml(m[1]) : "";
    };
    const title = tag("title");
    const link = unwrapLink(tag("link"));
    const snippet = tag("description");
    const pubDate = tag("pubDate");
    if (title && link) {
      if (/news\.google\.com/i.test(link)) gnewsTitleCache.set(link, title);
      items.push({ title, url: link, snippet, date: pubDate });
    }
  }
  return items;
}

const WEB_FILLER = new Set([
  "the", "and", "for", "about", "with", "from", "that", "this", "what", "how",
  "news", "article", "articles", "story", "stories", "latest", "recent",
  "online", "internet", "website", "search", "find", "info", "information",
]);

function shortenSearchQuery(q) {
  const words = String(q || "").trim().split(/\s+/).filter(Boolean);
  const core = words.filter((w) => !WEB_FILLER.has(w.toLowerCase()));
  return (core.length >= 2 ? core : words).slice(0, 4).join(" ");
}

const RSS_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
  Accept: "application/rss+xml, application/xml, text/xml, */*",
};

function fetchRss(url, max = 5) {
  return fetch(url, { headers: RSS_HEADERS, signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.text().then((xml) => parseRssItems(xml, max)) : []))
    .catch(() => []);
}

async function runWebSearch(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const results = [];
  const seen = new Set();
  const addItems = (list) => {
    for (const it of list) {
      const key = it.title.toLowerCase().replace(/\s*-\s*[^-]+$/, "").trim();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(it);
    }
  };

  // Query Bing News & Bing Web (direct publisher URLs) + Google News in parallel
  let [bnewsItems, bwebItems, gnewsItems] = await Promise.all([
    fetchRss(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss`, 6),
    fetchRss(`https://www.bing.com/search?q=${encodeURIComponent(q)}&format=rss`, 8),
    fetchRss(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-GB&gl=GB&ceid=GB:en`, 5),
  ]);

  const shortQ = shortenSearchQuery(q);
  if (bnewsItems.length === 0 && bwebItems.length === 0 && gnewsItems.length === 0 && shortQ && shortQ.toLowerCase() !== q.toLowerCase()) {
    const [bShort, wShort, gShort] = await Promise.all([
      fetchRss(`https://www.bing.com/news/search?q=${encodeURIComponent(shortQ)}&format=rss`, 6),
      fetchRss(`https://www.bing.com/search?q=${encodeURIComponent(shortQ)}&format=rss`, 6),
      fetchRss(`https://news.google.com/rss/search?q=${encodeURIComponent(shortQ)}&hl=en-GB&gl=GB&ceid=GB:en`, 5),
    ]);
    bnewsItems = bShort;
    bwebItems = wShort;
    gnewsItems = gShort;
  }

  // Prefer direct publisher URLs (Bing News & Bing Web) before Google News redirects
  addItems(bnewsItems);
  addItems(bwebItems);
  if (results.length < 6) addItems(gnewsItems);
  return results.slice(0, 8);
}

function stripHtmlToText(chunk) {
  return String(chunk || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<\/(p|div|h1|h2|h3|h4|li|br|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractReadableText(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? decodeXml(titleMatch[1]) : "";

  const articleMatch = html.match(/<article\b[\s\S]*?<\/article>/i);
  if (articleMatch) {
    const t = stripHtmlToText(articleMatch[0]);
    if (t.length >= 250) return { pageTitle, text: t };
  }
  const mainMatch = html.match(/<main\b[\s\S]*?<\/main>/i);
  if (mainMatch) {
    const t = stripHtmlToText(mainMatch[0]);
    if (t.length >= 250) return { pageTitle, text: t };
  }
  return { pageTitle, text: stripHtmlToText(html) };
}

async function resolveGoogleNewsUrl(gnewsUrl) {
  const cachedTitle = gnewsTitleCache.get(gnewsUrl);
  if (!cachedTitle) return null;
  const items = await fetchRss(`https://www.bing.com/search?q=${encodeURIComponent(cachedTitle)}&format=rss`, 3);
  const hit = items.find((i) => i.url && !/news\.google\.com/i.test(i.url));
  return hit ? hit.url : null;
}

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!ip) return true;
  const v = net.isIP(ip);
  if (v === 4) return isPrivateIpv4(ip);
  if (v === 6) {
    if (ip === "::" || ip === "::1") return true;
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return isPrivateIpv4(mapped[1]);
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    if (/^(fc|fd)/i.test(ip)) return true; // unique local IPv6
    if (/^fe[89ab]/i.test(ip)) return true; // link-local IPv6
    if (/^ff/i.test(ip)) return true; // multicast IPv6
    return false;
  }
  return true;
}

async function assertPublicHttpUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Only http/https URLs are supported.");
  }
  if (u.username || u.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Local network addresses cannot be fetched.");
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) throw new Error("Local or private IP addresses cannot be fetched.");
    return u;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length) throw new Error("Could not resolve host.");
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error("Blocked redirect or host resolving to a private/local IP address.");
    }
  }
  return u;
}

async function runReadWebpage(rawUrl) {
  let currentUrl = unwrapLink(rawUrl);
  if (/news\.google\.com/i.test(currentUrl)) {
    const resolved = await resolveGoogleNewsUrl(currentUrl);
    if (resolved) currentUrl = resolved;
  }

  const MAX_REDIRECTS = 5;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const safeUrl = await assertPublicHttpUrl(currentUrl);
      const r = await fetch(safeUrl.toString(), {
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-GB,en;q=0.9",
        },
        signal: AbortSignal.timeout(10000),
      });

      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get("location");
        if (!loc) return { error: `Page returned redirect (${r.status}) with no Location.` };
        if (hop === MAX_REDIRECTS) return { error: "Too many redirects." };
        currentUrl = new URL(loc, safeUrl).toString();
        continue;
      }

      if (!r.ok) return { error: `Page returned HTTP ${r.status}.` };
      const html = await r.text();
      const { pageTitle, text } = extractReadableText(html);
      return { url: safeUrl.toString(), title: pageTitle, excerpt: text.slice(0, 4800) };
    }
    return { error: "Too many redirects." };
  } catch (err) {
    return { error: "Could not load that page: " + err.message };
  }
}

function currentJournalPath(workspaceDir) {
  ensureWorkspaceDirs(workspaceDir);
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  return path.join(workspaceDir, "notes", "journal", `${ym}.md`);
}

/* ---------- Tool Executor ---------- */
export async function executeTool({ db, dataDir, workspaceDir, settings, name, rawArgs }) {
  let args = {};
  try {
    args = typeof rawArgs === "string" ? JSON.parse(rawArgs || "{}") : rawArgs || {};
  } catch {
    args = {};
  }

  if (name === "search_library") {
    const rows = searchLibrary(db, args.query || "", { limit: 6 });
    return {
      uiLabel: `Searched Library for "${String(args.query || "").slice(0, 40)}" (${rows.length} found)`,
      result: {
        query: args.query,
        count: rows.length,
        matches: rows.map((r) => ({
          doc_id: r.id,
          title: r.title,
          date: r.chat_date,
          model: r.model,
          snippet: r.snippet,
        })),
      },
    };
  }

  if (name === "browse_library_dates") {
    const rows = browseLibraryByDate(db, args.from_date, args.to_date, 25);
    return {
      uiLabel: `Browsed Library ${args.from_date || ""}..${args.to_date || ""} (${rows.length} chats)`,
      result: { count: rows.length, chats: rows },
    };
  }

  if (name === "read_archive_excerpt") {
    const ex = readArchiveExcerpt(db, args.doc_id, args.keyword || "", 3200);
    if (!ex) return { uiLabel: "Archive item unavailable", result: { error: "Archive entry not found or hidden." } };
    return { uiLabel: `Read "${ex.title}" (${ex.chat_date || "undated"})`, result: ex };
  }

  if (name === "save_memory") {
    const text = String(args.content || "").trim();
    if (!text) return { uiLabel: "Skipped empty memory", result: { error: "Empty content" } };
    const pinned = args.pinned ? 1 : 0;
    const info = db.prepare("INSERT INTO memories (content, pinned, source) VALUES (?, ?, 'companion')").run(text, pinned);
    return {
      uiLabel: pinned ? "Pinned a new memory" : "Saved a memory",
      result: { saved: true, id: Number(info.lastInsertRowid), pinned: Boolean(pinned) },
    };
  }

  if (name === "list_memories") {
    const rows = db
      .prepare("SELECT id, content, pinned, created_at FROM memories ORDER BY pinned DESC, id DESC LIMIT 40")
      .all();
    return { uiLabel: `Checked memories (${rows.length})`, result: { count: rows.length, memories: rows } };
  }

  if (name === "save_journal") {
    const note = String(args.note || "").trim();
    if (!note) return { uiLabel: "Skipped empty journal note", result: { error: "Empty note" } };
    const jPath = currentJournalPath(workspaceDir);
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
    const header = fs.existsSync(jPath) ? "" : `# Living Journal — ${path.basename(jPath, ".md")}\n\n`;
    fs.appendFileSync(jPath, `${header}### ${stamp}\n${note}\n\n`, "utf8");
    return { uiLabel: "Added a journal note", result: { saved: true, file: path.basename(jPath) } };
  }

  if (name === "read_recent_journal") {
    const jPath = currentJournalPath(workspaceDir);
    if (!fs.existsSync(jPath)) {
      return { uiLabel: "Checked journal (empty so far)", result: { content: "(No journal entries yet this month.)" } };
    }
    const text = fs.readFileSync(jPath, "utf8");
    return { uiLabel: "Read this month's journal", result: { file: path.basename(jPath), content: text.slice(-4500) } };
  }

  if (name === "list_workspace_files") {
    const listing = getWorkspaceListing(workspaceDir);
    const total = listing.readonly.length + listing.notes.length;
    return { uiLabel: `Listed workspace files (${total})`, result: listing };
  }

  if (name === "read_workspace_file") {
    ensureWorkspaceDirs(workspaceDir);
    const rawPath = String(args.file_path || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
    try {
      let target;
      if (rawPath.startsWith("readonly/")) {
        target = resolveSafePath(path.join(workspaceDir, "readonly"), rawPath.slice("readonly/".length));
      } else if (rawPath.startsWith("notes/")) {
        target = resolveSafePath(path.join(workspaceDir, "notes"), rawPath.slice("notes/".length));
      } else {
        throw new Error("Path must start with 'readonly/' or 'notes/'.");
      }
      if (!fs.existsSync(target.full) || !fs.statSync(target.full).isFile()) {
        return { uiLabel: "File not found", result: { error: `File not found: ${rawPath}` } };
      }
      const ext = path.extname(target.full).toLowerCase();
      if (!ALLOWED_TEXT_EXT.has(ext)) {
        return { uiLabel: "Unsupported file type", result: { error: "Only .md, .txt, .json, and .csv files can be read." } };
      }
      const text = fs.readFileSync(target.full, "utf8");
      return {
        uiLabel: `Read ${rawPath}`,
        result: { path: rawPath, chars: text.length, content: text.slice(0, 8000) },
      };
    } catch (err) {
      return { uiLabel: "Workspace read blocked", result: { error: err.message } };
    }
  }

  if (name === "write_workspace_note") {
    ensureWorkspaceDirs(workspaceDir);
    let rawPath = String(args.file_path || "").replace(/\\/g, "/").replace(/^\/+/, "").trim();
    if (rawPath.startsWith("notes/")) rawPath = rawPath.slice("notes/".length);
    if (rawPath.startsWith("readonly/")) {
      return { uiLabel: "Edit blocked (read-only)", result: { error: "workspace/readonly/ is strictly read-only." } };
    }
    try {
      const target = resolveSafePath(path.join(workspaceDir, "notes"), rawPath);
      const ext = path.extname(target.full).toLowerCase();
      if (ext !== ".md" && ext !== ".txt") {
        throw new Error("Only .md and .txt files can be written inside workspace/notes/.");
      }
      fs.mkdirSync(path.dirname(target.full), { recursive: true });
      const content = String(args.content || "");
      const mode = args.mode === "overwrite" ? "overwrite" : "append";
      if (mode === "overwrite") {
        fs.writeFileSync(target.full, content, "utf8");
      } else {
        const prefix = fs.existsSync(target.full) ? "\n" : "";
        fs.appendFileSync(target.full, prefix + content, "utf8");
      }
      return {
        uiLabel: `${mode === "overwrite" ? "Updated" : "Appended"} notes/${target.cleanRel}`,
        result: { saved: true, path: `notes/${target.cleanRel}`, mode },
      };
    } catch (err) {
      return { uiLabel: "Workspace write blocked", result: { error: err.message } };
    }
  }

  if (name === "web_search") {
    const q = String(args.query || "").trim();
    const results = await runWebSearch(q);
    return {
      uiLabel: `Searched web for "${q.slice(0, 40)}" (${results.length} results)`,
      result: { query: q, count: results.length, results },
    };
  }

  if (name === "read_webpage") {
    const out = await runReadWebpage(args.url);
    let hostLabel = "webpage";
    try { if (out.url) hostLabel = new URL(out.url).hostname; } catch { /* ignore */ }
    return {
      uiLabel: out.error ? "Could not open webpage" : `Read webpage (${hostLabel})`,
      result: out,
    };
  }

  if (name === "generate_image") {
    const prompt = String(args.prompt || "").trim();
    const aspect = ["landscape", "portrait", "square"].includes(args.aspect) ? args.aspect : "square";
    if (!prompt) return { uiLabel: "Skipped empty image prompt", result: { error: "Prompt is required." } };
    try {
      const img = await generateImageViaProvider(settings, prompt, aspect);
      const genDir = path.join(dataDir, "generated");
      fs.mkdirSync(genDir, { recursive: true });
      const ext = img.mime === "image/jpeg" ? "jpg" : img.mime === "image/webp" ? "webp" : "png";
      const fileName = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
      fs.writeFileSync(path.join(genDir, fileName), img.buffer);
      const localUrl = `/api/generated/${fileName}`;
      const dataUrl = `data:${img.mime};base64,${img.buffer.toString("base64")}`;
      return {
        uiLabel: `Generated image (${img.model})`,
        generatedImage: { url: localUrl, prompt },
        visionDataUrl: dataUrl,
        result: {
          ok: true,
          image_url: localUrl,
          note: "The generated image is displayed to the user AND attached for you to see right below—comment on what you actually see if you'd like.",
        },
      };
    } catch (err) {
      return { uiLabel: "Image generation failed", result: { error: err.message } };
    }
  }

  return { uiLabel: `Unknown tool: ${name}`, result: { error: "Unknown tool" } };
}
