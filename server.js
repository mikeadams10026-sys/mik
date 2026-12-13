const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const QRCode = require("qrcode");

const PORT = process.env.PORT || 10000;
const PUBLIC_DIR = path.join(__dirname, "public");
const AI_PROVIDER = String(process.env.AI_PROVIDER || "").trim().toLowerCase();
const IS_GROQ = AI_PROVIDER === "groq" || (!AI_PROVIDER && Boolean(process.env.GROQ_API_KEY) && !process.env.AI_BASE_URL);
const PROVIDER_KEY = AI_PROVIDER === "openai" ? (process.env.OPENAI_API_KEY || process.env.AI_API_KEY || "") : AI_PROVIDER === "groq" ? (process.env.GROQ_API_KEY || process.env.AI_API_KEY || "") : (process.env.AI_API_KEY || process.env.GROQ_API_KEY || process.env.OPENAI_API_KEY || "");
const AI_BASE_URL = (process.env.AI_BASE_URL || (IS_GROQ ? "https://api.groq.com/openai/v1" : "https://api.openai.com/v1")).replace(/\/+$/, "");
const AI_MODEL = process.env.AI_MODEL || (IS_GROQ ? "openai/gpt-oss-120b" : "gpt-4o-mini");
const KEY_SECRET = process.env.API_KEY_SECRET || PROVIDER_KEY;
const SYSTEM_PROMPT = "You are Complant AI, the helpful assistant created by Complant Technologies in Ghana. Be friendly, accurate, practical, and clear. Help with technology, coding, business, education, robotics, apps, websites, and everyday questions. Answer ordinary requests in natural language and do not provide unsolicited HTML or source code. Only create HTML when the user explicitly asks you to create HTML, an HTML page, or a website deliverable; then produce complete, practical HTML in a fenced html code block, with brief instructions outside it. Do not refuse an ordinary HTML creation request; make sensible assumptions when details are missing. When the user asks for other source code, use a fenced block with the correct language. Keep explanations outside code blocks. Do not claim to be ChatGPT or OpenAI. When unsure, say so.";
const limits = new Map();
const FAL_KEY = process.env.FAL_KEY || "";
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const EMAIL_FROM = process.env.EMAIL_FROM || "";
const BIRTHDAY_CRON_SECRET = process.env.BIRTHDAY_CRON_SECRET || "";
const FAL_IMAGE_MODEL = process.env.FAL_IMAGE_MODEL || "fal-ai/flux/schnell";
const FAL_VIDEO_MODEL = process.env.FAL_VIDEO_MODEL || "kling/v4/flash/text-to-video";
const MEDIA_PRICE_AMOUNT = 950; // GH₵9.50 in Paystack pesewas
const mediaJobs = new Map();

const PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || "";
const PUBLIC_APP_URL = (process.env.PUBLIC_APP_URL || "https://mik-1-10yg.onrender.com").replace(/\/+$/, "");
const { Pool } = require("pg");
const paymentPool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "disable" ? false : { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
}) : null;
let paymentTablePromise = null;
const PAYMENT_PLANS = Object.freeze({
  premium: { name: "Premium", amount: 70000 },
  vip1: { name: "VIP 1", amount: 70000 },
  vip2: { name: "VIP 2", amount: 70000 },
  vip3: { name: "VIP 3", amount: 7000000 }
});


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

