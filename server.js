const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");
const AI_PROVIDER = String(process.env.AI_PROVIDER || "").trim().toLowerCase();
const IS_GROQ = AI_PROVIDER === "groq" || (!AI_PROVIDER && Boolean(process.env.GROQ_API_KEY) && !process.env.AI_BASE_URL);
const PROVIDER_KEY = AI_PROVIDER === "openai" ? (process.env.OPENAI_API_KEY || process.env.AI_API_KEY || "") : AI_PROVIDER === "groq" ? (process.env.GROQ_API_KEY || process.env.AI_API_KEY || "") : (process.env.AI_API_KEY || process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || "");
const AI_BASE_URL = (process.env.AI_BASE_URL || (IS_GROQ ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1")).replace(/\/+$/, "");
const AI_MODEL = process.env.AI_MODEL || (IS_GROQ ? "openai/gpt-oss-120b" : "gpt-4o-mini");
const KEY_SECRET = process.env.API_KEY_SECRET || PROVIDER_KEY;
const SYSTEM_PROMPT = "You are Complant AI, the helpful assistant created by Complant Technologies in Ghana. Be friendly, accurate, practical, and clear. Help with technology, coding, business, education, robotics, apps, websites, and everyday questions. Do not claim to be ChatGPT or OpenAI. When unsure, say so.";
const limits = new Map();
const FAL_KEY = process.env.FAL_KEY || "";
const FAL_IMAGE_MODEL = process.env.FAL_IMAGE_MODEL || "fal-ai/flux/schnell";
const FAL_VIDEO_MODEL = process.env.FAL_VIDEO_MODEL || "kling/v4/flash/text-to-video";
const mediaJobs = new Map();

const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";
const OWNER_SESSION_SECRET = crypto.randomBytes(32);
function safeEqualText(left, right) {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}
function createOwnerSession() {
  const payload = Buffer.from(JSON.stringify({ role: "owner", name: "Ona Wahab", exp: Date.now() + 12 * 60 * 60 * 1000 })).toString("base64url");
  const signature = crypto.createHmac("sha256", OWNER_SESSION_SECRET).update(payload).digest("base64url");
  return "cmp_owner_" + payload + "." + signature;
}
function verifyOwnerSession(token) {
  if (typeof token !== "string" || !token.startsWith("cmp_owner_")) return false;
  const parts = token.slice("cmp_owner_".length).split(".");
  if (parts.length !== 2) return false;
  const expected = crypto.createHmac("sha256", OWNER_SESSION_SECRET).update(parts[0]).digest();
  const actual = Buffer.from(parts[1], "base64url");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return payload.role === "owner" && Number(payload.exp) > Date.now();
  } catch (_) { return false; }
}
function ownerTokenFromRequest(req) {
  return String(req.headers["x-complant-owner-session"] || "");
}


function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Complant-Owner-Session", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" });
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
  if (!Array.isArray(messages) || messages.length < 1) throw new Error("Send at least one chat message.");
  const valid = messages.map(m => {
    const role = m && (m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : "");
    if (!role || typeof m.content !== "string") throw new Error("Each message needs a user or assistant role and text content.");
    return { role, content: m.content.slice(-5000) };
  });
  // Keep recent context small enough for Groq's 8,000-token request ceiling.
  let total = 0;
  const kept = [];
  for (let i = valid.length - 1; i >= 0 && kept.length < 10; i--) {
    const allowance = Math.min(valid[i].content.length, 14000 - total);
    if (allowance <= 0) break;
    kept.unshift({ role: valid[i].role, content: valid[i].content.slice(-allowance) });
    total += allowance;
  }
  return kept;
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
async function askProvider(body, res, forceStream, verifiedOwner) {
  if (!PROVIDER_KEY) return sendJson(res, 503, { error: "Complant AI needs a provider key. Add GROQ_API_KEY or OPENAI_API_KEY in the Render environment settings." });
  let messages; try { messages = cleanMessages(body.messages); } catch (e) { return sendJson(res, 400, { error: e.message }); }
  const profileNote = verifiedOwner ? " The current user has a valid owner session and should be addressed as Ona Wahab when natural." : "";
  const thinkNote = body.think === true ? " For this response, take extra care to interpret the request, check assumptions, compare relevant options, and give a well-structured, accurate answer. Do not expose private internal reasoning; present the useful conclusion and key supporting steps." : "";
  const payload = { model: AI_MODEL, messages: [{ role: "system", content: SYSTEM_PROMPT + profileNote + thinkNote }].concat(messages), stream: forceStream || Boolean(body.stream) };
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

async function submitMedia(type, body, res, requestIp) {
  if (!FAL_KEY) return sendJson(res, 503, { error: "Image and video creation need a FAL_KEY. Add it to the Render environment settings." });
  if (!rate("media:" + requestIp, 4, 600000)) return sendJson(res, 429, { error: "Please wait before starting another media generation." });
  const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 3000) : "";
  if (!prompt) return sendJson(res, 400, { error: "Enter a description first." });
  const model = type === "video" ? FAL_VIDEO_MODEL : FAL_IMAGE_MODEL;
  const input = { prompt };
  if (type === "video") {
    const duration = Number(body.duration);
    input.duration = [3, 5, 10, 15, 20].includes(duration) ? duration : 5;
    input.aspect_ratio = ["16:9", "9:16", "1:1"].includes(body.aspect_ratio) ? body.aspect_ratio : "16:9";
  } else {
    input.image_size = ["square_hd", "portrait_4_3", "landscape_4_3", "portrait_16_9", "landscape_16_9"].includes(body.image_size) ? body.image_size : "square_hd";
    input.num_images = 1;
  }
  let upstream;
  try {
    upstream = await fetch("https://queue.fal.run/" + model, {
      method: "POST",
      headers: { "Authorization": "Key " + FAL_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(30000)
    });
  } catch (_) {
    return sendJson(res, 502, { error: "Could not reach the media generation service. Please try again." });
  }
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) return sendJson(res, upstream.status, { error: "Media generation could not start.", details: data.detail || data.error || data.message || JSON.stringify(data).slice(0, 500) });
  if (!data.request_id || !data.status_url || !data.response_url) return sendJson(res, 502, { error: "The media service returned an incomplete job." });
  mediaJobs.set(data.request_id, { type, model, status_url: data.status_url, response_url: data.response_url, created: Date.now() });
  return sendJson(res, 202, { request_id: data.request_id, status: "IN_QUEUE", type });
}
async function mediaStatus(req, res, url) {
  const id = url.searchParams.get("id") || "";
  const job = mediaJobs.get(id);
  if (!job) return sendJson(res, 404, { error: "This generation job was not found. Start a new one." });
  if (Date.now() - job.created > 30 * 60 * 1000) { mediaJobs.delete(id); return sendJson(res, 410, { error: "This generation job has expired. Start a new one." }); }
  let statusResponse, statusData;
  try {
    statusResponse = await fetch(job.status_url, { headers: { "Authorization": "Key " + FAL_KEY }, signal: AbortSignal.timeout(20000) });
    statusData = await statusResponse.json();
  } catch (_) { return sendJson(res, 502, { error: "Could not check generation progress. Try again." }); }
  if (!statusResponse.ok) return sendJson(res, 502, { error: "Could not check generation progress." });
  if (statusData.status !== "COMPLETED") {
    if (statusData.status === "FAILED") { mediaJobs.delete(id); return sendJson(res, 502, { error: statusData.error || "Generation failed. Please try another prompt." }); }
    return sendJson(res, 200, { status: statusData.status || "IN_PROGRESS", type: job.type });
  }
  let resultResponse, result;
  try {
    resultResponse = await fetch(job.response_url, { headers: { "Authorization": "Key " + FAL_KEY }, signal: AbortSignal.timeout(20000) });
    result = await resultResponse.json();
  } catch (_) { return sendJson(res, 502, { error: "The generation finished, but its result could not be downloaded." }); }
  if (!resultResponse.ok) return sendJson(res, 502, { error: "The generation finished, but its result could not be retrieved." });
  const mediaUrl = job.type === "video" ? result.video && result.video.url : result.images && result.images[0] && result.images[0].url;
  if (!mediaUrl) return sendJson(res, 502, { error: "The service completed but did not return a media file." });
  mediaJobs.delete(id);
  return sendJson(res, 200, { status: "COMPLETED", type: job.type, media_url: mediaUrl });
}

