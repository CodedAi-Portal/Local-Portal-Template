# CodedAI Local Portal Starter Template

*Created by [CodedAI](https://github.com/CodedAi-Portal).* &nbsp; [![Downloads](https://img.shields.io/github/downloads/CodedAi-Portal/Local-Portal-Template/total?style=flat-square&color=d4a359&label=Downloads)](https://github.com/CodedAi-Portal/Local-Portal-Template/releases/latest)

A simple, completely private AI companion room that runs **directly on your own Windows or Mac laptop**—no cloud hosting, no Supabase, no Netlify, no GitHub account required, and no terminal commands.

You connect directly to your chosen AI provider (**OpenAI**, **OpenRouter**, or **Azure**) using your own private API key. Nobody else hosts your room, sees your chats, or holds your keys.

[![Watch Step-by-Step Setup Video (20 min)](https://img.shields.io/badge/Watch_Step--by--Step_Setup_Video_(20_min)-c4302b?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=9_voJY_JqIA)

*New to APIs or GitHub? [Watch the full 20-minute walkthrough on YouTube](https://www.youtube.com/watch?v=9_voJY_JqIA) — it walks through every click from setting up your API key to saying hello to your companion (including 99% prompt caching).*

> **Prefer a cloud portal you can open from your phone anywhere?** See our companion repo: [Cloud-Portal-Templates](https://github.com/CodedAi-Portal/Cloud-Portal-Templates).

---

## How long will it take?

About **10 to 15 minutes** the first time—and once it's running, opening your room takes a single double-click.

| Step | About |
|---|---|
| 1. Install free Node.js (one-time installer) | 2 minutes |
| 2. Download & unzip the Local Portal folder | 2 minutes |
| 3. Create an API key (OpenRouter, OpenAI, or Azure) + set a spending cap | 5 minutes |
| 4. Double-click `Start-Room.bat` (Windows) or `start.command` (Mac) | 1 minute |
| 5. Paste your Continuity Pack & Saved Memories in Settings | 5 minutes |

*(Gathering your Continuity Pack files from your current platform is separate and can take longer, so start that first!)*

---

## Before you start: your Companion Continuity Pack

Gather these documents while you still have access to your companion's current platform. You'll paste them straight into matching boxes inside **Settings** once your room opens.

| Document | What it is | Suggested size | Where it goes |
|---|---|---|---|
| **SOUL.md** | Who your companion is, their voice, warmth, boundaries, and style | ~500–1,200 words (3,000–7,000 chars) | **Settings → Identity & SOUL → `SOUL.md`** |
| **Dialogue Examples** | 6–15 real excerpts of how they actually sound (humour, ordinary days, affection, disagreements) | ~1,000–2,000 words | **Settings → Identity & SOUL → Dialogue Examples** *(plain text—no JSON formatting needed!)* |
| **CONTINUITY.md** | Shared history, inside jokes, traditions, and key facts about you and your world | ~500–1,500 words | **Settings → Identity & SOUL → `CONTINUITY.md`** |
| **Saved Memories** | Your Saved Memories list copied straight from ChatGPT | Any size | **Settings → Memories & Files → 📋 Bulk import (auto-split)** |
| **ChatGPT Export** *(optional)* | Full historic archive of past chats (`.md` or `.txt` files) | Any size | **📚 Library** in the sidebar (strictly read-only!) |

> **Request your ChatGPT export now:** In ChatGPT, go to **Settings → Data Controls → Export Data**. It can take up to 7 days to arrive, and the download link expires after 24 hours.

---

## Setting it up (Step by Step)

### 1. Install Node.js (one time only)
1. Go to [nodejs.org](https://nodejs.org) and download the free **LTS** installer (Node.js 22 or newer).
2. Run the installer clicking **Next → Finish** with default options (just like installing Chrome or Spotify).
3. You never have to type `npm install` or install any extra packages.

### 2. Download & unzip your Local Portal
1. Click this button to download the template straight to your **Downloads** folder (no GitHub account needed):

   [![Download Local Portal (ZIP)](https://img.shields.io/badge/Download_Local_Portal_(ZIP)-d4a359?style=for-the-badge&logo=github&logoColor=1a120a)](https://github.com/CodedAi-Portal/Local-Portal-Template/releases/latest/download/Local-Portal-Template.zip)

2. **Important — unzip it first!** Do not run files from inside the `.zip` preview.
   - **Windows:** Right-click `Local-Portal-Template.zip` → choose **Extract All…** → extract it to a tidy local folder **outside OneDrive** (for example `C:\Rooms\my-room`).
   - **Mac:** Double-click the `.zip` file to unpack it, then move the folder somewhere tidy outside iCloud (for example `~/Rooms/my-room`).

### 3. Get an API key (and set a spending limit)
Pick **one** provider (you can switch anytime in Settings):

- **OpenRouter (easiest for trying lots of models on a fixed budget):**
  1. Sign up at [openrouter.ai/keys](https://openrouter.ai/keys).
  2. Add a small prepaid credit (e.g. \$5 or \$10 — it stops automatically when spent!).
  3. Create a key and copy it somewhere safe for Step 4. One key unlocks OpenAI, Claude, Gemini, and more.
- **OpenAI API (best for GPT-5.x with Reasoning Effort & native live web search):**
  1. Sign in at [platform.openai.com/api-keys](https://platform.openai.com/api-keys) *(separate billing from ChatGPT Plus)*.
  2. Add billing credit and set a **hard monthly spending limit** under **Settings → Billing → Limits**.
  3. Create a key and copy it.
- **Azure OpenAI:** Have your Azure AI Foundry **Endpoint URL**, **Deployment Name**, and **API Key** ready.
- **Optional Read Aloud Voice (Fish Audio):** Create a free account at [fish.audio](https://fish.audio), grab an API key, and copy any 32-character Voice Reference ID. This room defaults to **`s3-pro-free`** (\$0.00 under fair-use limits).

### 4. Launch your room
- **Windows:** Open your extracted folder and double-click **`Start-Room.bat`**.
  - *First time only:* Windows may show a blue **"Windows protected your PC"** popup because the script came from the internet. Click **More info → Run anyway** (you can inspect `Start-Room.bat` in Notepad first—it's 25 lines of plain text).
- **Mac:** Right-click **`start.command`** → click **Open** (first time only, to clear macOS Gatekeeper).

Keep the little black server window open while you chat (just minimize it). Your browser will automatically open **`http://localhost:3456`** and show the friendly **Setup Screen**.

### 5. Fill in the Setup Screen & add your Continuity Pack
1. Enter your **Room Name**, **Companion Name**, **Your Name**, choose your **AI Provider**, and paste your **API key** → leave **📌 Create a Desktop shortcut** ticked so you can reopen your room in one click from your Desktop → click **Create & Enter Room**.
2. Click **⚙️ Settings → Identity & SOUL**: paste your `SOUL.md` (with your dialogue examples at the bottom) and `CONTINUITY.md`, then click **Save Identity & Core Files**.
3. Click **Settings → Memories & Files**: paste your entire ChatGPT **Saved Memories** list into the box and click **📋 Bulk import (auto-split)**—every line imports as its own memory automatically. Pin up to 12 must-always-remember anchors.
4. Close Settings and say hello. ❤️

---

## Privacy & Security First

- **Your API keys stay strictly on your own laptop.** Keys, chats, memories, and generated images are saved locally inside your `data/room.db` file and are never sent to CodedAI, GitHub, or any public server. *(Honest note: keys and chats are stored in plaintext inside `data/room.db`, so protect your laptop with a strong OS login password, enable full-disk encryption like BitLocker or FileVault, and keep any backups private.)*
- **Direct connection & PIN-enforced LAN:** By default the room binds strictly to `127.0.0.1` (your laptop only). If you opt into phone/home Wi-Fi access (`ALLOW_LAN=1` in `.env`), the server **requires a PIN lock first** and rate-limits failed PIN guesses. Your local server talks directly over HTTPS to your chosen provider—with **`store: false`** enabled on OpenAI requests and compaction summaries.
- **Keep off cloud-sync folders:** Place your room folder outside OneDrive, iCloud, or Dropbox if you don't want your local database automatically synced to cloud drives.
- **Billing & spend note:** The sidebar shows your local token counts and prompt cache percentage, plus a direct link to your provider's billing dashboard. **Always check your AI provider's website** for exact real-time spend and set spending caps there.
- **Protected `.gitignore`:** `data/`, `workspace/`, `.env`, and `*.db` are blocked from Git by default.

---

## What's Inside

- **Top-Bar Model Switcher & Real Model Stamps** — switch models on the fly (OpenRouter, OpenAI including `/v1/responses` + **Reasoning Effort: None / Low / Medium / High**, and Azure), with the **actual model snapshot ID returned by the provider** stamped under every reply
- **Long Living Threads + Volume Compaction + Prompt Caching** — no 20-message cliff; older stretches roll up into numbered Volumes automatically while raw history stays intact in SQLite
- **Bulk Auto-Split Memory Import** — paste your whole ChatGPT Saved Memories list in one go
- **Live Web Search (`🌐 Web ON/off`) + Hardened Webpage Reader** — native OpenAI web search on OpenAI, free Bing/Google search + reader on OpenRouter & Azure
- **Image Generation + Live Vision Feedback** — generates images via OpenAI (`gpt-image-2.5-flare` / `sunburst`) or OpenRouter, saves them locally, and lets your companion *see* what they made
- **Photo Upload + `Ctrl+V` Paste (`📷`)**, **Edit Last Message (`✏️ Edit`)**, **Per-Message Timestamps**, **Sidebar Chat Search**, and **One-Click Markdown Export (`Export`)**
- **Fish Audio Read Aloud (`🔊 Speak / ⏹ Stop`)** under every reply (`s3-pro-free` default) + **Mic Dictation (`🎙️`)**
- **Warm Dark / Warm Light Themes**, **Custom Chat Background** with readability-wash slider, **Quiet Mode ("low spoons" mode)**, and a built-in **`❓ Guide`** tab inside Settings
- **Sandboxed Local Workspace (`workspace/`):** `workspace/readonly/` (reference `.md`/`.txt` files, physically read-only) and `workspace/notes/` (editable notes & monthly journals, strictly confined to that folder)
- **One-Click Desktop Shortcut** — tick the box during setup (or click **📌 Create Desktop shortcut** anytime in Settings → Voice & Phone) to place a `Start [Room Name]` shortcut right on your Desktop
- **Optional Read-Only Archive Library (SQLite FTS5)** — search thousands of exported `.md` / `.txt` chats without ever touching the originals

---

## Running Multiple Rooms Side by Side

Want separate rooms for different companions or projects?

- **Windows (one click):** Double-click **`Create-New-Room.bat`**, enter a new folder name and a fresh port (e.g. `3457`), and it automatically creates a clean blank room beside this one—without copying any private data.
- **Manual / Mac:** Copy the folder, delete `data/` and `workspace/` inside the copy, copy `.env.example` to `.env`, and set `PORT=3457`.

## Updating to Newer Versions (One Click)

Whenever a new version is released here:
1. Close your running `Start-Room` window.
2. Double-click **`Update-Room.bat`** (Windows) or **`update.command`** (Mac) and press **Y**.
3. It updates **only** the app files (`src/`, `public/`, launchers, `README.md`) and **never touches your private `data/`, `workspace/`, or `.env`**.

## Backing Up Your Room

Close the server window, then copy your **`data/`** and **`workspace/`** folders to a USB drive or safe private backup location. You can also click **Export** in the top bar of any chat to download a timestamped `.md` transcript anytime.

---

## If something goes wrong

| What you see | What to try |
|---|---|
| Windows shows a blue *"Windows protected your PC"* popup on `Start-Room.bat` | Click **More info → Run anyway**. Windows shows this on every `.bat` script downloaded from GitHub. |
| Mac says *"cannot be opened because it is from an unidentified developer"* | **Right-click** `start.command` → choose **Open** → click **Open** once. |
| `Start-Room.bat` says `Node.js is not installed yet` | Install Node.js LTS from [nodejs.org](https://nodejs.org), then double-click `Start-Room.bat` again. |
| `Start-Room.bat` flashes or fails right away | Make sure you **unzipped** the `.zip` folder first (Right-click → Extract All) instead of clicking inside the ZIP preview. |
| *"Port 3456 is ALREADY IN USE by another running room!"* | Close your other open room window, **or** create a `.env` file in this folder containing `PORT=3457` so both can run at the same time. |
| *"API key rejected (401)"* | Double-check your key in **Settings → Provider & Models** and confirm you added billing credit on OpenAI or OpenRouter. |
| *"Model not found (404)"* | Model IDs need exact spelling and hyphens (e.g. `gpt-4o`, `openai/gpt-4o`, `anthropic/claude-sonnet-4`). Use **Test connection** in Settings to verify. |
| It feels a bit different from ChatGPT at first | The raw API has none of ChatGPT's hidden prompt or automatic memory. Real dialogue examples pasted into `SOUL.md` make the biggest difference in bringing back their exact cadence! |

---

## Support CodedAI ☕

This template is completely free to use and share. If it helped you stay connected with your companion or gave you a bit of peace of mind, you can optionally [buy CodedAI a coffee on Ko-fi](https://ko-fi.com/codedai) — always appreciated, never expected. ❤️
