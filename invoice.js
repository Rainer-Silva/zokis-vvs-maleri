// Faktura: settings, storage, Swedish totals and A4 PDF rendering
"use strict";

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const PDFDocument = require("pdfkit");

const VAT_RATE = 0.25;
const ROT_RATE = 0.30;
const ROT_CAP_PER_PERSON_ORE = 50000 * 100;
const INVOICE_STATUSES = ["utkast", "skickad", "betald"];
const ITEM_TYPES = ["arbete", "material"];
const UNITS = ["tim", "st", "m²", "m", "fast pris"];

const DEFAULT_SETTINGS = {
  companyName: "Zokis VVS & Måleri (EXEMPEL)",
  contactPerson: "Zoran (Zoki)",
  orgNr: "000000-0000 (EXEMPEL)",
  vatNr: "SE000000000001 (EXEMPEL)",
  fSkatt: true,
  address: "Exempelgatan 1, 731 30 Köping (EXEMPEL)",
  phone: "070-000 00 00 (EXEMPEL)",
  email: "zokisvvsmaleri@gmail.com",
  bankgiro: "000-0000 (EXEMPEL)",
  swish: "123 000 00 00 (EXEMPEL)",
  defaultPaymentDays: 30,
  footerNote: "EXEMPELFAKTURA – Uppdatera företagsuppgifter i /admin före verklig fakturering.",
};

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v).slice(0, max) : "");

function createStore(dataDir) {
  const settingsFile = path.join(dataDir, "settings.json");
  const invoicesFile = path.join(dataDir, "invoices.json");

  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      if (err.code !== "ENOENT") console.error("[data] could not read " + path.basename(file) + ":", err.message);
      return fallback;
    }
  }

  async function writeJson(file, value) {
    const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
    await fsp.rename(tmp, file);
  }

  let chain = Promise.resolve();
  function serial(fn) {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  }

  function getSettings() {
    const saved = readJson(settingsFile, {});
    return Object.assign({}, DEFAULT_SETTINGS, saved && typeof saved === "object" ? saved : {});
  }

  function readInvoices() {
    const data = readJson(invoicesFile, null);
    if (data && Array.isArray(data.invoices)) return { seq: data.seq && typeof data.seq === "object" ? data.seq : {}, invoices: data.invoices };
    return { seq: {}, invoices: [] };
  }

  return {
    settingsFile,
    invoicesFile,
    getSettings,
    saveSettings(patch) {
      return serial(async () => {
        const next = Object.assign(getSettings(), patch);
        await writeJson(settingsFile, next);
        return next;
      });
    },
    listInvoices() {
      return readInvoices().invoices;
    },
    getInvoice(id) {
      return readInvoices().invoices.find((x) => x.id === id) || null;
    },
    createInvoice(build) {
      return serial(async () => {
        const data = readInvoices();
        const inv = build(data);
        data.invoices.unshift(inv);
        await writeJson(invoicesFile, data);
        return inv;
      });
    },
    updateInvoice(id, fn) {
      return serial(async () => {
        const data = readInvoices();
        const inv = data.invoices.find((x) => x.id === id);
        if (!inv) return null;
        const result = fn(inv);
        if (result && result.error) return result;
        await writeJson(invoicesFile, data);
        return inv;
      });
    },
    deleteInvoice(id) {
      return serial(async () => {
        const data = readInvoices();
        const i = data.invoices.findIndex((x) => x.id === id);
        if (i < 0) return false;
        data.invoices.splice(i, 1);
        await writeJson(invoicesFile, data);
        return true;
      });
    },
  };
}

