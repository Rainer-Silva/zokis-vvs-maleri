// Zokis VVS & Måleri — static site + inquiry API + password-protected admin inbox
"use strict";

const express = require("express");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 80;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const DATA_FILE = path.join(DATA_DIR, "inquiries.json");
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days
const COOKIE = "zokis_admin";

const SERVICES = ["VVS", "Måleri", "Snickeri & montering", "Renovering", "Annat"];
const STATUSES = ["ny", "kontaktad", "klar"];

// ---------- storage (atomic JSON file) ----------
fs.mkdirSync(DATA_DIR, { recursive: true });

function readAll() {
  try {
    const raw = fs.readFileSync(DATA_FILE, "utf8");
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    if (err.code !== "ENOENT") console.error("[data] could not read inquiries:", err.message);
    return [];
  }
}

let writeChain = Promise.resolve();
function mutate(fn) {
  // Serialize writes so concurrent requests never clobber each other.
  const run = writeChain.then(async () => {
    const list = readAll();
    const result = fn(list);
    const tmp = DATA_FILE + "." + process.pid + "." + Date.now() + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(list, null, 2), "utf8");
    await fsp.rename(tmp, DATA_FILE);
    return result;
  });
  writeChain = run.catch(() => {});
  return run;
}

// ---------- helpers ----------
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
const phoneOk = (v) => v.replace(/\D/g, "").length >= 6 && /^[+\d\s()\-./]+$/.test(v);

function clientIp(req) {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const ip = clientIp(req);
    const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      res.set("Retry-After", String(Math.ceil((windowMs - (now - arr[0])) / 1000)));
      return res.status(429).json({ ok: false, error: "För många försök. Vänta en stund och försök igen." });
    }
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    }
    next();
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtStockholm(iso) {
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  } catch (_) {
    return iso;
  }
}

// ---------- email notifications ----------
function emailMode() {
  if (process.env.RESEND_API_KEY && process.env.NOTIFY_EMAIL) return "resend";
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.NOTIFY_EMAIL) return "smtp";
  return "none";
}

function buildEmail(inq) {
  const rows = [
    ["Tjänster", inq.services.join(", ")],
    ["Namn", inq.name],
    ["Telefon", inq.phone || "–"],
    ["E-post", inq.email || "–"],
    ["Ort", inq.city || "–"],
    ["Mottagen", fmtStockholm(inq.createdAt)],
  ];
  const subject = "Ny förfrågan: " + inq.services.join(", ") + " – " + inq.name;
  const text =
    "Ny förfrågan via webbplatsen\n\n" +
    rows.map(([k, v]) => k + ": " + v).join("\n") +
    "\n\nBeskrivning:\n" + inq.message + "\n";
  const html =
    '<div style="font-family:Inter,Arial,sans-serif;color:#0f172a;max-width:560px">' +
    '<h2 style="color:#0369a1;margin:0 0 12px">Ny förfrågan – Zokis VVS &amp; Måleri</h2>' +
    '<table style="border-collapse:collapse;width:100%">' +
    rows.map(([k, v]) => '<tr><td style="padding:6px 10px;color:#475569;border-bottom:1px solid #e2e8f0;white-space:nowrap">' + escapeHtml(k) + '</td><td style="padding:6px 10px;border-bottom:1px solid #e2e8f0">' + escapeHtml(v) + "</td></tr>").join("") +
    "</table>" +
    '<p style="margin:16px 0 6px;color:#475569">Beskrivning:</p>' +
    '<div style="white-space:pre-wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px">' + escapeHtml(inq.message) + "</div>" +
    "</div>";
  return { subject, text, html };
}

async function sendNotification(inq) {
  const mode = emailMode();
  if (mode === "none") return false;
  const { subject, text, html } = buildEmail(inq);
  const to = process.env.NOTIFY_EMAIL;
  const replyTo = inq.email || undefined;
  try {
    if (mode === "resend") {
      const from = process.env.NOTIFY_FROM || "Zokis VVS & Måleri <onboarding@resend.dev>";
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        console.error("[email] Resend failed:", res.status, (await res.text()).slice(0, 300));
        return false;
      }
      return true;
    }
    const nodemailer = require("nodemailer");
    const port = Number(process.env.SMTP_PORT) || 587;
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 10000,
    });
    await transport.sendMail({
      from: process.env.NOTIFY_FROM || process.env.SMTP_USER,
      to,
      subject,
      text,
      html,
      ...(replyTo ? { replyTo } : {}),
    });
    return true;
  } catch (err) {
    console.error("[email] notification failed:", err.message);
    return false;
  }
}

