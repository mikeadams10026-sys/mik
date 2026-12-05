const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");
const PROVIDER_KEY = process.env.AI_API_KEY || process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || "";
const IS_GROQ = Boolean(process.env.GROQ_API_KEY) && !process.env.AI_BASE_URL;
const AI_BASE_URL = (process.env.AI_BASE_URL || (IS_GROQ ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1")).replace(/\/+$/, "");
const AI_MODEL = process.env.AI_MODEL || (IS_GROQ ? "openai/gpt-oss-120b" : "gpt-4o-mini");
const KEY_SECRET = process.env.API_KEY_SECRET || PROVIDER_KEY;
const SYSTEM_PROMPT = "You are Complant AI, the helpful assistant created by Complant Technologies in Ghana. Be friendly, accurate, practical, and clear. Help with technology, coding, business, education, robotics, apps, websites, and everyday questions. Do not claim to be ChatGPT or OpenAI. When unsure, say so.";
const limits = new Map();

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
  res.end(JSON.stringify(data));
}
function ip(req) { return (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").toString().split(",")[0].trim(); }
function rate(key, max, period) {
  const now = Date.now();
  let x = limits.get(key) || { n: 0, reset: now + period };
  if (now > x.reset) x = { n: 0, reset: now + period };
  x.n++; limits.set(key, x); return x.n <= max;
}
function readJson(req, max) {
  return new Promise((resolve, reject) => {
    let raw = ""; let size = 0;
    req.on("data", chunk => { size += chunk.length; if (size > max) { reject(new Error("Request is too large.")); req.destroy(); } else raw += chunk.toString("utf8"); });
    req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch (_) { reject(new Error("Please send valid JSON.")); } });
    req.on("error", reject);
  });
}
function cleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 40) throw new Error("Send between 1 and 40 chat messages.");
  return messages.map(m => {
    const role = m && (m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : "");
    if (!role || typeof m.content !== "string") throw new Error("Each message needs a user or assistant role and text content.");
    return { role, content: m.content.slice(0, 12000) };
  });
}
function createKey(name) {
  const payload = Buffer.from(JSON.stringify({ v: 1, name: String(name || "My Complant app").slice(0, 50), iat: Date.now(), exp: Date.now() + 365 * 86400000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", KEY_SECRET).update(payload).digest("base64url");
  return "cmp_live_" + payload + "." + sig;
}
function checkKey(token) {
  if (!KEY_SECRET || typeof token !== "string" || !token.startsWith("cmp_live_")) return false;
  const parts = token.slice(9).split("."); if (parts.length !== 2) return false;
  const expected = crypto.createHmac("sha256", KEY_SECRET).update(parts[0]).digest();
  const actual = Buffer.from(parts[1], "base64url");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return false;
  try { return JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")).exp > Date.now(); } catch (_) { return false; }
}
async function askProvider(body, res, forceStream) {
  if (!PROVIDER_KEY) return sendJson(res, 503, { error: "Complant AI needs a provider key. Add GROQ_API_KEY or OPENAI_API_KEY in the Render environment settings." });
  let messages; try { messages = cleanMessages(body.messages); } catch (e) { return sendJson(res, 400, { error: e.message }); }
  const payload = { model: AI_MODEL, messages: [{ role: "system", content: SYSTEM_PROMPT }].concat(messages), stream: forceStream || Boolean(body.stream) };
  ["temperature", "top_p", "max_tokens", "max_completion_tokens", "frequency_penalty", "presence_penalty"].forEach(k => { if (typeof body[k] === "number" && Number.isFinite(body[k])) payload[k] = body[k]; });
  let upstream;
  try { upstream = await fetch(AI_BASE_URL + "/chat/completions", { method: "POST", headers: { "Authorization": "Bearer " + PROVIDER_KEY, "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(120000) }); }
  catch (_) { return sendJson(res, 502, { error: "Could not reach the AI provider. Check the provider key and Render settings." }); }
  if (!upstream.ok) { const detail = await upstream.text().catch(() => ""); return sendJson(res, upstream.status, { error: "The AI provider returned an error.", details: detail.slice(0, 1000) }); }
  if (payload.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "Access-Control-Allow-Origin": "*" });
    try { for await (const chunk of upstream.body) { if (res.destroyed) break; res.write(Buffer.from(chunk)); } } catch (_) {}
    if (!res.destroyed) res.end(); return;
  }
  const result = await upstream.json().catch(() => null); return sendJson(res, result ? 200 : 502, result || { error: "The provider returned an unreadable response." });
}
function staticFile(res, pathname) {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: "Forbidden" });
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Page not found"); }
    const ext = path.extname(file).toLowerCase();
    const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream", "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600" }); res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  let pathname = "/"; try { pathname = new URL(req.url, "http://localhost").pathname; } catch (_) {}
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }); return res.end(); }
  if (req.method === "GET" && pathname === "/api/status") return sendJson(res, 200, { name: "Complant AI", ready: Boolean(PROVIDER_KEY), apiKeysEnabled: Boolean(KEY_SECRET), model: AI_MODEL });
  if (req.method === "POST" && pathname === "/api/keys") {
    if (!KEY_SECRET) return sendJson(res, 503, { error: "Add an AI provider key to Render before creating API keys." });
    if (!rate("keys:" + ip(req), 3, 86400000)) return sendJson(res, 429, { error: "You can create up to 3 keys per day from this connection." });
    let body; try { body = await readJson(req, 5000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 201, { key: createKey(body.name), expiresInDays: 365, warning: "Copy this key now. It is shown once and cannot be individually revoked without an account." });
  }
  if (req.method === "POST" && pathname === "/api/chat") {
    if (!rate("chat:" + ip(req), 30, 60000)) return sendJson(res, 429, { error: "Too many messages. Please wait a minute and try again." });
    let body; try { body = await readJson(req, 100000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return askProvider(body, res, true);
  }
  if (req.method === "POST" && pathname === "/v1/chat/completions") {
    const auth = String(req.headers.authorization || ""); const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!checkKey(token)) return sendJson(res, 401, { error: { message: "A valid Complant API key is required.", type: "authentication_error" } });
    const id = crypto.createHash("sha256").update(token).digest("hex").slice(0, 24);
    if (!rate("api:" + id, 60, 60000)) return sendJson(res, 429, { error: { message: "Rate limit exceeded. Retry later.", type: "rate_limit_error" } });
    let body; try { body = await readJson(req, 1000000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return askProvider(body, res, false);
  }
  if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "API route not found." });
  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "Method not allowed." });
  return staticFile(res, pathname);
});
server.listen(PORT, "0.0.0.0", () => console.log("Complant AI is running on port " + PORT));