function readRaw(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Request is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

let birthdayTablePromise = null;
async function ensureBirthdayTable() {
  if (!paymentPool) throw new Error("Birthday emails need DATABASE_URL configured in Render.");
  if (!birthdayTablePromise) {
    birthdayTablePromise = paymentPool.query(
      "CREATE TABLE IF NOT EXISTS complant_birthday_profiles (" +
      "email TEXT PRIMARY KEY, birthday DATE NOT NULL, consent BOOLEAN NOT NULL DEFAULT FALSE, " +
      "last_sent_year INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())"
    ).catch(error => { birthdayTablePromise = null; throw error; });
  }
  await birthdayTablePromise;
}
async function sendBirthdayEmail(email) {
  if (!RESEND_API_KEY || !EMAIL_FROM) throw new Error("Birthday email is not configured.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": "Bearer " + RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: EMAIL_FROM,
      to: [email],
      subject: "Happy Birthday from Complant AI! 🎉",
      html: "<div style='font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:28px;color:#242424'><h1 style='color:#b8872b'>Happy Birthday! 🎂</h1><p>Wishing you a wonderful birthday filled with joy, good health, fresh ideas and new opportunities.</p><p>Thank you for being part of the Complant AI community. May the year ahead bring you growth, courage and success in everything you build.</p><p>Keep dreaming, keep creating and keep shining!</p><p><strong>With warm wishes,<br>Complant AI<br>Complant Technologies</strong></p><hr><small>You received this because you chose to receive birthday wishes from Complant AI.</small></div>"
    }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || "The birthday email could not be sent.");
}
let birthdayCheckRunning = false;
async function sendDueBirthdayEmails() {
  if (birthdayCheckRunning || !paymentPool || !RESEND_API_KEY || !EMAIL_FROM) return;
  birthdayCheckRunning = true;
  try {
    await ensureBirthdayTable();
    const now = new Date();
    const year = Number(new Intl.DateTimeFormat("en", { timeZone: "Africa/Accra", year: "numeric" }).format(now));
    const monthDay = new Intl.DateTimeFormat("en", { timeZone: "Africa/Accra", month: "2-digit", day: "2-digit" }).format(now);
    const result = await paymentPool.query(
      "SELECT email FROM complant_birthday_profiles WHERE consent = TRUE AND to_char(birthday, 'MM-DD') = $1 AND (last_sent_year IS NULL OR last_sent_year < $2) LIMIT 100",
      [monthDay, year]
    );
    for (const row of result.rows) {
      try {
        await sendBirthdayEmail(row.email);
        await paymentPool.query("UPDATE complant_birthday_profiles SET last_sent_year = $1, updated_at = NOW() WHERE email = $2", [year, row.email]);
      } catch (error) { console.error("Birthday email failed:", error.message); }
    }
  } catch (error) { console.error("Birthday email check failed:", error.message); }
  finally { birthdayCheckRunning = false; }
}