// ---------- admin auth (signed HttpOnly cookie) ----------
function sessionSecret() {
  return crypto.createHash("sha256").update("zokis-admin-session:" + ADMIN_PASSWORD).digest();
}

function signSession() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + SESSION_TTL_MS, n: crypto.randomBytes(8).toString("hex") })).toString("base64url");
  const sig = crypto.createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
  return payload + "." + sig;
}

function verifySession(token) {
  if (!ADMIN_PASSWORD || typeof token !== "string") return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = crypto.createHmac("sha256", sessionSecret()).update(payload).digest();
  let given;
  try { given = Buffer.from(sig, "base64url"); } catch (_) { return false; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof data.exp === "number" && data.exp > Date.now();
  } catch (_) {
    return false;
  }
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || "";
  header.split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function isSecure(req) {
  return req.secure || req.headers["x-forwarded-proto"] === "https";
}

function passwordMatches(given) {
  if (!ADMIN_PASSWORD || typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function requireAdmin(req, res, next) {
  if (!ADMIN_PASSWORD) return res.status(503).json({ ok: false, error: "ADMIN_PASSWORD saknas." });
  if (!verifySession(parseCookies(req)[COOKIE])) return res.status(401).json({ ok: false, error: "Inte inloggad." });
  next();
}

// ---------- app ----------
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.get("/health", (req, res) => res.json({ ok: true }));

// Public inquiry submission
app.post("/api/inquiries", rateLimiter(10, 15 * 60 * 1000), async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};

  // Honeypot: pretend success, store nothing.
  if (str(body.website, 200)) return res.json({ ok: true });

  const name = str(body.name, 120);
  const phone = str(body.phone, 40);
  const email = str(body.email, 160);
  const city = str(body.city, 80);
  const message = str(body.message, 3000);
  const services = Array.isArray(body.services) ? [...new Set(body.services.filter((s) => SERVICES.includes(s)))] : [];

  if (services.length === 0) return res.status(400).json({ ok: false, error: "Välj minst en tjänst." });
  if (name.length < 2) return res.status(400).json({ ok: false, error: "Skriv ditt namn." });
  if (!phone && !email) return res.status(400).json({ ok: false, error: "Fyll i telefonnummer eller e-postadress så att Zoki kan nå dig." });
  if (phone && !phoneOk(phone)) return res.status(400).json({ ok: false, error: "Kontrollera telefonnumret." });
  if (email && !emailOk(email)) return res.status(400).json({ ok: false, error: "Kontrollera e-postadressen." });
  if (message.length < 5) return res.status(400).json({ ok: false, error: "Beskriv kort vad du behöver hjälp med." });

  const inquiry = {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    status: "ny",
    services,
    name,
    phone,
    email,
    city,
    message,
    note: "",
    emailSent: false,
  };

  try {
    await mutate((list) => { list.unshift(inquiry); });
  } catch (err) {
    console.error("[data] could not save inquiry:", err.message);
    return res.status(500).json({ ok: false, error: "Kunde inte spara förfrågan." });
  }

  const emailSent = await sendNotification(inquiry);
  if (emailSent) {
    try { await mutate((list) => { const it = list.find((x) => x.id === inquiry.id); if (it) it.emailSent = true; }); } catch (_) {}
  } else if (emailMode() === "none") {
    console.log("[email] No email provider configured (RESEND_API_KEY or SMTP_*). Inquiry " + inquiry.id + " saved to /admin only.");
  }

  res.status(201).json({ ok: true, id: inquiry.id });
});

// Admin auth
app.post("/api/admin/login", rateLimiter(8, 15 * 60 * 1000), (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ ok: false, error: "Admin är inte konfigurerad. Sätt ADMIN_PASSWORD i Railway." });
  const password = req.body && req.body.password;
  if (!passwordMatches(password)) return res.status(401).json({ ok: false, error: "Fel lösenord." });
  res.cookie(COOKIE, signSession(), {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure(req),
    path: "/",
    maxAge: SESSION_TTL_MS,
  });
  res.json({ ok: true });
});

app.post("/api/admin/logout", (req, res) => {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: "lax", secure: isSecure(req), path: "/" });
  res.json({ ok: true });
});

