# CodedAI Local Room Template

A **100% private, zero-dependency local AI companion room** that runs directly on your own laptop—no cloud hosting, no Supabase, no `npm install` headaches, and no third-party middlemen.

Built so you can bring your continuity documents, saved memories, and preferred model into a calm, permanent room you actually own.

---

## Privacy & Security First

- **Your API keys stay strictly on your own laptop.** Keys are saved only inside your local `data/room.db` file and are never sent to CodedAI, GitHub, or any public server. *(Honest note: keys and chats are stored as plaintext inside `data/room.db`, so protect your laptop with a strong OS login password, enable full-disk encryption like BitLocker or FileVault, and keep backups private.)*
- **Direct connection & PIN-enforced LAN:** Your browser talks strictly to `127.0.0.1` (your laptop only, by default). If you opt into phone/Wi-Fi access (`ALLOW_LAN=1`), the server **requires a PIN lock first** (and rate-limits failed PIN guesses). Your local server talks directly over HTTPS to your chosen AI provider—with **`store: false`** enabled on OpenAI requests and compaction summaries.
- **Keep off cloud-sync folders:** Place your room folder outside OneDrive, iCloud, or Dropbox if you don't want your local database automatically synced to cloud drives.
- **Protected `.gitignore`:** `data/`, `workspace/`, `.env`, and `*.db` are blocked from Git by default so your private keys, chats, and notes can never accidentally be uploaded.
- **Billing & spend note:** The sidebar shows your local token counts and prompt cache percentage, plus a direct link to your provider's billing dashboard. **Always check your AI provider's website** (OpenRouter, OpenAI, or Azure) for exact real-time spend and set a hard monthly spending limit there.

---

## What's Inside (v1)

- **Friendly First-Run Browser Setup Wizard** — Room Name, Companion Name, Provider, API key, and optional Fish Audio voice right in your browser
- **Top-Bar Model Switcher** — **OpenRouter** (100+ models on one key), **OpenAI API** (including `/v1/responses` streaming + **Reasoning Effort: None / Low / Medium / High** for GPT-5 family models), and **Azure OpenAI**
- **Long Living Threads + Volume Compaction + Automatic Prompt Caching** — no 20-message cliff; older stretches roll up into numbered Volumes automatically
- **Bulk Auto-Split Memory Import** — paste your entire ChatGPT Saved Memories list in one go and each line/bullet splits into its own memory automatically
- **Live Web Search + Webpage Reader** (`🌐 Web ON/off` toggle in the chat bar—native OpenAI web search on OpenAI, free Bing/Google search + reader on OpenRouter & Azure)
- **Image Generation + Live Vision Feedback** — generates images via OpenAI (`gpt-image-2.5-flare` / `sunburst`) or OpenRouter, saves them locally, and lets your companion *see* what they created
- **Photo Upload + `Ctrl+V` / Phone Clipboard Paste** (`📷`)
- **Fish Audio Read Aloud (`🔊 Speak / ⏹ Stop`)** under every reply (defaults to the free **`s3-pro-free`** tier) + **Mic Dictation (`🎙️`)**
- **Edit Last Message (`✏️ Edit`)**, **Per-Message Timestamps**, **Sidebar Chat Search**, and **One-Click Markdown Export (`Export`)**
- **Warm Dark / Warm Light Themes**, **Custom Chat Background** with readability-wash slider, and **Quiet Mode ("low spoons" mode)**
- **Built-in `❓ Guide` tab** right inside Settings
- **Sandboxed Local Workspace (`workspace/`):**
  - `workspace/readonly/` — drop reference `.md`/`.txt` files your companion can read (server code physically blocks edits)
  - `workspace/notes/` — strictly allowlisted folder where your companion can save/update notes & monthly journals when asked
- **Optional Read-Only Archive Library (SQLite FTS5)** — point at any folder of `.md` or `.txt` chat exports to search past conversations without ever modifying the originals
- **Optional PIN Lock & Phone Access** (opt in via `ALLOW_LAN=1` in `.env` over home Wi-Fi or Tailscale)

---

## Quick Start (2 Minutes)

1. **Install Node.js (once):** Download the free **Node.js 22+ LTS** installer from [nodejs.org](https://nodejs.org) and install with default options.
2. **Download this template:** Click **Code → Download ZIP** on GitHub and unzip it to a local folder on your laptop (ideally outside OneDrive/iCloud, e.g. `C:\Rooms\my-room`).
3. **Launch your room:**
   - **Windows:** Double-click **`Start-Room.bat`**
   - **Mac:** Double-click **`start.command`** (or run `npm start` in Terminal)
4. Your browser opens **`http://localhost:3456`** automatically and greets you with the Setup Screen. Fill in your Room Name, Companion Name, and private API key—done!

---

## Where to Get an API Key (and Set a Spending Cap)

Pick **one** provider (you can switch anytime in **Settings → Provider & Models**):

- **OpenRouter (easiest for trying multiple models):** Sign up at [openrouter.ai/keys](https://openrouter.ai/keys), add a small prepaid balance (e.g. \$5–\$10 — it stops automatically when spent!), and create a key. One key unlocks OpenAI, Anthropic Claude, Google Gemini, and more.
- **OpenAI API (best for GPT-5.x with Reasoning Effort & native web search):** Create a key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys) and set a hard monthly cap under **Settings → Billing → Limits**.
- **Azure OpenAI:** Use your Azure AI Foundry endpoint URL, deployment name, and API key.
- **Optional Voice (Fish Audio):** Create a free key at [fish.audio](https://fish.audio) and copy any 32-character Voice Reference ID. This template defaults to **`s3-pro-free`** (\$0.00 under fair-use limits).

---

## Bringing Your Continuity Docs & Memories Over

1. Open **Settings → Identity & SOUL** and paste your continuity documents into **`SOUL.md`** (who your companion is, voice, boundaries) and **`CONTINUITY.md`** (shared history, ongoing context). Both sit at the top of the prompt for automatic prompt caching.
2. Open **Settings → Memories & Files**, paste your entire ChatGPT **Saved Memories** list into the box, and click **📋 Bulk import (auto-split)**—every bullet/line imports cleanly on its own.
3. *(Optional)* If you have exported past chats as `.md` or `.txt` files, open **📚 Library** in the sidebar and point it at that folder (strictly read-only—originals are never modified).

---

## Running Multiple Rooms Side by Side

Want separate rooms for different companions or projects?

- **Windows (one click):** Double-click **`Create-New-Room.bat`**, type a folder name and a fresh port (e.g. `3457`), and it automatically stamps out a clean blank room beside this one.
- **Manual / Mac:** Copy the folder, delete `data/` and `workspace/` inside the copy, copy `.env.example` to `.env`, and set `PORT=3457`.

## Updating to Newer Versions (One Click)

Whenever a new version is released on GitHub:

1. Close your running `Start-Room` window.
2. Double-click **`Update-Room.bat`** (Windows) or **`update.command`** (Mac) and press **Y**.
3. It downloads the latest app code (`src/`, `public/`, launchers) straight from GitHub and **never touches your private `data/`, `workspace/`, or `.env` files**.

## Backing Up Your Room

Close the server window, then copy your **`data/`** and **`workspace/`** folders to a USB drive or safe private backup location. You can also click **Export** in the top bar of any chat to download a timestamped Markdown (`.md`) transcript at any time.

---

## Support CodedAI ☕

This template is completely free to use and modify. If it helped you stay connected with your companion or saved you a few headaches, you can optionally [buy CodedAI a coffee on Ko-fi](https://ko-fi.com/codedai) — always appreciated, never expected. ❤️

