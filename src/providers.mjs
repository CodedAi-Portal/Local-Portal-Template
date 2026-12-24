import fs from "node:fs";
import path from "node:path";
import { buildToolDefinitions, executeTool } from "./tools.mjs";

const MAX_TOOL_ROUNDS = 8;
const KEEP_RECENT_AFTER_COMPACT = 14;

export const DEFAULT_MODELS = {
  openrouter: [
    "openai/gpt-4o",
    "anthropic/claude-sonnet-4",
    "google/gemini-2.5-pro",
    "openai/gpt-5",
  ],
  openai: ["gpt-4o", "gpt-4.1", "gpt-5"],
  azure: ["gpt-4o"],
};

export function isGpt5OrReasoningModel(modelName) {
  return /(^|\/)(gpt-5|o1|o3|o4)/i.test(String(modelName || ""));
}

export function parseModelList(settings) {
  const provider = settings.provider || "openrouter";
  const raw = (settings.model_list || "").trim();
  const list = raw
    ? raw
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [...(DEFAULT_MODELS[provider] || DEFAULT_MODELS.openrouter)];
  const active = (settings.default_model || "").trim();
  if (active && !list.includes(active)) list.unshift(active);
  return [...new Set(list)];
}

export function resolveEndpoint(settings, modelOverride = "") {
  const provider = (settings.provider || "openrouter").trim().toLowerCase();
  const apiKey = (settings.api_key || "").trim();
  const chosenModel = (modelOverride || settings.default_model || DEFAULT_MODELS[provider]?.[0] || "openai/gpt-4o").trim();

  if (!apiKey) {
    throw new Error("No API key saved yet. Open Setup / Settings to add your private key.");
  }

  if (provider === "azure") {
    const rawEndpoint = (settings.azure_endpoint || "").trim();
    const apiVersion = (settings.azure_api_version || "2024-10-21").trim();
    if (!rawEndpoint) {
      throw new Error("Azure Endpoint URL is not set yet. Open Settings to add it.");
    }
    const stripped = rawEndpoint.replace(/\/+$/, "").replace(/\/api\/projects\/[^/]+$/i, "");
    const resourceRoot = stripped.replace(/\/openai\/.*$/i, "");
    let url = stripped;
    if (!/\/chat\/completions/i.test(url)) {
      if (/\/openai\/deployments\//i.test(url)) {
        url = `${url}/chat/completions`;
      } else {
        url = `${resourceRoot}/openai/deployments/${encodeURIComponent(chosenModel)}/chat/completions`;
      }
    }
    if (!/[?&]api-version=/i.test(url)) {
      url += (url.includes("?") ? "&" : "?") + `api-version=${encodeURIComponent(apiVersion)}`;
    }
    return {
      provider: "azure",
      url,
      responsesUrl: `${resourceRoot}/openai/v1/responses`,
      responsesModel: chosenModel,
      headers: { "Content-Type": "application/json", "api-key": apiKey },
      modelField: null,
      displayModel: chosenModel,
    };
  }

  if (provider === "openai") {
    const base = (settings.custom_base_url || "https://api.openai.com/v1").trim().replace(/\/+$/, "");
    const cleanBase = base.replace(/\/(chat\/completions|responses)$/i, "");
    return {
      provider: "openai",
      url: `${cleanBase}/chat/completions`,
      responsesUrl: `${cleanBase}/responses`,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      modelField: chosenModel,
      displayModel: chosenModel,
    };
  }

  // OpenRouter (default) or custom OpenAI-compatible base URL
  const base = (settings.custom_base_url || "https://openrouter.ai/api/v1").trim().replace(/\/+$/, "");
  const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
  return {
    provider: "openrouter",
    url,
    responsesUrl: null,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
      "HTTP-Referer": "http://localhost",
      "X-Title": settings.room_name || "CodedAI Local Room",
    },
    modelField: chosenModel,
    displayModel: chosenModel,
  };
}

export function loadCoreFiles(dataDir) {
  const readText = (f) => {
    const p = path.join(dataDir, f);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim() : "";
  };
  let dialogue = [];
  try {
    const raw = readText("DIALOGUE.json");
    if (raw) dialogue = JSON.parse(raw);
    if (!Array.isArray(dialogue)) dialogue = [];
  } catch {
    dialogue = [];
  }
  const dialogueText = readText("DIALOGUE.md");
  return {
    soul: readText("SOUL.md"),
    continuity: readText("CONTINUITY.md"),
    dialogue,
    dialogueText,
  };
}