function staticFile(res, pathname) {
  const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: "Forbidden" });
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Page not found"); }
    const ext = path.extname(file).toLowerCase();
    const types = { ".html": "text/html; charset=utf-8", ".json": "application/manifest+json; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg" };
    res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream", "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600" }); res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  let pathname = "/"; try { pathname = new URL(req.url, "http://localhost").pathname; } catch (_) {}
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Complant-Owner-Session", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" }); return res.end(); }
  if (req.method === "POST" && pathname === "/api/owner-login") {
    if (!OWNER_PASSWORD) return sendJson(res, 503, { error: "Owner login is not configured yet. Add OWNER_PASSWORD in the Render environment settings." });
    if (!rate("owner-login:" + ip(req), 5, 15 * 60 * 1000)) return sendJson(res, 429, { error: "Too many login attempts. Please wait 15 minutes and try again." });
    let body; try { body = await readJson(req, 4000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    if (!safeEqualText(body.password, OWNER_PASSWORD)) return sendJson(res, 401, { error: "That owner password is not correct. Please try again." });
    return sendJson(res, 200, { token: createOwnerSession(), expiresInHours: 12, owner: "Ona Wahab" });
  }
  if (req.method === "GET" && pathname === "/api/owner-session") {
    const valid = verifyOwnerSession(ownerTokenFromRequest(req));
    return sendJson(res, valid ? 200 : 401, valid ? { owner: true, name: "Ona Wahab" } : { owner: false });
  }
  if (req.method === "GET" && pathname === "/api/status") return sendJson(res, 200, { name: "Complant AI", ready: Boolean(PROVIDER_KEY), apiKeysEnabled: Boolean(KEY_SECRET), model: AI_MODEL, mediaReady: Boolean(FAL_KEY) });
  if (req.method === "POST" && pathname === "/api/keys") {
    if (!KEY_SECRET) return sendJson(res, 503, { error: "Add an AI provider key to Render before creating API keys." });
    if (!rate("keys:" + ip(req), 3, 86400000)) return sendJson(res, 429, { error: "You can create up to 3 keys per day from this connection." });
    let body; try { body = await readJson(req, 5000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 201, { key: createKey(body.name), expiresInDays: 365, warning: "Copy this key now. It is shown once and cannot be individually revoked without an account." });
  }
  if (req.method === "POST" && pathname === "/api/media/image") {
    let body; try { body = await readJson(req, 10000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return submitMedia("image", body, res, ip(req));
  }
  if (req.method === "POST" && pathname === "/api/media/video") {
    let body; try { body = await readJson(req, 10000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return submitMedia("video", body, res, ip(req));
  }
  if (req.method === "GET" && pathname === "/api/media/status") return mediaStatus(req, res, new URL(req.url, "http://localhost"));
  if (req.method === "POST" && pathname === "/api/chat") {
    if (!rate("chat:" + ip(req), 30, 60000)) return sendJson(res, 429, { error: "Too many messages. Please wait a minute and try again." });
    let body; try { body = await readJson(req, 100000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return askProvider(body, res, true, verifyOwnerSession(ownerTokenFromRequest(req)));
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