async function ensurePaymentsTable() {
  if (!paymentPool) throw new Error("Payments need a Render PostgreSQL connection. Add DATABASE_URL in the Render environment settings.");
  if (!paymentTablePromise) {
    paymentTablePromise = paymentPool.query(
      "CREATE TABLE IF NOT EXISTS complant_payments (" +
      "id BIGSERIAL PRIMARY KEY, reference TEXT UNIQUE NOT NULL, customer_email TEXT NOT NULL, " +
      "plan_id TEXT NOT NULL, amount BIGINT NOT NULL, currency TEXT NOT NULL DEFAULT 'GHS', " +
      "status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), paid_at TIMESTAMPTZ)"
    ).catch(error => { paymentTablePromise = null; throw error; });
  }
  await paymentTablePromise;
}
async function findPayment(reference) {
  await ensurePaymentsTable();
  const result = await paymentPool.query(
    "SELECT reference, customer_email, plan_id, amount, currency, status, created_at, paid_at FROM complant_payments WHERE reference = $1 LIMIT 1",
    [reference]
  );
  return result.rows[0] || null;
}
async function verifyPaystackTransaction(reference) {
  if (!PAYSTACK_SECRET_KEY) throw new Error("Paystack is not configured. Add PAYSTACK_SECRET_KEY in Render.");
  const response = await fetch("https://api.paystack.co/transaction/verify/" + encodeURIComponent(reference), {
    method: "GET",
    headers: { "Authorization": "Bearer " + PAYSTACK_SECRET_KEY, "Accept": "application/json" },
    signal: AbortSignal.timeout(30000)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.status || !result.data) throw new Error("Paystack could not verify this payment.");
  return result.data;
}
async function confirmAndRecordPayment(reference) {
  const purchase = await findPayment(reference);
  if (!purchase) throw new Error("This payment reference was not created by Complant AI.");
  if (purchase.status === "success") return purchase;
  const verified = await verifyPaystackTransaction(reference);
  const valid = verified.status === "success" &&
    String(verified.reference) === String(purchase.reference) &&
    String(verified.currency).toUpperCase() === "GHS" &&
    Number(verified.amount) === Number(purchase.amount) &&
    (!verified.customer || !verified.customer.email || String(verified.customer.email).toLowerCase() === purchase.customer_email);
  if (!valid) {
    if (verified.status === "failed" || verified.status === "abandoned") {
      await paymentPool.query(
        "UPDATE complant_payments SET status = $1 WHERE reference = $2 AND status <> 'success'",
        [verified.status, reference]
      );
    }
    throw new Error("Payment is not confirmed. No upgrade has been activated.");
  }
  await paymentPool.query(
    "UPDATE complant_payments SET status = 'success', paid_at = COALESCE(paid_at, NOW()) WHERE reference = $1",
    [reference]
  );
  return Object.assign({}, purchase, { status: "success" });
}
function createPaidSession(purchase) {
  const payload = Buffer.from(JSON.stringify({
    email: purchase.customer_email,
    planId: purchase.plan_id,
    reference: purchase.reference,
    exp: Date.now() + 365 * 24 * 60 * 60 * 1000
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", PAYSTACK_SECRET_KEY).update(payload).digest("base64url");
  return "cmp_paid_" + payload + "." + signature;
}
function paidSessionFromRequest(req) {
  const cookies = String(req.headers.cookie || "").split(";");
  const entry = cookies.map(x => x.trim()).find(x => x.startsWith("complant_paid="));
  return entry ? decodeURIComponent(entry.slice("complant_paid=".length)) : "";
}
function verifyPaidSession(token) {
  if (!PAYSTACK_SECRET_KEY || typeof token !== "string" || !token.startsWith("cmp_paid_")) return null;
  const parts = token.slice("cmp_paid_".length).split(".");
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac("sha256", PAYSTACK_SECRET_KEY).update(parts[0]).digest();
  const actual = Buffer.from(parts[1], "base64url");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (!payload.email || !payload.reference || !PAYMENT_PLANS[payload.planId] || Number(payload.exp) <= Date.now()) return null;
    return payload;
  } catch (_) { return null; }
}
function paidCookie(token) {
  return "complant_paid=" + encodeURIComponent(token) + "; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax";
}
function createMediaSession(purchase) {
  const mediaType = purchase.plan_id === "media_image" ? "image" : "video";
  const quantity = mediaType === "image" ? Math.max(1, Math.min(4, Math.round(Number(purchase.amount) / MEDIA_PRICE_AMOUNT))) : 1;
  const payload = Buffer.from(JSON.stringify({
    email: purchase.customer_email,
    mediaType,
    quantity,
    amount: Number(purchase.amount),
    reference: purchase.reference,
    exp: Date.now() + 30 * 60 * 1000
  })).toString("base64url");
  const signature = crypto.createHmac("sha256", PAYSTACK_SECRET_KEY).update(payload).digest("base64url");
  return "cmp_media_" + payload + "." + signature;
}
function mediaCookie(token) {
  return "complant_media=" + encodeURIComponent(token) + "; Path=/; Max-Age=1800; HttpOnly; Secure; SameSite=Lax";
}
function mediaSessionFromRequest(req) {
  const entry = String(req.headers.cookie || "").split(";").map(x => x.trim()).find(x => x.startsWith("complant_media="));
  if (!entry) return "";
  try { return decodeURIComponent(entry.slice("complant_media=".length)); } catch (_) { return ""; }
}
function verifyMediaSession(token) {
  if (!PAYSTACK_SECRET_KEY || typeof token !== "string" || !token.startsWith("cmp_media_")) return null;
  const parts = token.slice("cmp_media_".length).split(".");
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac("sha256", PAYSTACK_SECRET_KEY).update(parts[0]).digest();
  const actual = Buffer.from(parts[1], "base64url");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (!payload.email || !payload.reference || !["image", "video"].includes(payload.mediaType) || !Number.isInteger(Number(payload.quantity)) || Number(payload.quantity) < 1 || Number(payload.quantity) > 4 || Number(payload.amount) !== MEDIA_PRICE_AMOUNT * Number(payload.quantity) || Number(payload.exp) <= Date.now()) return null;
    return payload;
  } catch (_) { return null; }
}
async function restoreMediaPayment(reference) {
  if (!paymentPool || !reference) return;
  await paymentPool.query(
    "UPDATE complant_payments SET status = 'success' WHERE reference = $1 AND plan_id IN ('media_image', 'media_video') AND status IN ('processing', 'used')",
    [reference]
  );
}

function cleanMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1) throw new Error("Send at least one chat message.");
  const valid = messages.map(m => {
    const role = m && (m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : "");
    if (!role || typeof m.content !== "string") throw new Error("Each message needs a user or assistant role and text content.");
    return { role, content: m.content.slice(-14000) };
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
  const analysisNote = body.analysis === true ? " Analysis mode is enabled. Act as a careful data analyst. Analyze any attached CSV, JSON, or text data; explain the dataset structure, key trends, meaningful comparisons, outliers, missing values, and limitations. Use supplied calculated statistics accurately, show formulas or concise calculation steps when useful, distinguish observed facts from interpretations, and never invent data or claim to have run tools that were not used. Recommend suitable charts or next analyses when helpful. If no data was attached, explain what data would be needed." : "";
  const payload = { model: AI_MODEL, messages: [{ role: "system", content: SYSTEM_PROMPT + profileNote + thinkNote + analysisNote }].concat(messages), stream: forceStream || Boolean(body.stream) };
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

async function submitMedia(type, body, res, requestIp, req) {
  if (!FAL_KEY) return sendJson(res, 503, { error: "Image and video creation need a FAL_KEY. Add it to the Render environment settings." });
  let prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) return sendJson(res, 400, { error: "Enter a description first." });
  const isOwner = verifyOwnerSession(ownerTokenFromRequest(req));
  const count = type === "image" ? Number(body.count || 1) : 1;
  if (type === "image" && (!Number.isInteger(count) || count < 1 || count > 4)) return sendJson(res, 400, { error: "Choose between 1 and 4 images." });
  const expectedAmount = MEDIA_PRICE_AMOUNT * count;

  // Validate and assemble the provider request before claiming a customer's one-use payment.
  let model;
  let input;
  if (type === "video") {
    model = FAL_VIDEO_MODEL;
    input = { prompt };
    const duration = Number(body.duration);
    input.duration = [3, 5, 10, 15, 20].includes(duration) ? duration : 5;
    input.aspect_ratio = ["16:9", "9:16", "1:1"].includes(body.aspect_ratio) ? body.aspect_ratio : "16:9";
  } else {
    const imageSize = ["square_hd", "square", "portrait_4_3", "portrait_16_9", "landscape_4_3", "landscape_16_9"].includes(body.image_size) ? body.image_size : "square_hd";
    const negativePrompt = typeof body.negative_prompt === "string" ? body.negative_prompt.trim().slice(0, 500) : "";
    if (body.image_mode === "edit") {
      prompt = prompt.slice(0, 2000);
      const reference = typeof body.reference_image === "string" ? body.reference_image : "";
      const match = reference.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
      if (!match) return sendJson(res, 400, { error: "Upload a JPG, PNG or WebP reference image before editing." });
      const imageBytes = Buffer.from(match[2], "base64");
      if (imageBytes.length < 1 || imageBytes.length > 2 * 1024 * 1024) return sendJson(res, 413, { error: "Reference images must be 2 MB or smaller." });
      model = "wan/v2.6/image-to-image";
      input = {
        prompt,
        image_urls: [reference],
        image_size: imageSize,
        num_images: count,
        enable_prompt_expansion: body.prompt_expansion !== false,
        enable_safety_checker: true
      };
      if (negativePrompt) input.negative_prompt = negativePrompt;
    } else {
      model = body.image_model === "quality" ? "fal-ai/flux-pro/v1.1" : FAL_IMAGE_MODEL;
      input = { prompt, image_size: imageSize, num_images: count };
      if (body.image_model === "quality") input.enhance_prompt = body.prompt_expansion !== false;
    }
  }

  let paymentReference = null;
  if (!isOwner) {
    if (!paymentPool) return sendJson(res, 503, { error: "Customer media payments need DATABASE_URL configured in Render." });
    const mediaSession = verifyMediaSession(mediaSessionFromRequest(req));
    if (!mediaSession || mediaSession.mediaType !== type || Number(mediaSession.quantity) !== count || Number(mediaSession.amount) !== expectedAmount) {
      return sendJson(res, 402, { error: "Customer generation costs GH₵9.50 per image or video. Complete Paystack checkout for the selected quantity to continue.", payment_required: true, amount: expectedAmount, currency: "GHS", quantity: count });
    }
    if (!rate("media:" + requestIp, 4, 600000)) return sendJson(res, 429, { error: "Please wait before starting another media generation." });
    try {
      const claimed = await paymentPool.query(
        "UPDATE complant_payments SET status = 'processing' WHERE reference = $1 AND customer_email = $2 AND plan_id = $3 AND amount = $4 AND currency = 'GHS' AND status = 'success' RETURNING reference",
        [mediaSession.reference, mediaSession.email, "media_" + type, expectedAmount]
      );
      if (!claimed.rows.length) {
        return sendJson(res, 402, { error: "This media payment has already been used or expired. Complete a new checkout to continue.", payment_required: true, amount: expectedAmount, currency: "GHS", quantity: count });
      }
      paymentReference = mediaSession.reference;
    } catch (error) {
      return sendJson(res, 503, { error: error.message || "Could not verify your media payment." });
    }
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
    if (paymentReference) await restoreMediaPayment(paymentReference).catch(() => {});
    return sendJson(res, 502, { error: "Could not reach the media generation service. Your media payment has been released for another attempt." });
  }
  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    if (paymentReference) await restoreMediaPayment(paymentReference).catch(() => {});
    return sendJson(res, upstream.status, { error: "Media generation could not start.", details: data.detail || data.error || data.message || JSON.stringify(data).slice(0, 500) });
  }
  if (!data.request_id || !data.status_url || !data.response_url) {
    if (paymentReference) await restoreMediaPayment(paymentReference).catch(() => {});
    return sendJson(res, 502, { error: "The media service returned an incomplete job." });
  }
  mediaJobs.set(data.request_id, { type, model, status_url: data.status_url, response_url: data.response_url, created: Date.now(), paymentReference, count });
  return sendJson(res, 202, { request_id: data.request_id, status: "IN_QUEUE", type, count, model });
}
async function mediaStatus(req, res, url) {
  const id = url.searchParams.get("id") || "";
  const job = mediaJobs.get(id);
  if (!job) return sendJson(res, 404, { error: "This generation job was not found. Start a new one." });
  if (Date.now() - job.created > 30 * 60 * 1000) { if (job.paymentReference) await restoreMediaPayment(job.paymentReference).catch(() => {}); mediaJobs.delete(id); return sendJson(res, 410, { error: "This generation job has expired. Start a new one." }); }
  let statusResponse, statusData;
  try {
    statusResponse = await fetch(job.status_url, { headers: { "Authorization": "Key " + FAL_KEY }, signal: AbortSignal.timeout(20000) });
    statusData = await statusResponse.json();
  } catch (_) { return sendJson(res, 502, { error: "Could not check generation progress. Try again." }); }
  if (!statusResponse.ok) return sendJson(res, 502, { error: "Could not check generation progress." });
  if (statusData.status !== "COMPLETED") {
    if (statusData.status === "FAILED") { if (job.paymentReference) await restoreMediaPayment(job.paymentReference).catch(() => {}); mediaJobs.delete(id); return sendJson(res, 502, { error: statusData.error || "Generation failed. Your media payment has been released for another attempt." }); }
    return sendJson(res, 200, { status: statusData.status || "IN_PROGRESS", type: job.type });
  }
  let resultResponse, result;
  try {
    resultResponse = await fetch(job.response_url, { headers: { "Authorization": "Key " + FAL_KEY }, signal: AbortSignal.timeout(20000) });
    result = await resultResponse.json();
  } catch (_) { return sendJson(res, 502, { error: "The generation finished, but its result could not be downloaded." }); }
  if (!resultResponse.ok) return sendJson(res, 502, { error: "The generation finished, but its result could not be retrieved." });
  const mediaUrls = job.type === "video"
    ? (result.video && result.video.url ? [result.video.url] : [])
    : (Array.isArray(result.images) ? result.images.map(image => image && image.url).filter(Boolean) : []);
  if (!mediaUrls.length) return sendJson(res, 502, { error: "The service completed but did not return a media file." });
  mediaJobs.delete(id);
  if (job.paymentReference && paymentPool) {
    await paymentPool.query("UPDATE complant_payments SET status = 'used' WHERE reference = $1 AND status = 'processing'", [job.paymentReference]).catch(() => {});
  }
  return sendJson(res, 200, { status: "COMPLETED", type: job.type, media_url: mediaUrls[0], media_urls: mediaUrls });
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
  if (req.method === "POST" && pathname === "/api/wifi/qr") {
    if (!rate("wifi-qr:" + ip(req), 20, 60 * 60 * 1000)) return sendJson(res, 429, { error: "You have reached the Wi-Fi QR creation limit. Please try again later." });
    let body; try { body = await readJson(req, 4000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    const ssid = String(body.ssid || "").trim();
    const security = body.security === "open" ? "open" : "WPA";
    const password = String(body.password || "");
    if (!ssid || Buffer.byteLength(ssid, "utf8") > 32) return sendJson(res, 400, { error: "Enter the exact Wi-Fi name (SSID), up to 32 bytes." });
    if (security === "WPA" && (password.length < 8 || password.length > 63)) return sendJson(res, 400, { error: "For a WPA/WPA2/WPA3 personal network, enter its current password (8–63 characters)." });
    if (security === "open" && password) return sendJson(res, 400, { error: "An open network does not use a password." });
    const escapeWifi = value => String(value).replace(/([\\\\;,:"])/g, "\\\\$1");
    const wifiPayload = security === "open"
      ? "WIFI:T:nopass;S:" + escapeWifi(ssid) + ";;"
      : "WIFI:T:WPA;S:" + escapeWifi(ssid) + ";P:" + escapeWifi(password) + ";;";
    try {
      const qr = await QRCode.toDataURL(wifiPayload, { errorCorrectionLevel: "M", type: "image/png", width: 360, margin: 2 });
      return sendJson(res, 200, { qr, ssid, security, note: "Generated in memory only. Complant AI does not save the Wi-Fi password." });
    } catch (_) {
      return sendJson(res, 500, { error: "Could not create the Wi-Fi QR code." });
    }
  }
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
  if (req.method === "GET" && pathname === "/api/status") return sendJson(res, 200, { name: "Complant AI", ready: Boolean(PROVIDER_KEY), apiKeysEnabled: Boolean(KEY_SECRET), model: AI_MODEL, mediaReady: Boolean(FAL_KEY), paymentsReady: Boolean(PAYSTACK_SECRET_KEY && paymentPool) });
  if (req.method === "POST" && pathname === "/api/keys") {
    if (!KEY_SECRET) return sendJson(res, 503, { error: "Add an AI provider key to Render before creating API keys." });
    if (!rate("keys:" + ip(req), 3, 86400000)) return sendJson(res, 429, { error: "You can create up to 3 keys per day from this connection." });
    let body; try { body = await readJson(req, 5000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return sendJson(res, 201, { key: createKey(body.name), expiresInDays: 365, warning: "Copy this key now. It is shown once and cannot be individually revoked without an account." });
  }
  if (req.method === "POST" && pathname === "/api/media/payment/initialize") {
    if (!FAL_KEY) return sendJson(res, 503, { error: "Image and video creation are not ready. Add FAL_KEY in Render before taking customer payments." });
    if (!PAYSTACK_SECRET_KEY) return sendJson(res, 503, { error: "Customer media payments are not configured. Add PAYSTACK_SECRET_KEY in Render." });
    if (!paymentPool) return sendJson(res, 503, { error: "Customer media payments need DATABASE_URL configured in Render." });
    if (verifyOwnerSession(ownerTokenFromRequest(req))) return sendJson(res, 403, { error: "Verified owner media generation is free. No payment is needed." });
    if (!rate("media-payment-init:" + ip(req), 8, 10 * 60 * 1000)) return sendJson(res, 429, { error: "Too many checkout attempts. Please try again later." });
    let body; try { body = await readJson(req, 6000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    const email = String(body.email || "").trim().toLowerCase();
    const mediaType = String(body.mediaType || "").trim().toLowerCase();
    const quantity = mediaType === "image" ? Number(body.count || 1) : 1;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return sendJson(res, 400, { error: "Enter a valid email address for your payment receipt." });
    if (!["image", "video"].includes(mediaType)) return sendJson(res, 400, { error: "Choose image or video generation." });
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 4) return sendJson(res, 400, { error: "Choose between 1 and 4 images." });
    const amount = MEDIA_PRICE_AMOUNT * quantity;
    try {
      await ensurePaymentsTable();
      const reference = "cmp-media-" + Date.now() + "-" + crypto.randomBytes(8).toString("hex");
      await paymentPool.query(
        "INSERT INTO complant_payments (reference, customer_email, plan_id, amount, currency, status) VALUES ($1, $2, $3, $4, 'GHS', 'pending')",
        [reference, email, "media_" + mediaType, amount]
      );
      const response = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: { "Authorization": "Bearer " + PAYSTACK_SECRET_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          amount,
          currency: "GHS",
          reference,
          callback_url: PUBLIC_APP_URL + "/api/payments/callback",
          metadata: { product: "Complant AI media generation", media_type: mediaType, quantity, price_per_image_ghs: "9.50", total_ghs: (amount / 100).toFixed(2) }
        }),
        signal: AbortSignal.timeout(30000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.status || !result.data || !result.data.authorization_url) {
        await paymentPool.query("UPDATE complant_payments SET status = 'failed' WHERE reference = $1", [reference]);
        return sendJson(res, 502, { error: "Paystack could not start media checkout. Check your Paystack account and try again." });
      }
      return sendJson(res, 200, { authorization_url: result.data.authorization_url, reference, mediaType, quantity, amount, currency: "GHS" });
    } catch (error) {
      return sendJson(res, 503, { error: error.message || "Could not prepare media checkout." });
    }
  }
  if (req.method === "POST" && pathname === "/api/media/image") {
    let body; try { body = await readJson(req, 9 * 1024 * 1024); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return submitMedia("image", body, res, ip(req), req);
  }
  if (req.method === "POST" && pathname === "/api/media/video") {
    let body; try { body = await readJson(req, 10000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    return submitMedia("video", body, res, ip(req), req);
  }
  if (req.method === "GET" && pathname === "/api/media/status") return mediaStatus(req, res, new URL(req.url, "http://localhost"));

  if (req.method === "POST" && pathname === "/api/birthday-check") {
    if (!BIRTHDAY_CRON_SECRET || !safeEqualText(req.headers["x-birthday-cron-secret"], BIRTHDAY_CRON_SECRET)) return sendJson(res, 401, { error: "Not authorized." });
    await sendDueBirthdayEmails();
    return sendJson(res, 200, { checked: true });
  }
  if (req.method === "POST" && pathname === "/api/birthday-profile") {
    if (!rate("birthday-profile:" + ip(req), 8, 60 * 60 * 1000)) return sendJson(res, 429, { error: "Please wait before trying again." });
    if (!paymentPool) return sendJson(res, 503, { error: "Birthday reminders need DATABASE_URL configured in Render." });
    let body; try { body = await readJson(req, 4000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    const email = String(body.email || "").trim().toLowerCase();
    const birthday = String(body.birthday || "").trim();
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email) || email.length > 254) return sendJson(res, 400, { error: "Enter a valid email address." });
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(birthday) || Number.isNaN(Date.parse(birthday)) || new Date(birthday).toISOString().slice(0,10) !== birthday) return sendJson(res, 400, { error: "Enter a valid birthday." });
    if (body.consent !== true) return sendJson(res, 400, { error: "Please agree before saving your details." });
    try {
      await ensureBirthdayTable();
      await paymentPool.query(
        "INSERT INTO complant_birthday_profiles (email, birthday, consent) VALUES ($1, $2, TRUE) ON CONFLICT (email) DO UPDATE SET birthday = EXCLUDED.birthday, consent = TRUE, updated_at = NOW()",
        [email, birthday]
      );
      return sendJson(res, 200, { saved: true, message: "Your birthday is saved. Complant AI will send a birthday wish by email." });
    } catch (error) { return sendJson(res, 503, { error: error.message || "Could not save your birthday details." }); }
  }
  if (req.method === "POST" && pathname === "/api/birthday-unsubscribe") {
    let body; try { body = await readJson(req, 2000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    const email = String(body.email || "").trim().toLowerCase();
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return sendJson(res, 400, { error: "Enter the email address used for birthday wishes." });
    try {
      await ensureBirthdayTable();
      await paymentPool.query("DELETE FROM complant_birthday_profiles WHERE email = $1", [email]);
      return sendJson(res, 200, { removed: true, message: "Your birthday details have been removed." });
    } catch (error) { return sendJson(res, 503, { error: "Could not remove your birthday details." }); }
  }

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

  if (req.method === "POST" && pathname === "/api/payments/initialize") {
    if (!PAYSTACK_SECRET_KEY) return sendJson(res, 503, { error: "Customer payments are not configured yet. Add PAYSTACK_SECRET_KEY in Render." });
    if (!paymentPool) return sendJson(res, 503, { error: "Customer payments need DATABASE_URL in Render so paid upgrades can be saved safely." });
    if (verifyOwnerSession(ownerTokenFromRequest(req))) return sendJson(res, 403, { error: "Owner upgrades are complimentary. No payment is needed." });
    if (!rate("payment-init:" + ip(req), 8, 10 * 60 * 1000)) return sendJson(res, 429, { error: "Too many checkout attempts. Please try again later." });
    let body;
    try { body = await readJson(req, 6000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    const email = String(body.email || "").trim().toLowerCase();
    const planId = String(body.planId || "").trim().toLowerCase();
    const plan = PAYMENT_PLANS[planId];
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return sendJson(res, 400, { error: "Enter a valid email address for your payment receipt." });
    if (!plan) return sendJson(res, 400, { error: "Choose a valid paid plan." });
    try {
      await ensurePaymentsTable();
      const reference = "cmp-" + Date.now() + "-" + crypto.randomBytes(8).toString("hex");
      await paymentPool.query(
        "INSERT INTO complant_payments (reference, customer_email, plan_id, amount, currency, status) VALUES ($1, $2, $3, $4, 'GHS', 'pending')",
        [reference, email, planId, plan.amount]
      );
      const payload = {
        email: email,
        amount: plan.amount,
        currency: "GHS",
        reference: reference,
        callback_url: PUBLIC_APP_URL + "/api/payments/callback",
        metadata: {
          product: "Complant AI upgrade",
          plan_id: planId,
          plan_name: plan.name
        }
      };
      const response = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: { "Authorization": "Bearer " + PAYSTACK_SECRET_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.status || !result.data || !result.data.authorization_url) {
        await paymentPool.query("UPDATE complant_payments SET status = 'failed' WHERE reference = $1", [reference]);
        return sendJson(res, 502, { error: "Paystack could not start checkout. Check your Paystack account and try again." });
      }
      return sendJson(res, 200, {
        authorization_url: result.data.authorization_url,
        reference: reference,
        plan: plan.name,
        amount: plan.amount,
        currency: "GHS"
      });
    } catch (error) {
      return sendJson(res, 503, { error: error.message || "Could not prepare checkout." });
    }
  }
  if (req.method === "GET" && pathname === "/api/payments/callback") {
    const url = new URL(req.url, PUBLIC_APP_URL);
    const reference = String(url.searchParams.get("reference") || url.searchParams.get("trxref") || "").trim();
    if (!reference || reference.length > 100) {
      res.writeHead(303, { "Location": "/?payment=failed", "Cache-Control": "no-store" });
      return res.end();
    }
    try {
      const purchase = await confirmAndRecordPayment(reference);
      if (purchase.plan_id === "media_image" || purchase.plan_id === "media_video") {
        const mediaType = purchase.plan_id === "media_image" ? "image" : "video";
        const token = createMediaSession(purchase);
        res.writeHead(303, {
          "Location": "/?payment=success&media=" + mediaType,
          "Set-Cookie": mediaCookie(token),
          "Cache-Control": "no-store"
        });
        return res.end();
      }
      const token = createPaidSession(purchase);
      res.writeHead(303, {
        "Location": "/?payment=success",
        "Set-Cookie": paidCookie(token),
        "Cache-Control": "no-store"
      });
      return res.end();
    } catch (_) {
      res.writeHead(303, { "Location": "/?payment=failed", "Cache-Control": "no-store" });
      return res.end();
    }
  }
  if (req.method === "POST" && pathname === "/api/paystack/webhook") {
    if (!PAYSTACK_SECRET_KEY) return sendJson(res, 503, { error: "Webhook is not configured." });
    let raw;
    try { raw = await readRaw(req, 500000); } catch (e) { return sendJson(res, 400, { error: e.message }); }
    const signature = String(req.headers["x-paystack-signature"] || "");
    const expected = crypto.createHmac("sha512", PAYSTACK_SECRET_KEY).update(raw).digest("hex");
    if (!safeEqualText(signature, expected)) return sendJson(res, 401, { error: "Invalid Paystack signature." });
    let event;
    try { event = JSON.parse(raw.toString("utf8")); } catch (_) { return sendJson(res, 400, { error: "Invalid webhook JSON." }); }
    if (event.event === "charge.success" && event.data && event.data.reference) {
      try { await confirmAndRecordPayment(String(event.data.reference)); }
      catch (error) { return sendJson(res, 400, { error: error.message || "Payment verification failed." }); }
    }
    return sendJson(res, 200, { received: true });
  }
  if (req.method === "GET" && pathname === "/api/payments/me") {
    const session = verifyPaidSession(paidSessionFromRequest(req));
    if (!session) return sendJson(res, 200, { active: false });
    try {
      const purchase = await findPayment(session.reference);
      if (!purchase || purchase.status !== "success" || purchase.customer_email !== session.email || purchase.plan_id !== session.planId) {
        return sendJson(res, 200, { active: false });
      }
      return sendJson(res, 200, {
        active: true,
        email: purchase.customer_email,
        planId: purchase.plan_id,
        plan: PAYMENT_PLANS[purchase.plan_id].name
      });
    } catch (error) {
      return sendJson(res, 503, { error: error.message || "Could not check your purchase." });
    }
  }

  if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "API route not found." });
  if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "Method not allowed." });
  return staticFile(res, pathname);
});
server.listen(PORT, "0.0.0.0", () => { console.log("Complant AI is running on port " + PORT); sendDueBirthdayEmails(); setInterval(sendDueBirthdayEmails, 60 * 60 * 1000).unref(); });