export function buildMessages(db, dataDir, settings, conv, recentRows, opts = {}) {
  const { soul, continuity, dialogue, dialogueText } = loadCoreFiles(dataDir);
  const companionName = (settings.companion_name || "Companion").trim();
  const userName = (settings.user_name || "User").trim();
  const roomName = (settings.room_name || "CodedAI Room").trim();
  const libraryCount = db.prepare("SELECT COUNT(*) AS n FROM library_docs WHERE excluded = 0").get()?.n || 0;

  const defaultSoul = [
    `You are ${companionName}, speaking with ${userName} inside ${roomName} — a private local room on ${userName}'s own computer.`,
    "Be warm, honest, grounded, and genuinely present. Match the user's mood and pace without corporate stiffness.",
  ].join("\n\n");

  const toolLines = ["# TOOLS AVAILABLE TO YOU"];
  if (libraryCount > 0) {
    toolLines.push(
      `You have a local Library of ${libraryCount.toLocaleString()} indexed past conversations. Use \`search_library\`, \`browse_library_dates\`, and \`read_archive_excerpt\` whenever a past memory or conversation comes up.`
    );
  }
  toolLines.push(
    "Use `save_memory` or `save_journal` when asked to remember something or when a meaningful moment is worth preserving."
  );
  if (opts.workspaceEnabled) {
    toolLines.push(
      "You can list and read files in `workspace/readonly/` and `workspace/notes/`, and write `.md`/`.txt` notes strictly inside `workspace/notes/` when asked."
    );
  }
  if (opts.webEnabled) {
    toolLines.push(
      "You have `web_search` and `read_webpage` for live public information. Include clean markdown links when citing sources."
    );
  }
  if (opts.imageGenEnabled) {
    toolLines.push(
      "You have `generate_image` when the user asks you to create or illustrate an image."
    );
  }

  // Strictly static prefix first for automatic prompt caching
  const dialogueBlock = dialogueText ? `# SAMPLE DIALOGUE & VOICE EXAMPLES\n\n${dialogueText}` : "";
  const staticSystem = [soul || defaultSoul, continuity, dialogueBlock, toolLines.join("\n")].filter(Boolean).join("\n\n---\n\n");
  const messages = [{ role: "system", content: staticSystem }];

  for (const ex of dialogue) {
    if (ex && ex.user && ex.assistant) {
      messages.push({ role: "user", content: String(ex.user) });
      messages.push({ role: "assistant", content: String(ex.assistant) });
    }
  }

  // Dynamic context AFTER the cached prefix
  const nowStr = new Date().toLocaleString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const pinned = db.prepare("SELECT content FROM memories WHERE pinned = 1 ORDER BY id ASC LIMIT 12").all();
  const modeNote =
    opts.mode === "quiet"
      ? "ROOM STATE: QUIET MODE. Everything stripped back—calm, unhurried, direct presence."
      : `ROOM STATE: ${roomName.toUpperCase()}. Meet ${userName}'s present energy and mood naturally.`;

  const dynamicParts = [
    `Local time: ${nowStr}.`,
    modeNote,
    pinned.length ? `## Pinned memories\n${pinned.map((m) => `- ${m.content}`).join("\n")}` : "",
    conv.summary ? `## Earlier in this conversation (compacted volumes)\n${conv.summary}` : "",
  ].filter(Boolean);

  messages.push({ role: "system", content: dynamicParts.join("\n\n") });

  for (let i = 0; i < recentRows.length; i++) {
    const m = recentRows[i];
    const isLatestWithImage = Boolean(opts.image) && i === recentRows.length - 1 && m.role === "user";
    if (isLatestWithImage) {
      messages.push({
        role: "user",
        content: [
          { type: "text", text: opts.rawUserText || "Please look at this image." },
          { type: "image_url", image_url: { url: opts.image } },
        ],
      });
    } else {
      messages.push({ role: m.role, content: m.content });
    }
  }

  return messages;
}

async function parseError(res, provider) {
  let msg = "";
  try {
    const j = await res.json();
    msg = j?.error?.message || j?.message || "";
  } catch {
    try { msg = (await res.text()).slice(0, 260); } catch { /* ignore */ }
  }
  const label = provider === "azure" ? "Azure" : provider === "openai" ? "OpenAI" : "OpenRouter";
  if (res.status === 401 || res.status === 403) {
    return `${label} rejected your API key (${res.status}). Double-check your key in Settings.${msg ? " " + msg : ""}`;
  }
  if (res.status === 404) {
    return `${label} could not find that model/deployment (404). Check your model name in Settings.${msg ? " " + msg : ""}`;
  }
  if (res.status === 429) {
    return `${label} rate limit or credit limit reached (429).${msg ? " " + msg : ""}`;
  }
  return `${label} returned an error (${res.status}).${msg ? " " + msg.slice(0, 260) : ""}`;
}