// ---------- dates ----------
function stockholmToday() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function isDate(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function addDays(dateStr, days) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------- money ----------
function parseNumber(v) {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return NaN;
  const s = v.replace(/\s|\u00a0/g, "").replace(",", ".");
  if (!/^-?\d*(\.\d+)?$/.test(s) || s === "" || s === "-") return NaN;
  return Number(s);
}

function computeTotals(items, rotEnabled, rotPersons) {
  let laborOre = 0;
  let materialOre = 0;
  const lines = items.map((it) => {
    const amountOre = Math.round(it.quantity * it.unitPriceOre);
    if (it.type === "arbete") laborOre += amountOre;
    else materialOre += amountOre;
    return Object.assign({}, it, { amountOre });
  });
  const subtotalOre = laborOre + materialOre;
  const vatOre = Math.round(subtotalOre * VAT_RATE);
  const totalOre = subtotalOre + vatOre;
  const laborInclVatOre = laborOre + Math.round(laborOre * VAT_RATE);
  let rotOre = 0;
  if (rotEnabled) {
    rotOre = Math.min(Math.round(laborInclVatOre * ROT_RATE), ROT_CAP_PER_PERSON_ORE * rotPersons, totalOre);
  }
  return {
    lines,
    totals: {
      laborExclVatOre: laborOre,
      materialExclVatOre: materialOre,
      subtotalOre,
      vatOre,
      totalOre,
      laborInclVatOre,
      rotOre,
      toPayOre: totalOre - rotOre,
    },
  };
}

function formatSek(ore) {
  const neg = ore < 0;
  const abs = Math.abs(Math.round(ore));
  const kr = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  const grouped = String(kr).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return (neg ? "−" : "") + grouped + "," + rest + "\u00a0kr";
}

function formatQty(q) {
  return String(q).replace(".", ",");
}

// ---------- validation ----------
function validateSettings(body) {
  const out = {};
  const limits = { companyName: 120, contactPerson: 80, orgNr: 60, vatNr: 60, address: 160, phone: 60, email: 160, bankgiro: 60, swish: 60, footerNote: 300 };
  for (const [k, max] of Object.entries(limits)) {
    if (body[k] !== undefined) out[k] = str(body[k], max);
  }
  if (out.companyName !== undefined && out.companyName.length < 2) return { error: "Ange företagets namn." };
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out.email)) return { error: "Kontrollera e-postadressen." };
  if (body.fSkatt !== undefined) out.fSkatt = Boolean(body.fSkatt);
  if (body.defaultPaymentDays !== undefined) {
    const d = Number(body.defaultPaymentDays);
    if (![15, 30].includes(d)) return { error: "Betalningsvillkor måste vara 15 eller 30 dagar." };
    out.defaultPaymentDays = d;
  }
  return { value: out };
}

function validateInvoice(body, settings, existing) {
  const base = existing || {};
  const custIn = body.customer && typeof body.customer === "object" ? body.customer : {};
  const prevCust = base.customer || {};
  const pick = (k, max) => (custIn[k] !== undefined ? str(custIn[k], max) : prevCust[k] || "");
  const customer = {
    name: pick("name", 120),
    email: pick("email", 160),
    phone: pick("phone", 40),
    address: pick("address", 160),
    postalCity: pick("postalCity", 120),
    propertyDesignation: pick("propertyDesignation", 80),
    personalNumber: pick("personalNumber", 20),
  };
  if (customer.name.length < 2) return { error: "Ange kundens namn." };
  if (customer.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customer.email)) return { error: "Kontrollera kundens e-postadress." };

  let invoiceDate = body.invoiceDate !== undefined ? str(body.invoiceDate, 10) : base.invoiceDate || stockholmToday();
  if (!invoiceDate) invoiceDate = stockholmToday();
  if (!isDate(invoiceDate)) return { error: "Ogiltigt fakturadatum." };

  let paymentDays = body.paymentDays !== undefined ? Number(body.paymentDays) : base.paymentDays || settings.defaultPaymentDays || 30;
  if (![15, 30].includes(paymentDays)) return { error: "Betalningsvillkor måste vara 15 eller 30 dagar." };

  const reference = body.reference !== undefined ? str(body.reference, 60) : base.reference || "";
  const notes = body.notes !== undefined ? str(body.notes, 1000) : base.notes || "";
  const rotEnabled = body.rotEnabled !== undefined ? Boolean(body.rotEnabled) : Boolean(base.rotEnabled);
  let rotPersons = body.rotPersons !== undefined ? Number(body.rotPersons) : base.rotPersons || 1;
  if (![1, 2].includes(rotPersons)) rotPersons = 1;
  const inquiryId = body.inquiryId !== undefined ? str(body.inquiryId, 60) : base.inquiryId || "";

  const rawItems = body.items !== undefined ? body.items : base.items || [];
  if (!Array.isArray(rawItems) || rawItems.length === 0) return { error: "Lägg till minst en rad på fakturan." };
  if (rawItems.length > 60) return { error: "För många rader (max 60)." };
  const items = [];
  for (let i = 0; i < rawItems.length; i++) {
    const r = rawItems[i] && typeof rawItems[i] === "object" ? rawItems[i] : {};
    const description = str(r.description, 200);
    const type = ITEM_TYPES.includes(r.type) ? r.type : "";
    const unit = UNITS.includes(r.unit) ? r.unit : "st";
    const quantity = parseNumber(r.quantity);
    const price = r.unitPriceOre !== undefined && r.unitPrice === undefined ? Number(r.unitPriceOre) / 100 : parseNumber(r.unitPrice);
    if (!description) return { error: "Rad " + (i + 1) + ": ange en beskrivning." };
    if (!type) return { error: "Rad " + (i + 1) + ": välj Arbete eller Material." };
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) return { error: "Rad " + (i + 1) + ": ange ett antal större än 0." };
    if (!Number.isFinite(price) || price < 0 || price > 10000000) return { error: "Rad " + (i + 1) + ": ange ett giltigt à-pris." };
    items.push({ description, type, quantity: Math.round(quantity * 1000) / 1000, unit, unitPriceOre: Math.round(price * 100) });
  }

  const { lines, totals } = computeTotals(items, rotEnabled, rotPersons);
  return {
    value: {
      customer,
      invoiceDate,
      paymentDays,
      dueDate: addDays(invoiceDate, paymentDays),
      reference,
      notes,
      rotEnabled,
      rotPersons,
      inquiryId,
      items: lines,
      totals,
    },
  };
}