app.get("/api/admin/session", (req, res) => {
  res.json({ ok: true, configured: Boolean(ADMIN_PASSWORD), authenticated: verifySession(parseCookies(req)[COOKIE]) });
});

app.get("/api/admin/inquiries", requireAdmin, (req, res) => {
  const list = readAll().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, inquiries: list, emailMode: emailMode() });
});

app.patch("/api/admin/inquiries/:id", requireAdmin, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (body.status !== undefined && !STATUSES.includes(body.status)) {
    return res.status(400).json({ ok: false, error: "Ogiltig status." });
  }
  const updated = await mutate((list) => {
    const it = list.find((x) => x.id === req.params.id);
    if (!it) return null;
    if (body.status !== undefined) it.status = body.status;
    if (body.note !== undefined) it.note = str(body.note, 1000);
    it.updatedAt = new Date().toISOString();
    return it;
  });
  if (!updated) return res.status(404).json({ ok: false, error: "Förfrågan hittades inte." });
  res.json({ ok: true, inquiry: updated });
});

app.delete("/api/admin/inquiries/:id", requireAdmin, async (req, res) => {
  const removed = await mutate((list) => {
    const i = list.findIndex((x) => x.id === req.params.id);
    if (i < 0) return false;
    list.splice(i, 1);
    return true;
  });
  if (!removed) return res.status(404).json({ ok: false, error: "Förfrågan hittades inte." });
  res.json({ ok: true });
});

// ---------- Faktura: settings, invoices, PDF, email ----------
const faktura = require("./invoice");
const fstore = faktura.createStore(DATA_DIR);
const cryptoId = () => crypto.randomUUID();

function invoiceMailMode() {
  if (process.env.RESEND_API_KEY) return "resend";
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return "smtp";
  return "none";
}

async function sendInvoiceEmail(inv, pdf, settings) {
  const mode = invoiceMailMode();
  const to = inv.customer.email;
  const filename = "Faktura-" + inv.invoiceNumber + ".pdf";
  const example = faktura.isExample(settings);
  const subject = (example ? "[EXEMPEL] " : "") + "Faktura " + inv.invoiceNumber + " från " + settings.companyName.replace(/\s*\(EXEMPEL\)/i, "");
  const amount = faktura.formatSek(inv.totals.toPayOre).replace(/\u00a0/g, " ");
  const text =
    "Hej " + inv.customer.name + ",\n\n" +
    "Tack för att du anlitade oss! Bifogat finns faktura " + inv.invoiceNumber + ".\n\n" +
    "Att betala: " + amount + "\n" +
    "Förfallodatum: " + inv.dueDate + "\n" +
    "Bankgiro: " + settings.bankgiro + "\n" +
    "Swish: " + settings.swish + "\n" +
    "OCR / Referens: " + (inv.reference || inv.invoiceNumber) + "\n\n" +
    (example ? settings.footerNote + "\n\n" : "") +
    "Vänliga hälsningar\n" + (settings.contactPerson || settings.companyName) + "\n" + settings.companyName + "\n";
  const html =
    '<div style="font-family:Inter,Arial,sans-serif;color:#0f172a;max-width:560px">' +
    (example ? '<p style="background:#fef3c7;color:#92400e;padding:8px 12px;border-radius:8px;font-weight:600">EXEMPELFAKTURA – företagsuppgifterna är inte verkliga ännu.</p>' : "") +
    "<p>Hej " + escapeHtml(inv.customer.name) + ",</p>" +
    "<p>Tack för att du anlitade oss! Bifogat finns faktura <strong>" + escapeHtml(inv.invoiceNumber) + "</strong>.</p>" +
    '<table style="border-collapse:collapse">' +
    [["Att betala", amount], ["Förfallodatum", inv.dueDate], ["Bankgiro", settings.bankgiro], ["Swish", settings.swish], ["OCR / Referens", inv.reference || inv.invoiceNumber]]
      .map(([k, v]) => '<tr><td style="padding:4px 12px 4px 0;color:#475569">' + escapeHtml(k) + '</td><td style="padding:4px 0"><strong>' + escapeHtml(v) + "</strong></td></tr>").join("") +
    "</table>" +
    '<p style="margin-top:18px">Vänliga hälsningar<br>' + escapeHtml(settings.contactPerson || "") + "<br>" + escapeHtml(settings.companyName) + "</p></div>";

  if (mode === "resend") {
    const from = process.env.NOTIFY_FROM || "Zokis VVS & Måleri <onboarding@resend.dev>";
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to: [to], subject, html, text,
        ...(settings.email ? { reply_to: settings.email } : {}),
        attachments: [{ filename, content: pdf.toString("base64") }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error("Resend " + res.status + ": " + (await res.text()).slice(0, 200));
    return;
  }
  const nodemailer = require("nodemailer");
  const port = Number(process.env.SMTP_PORT) || 587;
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === "true" : port === 465,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    connectionTimeout: 10000,
  });
  await transport.sendMail({
    from: process.env.NOTIFY_FROM || process.env.SMTP_USER,
    to,
    subject,
    text,
    html,
    ...(settings.email ? { replyTo: settings.email } : {}),
    attachments: [{ filename, content: pdf, contentType: "application/pdf" }],
  });
}