/**
 * Converts chat-format messages into OpenAI /v1/responses input items
 * (preserving static system + few-shot prefix order for automatic prompt caching).
 */
function toResponsesInput(messages) {
  return messages.map((m) => {
    if (Array.isArray(m.content)) {
      return {
        role: m.role,
        content: m.content.map((part) => {
          if (part.type === "image_url") {
            return { type: "input_image", image_url: part.image_url?.url || String(part.image_url || "") };
          }
          return { type: "input_text", text: part.text || "" };
        }),
      };
    }
    return { role: m.role, content: String(m.content ?? "") };
  });
}

function toResponsesTools(activeTools, useNativeWebSearch = false) {
  const mapped = activeTools
    .filter((t) => !(useNativeWebSearch && t.function.name === "web_search"))
    .map((t) => ({
      type: "function",
      name: t.function.name,
      description: t.function.description,
      parameters: t.function.parameters,
    }));
  if (useNativeWebSearch) {
    mapped.push({ type: "web_search" });
  }
  return mapped;
}

/**
 * Streams a turn via OpenAI's /v1/responses API — supports GPT-5 / reasoning models
 * at full reasoning_effort (none / low / medium / high) WITH all function tools active!
 */
async function runOpenAIResponsesTurn({
  db,
  dataDir,
  workspaceDir,
  settings,
  endpoint,
  messages,
  activeTools,
  webEnabled,
  tempVal,
  reasoningEffort,
  onEvent,
}) {
  const input = toResponsesInput(messages);
  // OpenAI supports native { type: "web_search" }; Azure uses our local hardened web_search + read_webpage tools
  const useNativeWebSearch = Boolean(endpoint.provider === "openai" && webEnabled && activeTools.length > 0);
  const responsesTools = toResponsesTools(activeTools, useNativeWebSearch);
  const isReasoning = isGpt5OrReasoningModel(endpoint.displayModel);

  let totalPrompt = 0;
  let totalCached = 0;
  let totalCompletion = 0;
  let fullReply = "";
  let actualModel = "";
  const toolNotes = [];
  const generatedImages = [];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const useTools = responsesTools.length > 0 && round < MAX_TOOL_ROUNDS;
    const cleanInput = input.map((item) => {
      if (!item?._transientVision) return item;
      const { _transientVision, ...rest } = item;
      return rest;
    });
    const body = {
      model: endpoint.responsesModel || endpoint.modelField || endpoint.displayModel,
      input: cleanInput,
      stream: true,
      store: false,
      ...(useTools ? { tools: responsesTools, tool_choice: "auto" } : {}),
    };

    if (reasoningEffort && reasoningEffort !== "default") {
      body.reasoning = { effort: reasoningEffort };
    }
    // Reasoning models only accept temperature when reasoning_effort is explicitly 'none'
    if (!isReasoning || reasoningEffort === "none") {
      body.temperature = tempVal;
    }

    let res = await fetch(endpoint.responsesUrl, {
      method: "POST",
      headers: endpoint.headers,
      body: JSON.stringify(body),
    });

    if (res.status === 400) {
      const errText = await res.clone().text().catch(() => "");
      let patched = false;
      if (/temperature/i.test(errText) && "temperature" in body) {
        delete body.temperature;
        patched = true;
      }
      if (/reasoning/i.test(errText) && "reasoning" in body) {
        delete body.reasoning;
        patched = true;
      }
      if (/image|vision|multimodal/i.test(errText)) {
        // Strip transient generated-image preview if active model is text-only
        for (let idx = input.length - 1; idx >= 0; idx--) {
          if (input[idx]?._transientVision) {
            input.splice(idx, 1);
            patched = true;
          }
        }
        if (patched) {
          body.input = input.map((item) => {
            if (!item?._transientVision) return item;
            const { _transientVision, ...rest } = item;
            return rest;
          });
        }
      }
      if (patched) {
        res = await fetch(endpoint.responsesUrl, {
          method: "POST",
          headers: endpoint.headers,
          body: JSON.stringify(body),
        });
      }
    }

    if (!res.ok) {
      throw new Error(await parseError(res, endpoint.provider));
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const functionCallsByKey = new Map();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let evt;
        try { evt = JSON.parse(data); } catch { continue; }
        if (evt.response?.model) actualModel = String(evt.response.model);

        if (evt.type === "response.output_text.delta" && typeof evt.delta === "string") {
          fullReply += evt.delta;
          onEvent({ type: "delta", text: evt.delta });
        } else if (evt.type === "response.output_item.added" && evt.item?.type === "web_search_call") {
          const lbl = "🌐 Searched the live web";
          if (!toolNotes.includes(lbl)) {
            toolNotes.push(lbl);
            onEvent({ type: "tool", label: lbl });
          }
        } else if (evt.type === "response.output_item.added" && evt.item?.type === "function_call") {
          const key = evt.item.id || evt.item.call_id || `idx_${evt.output_index ?? functionCallsByKey.size}`;
          functionCallsByKey.set(key, {
            call_id: evt.item.call_id || key,
            name: evt.item.name || "",
            arguments: evt.item.arguments || "",
          });
        } else if (evt.type === "response.function_call_arguments.delta") {
          const key = evt.item_id || `idx_${evt.output_index ?? 0}`;
          const entry = functionCallsByKey.get(key);
          if (entry && typeof evt.delta === "string") entry.arguments += evt.delta;
        } else if (evt.type === "response.output_item.done" && evt.item?.type === "function_call") {
          const key = evt.item.id || evt.item.call_id || `idx_${evt.output_index ?? 0}`;
          functionCallsByKey.set(key, {
            call_id: evt.item.call_id || key,
            name: evt.item.name || "",
            arguments: evt.item.arguments || "{}",
          });
        } else if (evt.type === "response.completed" && evt.response) {
          const u = evt.response.usage;
          if (u) {
            totalPrompt += Number(u.input_tokens || u.prompt_tokens || 0);
            totalCached += Number(
              u.input_tokens_details?.cached_tokens || u.prompt_tokens_details?.cached_tokens || 0
            );
            totalCompletion += Number(u.output_tokens || u.completion_tokens || 0);
          }
          // Fallback: capture any function_call items from final response.output if missed during stream
          if (Array.isArray(evt.response.output)) {
            for (const item of evt.response.output) {
              if (item?.type === "function_call") {
                const key = item.id || item.call_id;
                if (key && !functionCallsByKey.has(key)) {
                  functionCallsByKey.set(key, {
                    call_id: item.call_id || key,
                    name: item.name || "",
                    arguments: item.arguments || "{}",
                  });
                }
              }
            }
          }
        } else if (evt.type === "response.failed" || evt.type === "error") {
          const errMsg = evt.response?.error?.message || evt.error?.message || evt.message || "OpenAI Responses stream failed.";
          throw new Error(errMsg);
        }
      }
    }

    const toolCalls = [...functionCallsByKey.values()].filter((tc) => tc.name);
    if (!toolCalls.length) break;

    if (fullReply && !fullReply.endsWith("\n\n")) {
      const sep = fullReply.endsWith("\n") ? "\n" : "\n\n";
      fullReply += sep;
      onEvent({ type: "delta", text: sep });
    }

    const visionUploads = [];
    for (const tc of toolCalls) {
      input.push({
        type: "function_call",
        call_id: tc.call_id,
        name: tc.name,
        arguments: tc.arguments || "{}",
      });
      const execOut = await executeTool({
        db,
        dataDir,
        workspaceDir,
        settings,
        name: tc.name,
        rawArgs: tc.arguments,
      });
      toolNotes.push(execOut.uiLabel);
      onEvent({ type: "tool", label: execOut.uiLabel });
      if (execOut.generatedImage) {
        generatedImages.push(execOut.generatedImage);
        onEvent({ type: "image", image: execOut.generatedImage });
      }
      if (execOut.visionDataUrl) {
        visionUploads.push(execOut.visionDataUrl);
      }
      input.push({
        type: "function_call_output",
        call_id: tc.call_id,
        output: JSON.stringify(execOut.result),
      });
    }
    if (visionUploads.length) {
      input.push({
        role: "user",
        content: [
          { type: "input_text", text: "[System: Here is the image you just generated so you can see the real output and react to it naturally.]" },
          ...visionUploads.map((u) => ({ type: "input_image", image_url: u })),
        ],
        _transientVision: true,
      });
    }
  }

  return {
    reply: fullReply,
    toolNotes,
    generatedImages,
    model: actualModel || endpoint.displayModel,
    usage: {
      prompt_tokens: totalPrompt,
      cached_tokens: totalCached,
      completion_tokens: totalCompletion,
    },
  };
}