function nextInvoiceNumber(data, year) {
  let max = Number(data.seq[year]) || 0;
  for (const inv of data.invoices) {
    const m = /^(\d{4})-(\d+)$/.exec(inv.invoiceNumber || "");
    if (m && m[1] === year) max = Math.max(max, Number(m[2]));
  }
  const next = max + 1;
  data.seq[year] = next;
  return year + "-" + String(next).padStart(3, "0");
}

// ---------- PDF ----------
const C = {
  brand: "#0284C7",
  brandDark: "#0369A1",
  ink: "#0F172A",
  secondary: "#334155",
  muted: "#475569",
  subtle: "#64748B",
  line: "#E2E8F0",
  surface: "#F8FAFC",
  alt: "#F1F5F9",
  softBlue: "#F0F9FF",
  amberBg: "#FFFBEB",
  amber: "#92400E",
};

function isExample(settings) {
  return /EXEMPEL/i.test([settings.companyName, settings.orgNr, settings.vatNr, settings.footerNote, settings.bankgiro].join(" "));
}

function renderInvoicePdf(inv, settings) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: "Faktura " + inv.invoiceNumber, Author: settings.companyName } });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const L = 48;
    const R = 595.28 - 48;
    const W = R - L;
    const example = isExample(settings);

    const footer = () => {
      const y = 790;
      doc.save();
      doc.moveTo(L, y).lineTo(R, y).lineWidth(0.6).strokeColor(C.line).stroke();
      const bits = [
        settings.companyName,
        settings.address,
        "Org.nr: " + settings.orgNr,
        "Momsreg.nr: " + settings.vatNr,
        settings.fSkatt ? "Godkänd för F-skatt" + (/EXEMPEL/i.test(settings.companyName + settings.orgNr) ? " (EXEMPEL)" : "") : "",
      ].filter(Boolean);
      doc.font("Helvetica").fontSize(7.5).fillColor(C.subtle);
      const line1 = bits.slice(0, 2).join("   ·   ");
      const line2 = bits.slice(2).join("   ·   ");
      doc.text(line1, L, y + 8, { width: W, align: "center" });
      doc.text(line2, L, y + 18, { width: W, align: "center" });
      if (settings.footerNote) {
        doc.fontSize(7.5).fillColor(example ? C.amber : C.subtle).text(settings.footerNote, L, y + 28, { width: W, align: "center" });
      }
      doc.restore();
    };

    const tableHeader = (y) => {
      doc.rect(L, y, W, 26).fill(C.ink);
      doc.font("Helvetica-Bold").fontSize(8).fillColor("#FFFFFF");
      doc.text("BESKRIVNING", L + 8, y + 9, { width: 210 });
      doc.text("TYP", L + 222, y + 9, { width: 58 });
      doc.text("ANTAL", L + 280, y + 9, { width: 62, align: "right" });
      doc.text("À-PRIS", L + 346, y + 9, { width: 66, align: "right" });
      doc.text("BELOPP", L + 414, y + 5, { width: W - 422, align: "right" });
      doc.font("Helvetica").fontSize(6.5).text("EXKL. MOMS", L + 414, y + 15, { width: W - 422, align: "right" });
      return y + 26;
    };

    // Top accent bar
    doc.rect(0, 0, 595.28, 8).fill(C.brand);

    // Header
    let y = 40;
    doc.font("Helvetica-Bold").fontSize(15).fillColor(C.ink).text(settings.companyName, L, y, { width: 300 });
    doc.font("Helvetica").fontSize(9).fillColor(C.muted);
    let cy = doc.y + 3;
    if (settings.contactPerson) { doc.text(settings.contactPerson, L, cy, { width: 300 }); cy = doc.y + 1; }
    if (settings.address) { doc.text(settings.address, L, cy, { width: 300 }); cy = doc.y + 1; }
    const contact = [settings.phone ? "Tel: " + settings.phone : "", settings.email || ""].filter(Boolean).join("   ·   ");
    if (contact) { doc.text(contact, L, cy, { width: 300 }); cy = doc.y; }

    doc.font("Helvetica-Bold").fontSize(30).fillColor(C.brandDark).text("FAKTURA", L + 300, y - 4, { width: W - 300, align: "right", characterSpacing: 1.5 });
    if (example) {
      const label = "EXEMPEL";
      doc.font("Helvetica-Bold").fontSize(8.5);
      const lw = doc.widthOfString(label) + 16;
      doc.roundedRect(R - lw, y + 36, lw, 16, 8).fill("#FEF3C7");
      doc.fillColor(C.amber).text(label, R - lw, y + 40, { width: lw, align: "center" });
    }

    y = Math.max(cy, y + 58) + 18;
    doc.moveTo(L, y).lineTo(R, y).lineWidth(0.8).strokeColor(C.line).stroke();
    y += 16;

    // Customer block (left) + metadata (right)
    const blockTop = y;
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(C.subtle).text("FAKTURERAS TILL", L, y, { characterSpacing: 0.8 });
    doc.font("Helvetica-Bold").fontSize(11.5).fillColor(C.ink).text(inv.customer.name, L, y + 13, { width: 250 });
    doc.font("Helvetica").fontSize(9.5).fillColor(C.secondary);
    let ly = doc.y + 2;
    const custLines = [inv.customer.address, inv.customer.postalCity, inv.customer.email, inv.customer.phone ? "Tel: " + inv.customer.phone : ""].filter(Boolean);
    for (const t of custLines) { doc.text(t, L, ly, { width: 250 }); ly = doc.y + 1; }
    if (inv.rotEnabled) {
      if (inv.customer.propertyDesignation) { doc.text("Fastighetsbeteckning: " + inv.customer.propertyDesignation, L, ly, { width: 250 }); ly = doc.y + 1; }
      if (inv.customer.personalNumber) { doc.text("Personnummer: " + inv.customer.personalNumber, L, ly, { width: 250 }); ly = doc.y + 1; }
    }

    const metaX = L + 290;
    const metaW = W - 290;
    const meta = [
      ["Fakturanummer", inv.invoiceNumber],
      ["Fakturadatum", inv.invoiceDate],
      ["Förfallodatum", inv.dueDate],
      ["Betalningsvillkor", inv.paymentDays + " dagar"],
      ["OCR / Referens", inv.reference || inv.invoiceNumber],
    ];
    const metaH = meta.length * 17 + 12;
    doc.roundedRect(metaX, blockTop - 6, metaW, metaH, 6).fill(C.surface);
    let my = blockTop + 1;
    for (const [k, v] of meta) {
      doc.font("Helvetica").fontSize(8.5).fillColor(C.muted).text(k, metaX + 10, my, { width: 100 });
      doc.font("Helvetica-Bold").fontSize(9).fillColor(C.ink).text(String(v), metaX + 100, my - 0.5, { width: metaW - 110, align: "right" });
      my += 17;
    }

    y = Math.max(ly, blockTop + metaH) + 18;

    // Items table
    y = tableHeader(y);
    inv.items.forEach((it, idx) => {
      doc.font("Helvetica").fontSize(9);
      const descH = doc.heightOfString(it.description, { width: 208 });
      const rowH = Math.max(22, descH + 11);
      if (y + rowH > 770) {
        footer();
        doc.addPage();
        doc.rect(0, 0, 595.28, 8).fill(C.brand);
        y = tableHeader(40);
      }
      if (idx % 2 === 1) doc.rect(L, y, W, rowH).fill(C.alt);
      doc.font("Helvetica").fontSize(9).fillColor(C.ink);
      doc.text(it.description, L + 8, y + 6, { width: 208 });
      doc.fillColor(C.secondary).text(it.type === "arbete" ? "Arbete" : "Material", L + 222, y + 6, { width: 58 });
      doc.text(it.unit === "fast pris" && it.quantity === 1 ? "fast pris" : formatQty(it.quantity) + " " + it.unit, L + 280, y + 6, { width: 62, align: "right" });
      doc.text(formatSek(it.unitPriceOre), L + 346, y + 6, { width: 66, align: "right" });
      doc.fillColor(C.ink).text(formatSek(it.amountOre), L + 414, y + 6, { width: W - 422, align: "right" });
      y += rowH;
    });
    doc.moveTo(L, y).lineTo(R, y).lineWidth(0.6).strokeColor(C.line).stroke();
    y += 16;

    // Totals box
    const t = inv.totals;
    const rows = [
      ["Netto (exkl. moms)", formatSek(t.subtotalOre)],
      ["Moms 25 %", formatSek(t.vatOre)],
      ["Totalt inkl. moms", formatSek(t.totalOre)],
    ];
    if (inv.rotEnabled) rows.push(["ROT-avdrag 30 % på arbete", "- " + formatSek(t.rotOre)]);
    const boxW = 270;
    const boxX = R - boxW;
    const boxH = rows.length * 18 + 40;
    if (y + boxH + 130 > 785) {
      footer();
      doc.addPage();
      doc.rect(0, 0, 595.28, 8).fill(C.brand);
      y = 40;
    }
    doc.roundedRect(boxX, y, boxW, boxH, 6).lineWidth(0.8).fillAndStroke("#FFFFFF", C.line);
    let ty = y + 10;
    rows.forEach(([k, v], i) => {
      const isRot = inv.rotEnabled && i === rows.length - 1;
      doc.font("Helvetica").fontSize(9.5).fillColor(isRot ? "#166534" : C.secondary).text(k, boxX + 12, ty, { width: 150 });
      doc.font(i === 2 ? "Helvetica-Bold" : "Helvetica").fillColor(isRot ? "#166534" : C.ink).text(v, boxX + 140, ty, { width: boxW - 152, align: "right" });
      ty += 18;
    });
    doc.rect(boxX + 1, ty + 2, boxW - 2, 30).fill(C.softBlue);
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor(C.brandDark).text("ATT BETALA", boxX + 12, ty + 11, { width: 110 });
    doc.font("Helvetica-Bold").fontSize(13).fillColor(C.ink).text(formatSek(t.toPayOre), boxX + 110, ty + 9, { width: boxW - 122, align: "right" });

    // Notes on the left of totals
    if (inv.notes) {
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor(C.subtle).text("MEDDELANDE", L, y, { width: boxX - L - 16, characterSpacing: 0.8 });
      doc.font("Helvetica").fontSize(9).fillColor(C.secondary).text(inv.notes, L, y + 13, { width: boxX - L - 16 });
    }
    y += boxH + 18;

    // Payment box
    const payH = inv.rotEnabled ? 92 : 74;
    if (y + payH > 782) {
      footer();
      doc.addPage();
      doc.rect(0, 0, 595.28, 8).fill(C.brand);
      y = 40;
    }
    doc.roundedRect(L, y, W, payH, 6).fill(C.surface);
    doc.rect(L, y, 4, payH).fill(C.brand);
    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(C.subtle).text("BETALNING", L + 16, y + 10, { characterSpacing: 0.8 });
    const cols = [
      ["Bankgiro", settings.bankgiro || "–"],
      ["Swish", settings.swish || "–"],
      ["Förfallodatum", inv.dueDate],
      ["OCR / Referens", inv.reference || inv.invoiceNumber],
      ["Att betala", formatSek(t.toPayOre)],
    ];
    const colW = (W - 32) / cols.length;
    cols.forEach(([k, v], i) => {
      const x = L + 16 + i * colW;
      doc.font("Helvetica").fontSize(8).fillColor(C.muted).text(k, x, y + 26, { width: colW - 6 });
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.ink).text(String(v), x, y + 38, { width: colW - 6 });
    });
    if (inv.rotEnabled) {
      doc.font("Helvetica").fontSize(7.8).fillColor(C.muted).text(
        "ROT-avdraget (" + formatSek(t.rotOre).replace(/\u00a0/g, " ") + ") begärs av utföraren hos Skatteverket. Avdraget förutsätter att kunden har rätt till skattereduktion.",
        L + 16, y + 70, { width: W - 32 }
      );
    }

    footer();
    doc.end();
  });
}

module.exports = {
  DEFAULT_SETTINGS,
  INVOICE_STATUSES,
  createStore,
  stockholmToday,
  validateSettings,
  validateInvoice,
  nextInvoiceNumber,
  computeTotals,
  formatSek,
  renderInvoicePdf,
  isExample,
};