app.get("/api/admin/settings", requireAdmin, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, settings: fstore.getSettings(), invoiceMailMode: invoiceMailMode() });
});

app.put("/api/admin/settings", requireAdmin, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const v = faktura.validateSettings(body);
  if (v.error) return res.status(400).json({ ok: false, error: v.error });
  const settings = await fstore.saveSettings(v.value);
  res.json({ ok: true, settings });
});

app.get("/api/admin/invoices", requireAdmin, (req, res) => {
  const list = fstore.listInvoices().slice().sort((a, b) => String(b.invoiceNumber).localeCompare(String(a.invoiceNumber)));
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, invoices: list, invoiceMailMode: invoiceMailMode(), today: faktura.stockholmToday(), settings: fstore.getSettings() });
});

app.post("/api/admin/invoices", requireAdmin, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const settings = fstore.getSettings();
  const v = faktura.validateInvoice(body, settings, null);
  if (v.error) return res.status(400).json({ ok: false, error: v.error });
  const now = new Date().toISOString();
  const inv = await fstore.createInvoice((data) => {
    const year = v.value.invoiceDate.slice(0, 4);
    return Object.assign({ id: cryptoId(), invoiceNumber: faktura.nextInvoiceNumber(data, year), status: "utkast", createdAt: now, updatedAt: now, sentAt: null, sentTo: null }, v.value);
  });
  res.status(201).json({ ok: true, invoice: inv });
});

app.patch("/api/admin/invoices/:id", requireAdmin, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (body.status !== undefined && !faktura.INVOICE_STATUSES.includes(body.status)) {
    return res.status(400).json({ ok: false, error: "Ogiltig status." });
  }
  const contentKeys = ["customer", "invoiceDate", "paymentDays", "reference", "notes", "rotEnabled", "rotPersons", "items"];
  const wantsEdit = contentKeys.some((k) => body[k] !== undefined);
  const settings = fstore.getSettings();
  let validationError = null;
  const updated = await fstore.updateInvoice(req.params.id, (inv) => {
    if (wantsEdit) {
      if (inv.status !== "utkast" && body.forceEdit !== true) {
        validationError = "Endast utkast kan ändras. Byt status till Utkast först.";
        return { error: true };
      }
      const v = faktura.validateInvoice(body, settings, inv);
      if (v.error) { validationError = v.error; return { error: true }; }
      Object.assign(inv, v.value);
    }
    if (body.status !== undefined) inv.status = body.status;
    inv.updatedAt = new Date().toISOString();
    return inv;
  });
  if (validationError) return res.status(400).json({ ok: false, error: validationError });
  if (!updated) return res.status(404).json({ ok: false, error: "Fakturan hittades inte." });
  res.json({ ok: true, invoice: updated });
});

app.delete("/api/admin/invoices/:id", requireAdmin, async (req, res) => {
  const removed = await fstore.deleteInvoice(req.params.id);
  if (!removed) return res.status(404).json({ ok: false, error: "Fakturan hittades inte." });
  res.json({ ok: true });
});

app.get("/api/admin/invoices/:id/pdf", requireAdmin, async (req, res) => {
  const inv = fstore.getInvoice(req.params.id);
  if (!inv) return res.status(404).json({ ok: false, error: "Fakturan hittades inte." });
  try {
    const pdf = await faktura.renderInvoicePdf(inv, fstore.getSettings());
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", (req.query.download === "1" ? "attachment" : "inline") + '; filename="Faktura-' + inv.invoiceNumber + '.pdf"');
    res.set("Cache-Control", "no-store");
    res.send(pdf);
  } catch (err) {
    console.error("[faktura] pdf failed:", err);
    res.status(500).json({ ok: false, error: "Kunde inte skapa PDF." });
  }
});

