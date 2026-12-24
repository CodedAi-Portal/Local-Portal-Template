(async function () {
  const $ = (id) => document.getElementById(id);

  const PROVIDER_DEFAULTS = {
    openrouter: { model: "openai/gpt-4o", imageModel: "google/gemini-2.5-flash-image", list: "openai/gpt-4o\nanthropic/claude-sonnet-4\ngoogle/gemini-2.5-pro\nopenai/gpt-5" },
    openai: { model: "gpt-4o", imageModel: "gpt-image-2.5-flare", list: "gpt-4o\ngpt-4.1\ngpt-5" },
    azure: { model: "gpt-4o", imageModel: "", list: "gpt-4o" },
  };

  let sessionToken = localStorage.getItem("codedai_room_token") || "";
  let convId = null;
  let allConversations = [];
  let activeConvTitle = "New chat";
  let roomMode = localStorage.getItem("codedai_room_mode") || "room"; // "room" | "quiet"
  let webEnabled = localStorage.getItem("codedai_room_web") !== "0";
  let roomMeta = { roomName: "CodedAI Room", companionName: "Companion", userName: "You" };
  let busy = false;
  let pendingImage = null;
  let fishReady = false;
  let currentAudio = null;
  let currentAudioUrl = null;
  let currentAudioBtn = null;
  let recognition = null;
  let recording = false;

  /* ---------- Theme, Mode & Background ---------- */
  function applyTheme(t) {
    const val = t || localStorage.getItem("codedai_room_theme") || "dark";
    if (val === "light") document.documentElement.dataset.theme = "light";
    else delete document.documentElement.dataset.theme;
    $("themeQuickBtn").textContent = val === "light" ? "🌙" : "☀️";
  }
  function applyMode(m) {
    roomMode = m === "quiet" ? "quiet" : "room";
    localStorage.setItem("codedai_room_mode", roomMode);
    if (roomMode === "quiet") document.documentElement.dataset.mode = "quiet";
    else delete document.documentElement.dataset.mode;
    $("modeRoom").setAttribute("aria-pressed", roomMode === "room" ? "true" : "false");
    $("modeQuiet").setAttribute("aria-pressed", roomMode === "quiet" ? "true" : "false");
    document.title = roomMode === "quiet" ? `Quiet · ${roomMeta.roomName}` : roomMeta.roomName;
  }
  function syncWebToggle() {
    $("webToggleBtn").classList.toggle("active", webEnabled);
    $("webToggleBtn").setAttribute("aria-pressed", webEnabled ? "true" : "false");
    $("webToggleBtn").textContent = webEnabled ? "🌐 Web ON" : "🌐 Web off";
  }
  function syncBg() {
    let bg = null;
    try { bg = JSON.parse(localStorage.getItem("codedai_room_bg") || "null"); } catch { bg = null; }
    const el = $("chatBg");
    if (bg && bg.dataUrl) {
      el.style.backgroundImage = `url("${bg.dataUrl}")`;
      el.style.setProperty("--bg-wash", String(bg.wash ?? 0.78));
      el.hidden = false;
      $("bgControls").hidden = false;
      $("bgWash").value = String(bg.wash ?? 0.78);
    } else {
      el.hidden = true;
      el.style.backgroundImage = "";
      $("bgControls").hidden = true;
    }
  }
  applyTheme();
  applyMode(roomMode);
  syncWebToggle();
  syncBg();

  $("themeQuickBtn").onclick = () => {
    const cur = localStorage.getItem("codedai_room_theme") || "dark";
    const next = cur === "light" ? "dark" : "light";
    localStorage.setItem("codedai_room_theme", next);
    applyTheme(next);
  };
  $("webToggleBtn").onclick = () => {
    webEnabled = !webEnabled;
    localStorage.setItem("codedai_room_web", webEnabled ? "1" : "0");
    syncWebToggle();
  };

  /* ---------- API helper ---------- */
  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (sessionToken) headers["X-Room-Token"] = sessionToken;
    if (opts.body && typeof opts.body === "object") {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401 && url !== "/api/auth/unlock") {
      showLock();
      throw new Error("Locked — enter your PIN.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  /* ---------- Safe Markdown formatter ---------- */
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function inlineMd(raw) {
    let s = esc(raw);
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(`<code>${c}</code>`); return `\u0000C${codes.length - 1}\u0000`; });
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, l, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${l}</a>`);
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, "<strong><em>$1</em></strong>");
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
    s = s.replace(/(^|\s)_([^_\n]+)_(?=\s|[.,!?;:)]|$)/g, "$1<em>$2</em>");
    return s.replace(/\u0000C(\d+)\u0000/g, (_, i) => codes[Number(i)]);
  }
  function renderMd(text) {
    if (!text) return "";
    const out = [];
    const parts = String(text).replace(/\r\n?/g, "\n").split(/```(?:[a-zA-Z0-9_-]+)?\n([\s\S]*?)```/g);
    for (let p = 0; p < parts.length; p++) {
      if (p % 2 === 1) { out.push(`<pre><code>${esc(parts[p].replace(/\n$/, ""))}</code></pre>`); continue; }
      const lines = parts[p].split("\n");
      let i = 0;
      while (i < lines.length) {
        const ln = lines[i];
        if (!ln.trim()) { i++; continue; }
        if (/^\s*(?:---|___|\*\*\*)\s*$/.test(ln)) { out.push("<hr>"); i++; continue; }
        const h = ln.match(/^(#{1,4})\s+(.+)$/);
        if (h) { out.push(`<h4>${inlineMd(h[2].trim())}</h4>`); i++; continue; }
        if (/^>\s?/.test(ln)) {
          const q = [];
          while (i < lines.length && /^>\s?/.test(lines[i])) { q.push(inlineMd(lines[i].replace(/^>\s?/, ""))); i++; }
          out.push(`<blockquote>${q.join("<br>")}</blockquote>`); continue;
        }
        if (/^\s*[-*•]\s+/.test(ln)) {
          const items = [];
          while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) { items.push(`<li>${inlineMd(lines[i].replace(/^\s*[-*•]\s+/, ""))}</li>`); i++; }
          out.push(`<ul>${items.join("")}</ul>`); continue;
        }
        if (/^\s*\d+\.\s+/.test(ln)) {
          const items = [];
          while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) { items.push(`<li>${inlineMd(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>`); i++; }
          out.push(`<ol>${items.join("")}</ol>`); continue;
        }
        const para = [];
        while (i < lines.length && lines[i].trim() && !/^\s*(?:---|___|\*\*\*)\s*$/.test(lines[i]) && !/^(#{1,4})\s+/.test(lines[i]) && !/^>\s?/.test(lines[i]) && !/^\s*[-*•]\s+/.test(lines[i]) && !/^\s*\d+\.\s+/.test(lines[i])) {
          para.push(inlineMd(lines[i])); i++;
        }
        if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
      }
    }
    return out.join("");
  }

  /* ---------- Image resizer ---------- */
  function resizeImg(file, maxDim = 1200, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) { height = Math.round((height * maxDim) / width); width = maxDim; }
          else { width = Math.round((width * maxDim) / height); height = maxDim; }
        }
        const c = document.createElement("canvas");
        c.width = width; c.height = height;
        c.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve(c.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not read image.")); };
      img.src = url;
    });
  }

  /* ---------- Lock Screen ---------- */
  function showLock() {
    $("lockScreen").hidden = false;
    $("setupScreen").hidden = true;
    $("app").hidden = true;
    $("lockTitle").textContent = roomMeta.roomName;
    $("pinInput").focus();
  }
  $("lockForm").onsubmit = async (e) => {
    e.preventDefault();
    $("lockError").hidden = true;
    try {
      const r = await api("/api/auth/unlock", { method: "POST", body: { pin: $("pinInput").value } });
      sessionToken = r.token;
      localStorage.setItem("codedai_room_token", sessionToken);
      $("pinInput").value = "";
      await boot();
    } catch (err) {
      $("lockError").textContent = err.message;
      $("lockError").hidden = false;
    }
  };

  /* ---------- First-Run Setup Wizard ---------- */
  $("wizProvider").onchange = () => {
    const p = $("wizProvider").value;
    $("wizAzureWrap").hidden = p !== "azure";
    $("wizModel").value = PROVIDER_DEFAULTS[p]?.model || "openai/gpt-4o";
  };
  $("wizSkip").onclick = async () => {
    await api("/api/setup", {
      method: "POST",
      body: {
        room_name: $("wizRoom").value.trim() || "CodedAI Room",
        companion_name: $("wizCompanion").value.trim() || "Companion",
        user_name: $("wizUser").value.trim() || "You",
        provider: $("wizProvider").value,
        default_model: $("wizModel").value.trim(),
      },
    });
    await boot();
  };
  $("setupForm").onsubmit = async (e) => {
    e.preventDefault();
    $("wizStatus").hidden = true;
    $("wizSubmit").disabled = true;
    try {
      await api("/api/setup", {
        method: "POST",
        body: {
          room_name: $("wizRoom").value.trim(),
          companion_name: $("wizCompanion").value.trim(),
          user_name: $("wizUser").value.trim(),
          provider: $("wizProvider").value,
          default_model: $("wizModel").value.trim(),
          azure_endpoint: $("wizAzureEndpoint").value.trim(),
          api_key: $("wizApiKey").value.trim(),
          soul: $("wizSoul").value.trim(),
          fish_api_key: $("wizFishKey").value.trim(),
          fish_voice_id: $("wizFishVoice").value.trim(),
          create_desktop_shortcut: Boolean($("wizDesktopShortcut")?.checked),
        },
      });
      await boot();
    } catch (err) {
      $("wizStatus").textContent = err.message;
      $("wizStatus").hidden = false;
    } finally {
      $("wizSubmit").disabled = false;
    }
  };

  /* ---------- Audio (Fish Audio Read Aloud) ---------- */
  function stopAudio() {
    if (currentAudio) { currentAudio.pause(); currentAudio = null; }
    if (currentAudioUrl) { URL.revokeObjectURL(currentAudioUrl); currentAudioUrl = null; }
    if (currentAudioBtn) {
      currentAudioBtn.textContent = currentAudioBtn.dataset.origLabel || "🔊 Speak";
      currentAudioBtn.disabled = false;
      currentAudioBtn = null;
    }
  }

  async function speakText(text, btn) {
    if (currentAudio && currentAudioBtn === btn) { stopAudio(); return; }
    stopAudio();
    const orig = btn.dataset.origLabel || btn.textContent;
    btn.dataset.origLabel = orig;
    btn.textContent = "Loading voice…";
    btn.disabled = true;
    try {
      const headers = { "Content-Type": "application/json" };
      if (sessionToken) headers["X-Room-Token"] = sessionToken;
      const res = await fetch("/api/speak", { method: "POST", headers, body: JSON.stringify({ text }) });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Voice failed.");
      }
      const blob = await res.blob();
      currentAudioUrl = URL.createObjectURL(blob);
      currentAudio = new Audio(currentAudioUrl);
      currentAudioBtn = btn;
      btn.textContent = "⏹ Stop";
      btn.disabled = false;
      currentAudio.onended = () => stopAudio();
      currentAudio.onerror = () => stopAudio();
      await currentAudio.play();
    } catch (err) {
      stopAudio();
      showErr(err.message);
    }
  }

  /* ---------- Mic Dictation (Web Speech API) ---------- */
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    $("micBtn").title = "Voice dictation not supported in this browser (try Chrome or Edge)";
    $("micBtn").style.opacity = "0.4";
  }
  $("micBtn").onclick = () => {
    if (!SpeechRec) { showErr("Browser dictation requires Chrome or Edge (or press Win+H on Windows)."); return; }
    if (recording && recognition) { recognition.stop(); return; }
    recognition = new SpeechRec();
    recognition.lang = navigator.language || "en-GB";
    recognition.interimResults = false;
    recognition.continuous = false;
    recording = true;
    $("micBtn").classList.add("recording");
    recognition.onresult = (ev) => {
      const transcript = Array.from(ev.results).map((r) => r[0].transcript).join(" ").trim();
      if (transcript) {
        const cur = $("input").value;
        $("input").value = cur ? `${cur} ${transcript}` : transcript;
        grow();
        $("input").focus();
      }
    };
    recognition.onerror = (ev) => {
      if (ev.error !== "aborted" && ev.error !== "no-speech") showErr("Mic error: " + ev.error);
    };
    recognition.onend = () => {
      recording = false;
      $("micBtn").classList.remove("recording");
    };
    recognition.start();
  };

  /* ---------- Usage & Model Switcher ---------- */
  const BILLING_URLS = {
    openrouter: { url: "https://openrouter.ai/activity", label: "Check OpenRouter billing ↗" },
    openai: { url: "https://platform.openai.com/usage", label: "Check OpenAI billing ↗" },
    azure: { url: "https://portal.azure.com/#view/Microsoft_Azure_CostManagement/Menu/~/costanalysis", label: "Check Azure billing ↗" },
  };
  function updateBillingLink(provider) {
    const info = BILLING_URLS[provider] || BILLING_URLS.openrouter;
    const a = $("billingLink");
    if (a) { a.href = info.url; a.textContent = info.label; }
  }
  function renderUsage(u) {
    if (!u || !u.today) return;
    const { prompt, cached, completion } = u.today;
    const pct = prompt > 0 ? Math.round((cached / prompt) * 100) : 0;
    const monthIn = u.month?.prompt ? ` · Month: ${u.month.prompt.toLocaleString()} in` : "";
    $("usageText").textContent = `Today: ${prompt.toLocaleString()} in (${pct}% cached) · ${completion.toLocaleString()} out${monthIn}`;
  }

  function populateModelSelect(models, selected) {
    const sel = $("modelSelect");
    const list = Array.isArray(models) && models.length ? [...models] : ["openai/gpt-4o"];
    if (selected && !list.includes(selected)) list.unshift(selected);
    sel.innerHTML = "";
    list.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      sel.append(opt);
    });
    if (selected) sel.value = selected;
  }

  $("modelSelect").onchange = async () => {
    const m = $("modelSelect").value;
    if (convId) {
      await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: "PATCH", body: { model: m } }).catch(() => {});
    }
  };

  /* ---------- Chat UI ---------- */
  const log = $("log");
  const scrollDown = () => { log.scrollTop = log.scrollHeight; };
  const showErr = (m) => { $("errBanner").textContent = m; $("errBanner").hidden = false; };
  const clearErr = () => { $("errBanner").hidden = true; };

  function formatTimestamp(raw) {
    if (!raw) return "";
    const s = String(raw).trim();
    const iso = s.includes("T") ? s : s.replace(" ", "T") + "Z";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }

  function showEmpty() {
    log.innerHTML = "";
    const d = document.createElement("div");
    d.className = "empty-state";
    d.innerHTML =
      roomMode === "quiet"
        ? `<h3>Quiet Mode</h3><p>Everything else set aside. Just you and ${esc(roomMeta.companionName)}.</p>`
        : `<h3>${esc(roomMeta.roomName)}</h3><p>Say hello to ${esc(roomMeta.companionName)} whenever you're ready.</p>`;
    log.append(d);
  }

  function refreshEditButtons() {
    log.querySelectorAll(".edit-last-btn").forEach((b) => b.remove());
    if (!convId || busy) return;
    const userMsgs = log.querySelectorAll(".msg.user");
    const lastUser = userMsgs[userMsgs.length - 1];
    if (!lastUser) return;
    let foot = lastUser.querySelector(".msg-foot");
    if (!foot) {
      foot = document.createElement("div");
      foot.className = "msg-foot";
      lastUser.append(foot);
    }
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "edit-last-btn";
    editBtn.textContent = "✏️ Edit";
    editBtn.title = "Edit your last message and resend";
    editBtn.onclick = async () => {
      if (busy || !convId) return;
      try {
        const r = await api(`/api/conversations/${encodeURIComponent(convId)}/last-exchange`, { method: "DELETE" });
        const cleanText = String(r.text || "").replace(/\n\n\[Image attached\]$/, "").replace(/^\[Image attached\]$/, "");
        $("input").value = cleanText;
        grow();
        $("input").focus();
        await openConv(convId);
      } catch (err) {
        showErr(err.message);
      }
    };
    foot.append(editBtn);
  }

  function appendGeneratedImage(gallery, imgObj) {
    if (!imgObj || !imgObj.url) return;
    const a = document.createElement("a");
    a.className = "gen-img-link";
    a.href = imgObj.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    const img = document.createElement("img");
    img.src = imgObj.url;
    img.alt = imgObj.prompt || "Generated image";
    a.append(img);
    gallery.append(a);
  }

  function addMessage(role, content, opts = {}) {
    const wrap = document.createElement("div");
    wrap.className = "msg " + role;

    let toolBox = null;
    if (role === "assistant") {
      toolBox = document.createElement("div");
      toolBox.className = "tool-pills";
      if (opts.toolNotes) {
        opts.toolNotes.split(" · ").filter(Boolean).forEach((lbl) => {
          const sp = document.createElement("span");
          sp.className = "tool-pill";
          sp.textContent = lbl;
          toolBox.append(sp);
        });
      }
      wrap.append(toolBox);
    }

    const body = document.createElement("div");
    body.className = "body";
    if (role === "assistant") {
      body.dataset.raw = content || "";
      body.innerHTML = renderMd(content || "");
    } else {
      if (opts.imageUrl) {
        const img = document.createElement("img");
        img.className = "msg-photo";
        img.src = opts.imageUrl;
        img.alt = "Attached photo";
        body.append(img);
      }
      if (content) body.append(document.createTextNode(content));
    }
    wrap.append(body);

    let gallery = null;
    if (role === "assistant") {
      gallery = document.createElement("div");
      gallery.className = "gen-gallery";
      let imgs = opts.generatedImages || [];
      if (typeof imgs === "string") {
        try { imgs = JSON.parse(imgs); } catch { imgs = []; }
      }
      if (Array.isArray(imgs)) imgs.forEach((im) => appendGeneratedImage(gallery, im));
      wrap.append(gallery);
    }

    let footMeta = null;
    let timeEl = null;
    if (role === "user") {
      const foot = document.createElement("div");
      foot.className = "msg-foot";
      timeEl = document.createElement("span");
      timeEl.className = "msg-time";
      timeEl.textContent = formatTimestamp(opts.createdAt);
      foot.append(timeEl);
      wrap.append(foot);
    }
    if (role === "assistant") {
      const foot = document.createElement("div");
      foot.className = "msg-foot";
      timeEl = document.createElement("span");
      timeEl.className = "msg-time";
      timeEl.textContent = formatTimestamp(opts.createdAt);
      foot.append(timeEl);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.textContent = "Copy";
      copyBtn.onclick = async () => {
        try { await navigator.clipboard.writeText(body.dataset.raw || body.textContent); copyBtn.textContent = "Copied"; }
        catch { copyBtn.textContent = "Select to copy"; }
        setTimeout(() => (copyBtn.textContent = "Copy"), 1800);
      };
      foot.append(copyBtn);

      if (fishReady) {
        const spk = document.createElement("button");
        spk.type = "button";
        spk.textContent = "🔊 Speak";
        spk.onclick = () => speakText(body.dataset.raw || body.textContent, spk);
        foot.append(spk);
      }

      footMeta = document.createElement("span");
      if (opts.usage && opts.usage.prompt_tokens) {
        const pct = Math.round(((opts.usage.cached_tokens || 0) / opts.usage.prompt_tokens) * 100);
        const mdl = opts.model ? `${opts.model} · ` : "";
        footMeta.textContent = `${mdl}${opts.usage.prompt_tokens.toLocaleString()} in (${pct}% cached) · ${opts.usage.completion_tokens.toLocaleString()} out`;
      }
      foot.append(footMeta);
      wrap.append(foot);
    }

    log.append(wrap);
    scrollDown();
    return { wrap, body, toolBox, gallery, footMeta, timeEl };
  }

  /* ---------- Conversations ---------- */
  function renderConvList() {
    const q = ($("convSearch")?.value || "").trim().toLowerCase();
    const list = $("convList");
    list.innerHTML = "";
    const filtered = q
      ? allConversations.filter((c) => String(c.title || "").toLowerCase().includes(q))
      : allConversations;
    if (!filtered.length && q) {
      list.innerHTML = `<p class="muted" style="font-size:0.84rem; padding:0.4rem;">No matching chats.</p>`;
      return;
    }
    filtered.forEach((c) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = (c.mode === "quiet" ? "🌙 " : "") + c.title;
      if (c.id === convId) b.setAttribute("aria-current", "true");
      b.onclick = () => openConv(c.id);
      list.append(b);
    });
  }

  async function loadConvs() {
    const { conversations } = await api("/api/conversations");
    allConversations = conversations || [];
    renderConvList();
  }
  $("convSearch").oninput = renderConvList;

  async function openConv(id) {
    clearErr();
    document.body.classList.remove("nav-open");
    const { conversation, messages } = await api(`/api/conversations/${encodeURIComponent(id)}`);
    convId = conversation.id;
    activeConvTitle = conversation.title || "Chat";
    $("chatTitle").textContent = conversation.title;
    $("convTools").hidden = false;
    applyMode(conversation.mode || "room");
    if (conversation.model) {
      const opts = Array.from($("modelSelect").options).map((o) => o.value);
      if (!opts.includes(conversation.model)) populateModelSelect([...opts, conversation.model], conversation.model);
      else $("modelSelect").value = conversation.model;
    }
    log.innerHTML = "";
    if (!messages.length) {
      showEmpty();
    } else {
      messages.forEach((m) => {
        addMessage(m.role, m.content, {
          toolNotes: m.tool_notes,
          generatedImages: m.generated_images,
          model: m.model,
          createdAt: m.created_at,
          usage: m.prompt_tokens ? { prompt_tokens: m.prompt_tokens, cached_tokens: m.cached_tokens, completion_tokens: m.completion_tokens } : null,
        });
      });
      refreshEditButtons();
    }
    loadConvs();
  }

  function newChat() {
    convId = null;
    $("chatTitle").textContent = roomMode === "quiet" ? "Quiet Mode" : "New chat";
    $("convTools").hidden = true;
    clearErr();
    document.body.classList.remove("nav-open");
    showEmpty();
    loadConvs();
    $("input").focus();
  }

  $("newChat").onclick = newChat;
  $("menuBtn").onclick = () => document.body.classList.add("nav-open");
  $("scrim").onclick = () => document.body.classList.remove("nav-open");

  $("modeRoom").onclick = async () => {
    applyMode("room");
    if (!convId) showEmpty();
    else await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: "PATCH", body: { mode: "room" } }).catch(() => {});
  };
  $("modeQuiet").onclick = async () => {
    applyMode("quiet");
    if (!convId) showEmpty();
    else await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: "PATCH", body: { mode: "quiet" } }).catch(() => {});
  };

  $("exportBtn").onclick = async () => {
    if (!convId) return;
    try {
      const { conversation, messages, volumes } = await api(`/api/conversations/${encodeURIComponent(convId)}`);
      const lines = [
        `# ${conversation.title || "Chat"}`,
        ``,
        `- **Room:** ${roomMeta.roomName}`,
        `- **Companion:** ${roomMeta.companionName}`,
        `- **Exported:** ${new Date().toLocaleString("en-GB")}`,
        ``,
        `---`,
        ``,
      ];
      if (volumes && volumes.length) {
        lines.push(`## Earlier Compacted Volumes`, ``);
        volumes.forEach((v) => {
          lines.push(`### Volume ${v.volume_num} (${v.message_count} messages)`, ``, v.summary, ``);
        });
        lines.push(`---`, ``);
      }
      messages.forEach((m) => {
        const who = m.role === "user" ? roomMeta.userName : roomMeta.companionName;
        const when = formatTimestamp(m.created_at);
        const mdl = m.model ? ` · ${m.model}` : "";
        lines.push(`### ${who}${when ? ` (${when}${mdl})` : ""}`, ``, m.content || "", ``);
      });
      const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const safeName = (conversation.title || activeConvTitle || "chat")
        .replace(/[^a-z0-9-_ ]/gi, "")
        .trim()
        .replace(/\s+/g, "-")
        .slice(0, 50) || "chat";
      a.href = url;
      a.download = `${safeName}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      showErr(err.message);
    }
  };

  $("renameBtn").onclick = async () => {
    const t = prompt("Rename this chat", $("chatTitle").textContent);
    if (!t || !t.trim()) return;
    await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: "PATCH", body: { title: t.trim() } });
    $("chatTitle").textContent = t.trim();
    loadConvs();
  };
  $("deleteBtn").onclick = async () => {
    if (!confirm("Delete this chat?")) return;
    await api(`/api/conversations/${encodeURIComponent(convId)}`, { method: "DELETE" });
    newChat();
  };
  $("compactBtn").onclick = async () => {
    if (!convId) return;
    $("compactBtn").disabled = true;
    $("compactBtn").textContent = "Compacting…";
    try {
      const r = await api(`/api/conversations/${encodeURIComponent(convId)}/compact`, { method: "POST" });
      if (r.compacted) alert(`Archived ${r.folded} older messages into Volume ${r.volume}.`);
      else alert("This chat is still short enough—no compaction needed yet.");
    } catch (err) {
      showErr(err.message);
    } finally {
      $("compactBtn").disabled = false;
      $("compactBtn").textContent = "Compact";
    }
  };

  /* ---------- Photo attach & paste ---------- */
  function clearPhoto() {
    pendingImage = null;
    $("imgPreviewThumb").src = "";
    $("imgPreviewBar").hidden = true;
    $("photoInput").value = "";
  }
  async function attachFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    try {
      pendingImage = await resizeImg(file, 1200, 0.82);
      $("imgPreviewThumb").src = pendingImage;
      $("imgPreviewBar").hidden = false;
    } catch (err) {
      showErr(err.message);
    }
  }
  $("photoBtn").onclick = () => $("photoInput").click();
  $("photoInput").onchange = () => { if ($("photoInput").files[0]) attachFile($("photoInput").files[0]); };
  $("imgRemove").onclick = clearPhoto;

  /* ---------- Sending & SSE Streaming ---------- */
  async function send(text) {
    const clean = text.trim();
    const img = pendingImage;
    if (busy || (!clean && !img)) return;
    busy = true;
    $("sendBtn").disabled = true;
    clearErr();
    clearPhoto();
    if (log.querySelector(".empty-state")) log.innerHTML = "";

    const userMsg = addMessage("user", clean, { imageUrl: img, createdAt: new Date().toISOString() });
    const asst = addMessage("assistant", "");
    asst.wrap.classList.add("waiting");

    try {
      const headers = { "Content-Type": "application/json" };
      if (sessionToken) headers["X-Room-Token"] = sessionToken;

      const res = await fetch("/api/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          conversation_id: convId,
          message: clean,
          image: img || undefined,
          mode: roomMode,
          model: $("modelSelect").value,
          web_enabled: webEnabled,
        }),
      });

      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Could not send message.");
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let acc = "";
      let isNew = !convId;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const ln of lines) {
          if (!ln.startsWith("data:")) continue;
          let ev;
          try { ev = JSON.parse(ln.slice(5).trim()); } catch { continue; }
          if (ev.type === "meta") {
            convId = ev.conversation_id;
            if (isNew) {
              $("chatTitle").textContent = ev.title;
              $("convTools").hidden = false;
            }
          } else if (ev.type === "tool") {
            const sp = document.createElement("span");
            sp.className = "tool-pill";
            sp.textContent = ev.label;
            asst.toolBox.append(sp);
            scrollDown();
          } else if (ev.type === "image") {
            appendGeneratedImage(asst.gallery, ev.image);
            scrollDown();
          } else if (ev.type === "delta") {
            acc += ev.text;
            asst.body.dataset.raw = acc;
            asst.body.innerHTML = renderMd(acc);
            scrollDown();
          } else if (ev.type === "done") {
            if (ev.created_at && asst.timeEl) asst.timeEl.textContent = formatTimestamp(ev.created_at);
            if (ev.usage && ev.usage.prompt_tokens) {
              const pct = Math.round(((ev.usage.cached_tokens || 0) / ev.usage.prompt_tokens) * 100);
              const mdl = ev.model ? `${ev.model} · ` : "";
              asst.footMeta.textContent = `${mdl}${ev.usage.prompt_tokens.toLocaleString()} in (${pct}% cached) · ${ev.usage.completion_tokens.toLocaleString()} out${ev.compacted ? " · volume saved" : ""}`;
            }
            if (ev.totals) renderUsage(ev.totals);
          } else if (ev.type === "error") {
            throw new Error(ev.error);
          }
        }
      }
      asst.wrap.classList.remove("waiting");
      if (isNew) loadConvs();
    } catch (err) {
      userMsg.wrap.remove();
      asst.wrap.remove();
      $("input").value = text;
      if (img) {
        pendingImage = img;
        $("imgPreviewThumb").src = img;
        $("imgPreviewBar").hidden = false;
      }
      showErr(err.message);
    } finally {
      busy = false;
      $("sendBtn").disabled = false;
      refreshEditButtons();
    }
  }

  const input = $("input");
  const grow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, window.innerHeight * 0.36) + "px"; };
  input.addEventListener("input", grow);
  input.addEventListener("paste", (e) => {
    for (const item of e.clipboardData?.items || []) {
      if (item.type && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) { e.preventDefault(); attachFile(f); return; }
      }
    }
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer: fine)").matches) {
      e.preventDefault(); $("composer").requestSubmit();
    }
  });
  $("composer").onsubmit = (e) => {
    e.preventDefault();
    const t = input.value;
    input.value = ""; grow();
    send(t);
  };

  /* ---------- Modals & Tabs ---------- */
  document.querySelectorAll(".close-modal").forEach((b) => {
    b.onclick = () => ($(b.dataset.close).hidden = true);
  });
  document.querySelectorAll(".modal").forEach((m) => {
    m.addEventListener("click", (e) => {
      if (e.target === m) m.hidden = true;
    });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal").forEach((m) => { m.hidden = true; });
    }
  });
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-pane").forEach((p) => (p.hidden = true));
      tab.classList.add("active");
      $(tab.dataset.tab).hidden = false;
      tab.closest(".modal-card")?.querySelector(".modal-body")?.scrollTo(0, 0);
    };
  });

  /* ---------- Library Modal ---------- */
  async function loadLibrary() {
    const q = $("libSearch").value.trim();
    const hidden = $("libShowHidden").checked ? "1" : "0";
    const data = await api(`/api/library?q=${encodeURIComponent(q)}&hidden=${hidden}`);
    const st = data.stats;
    $("libCount").textContent = st.active;
    $("libStatsText").textContent = `${st.active.toLocaleString()} active archive files indexed (${st.hidden} hidden).`;

    const list = $("libList");
    list.innerHTML = "";
    if (!data.docs.length) {
      list.innerHTML = `<p class="muted">No indexed archives yet. Paste a folder path above to index .md or .txt exports (optional).</p>`;
      return;
    }
    data.docs.forEach((d) => {
      const card = document.createElement("div");
      card.className = "lib-item";
      card.innerHTML = `
        <div class="lib-head">
          <span class="lib-title">${esc(d.title)}</span>
          <button class="link-btn toggle-hide" type="button">${d.excluded ? "Restore" : "Hide"}</button>
        </div>
        <div class="lib-meta">
          <span>${esc(d.chat_date || "undated")}</span>
          ${d.model ? `<span>model: ${esc(d.model)}</span>` : ""}
          <span>${Math.round((d.char_count || 0) / 1000)}k chars</span>
        </div>
        ${d.snippet ? `<div class="lib-snippet">${esc(d.snippet)}</div>` : ""}
      `;
      card.querySelector(".toggle-hide").onclick = async () => {
        await api(`/api/library/${d.id}`, { method: "PATCH", body: { excluded: !d.excluded } });
        loadLibrary();
      };
      list.append(card);
    });
  }

  $("openLibrary").onclick = async () => {
    document.body.classList.remove("nav-open");
    $("libraryModal").hidden = false;
    const s = await api("/api/settings");
    $("archiveDirInput").value = s.archive_dir || "";
    loadLibrary();
  };
  $("libSearch").oninput = () => loadLibrary();
  $("libShowHidden").onchange = () => loadLibrary();
  $("indexBtn").onclick = async () => {
    $("indexBtn").disabled = true;
    $("indexStatus").textContent = "Scanning archive folder (strictly read-only)…";
    try {
      const r = await api("/api/library/index", {
        method: "POST",
        body: { archive_dir: $("archiveDirInput").value.trim(), cutoff_date: $("cutoffDateInput").value.trim() },
      });
      const res = r.result;
      $("indexStatus").textContent = `Done! Indexed ${res.indexed + res.unchanged} files${res.skippedAfterCutoff ? ` (skipped ${res.skippedAfterCutoff} after cutoff)` : ""}.`;
      loadLibrary();
    } catch (err) {
      $("indexStatus").textContent = err.message;
    } finally {
      $("indexBtn").disabled = false;
    }
  };

  /* ---------- Settings Modal ---------- */
  $("setProvider").onchange = () => {
    const p = $("setProvider").value;
    $("azureFields").hidden = p !== "azure";
  };

  async function loadMemoriesAndWorkspace() {
    const [{ memories }, ws] = await Promise.all([api("/api/memories"), api("/api/workspace")]);
    $("wsPathText").textContent = `Folder on your laptop: ${ws.dir}`;
    $("wsReadonlyList").innerHTML = ws.readonly.length
      ? ws.readonly.map((f) => `<div>${esc(f.path)}</div>`).join("")
      : "<div>(Empty — drop reference .md/.txt files here)</div>";
    $("wsNotesList").innerHTML = ws.notes.length
      ? ws.notes.map((f) => `<div>${esc(f.path)}</div>`).join("")
      : "<div>(Empty — editable continuity & journal notes live here)</div>";

    const list = $("memList");
    list.innerHTML = "";
    if (!memories.length) {
      list.innerHTML = `<p class="muted">No saved memories yet. Add one above—or say "keep that" in chat.</p>`;
      return;
    }
    memories.forEach((m) => {
      const div = document.createElement("div");
      div.className = "mem-item" + (m.pinned ? " pinned" : "");
      div.innerHTML = `<div style="white-space:pre-wrap;">${esc(m.content)}</div><div class="row"><button class="link-btn pin-btn" type="button">${m.pinned ? "Unpin" : "Pin"}</button><button class="link-btn danger del-btn" type="button">Delete</button><span class="muted" style="font-size:0.78rem; margin-left:auto;">${esc(m.source)}</span></div>`;
      div.querySelector(".pin-btn").onclick = async () => {
        await api(`/api/memories/${m.id}`, { method: "PATCH", body: { pinned: !m.pinned } });
        loadMemoriesAndWorkspace();
      };
      div.querySelector(".del-btn").onclick = async () => {
        if (!confirm("Delete this memory?")) return;
        await api(`/api/memories/${m.id}`, { method: "DELETE" });
        loadMemoriesAndWorkspace();
      };
      list.append(div);
    });
  }

  async function openSettings() {
    document.body.classList.remove("nav-open");
    $("settingsModal").hidden = false;
    const [s, core] = await Promise.all([api("/api/settings"), api("/api/core-files")]);

    $("setProvider").value = s.provider || "openrouter";
    $("azureFields").hidden = s.provider !== "azure";
    $("setDefaultModel").value = s.default_model || "openai/gpt-4o";
    $("setAzureEndpoint").value = s.azure_endpoint || "";
    $("setAzureVersion").value = s.azure_api_version || "2024-10-21";
    $("setApiKey").value = "";
    $("apiKeyHint").textContent = s.has_api_key ? `(saved locally: ${s.api_key_masked})` : "(not set yet)";
    $("setModelList").value = s.model_list || "";
    $("setImageModel").value = s.image_model || "";
    $("setReasoningEffort").value = s.reasoning_effort || "default";
    $("setTemp").value = s.temperature || "0.85";
    $("setCompact").value = s.compact_threshold || "32";
    $("setTools").checked = s.tools_enabled !== false;
    $("setWorkspace").checked = s.workspace_enabled !== false;
    $("setImageGen").checked = s.image_gen_enabled !== false;

    $("setRoomName").value = s.room_name || "CodedAI Room";
    $("setCompanionName").value = s.companion_name || "Companion";
    $("setUserName").value = s.user_name || "You";
    $("soulBox").value = core.soul || "";
    $("contBox").value = core.continuity || "";
    $("dialBox").value = core.dialogueText
      ? core.dialogueText
      : Array.isArray(core.dialogue) && core.dialogue.length
        ? JSON.stringify(core.dialogue, null, 2)
        : "";

    $("fishKey").value = "";
    $("fishKeyHint").textContent = s.has_fish_key ? `(saved locally: ${s.fish_api_key_masked})` : "(not set)";
    $("fishVoiceId").value = s.fish_voice_id || "";
    $("fishModel").value = s.fish_model || "s3-pro-free";

    $("lanInfo").textContent = s.lanBlockedNoPin
      ? `⚠️ ALLOW_LAN=1 is set in .env, but LAN access is locked to 127.0.0.1 until you set a PIN below and restart the server.`
      : s.allowLan && s.lanUrls && s.lanUrls.length
        ? `LAN enabled (PIN protected) — open on your phone (same home Wi-Fi): ${s.lanUrls.join("  or  ")}`
        : `Locked strictly to this laptop (127.0.0.1:${s.port}). To allow phone access on home Wi-Fi or Tailscale, set a PIN below first, then add ALLOW_LAN=1 to your local .env file and restart.`;
    $("pinStatus").textContent = s.pinEnabled ? "PIN lock is currently ON." : "PIN lock is currently OFF.";

    loadMemoriesAndWorkspace();
  }

  $("openSettings").onclick = openSettings;
  $("bannerOpenSettings").onclick = openSettings;

  $("saveProvider").onclick = async () => {
    $("providerStatus").textContent = "Saving…";
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          provider: $("setProvider").value,
          default_model: $("setDefaultModel").value.trim(),
          azure_endpoint: $("setAzureEndpoint").value.trim(),
          azure_api_version: $("setAzureVersion").value.trim(),
          api_key: $("setApiKey").value.trim(),
          model_list: $("setModelList").value,
          image_model: $("setImageModel").value.trim(),
          reasoning_effort: $("setReasoningEffort").value,
          temperature: $("setTemp").value,
          compact_threshold: $("setCompact").value,
          tools_enabled: $("setTools").checked,
          workspace_enabled: $("setWorkspace").checked,
          image_gen_enabled: $("setImageGen").checked,
        },
      });
      $("providerStatus").textContent = "✓ Saved privately on your laptop. Click Test connection to verify.";
      await refreshStatus();
    } catch (err) {
      $("providerStatus").textContent = "✗ " + err.message;
    }
  };

  $("testProvider").onclick = async () => {
    $("providerStatus").textContent = "Testing connection…";
    try {
      const r = await api("/api/test-connection", { method: "POST", body: { model: $("setDefaultModel").value.trim() } });
      $("providerStatus").textContent = `✓ Connected (${r.model}): "${r.reply}"`;
      refreshStatus();
    } catch (err) {
      $("providerStatus").textContent = "✗ " + err.message;
    }
  };

  $("saveIdentity").onclick = async () => {
    $("identityStatus").textContent = "Saving…";
    try {
      await Promise.all([
        api("/api/settings", {
          method: "POST",
          body: {
            room_name: $("setRoomName").value.trim() || "CodedAI Room",
            companion_name: $("setCompanionName").value.trim() || "Companion",
            user_name: $("setUserName").value.trim() || "You",
          },
        }),
        api("/api/core-files", {
          method: "PUT",
          body: { soul: $("soulBox").value, continuity: $("contBox").value, dialogue: $("dialBox").value },
        }),
      ]);
      $("identityStatus").textContent = "✓ Saved. Takes effect on your very next message.";
      await refreshStatus();
    } catch (err) {
      $("identityStatus").textContent = "✗ " + err.message;
    }
  };

  $("addMemBtn").onclick = async () => {
    const t = $("newMemText").value.trim();
    if (!t) return;
    $("memStatus").textContent = "";
    await api("/api/memories", { method: "POST", body: { content: t, pinned: $("newMemPinned").checked } });
    $("newMemText").value = "";
    $("newMemPinned").checked = false;
    $("memStatus").textContent = "✓ Memory added.";
    loadMemoriesAndWorkspace();
  };

  $("bulkMemBtn").onclick = async () => {
    const t = $("newMemText").value.trim();
    if (!t) return;
    $("bulkMemBtn").disabled = true;
    $("memStatus").textContent = "Splitting & importing memories…";
    try {
      const r = await api("/api/memories/bulk", {
        method: "POST",
        body: { text: t, pinned: $("newMemPinned").checked },
      });
      $("newMemText").value = "";
      $("newMemPinned").checked = false;
      $("memStatus").textContent = `✓ Imported ${r.added} ${r.added === 1 ? "memory" : "memories"}${r.skipped ? ` (${r.skipped} duplicate${r.skipped === 1 ? "" : "s"} skipped)` : ""}.`;
      loadMemoriesAndWorkspace();
    } catch (err) {
      $("memStatus").textContent = "✗ " + err.message;
    } finally {
      $("bulkMemBtn").disabled = false;
    }
  };

  document.querySelectorAll(".theme-btn").forEach((b) => {
    b.onclick = () => {
      localStorage.setItem("codedai_room_theme", b.dataset.themeSet);
      applyTheme(b.dataset.themeSet);
    };
  });
  $("bgFile").onchange = async () => {
    const f = $("bgFile").files[0];
    if (!f) return;
    const dataUrl = await resizeImg(f, 1400, 0.78);
    localStorage.setItem("codedai_room_bg", JSON.stringify({ dataUrl, wash: parseFloat($("bgWash").value) || 0.78 }));
    syncBg();
  };
  $("bgWash").oninput = () => {
    try {
      const bg = JSON.parse(localStorage.getItem("codedai_room_bg") || "null");
      if (!bg) return;
      bg.wash = parseFloat($("bgWash").value);
      localStorage.setItem("codedai_room_bg", JSON.stringify(bg));
      syncBg();
    } catch { /* ignore */ }
  };
  $("bgClear").onclick = () => {
    localStorage.removeItem("codedai_room_bg");
    $("bgFile").value = "";
    syncBg();
  };

  $("savePinBtn").onclick = async () => {
    try {
      const r = await api("/api/auth/set-pin", { method: "POST", body: { pin: $("setPinInput").value } });
      if (r.token) { sessionToken = r.token; localStorage.setItem("codedai_room_token", sessionToken); }
      $("setPinInput").value = "";
      $("pinStatus").textContent = r.pinEnabled ? "✓ PIN lock enabled." : "PIN lock disabled.";
    } catch (err) {
      $("pinStatus").textContent = "✗ " + err.message;
    }
  };

  $("createShortcutBtn").onclick = async () => {
    $("shortcutStatus").textContent = "Creating Desktop shortcut…";
    try {
      const r = await api("/api/desktop-shortcut", {
        method: "POST",
        body: { room_name: $("setRoomName").value.trim() || roomMeta.roomName },
      });
      $("shortcutStatus").textContent = `✓ Saved "${r.name}" on your Desktop!`;
    } catch (err) {
      $("shortcutStatus").textContent = "✗ " + err.message;
    }
  };

  $("saveFish").onclick = async () => {
    try {
      await api("/api/settings", {
        method: "POST",
        body: {
          fish_api_key: $("fishKey").value.trim(),
          fish_voice_id: $("fishVoiceId").value.trim(),
          fish_model: $("fishModel").value,
        },
      });
      $("fishStatus").textContent = "✓ Fish Audio settings saved locally (model: " + $("fishModel").value + ").";
      await refreshStatus();
      if (convId) openConv(convId);
    } catch (err) {
      $("fishStatus").textContent = "✗ " + err.message;
    }
  };

  $("testFish").onclick = async () => {
    $("fishStatus").textContent = "Testing voice…";
    try {
      stopAudio();
      const headers = { "Content-Type": "application/json" };
      if (sessionToken) headers["X-Room-Token"] = sessionToken;
      const res = await fetch("/api/speak", {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Testing, testing. Your private room voice is live and sounding clear." }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Voice test failed.");
      }
      const blob = await res.blob();
      currentAudioUrl = URL.createObjectURL(blob);
      currentAudio = new Audio(currentAudioUrl);
      currentAudio.onended = () => stopAudio();
      await currentAudio.play();
      $("fishStatus").textContent = "✓ Playing test clip!";
    } catch (err) {
      $("fishStatus").textContent = "✗ " + err.message;
    }
  };

  /* ---------- Boot ---------- */
  async function refreshStatus() {
    const st = await api("/api/status");
    roomMeta = { roomName: st.roomName, companionName: st.companionName, userName: st.userName };
    $("sideTitle").textContent = st.roomName;
    updateBillingLink(st.provider);
    $("input").placeholder = `Write to ${st.companionName}… (or paste a photo)`;
    $("setupBanner").hidden = st.apiConfigured;
    $("libCount").textContent = st.library?.active || 0;
    fishReady = Boolean(st.fishConfigured);
    populateModelSelect(st.models, st.defaultModel);
    applyMode(roomMode);
    renderUsage(st.usage);
    return st;
  }

  async function boot() {
    const st = await api("/api/status");
    roomMeta = { roomName: st.roomName, companionName: st.companionName, userName: st.userName };
    if (st.locked) { showLock(); return; }
    if (!st.setupComplete) {
      $("lockScreen").hidden = true;
      $("app").hidden = true;
      $("setupScreen").hidden = false;
      return;
    }
    $("lockScreen").hidden = true;
    $("setupScreen").hidden = true;
    $("app").hidden = false;
    $("sideTitle").textContent = st.roomName;
    updateBillingLink(st.provider);
    $("input").placeholder = `Write to ${st.companionName}… (or paste a photo)`;
    $("setupBanner").hidden = st.apiConfigured;
    $("libCount").textContent = st.library?.active || 0;
    fishReady = Boolean(st.fishConfigured);
    populateModelSelect(st.models, st.defaultModel);
    applyMode(roomMode);
    renderUsage(st.usage);
    await loadConvs();
    newChat();
  }

  boot();
})();
