import fs from "node:fs";
import path from "node:path";

function parseHeader(filename, raw) {
  const dateMatch = filename.match(/(\d{4}-\d{2}-\d{2})/);
  const chatDate = dateMatch ? dateMatch[1] : "";

  const head = raw.slice(0, 1500);
  const titleMatch = head.match(/^#\s+(.+)$/m);
  const title = titleMatch
    ? titleMatch[1].trim()
    : filename
        .replace(/^\d{4}-\d{2}-\d{2}\s*[-_]\s*/, "")
        .replace(/\s*-\s*[a-f0-9]{6,}\.(md|txt)$/i, "")
        .replace(/\.(md|txt)$/i, "");

  const modelMatch = head.match(/^\*\*Model:\*\*\s*(.+)$/m);
  const model = modelMatch ? modelMatch[1].trim() : "";

  return { chatDate, title: title || filename, model };
}

/**
 * Strictly read-only scan of a local folder containing .md or .txt chat archives.
 * Indexes them into SQLite FTS5 without modifying or moving a single original file.
 */
export function indexArchiveFolder(db, archiveDir, opts = {}) {
  const cutoffDate = (opts.cutoffDate || "").trim();

  if (!archiveDir || !fs.existsSync(archiveDir)) {
    throw new Error("Archive folder not found: " + archiveDir);
  }

  const entries = fs.readdirSync(archiveDir, { withFileTypes: true });
  const files = entries.filter(
    (e) => e.isFile() && /\.(md|txt)$/i.test(e.name)
  );

  const existing = new Map();
  for (const row of db.prepare("SELECT filename, mtime_ms, excluded FROM library_docs").all()) {
    existing.set(row.filename, row);
  }

  const upsert = db.prepare(`
    INSERT INTO library_docs (filename, filepath, title, chat_date, model, char_count, excluded, mtime_ms, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(filename) DO UPDATE SET
      filepath = excluded.filepath,
      title = excluded.title,
      chat_date = excluded.chat_date,
      model = excluded.model,
      char_count = excluded.char_count,
      mtime_ms = excluded.mtime_ms,
      body = excluded.body
  `);

  const stats = {
    scanned: files.length,
    indexed: 0,
    unchanged: 0,
    skippedAfterCutoff: 0,
  };

  const keptFilenames = new Set();

  db.exec("BEGIN");
  try {
    for (const entry of files) {
      const fullPath = path.join(archiveDir, entry.name);
      const st = fs.statSync(fullPath);
      const mtimeMs = Math.floor(st.mtimeMs);

      const quickDate = (entry.name.match(/(\d{4}-\d{2}-\d{2})/) || [])[1] || "";
      if (cutoffDate && quickDate && quickDate > cutoffDate) {
        stats.skippedAfterCutoff++;
        continue;
      }

      const prev = existing.get(entry.name);
      if (prev && prev.mtime_ms === mtimeMs) {
        keptFilenames.add(entry.name);
        stats.unchanged++;
        continue;
      }

      const raw = fs.readFileSync(fullPath, "utf8");
      const { chatDate, title, model } = parseHeader(entry.name, raw);

      if (cutoffDate && chatDate && chatDate > cutoffDate) {
        stats.skippedAfterCutoff++;
        continue;
      }

      keptFilenames.add(entry.name);
      upsert.run(
        entry.name,
        fullPath,
        title,
        chatDate,
        model,
        raw.length,
        prev ? prev.excluded : 0,
        mtimeMs,
        raw
      );
      stats.indexed++;
    }

    const del = db.prepare("DELETE FROM library_docs WHERE filename = ?");
    for (const fname of existing.keys()) {
      if (!keptFilenames.has(fname)) del.run(fname);
    }

    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return stats;
}

const LIB_STOP = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "had", "her",
  "was", "one", "our", "out", "has", "his", "how", "its", "did", "get", "with",
  "that", "this", "from", "they", "have", "been", "were", "will", "what", "when",
  "your", "into", "just", "like", "more", "some", "than", "them", "then", "about",
  "which", "where", "while", "remember", "talked", "said", "told", "chat", "time",
]);

export function searchLibrary(db, query, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 6, 1), 15);
  const rawTokens = [
    ...new Set(
      String(query || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s']/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 2)
    ),
  ];
  const meaningful = rawTokens.filter((w) => !LIB_STOP.has(w));
  const tokens = (meaningful.length ? meaningful : rawTokens).slice(0, 8);
  if (!tokens.length) return [];

  const runSearch = (ftsQuery) => {
    const sql = `
      SELECT
        d.id,
        d.title,
        d.chat_date,
        d.model,
        d.char_count,
        snippet(library_fts, 1, '«', '»', ' … ', 64) AS snippet,
        bm25(library_fts, 3.0, 1.0) AS rank_score
      FROM library_fts
      JOIN library_docs d ON d.id = library_fts.rowid
      WHERE library_fts MATCH ?
        AND d.excluded = 0
      ORDER BY rank_score ASC
      LIMIT ?
    `;
    return db.prepare(sql).all(ftsQuery, limit);
  };

  const quoted = tokens.map((t) => `"${t.replace(/"/g, "")}"`);
  let rows = [];
  try {
    rows = runSearch(quoted.join(" "));
    if (rows.length < 3 && quoted.length > 1) {
      rows = runSearch(quoted.join(" OR "));
    }
  } catch {
    rows = [];
  }
  return rows;
}

export function browseLibraryByDate(db, fromDate, toDate, limit = 20) {
  const cap = Math.min(Math.max(Number(limit) || 20, 1), 40);
  const from = String(fromDate || "2020-01-01").trim();
  const to = String(toDate || "2099-12-31").trim();
  return db
    .prepare(
      `SELECT id, title, chat_date, model, char_count
       FROM library_docs
       WHERE excluded = 0 AND chat_date >= ? AND chat_date <= ?
       ORDER BY chat_date ASC, id ASC
       LIMIT ?`
    )
    .all(from, to, cap);
}

export function readArchiveExcerpt(db, docId, keyword = "", maxChars = 3200) {
  const doc = db
    .prepare("SELECT id, title, chat_date, model, body, excluded FROM library_docs WHERE id = ?")
    .get(Number(docId));
  if (!doc || doc.excluded) return null;

  const body = doc.body || "";
  let start = 0;
  if (keyword) {
    const idx = body.toLowerCase().indexOf(String(keyword).toLowerCase());
    if (idx > 0) start = Math.max(0, idx - Math.floor(maxChars * 0.35));
  }
  const excerpt = body.slice(start, start + maxChars);
  return {
    id: doc.id,
    title: doc.title,
    chat_date: doc.chat_date,
    model: doc.model,
    total_chars: body.length,
    offset: start,
    excerpt,
  };
}