app.post("/api/admin/invoices/:id/send", requireAdmin, async (req, res) => {
  const inv = fstore.getInvoice(req.params.id);
  if (!inv) return res.status(404).json({ ok: false, error: "Fakturan hittades inte." });
  const override = req.body && typeof req.body.to === "string" ? req.body.to.trim() : "";
  const to = override || inv.customer.email;
  if (!to || !emailOk(to)) return res.status(400).json({ ok: false, error: "Kunden saknar en giltig e-postadress. Lägg till e-post på fakturan först." });
  if (invoiceMailMode() === "none") {
    return res.status(503).json({ ok: false, error: "E-post är inte konfigurerat ännu. Lägg till SMTP (SMTP_HOST, SMTP_USER, SMTP_PASS) eller RESEND_API_KEY i Railway för att skicka fakturor. Du kan ladda ner PDF:en och skicka den själv under tiden." });
  }
  const settings = fstore.getSettings();
  let pdf;
  try {
    pdf = await faktura.renderInvoicePdf(inv, settings);
  } catch (err) {
    console.error("[faktura] pdf failed:", err);
    return res.status(500).json({ ok: false, error: "Kunde inte skapa PDF." });
  }
  try {
    await sendInvoiceEmail(Object.assign({}, inv, { customer: Object.assign({}, inv.customer, { email: to }) }), pdf, settings);
  } catch (err) {
    console.error("[faktura] email failed:", err.message);
    return res.status(502).json({ ok: false, error: "E-posten kunde inte skickas. Kontrollera e-postinställningarna i Railway och försök igen." });
  }
  const sentAt = new Date().toISOString();
  const updated = await fstore.updateInvoice(inv.id, (x) => {
    if (x.status === "utkast") x.status = "skickad";
    x.sentAt = sentAt;
    x.sentTo = to;
    x.updatedAt = sentAt;
    return x;
  });
  res.json({ ok: true, invoice: updated || inv, sentTo: to });
});

// Admin UI
app.get(["/admin", "/admin/"], (req, res) => {
  res.set("Cache-Control", "no-store");
  res.set("X-Frame-Options", "DENY");
  res.set("X-Robots-Tag", "noindex, nofollow");
  res.sendFile(path.join(ROOT, "admin", "index.html"));
});
app.get("/admin/admin.css", (req, res) => res.sendFile(path.join(ROOT, "admin", "admin.css")));
app.get("/admin/admin.js", (req, res) => res.sendFile(path.join(ROOT, "admin", "admin.js")));

// Static site (explicit allowlist — never serves data/, server code or env files)
const staticFiles = {
  "/": ["index.html", "no-cache"],
  "/index.html": ["index.html", "no-cache"],
  "/styles.css": ["styles.css", "no-cache"],
  "/app.js": ["app.js", "no-cache"],
};
for (const [route, [file, cache]] of Object.entries(staticFiles)) {
  app.get(route, (req, res) => {
    res.set("Cache-Control", cache);
    res.sendFile(path.join(ROOT, file));
  });
}
app.use("/assets", express.static(path.join(ROOT, "assets"), { maxAge: "7d", index: false, dotfiles: "deny" }));

app.use((req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ ok: false, error: "Hittades inte." });
  res.status(404).type("text/plain").send("Sidan hittades inte.");
});

app.use((err, req, res, next) => {
  if (err && err.type === "entity.parse.failed") return res.status(400).json({ ok: false, error: "Ogiltig förfrågan." });
  console.error("[server]", err);
  res.status(500).json({ ok: false, error: "Serverfel." });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Zokis VVS & Måleri listening on port " + PORT);
  console.log("[data] storing inquiries in " + DATA_FILE);
  if (!ADMIN_PASSWORD) console.warn("[admin] ADMIN_PASSWORD is not set — /admin shows a setup message and stays locked.");
  const mode = emailMode();
  if (mode === "none") console.warn("[email] No email notifications configured. Set NOTIFY_EMAIL plus RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS. Inquiries are still saved to /admin.");
  else console.log("[email] notifications via " + mode + " to " + process.env.NOTIFY_EMAIL);
});