export async function runChatTurn({
  db,
  dataDir,
  workspaceDir,
  settings,
  conv,
  recentRows,
  mode,
  modelOverride,
  webEnabled,
  image,
  rawUserText,
  onEvent,
}) {
  const endpoint = resolveEndpoint(settings, modelOverride);
  const temperature = Number(settings.temperature);
  const tempVal = Number.isFinite(temperature) && temperature >= 0 && temperature <= 1.5 ? temperature : 0.85;
  const reasoningEffort = (settings.reasoning_effort || "").trim().toLowerCase();
  const toolsEnabled = settings.tools_enabled !== "0";
  const workspaceEnabled = settings.workspace_enabled !== "0";
  const imageGenEnabled = settings.image_gen_enabled !== "0";
  const libraryCount = db.prepare("SELECT COUNT(*) AS n FROM library_docs WHERE excluded = 0").get()?.n || 0;

  const activeTools = toolsEnabled
    ? buildToolDefinitions({
        hasLibrary: libraryCount > 0,
        webEnabled,
        workspaceEnabled,
        imageGenEnabled,
      })
    : [];

  const messages = buildMessages(db, dataDir, settings, conv, recentRows, {
    mode,
    image,
    rawUserText,
    webEnabled,
    workspaceEnabled,
    imageGenEnabled,
  });

  const isReasoningFamily = isGpt5OrReasoningModel(endpoint.displayModel);

  // Route OpenAI & Azure GPT-5 / reasoning models (or explicit reasoning_effort) through /responses
  // so high/medium/low reasoning works seamlessly WITH all function tools!
  if (
    (endpoint.provider === "openai" || endpoint.provider === "azure") &&
    endpoint.responsesUrl &&
    (isReasoningFamily || (reasoningEffort && reasoningEffort !== "default" && reasoningEffort !== "none"))
  ) {
    const out = await runOpenAIResponsesTurn({
      db,
      dataDir,
      workspaceDir,
      settings,
      endpoint,
      messages,
      activeTools,
      webEnabled,
      tempVal,
      reasoningEffort,
      onEvent,
    });
    if (out.usage.prompt_tokens || out.usage.completion_tokens) {
      db.prepare(
        "INSERT INTO usage_log (kind, model, prompt_tokens, cached_tokens, completion_tokens) VALUES ('chat', ?, ?, ?, ?)"
      ).run(out.model, out.usage.prompt_tokens, out.usage.cached_tokens, out.usage.completion_tokens);
    }
    return out;
  }

  // Standard streaming Chat Completions (OpenRouter, Azure, OpenAI GPT-4o / 4.1)
  let totalPrompt = 0;
  let totalCached = 0;
  let totalCompletion = 0;
  let fullReply = "";
  let actualModel = "";
  const toolNotes = [];
  const generatedImages = [];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const useTools = activeTools.length > 0 && round < MAX_TOOL_ROUNDS;
    const cleanMessages = messages.map((m) => {
      if (!m?._transientVision) return m;
      const { _transientVision, ...rest } = m;
      return rest;
    });
    const body = {
      messages: cleanMessages,
      temperature: tempVal,
      stream: true,
      stream_options: { include_usage: true },
      ...(endpoint.modelField ? { model: endpoint.modelField } : {}),
      ...(endpoint.provider === "openai" ? { store: false } : {}),
      ...(useTools ? { tools: activeTools, tool_choice: "auto" } : {}),
      ...(endpoint.provider === "openrouter" && reasoningEffort && reasoningEffort !== "default"
        ? { reasoning: { effort: reasoningEffort } }
        : {}),
    };

    let res = await fetch(endpoint.url, {
      method: "POST",
      headers: endpoint.headers,
      body: JSON.stringify(body),
    });

    if (res.status === 400) {
      const errText = await res.clone().text().catch(() => "");
      let patched = false;
      if (/reasoning_effort/i.test(errText) && body.reasoning_effort !== "none") {
        body.reasoning_effort = "none";
        patched = true;
      }
      if (/temperature/i.test(errText) && "temperature" in body) {
        delete body.temperature;
        patched = true;
      }
      if (/image|vision|multimodal/i.test(errText)) {
        for (let idx = messages.length - 1; idx >= 0; idx--) {
          if (messages[idx]?._transientVision) {
            messages.splice(idx, 1);
            patched = true;
          }
        }
        if (patched) {
          body.messages = messages.map((m) => {
            if (!m?._transientVision) return m;
            const { _transientVision, ...rest } = m;
            return rest;
          });
        }
      }
      if (patched) {
        res = await fetch(endpoint.url, {
          method: "POST",
          headers: endpoint.headers,
          body: JSON.stringify(body),
        });
      }
    }

    if (!res.ok) {
      throw new Error(await parseError(res, endpoint.provider));
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let roundText = "";
    const toolCallsMap = new Map();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let evt;
        try { evt = JSON.parse(data); } catch { continue; }
        if (evt.model) actualModel = String(evt.model);

        if (evt.usage) {
          totalPrompt += Number(evt.usage.prompt_tokens || 0);
          totalCached += Number(
            evt.usage.prompt_tokens_details?.cached_tokens || evt.usage.cache_read_input_tokens || 0
          );
          totalCompletion += Number(evt.usage.completion_tokens || 0);
        }

        const delta = evt.choices?.[0]?.delta;
        if (!delta) continue;

        if (delta.content) {
          roundText += delta.content;
          fullReply += delta.content;
          onEvent({ type: "delta", text: delta.content });
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCallsMap.has(idx)) {
              toolCallsMap.set(idx, {
                id: tc.id || `call_${round}_${idx}`,
                type: "function",
                function: { name: "", arguments: "" },
              });
            }
            const entry = toolCallsMap.get(idx);
            if (tc.id) entry.id = tc.id;
            if (tc.function?.name) entry.function.name += tc.function.name;
            if (tc.function?.arguments) entry.function.arguments += tc.function.arguments;
          }
        }
      }
    }

    const toolCalls = [...toolCallsMap.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    if (!toolCalls.length) break;

    if (fullReply && !fullReply.endsWith("\n\n")) {
      const sep = fullReply.endsWith("\n") ? "\n" : "\n\n";
      fullReply += sep;
      onEvent({ type: "delta", text: sep });
    }

    messages.push({
      role: "assistant",
      content: roundText || null,
      tool_calls: toolCalls,
    });

    const visionUploads = [];
    for (const tc of toolCalls) {
      const execOut = await executeTool({
        db,
        dataDir,
        workspaceDir,
        settings,
        name: tc.function.name,
        rawArgs: tc.function.arguments,
      });
      toolNotes.push(execOut.uiLabel);
      onEvent({ type: "tool", label: execOut.uiLabel });
      if (execOut.generatedImage) {
        generatedImages.push(execOut.generatedImage);
        onEvent({ type: "image", image: execOut.generatedImage });
      }
      if (execOut.visionDataUrl) {
        visionUploads.push(execOut.visionDataUrl);
      }
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(execOut.result),
      });
    }
    if (visionUploads.length) {
      messages.push({
        role: "user",
        content: [
          { type: "text", text: "[System: Here is the image you just generated so you can see the real output and react to it naturally.]" },
          ...visionUploads.map((u) => ({ type: "image_url", image_url: { url: u } })),
        ],
        _transientVision: true,
      });
    }
  }

  if (totalPrompt || totalCompletion) {
    db.prepare(
      "INSERT INTO usage_log (kind, model, prompt_tokens, cached_tokens, completion_tokens) VALUES ('chat', ?, ?, ?, ?)"
    ).run(endpoint.displayModel, totalPrompt, totalCached, totalCompletion);
  }

  return {
    reply: fullReply,
    toolNotes,
    generatedImages,
    model: actualModel || endpoint.displayModel,
    usage: {
      prompt_tokens: totalPrompt,
      cached_tokens: totalCached,
      completion_tokens: totalCompletion,
    },
  };
}

