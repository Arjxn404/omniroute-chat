// OmniRoute Chat: a small Gen AI web app that talks to LLMs through the OmniRoute gateway.
// Zero dependencies. Needs Node.js 18 or newer.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Load .env if present (simple KEY=VALUE lines). Real environment variables win.
const envFile = path.join(__dirname, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const value = m[2].replace(/^["']|["']$/g, "");
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

const config = {
  port: Number(process.env.PORT || 3000),
  baseUrl: (process.env.OMNIROUTE_BASE_URL || "http://localhost:20128/v1").replace(/\/+$/, ""),
  apiKey: process.env.OMNIROUTE_API_KEY || "",
  defaultModel: process.env.DEFAULT_MODEL || "auto",
  systemPrompt: process.env.SYSTEM_PROMPT || "You are a helpful assistant.",
};

function gatewayHeaders() {
  const h = { "Content-Type": "application/json" };
  if (config.apiKey) h.Authorization = `Bearer ${config.apiKey}`;
  return h;
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 2_000_000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

// GET /api/config: what the browser needs to know (never the API key).
function handleConfig(res) {
  sendJson(res, 200, { defaultModel: config.defaultModel, systemPrompt: config.systemPrompt });
}

// GET /api/models: list models OmniRoute exposes, so the UI can offer a picker.
async function handleModels(res) {
  try {
    const r = await fetch(`${config.baseUrl}/models`, { headers: gatewayHeaders() });
    if (!r.ok) throw new Error(`OmniRoute answered ${r.status}`);
    const data = await r.json();
    const ids = (data.data || []).map((m) => m.id).filter(Boolean).sort();
    sendJson(res, 200, { models: ids });
  } catch (err) {
    sendJson(res, 502, { models: [], error: `Could not list models: ${err.message}` });
  }
}

// POST /api/chat: forward a conversation to OmniRoute and stream the reply back as SSE.
async function handleChat(req, res) {
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (!messages.length) return sendJson(res, 400, { error: "messages is required" });

  const clean = messages
    .filter((m) => ["system", "user", "assistant"].includes(m.role) && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content }));
  const system = typeof body.systemPrompt === "string" ? body.systemPrompt : config.systemPrompt;
  if (system && clean[0]?.role !== "system") clean.unshift({ role: "system", content: system });

  const payload = {
    model: body.model || config.defaultModel,
    messages: clean,
    stream: true,
  };
  if (typeof body.temperature === "number") payload.temperature = body.temperature;

  const controller = new AbortController();
  res.on("close", () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: gatewayHeaders(),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    return sendJson(res, 502, { error: `Could not reach OmniRoute at ${config.baseUrl}: ${err.message}` });
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => "");
    return sendJson(res, upstream.status, { error: `OmniRoute error ${upstream.status}: ${text.slice(0, 500)}` });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  const contentType = upstream.headers.get("content-type") || "";
  try {
    if (!contentType.includes("text/event-stream")) {
      // Gateway ignored stream:true; send the whole answer as one event.
      const data = await upstream.json();
      const text = data.choices?.[0]?.message?.content || "";
      res.write(`data: ${JSON.stringify({ delta: text, model: data.model })}\n\n`);
    } else {
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of upstream.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          const data = t.slice(5).trim();
          if (data === "[DONE]") continue;
          try {
            const json = JSON.parse(data);
            const delta = json.choices?.[0]?.delta?.content;
            if (delta) res.write(`data: ${JSON.stringify({ delta, model: json.model })}\n\n`);
          } catch {
            /* ignore keep-alives and partial lines */
          }
        }
      }
    }
    res.write("data: [DONE]\n\n");
  } catch (err) {
    if (!controller.signal.aborted) res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
  }
  res.end();
}

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

async function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const file = path.normalize(path.join(__dirname, "public", rel));
  if (!file.startsWith(path.join(__dirname, "public"))) return sendJson(res, 403, { error: "Forbidden" });
  try {
    const content = await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/api/config") return handleConfig(res);
    if (req.method === "GET" && req.url === "/api/models") return await handleModels(res);
    if (req.method === "POST" && req.url === "/api/chat") return await handleChat(req, res);
    if (req.method === "GET") return await serveStatic(req, res);
    sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: err.message });
    else res.end();
  }
});

server.listen(config.port, () => {
  console.log(`OmniRoute Chat running at http://localhost:${config.port}`);
  console.log(`Gateway: ${config.baseUrl}  (API key ${config.apiKey ? "set" : "not set"})`);
});