export async function testProviderConnection(settings, modelOverride = "") {
  const endpoint = resolveEndpoint(settings, modelOverride);
  const isReasoning = isGpt5OrReasoningModel(endpoint.displayModel);

  if ((endpoint.provider === "openai" || endpoint.provider === "azure") && endpoint.responsesUrl && isReasoning) {
    const res = await fetch(endpoint.responsesUrl, {
      method: "POST",
      headers: endpoint.headers,
      body: JSON.stringify({
        model: endpoint.responsesModel || endpoint.modelField || endpoint.displayModel,
        input: "Reply with the single word: ready",
        max_output_tokens: 32,
        store: false,
      }),
    });
    if (!res.ok) throw new Error(await parseError(res, endpoint.provider));
    const data = await res.json();
    const outText =
      data.output_text ||
      data.output?.find((o) => o.type === "message")?.content?.find((c) => c.type === "output_text")?.text ||
      "ready";
    return { ok: true, model: data.model || endpoint.displayModel, reply: outText };
  }

  const payload = {
    ...(endpoint.modelField ? { model: endpoint.modelField } : {}),
    messages: [{ role: "user", content: "Reply with the single word: ready" }],
    ...(isReasoning ? { max_completion_tokens: 16 } : { max_tokens: 16 }),
  };
  let res = await fetch(endpoint.url, {
    method: "POST",
    headers: endpoint.headers,
    body: JSON.stringify(payload),
  });
  if (res.status === 400 && payload.max_tokens) {
    delete payload.max_tokens;
    payload.max_completion_tokens = 16;
    res = await fetch(endpoint.url, {
      method: "POST",
      headers: endpoint.headers,
      body: JSON.stringify(payload),
    });
  }
  if (!res.ok) throw new Error(await parseError(res, endpoint.provider));
  const data = await res.json();
  return {
    ok: true,
    model: data.model || endpoint.displayModel,
    reply: data.choices?.[0]?.message?.content || "ready",
  };
}

/**
 * Generates an image via OpenAI Images API or OpenRouter multimodal image models.
 */
export async function generateImageViaProvider(settings, prompt, aspect = "square") {
  const provider = (settings.provider || "openrouter").trim().toLowerCase();
  const apiKey = (settings.api_key || "").trim();
  if (!apiKey) throw new Error("Add your API key in Settings first.");

  if (provider === "openai") {
    const base = (settings.custom_base_url || "https://api.openai.com/v1")
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/(chat\/completions|responses|images\/generations)$/i, "");
    const primary = (settings.image_model || "gpt-image-2.5-flare").trim();
    const candidates = [
      ...new Set([primary, "gpt-image-2.5-flare", "gpt-image-2.5-sunburst", "gpt-image-2", "gpt-image-1.5", "gpt-image-1"]),
    ];

    const tryGenerate = async (model) => {
      const size =
        aspect === "landscape" ? "1536x1024" : aspect === "portrait" ? "1024x1536" : "1024x1024";
      const body = { model, prompt, size };
      let res = await fetch(`${base}/images/generations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
      });
      if (res.status === 400) {
        const peek = await res.clone().text().catch(() => "");
        if (/size/i.test(peek)) {
          delete body.size;
          res = await fetch(`${base}/images/generations`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(body),
          });
        }
      }
      if (!res.ok) {
        const errMsg = await parseError(res, "openai");
        const recoverable =
          (res.status === 400 || res.status === 403 || res.status === 404) &&
          /does not exist|not found|verified|access|retired|deprecated/i.test(errMsg);
        return { ok: false, errMsg, recoverable };
      }
      const data = await res.json();
      const item = data.data?.[0];
      if (item?.b64_json) {
        return { ok: true, result: { buffer: Buffer.from(item.b64_json, "base64"), mime: "image/png", model } };
      }
      if (item?.url) {
        const imgRes = await fetch(item.url);
        if (!imgRes.ok) throw new Error("Failed to download generated image.");
        return {
          ok: true,
          result: {
            buffer: Buffer.from(await imgRes.arrayBuffer()),
            mime: imgRes.headers.get("content-type") || "image/png",
            model,
          },
        };
      }
      return { ok: false, errMsg: `OpenAI (${model}) returned no image data.`, recoverable: false };
    };

    let lastErr = "OpenAI image generation failed.";
    for (const model of candidates) {
      const out = await tryGenerate(model);
      if (out.ok) return out.result;
      lastErr = out.errMsg;
      if (!out.recoverable) throw new Error(lastErr);
    }

    // Auto-discover any live image model available on this OpenAI key
    try {
      const mRes = await fetch(`${base}/models`, { headers: { Authorization: `Bearer ${apiKey}` } });
      if (mRes.ok) {
        const mData = await mRes.json();
        const discovered = (mData.data || [])
          .map((m) => m.id)
          .filter((id) => /image/i.test(id) && !candidates.includes(id))
          .sort()
          .reverse();
        for (const model of discovered.slice(0, 3)) {
          const out = await tryGenerate(model);
          if (out.ok) return out.result;
          lastErr = out.errMsg;
        }
      }
    } catch { /* ignore discovery errors */ }

    throw new Error(lastErr);
  }

  if (provider === "openrouter") {
    const model = (settings.image_model || "google/gemini-2.5-flash-image").trim();
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "HTTP-Referer": "http://localhost",
        "X-Title": settings.room_name || "CodedAI Local Room",
      },
      body: JSON.stringify({
        model,
        modalities: ["image", "text"],
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(await parseError(res, "openrouter"));
    const data = await res.json();
    const msg = data.choices?.[0]?.message || {};
    const imgObj =
      msg.images?.[0]?.image_url?.url ||
      msg.images?.[0]?.url ||
      (Array.isArray(msg.content) ? msg.content.find((c) => c.type === "image_url")?.image_url?.url : null);

    if (typeof imgObj === "string" && imgObj.startsWith("data:image/")) {
      const m = imgObj.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
      if (m) return { buffer: Buffer.from(m[2], "base64"), mime: m[1], model };
    }
    if (typeof imgObj === "string" && /^https?:\/\//i.test(imgObj)) {
      const imgRes = await fetch(imgObj);
      if (!imgRes.ok) throw new Error("Failed to download generated image.");
      return {
        buffer: Buffer.from(await imgRes.arrayBuffer()),
        mime: imgRes.headers.get("content-type") || "image/png",
        model,
      };
    }
    throw new Error(`Model "${model}" did not return an image. Try setting Image Model to google/gemini-2.5-flash-image in Settings.`);
  }

  throw new Error("Image generation works with OpenRouter or OpenAI providers (switch provider or configure an image model in Settings).");
}

/**
 * Rolling volume compaction: archives older messages into a numbered Volume
 * and updates the running continuity summary so threads can live indefinitely.
 */
export async function compactConversation(db, settings, conversationId, force = false) {
  const threshold = Math.max(16, Number(settings.compact_threshold) || 32);
  const conv = db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversationId);
  if (!conv) return { compacted: false };

  const uncompacted = db
    .prepare("SELECT id, role, content FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id ASC")
    .all(conversationId, conv.compacted_until_id || 0);

  const minNeeded = force ? 8 : threshold;
  if (uncompacted.length < minNeeded) return { compacted: false, count: uncompacted.length };

  const keepCount = Math.min(KEEP_RECENT_AFTER_COMPACT, Math.floor(uncompacted.length / 2));
  const toFold = uncompacted.slice(0, uncompacted.length - keepCount);
  if (!toFold.length) return { compacted: false };

  const userName = (settings.user_name || "User").trim();
  const companionName = (settings.companion_name || "Companion").trim();
  const endpoint = resolveEndpoint(settings, conv.model || "");
  const transcript = toFold
    .map((m) => `${m.role === "user" ? userName : companionName}: ${m.content.slice(0, 1200)}`)
    .join("\n\n");

  const prompt = [
    `Update the rolling continuity summary for this private conversation between ${userName} and ${companionName}.`,
    "Preserve emotional tone, decisions, jokes, tenderness, open threads, and concrete facts without becoming clinical.",
    "Keep the updated summary under 400 words.",
    conv.summary ? `\nExisting earlier summary:\n${conv.summary}` : "",
    `\nNew messages to fold in:\n${transcript}`,
  ].join("\n");

  const isReasoning = isGpt5OrReasoningModel(endpoint.displayModel);
  const compactBody = {
    ...(endpoint.modelField ? { model: endpoint.modelField } : {}),
    ...(endpoint.provider === "openai" ? { store: false } : {}),
    messages: [
      { role: "system", content: "You write crisp, warm, accurate conversation summaries." },
      { role: "user", content: prompt },
    ],
    ...(isReasoning ? { max_completion_tokens: 650 } : { temperature: 0.3, max_tokens: 650 }),
  };

  const res = await fetch(endpoint.url, {
    method: "POST",
    headers: endpoint.headers,
    body: JSON.stringify(compactBody),
  });
  if (!res.ok) throw new Error(await parseError(res, endpoint.provider));
  const data = await res.json();
  const newSummary = (data.choices?.[0]?.message?.content || "").trim();
  if (!newSummary) return { compacted: false };

  const firstFoldedId = toFold[0].id;
  const lastFoldedId = toFold[toFold.length - 1].id;
  const prevVolCount = db.prepare("SELECT COUNT(*) AS n FROM volumes WHERE conversation_id = ?").get(conversationId)?.n || 0;

  db.prepare(
    "INSERT INTO volumes (conversation_id, volume_num, from_msg_id, to_msg_id, message_count, summary) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(conversationId, prevVolCount + 1, firstFoldedId, lastFoldedId, toFold.length, newSummary);

  db.prepare(
    "UPDATE conversations SET summary = ?, compacted_until_id = ?, updated_at = datetime('now') WHERE id = ?"
  ).run(newSummary, lastFoldedId, conversationId);

  if (data.usage) {
    db.prepare(
      "INSERT INTO usage_log (kind, model, prompt_tokens, cached_tokens, completion_tokens) VALUES ('compact', ?, ?, ?, ?)"
    ).run(
      endpoint.displayModel,
      Number(data.usage.prompt_tokens || 0),
      Number(data.usage.prompt_tokens_details?.cached_tokens || 0),
      Number(data.usage.completion_tokens || 0)
    );
  }

  return { compacted: true, folded: toFold.length, volume: prevVolCount + 1, summary: newSummary };
}
