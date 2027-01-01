(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const views = { setup: $("setup-view"), login: $("login-view"), inbox: $("inbox-view"), invoices: $("invoices-view"), settings: $("settings-view") };
  const topActions = $("topbar-actions");
  const tabs = $("main-tabs");
  let inquiries = [];
  let filter = "alla";
  let invoices = [];
  let ifilter = "alla";
  let settings = null;
  let invoiceMailMode = "none";
  let today = "";
  let editing = null; // invoice being edited, or {} for new
  let currentTab = "forfragningar";
  let loggedIn = false;
  const STATUS_LABEL = { ny: "Ny", kontaktad: "Kontaktad", klar: "Klar" };
  const INV_LABEL = { utkast: "Utkast", skickad: "Skickad", betald: "Betald" };
  const UNITS = ["tim", "st", "m²", "m", "fast pris"];
  const TAB_SUB = { forfragningar: "Admin · Förfrågningar", fakturor: "Admin · Fakturor", foretag: "Admin · Företagsuppgifter" };

  function show(view) {
    Object.entries(views).forEach(([k, el]) => { el.hidden = k !== view; });
    const authed = view === "inbox" || view === "invoices" || view === "settings";
    topActions.hidden = !authed;
    tabs.hidden = !authed;
  }

  const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "medium", timeStyle: "short" });

  async function api(url, opts) {
    const res = await fetch(url, Object.assign({ headers: { "Content-Type": "application/json", Accept: "application/json" }, credentials: "same-origin" }, opts || {}));
    let data = {};
    try { data = await res.json(); } catch (_) {}
    return { res, data };
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  let toastTimer;
  function toast(msg, isError) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.toggle("is-error", Boolean(isError));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4500);
  }

  // ---------- money (mirrors server) ----------
  function parseNum(v) {
    if (typeof v === "number") return v;
    const s = String(v || "").replace(/\s|\u00a0/g, "").replace(",", ".");
    if (!/^-?\d*(\.\d+)?$/.test(s) || s === "" || s === "-") return NaN;
    return Number(s);
  }
  function sek(ore) {
    const neg = ore < 0;
    const abs = Math.abs(Math.round(ore));
    const kr = Math.floor(abs / 100);
    const rest = String(abs % 100).padStart(2, "0");
    return (neg ? "−" : "") + String(kr).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0") + "," + rest + "\u00a0kr";
  }
  function addDays(dateStr, days) {
    const d = new Date(dateStr + "T00:00:00Z");
    if (Number.isNaN(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  // ---------- tabs ----------
  function setTab(tab, opts) {
    currentTab = tab;
    document.querySelectorAll(".tab").forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("is-active", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    $("brand-sub").textContent = TAB_SUB[tab] || "Admin";
    if (tab === "forfragningar") { show("inbox"); load(); }
    if (tab === "fakturor") {
      show("invoices");
      if (!(opts && opts.keepEditor)) closeEditor();
      loadInvoices();
    }
    if (tab === "foretag") { show("settings"); loadSettings(); }
    window.scrollTo({ top: 0 });
  }

  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));
  document.querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.goto)));

  async function init() {
    const { data } = await api("/api/admin/session");
    if (!data.configured) return show("setup");
    if (!data.authenticated) return show("login");
    loggedIn = true;
    const hash = (location.hash || "").replace("#", "");
    setTab(["fakturor", "foretag"].includes(hash) ? hash : "forfragningar");
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("login-error");
    err.hidden = true;
    const password = $("password").value;
    if (!password) { err.textContent = "Ange lösenordet."; err.hidden = false; return; }
    const { res, data } = await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password }) });
    if (res.ok) { $("password").value = ""; loggedIn = true; setTab("forfragningar"); return; }
    err.textContent = res.status === 429 ? "För många försök. Vänta en stund och försök igen." : (data.error || "Inloggningen misslyckades.");
    err.hidden = false;
  });

  $("logout-btn").addEventListener("click", async () => {
    await api("/api/admin/logout", { method: "POST" });
    inquiries = [];
    invoices = [];
    loggedIn = false;
    show("login");
  });

  $("refresh-btn").addEventListener("click", () => {
    if (currentTab === "forfragningar") load();
    else if (currentTab === "fakturor") loadInvoices();
    else loadSettings();
  });

  // ---------- inquiries ----------
  document.querySelectorAll("#filters .filter").forEach((btn) => {
    btn.addEventListener("click", () => {
      filter = btn.dataset.filter;
      document.querySelectorAll("#filters .filter").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      render();
    });
  });

  async function load() {
    const { res, data } = await api("/api/admin/inquiries");
    if (res.status === 401) return show("login");
    if (!res.ok) return;
    inquiries = data.inquiries || [];
    $("email-note").textContent = data.emailMode === "none"
      ? "E-postavisering är inte aktiverad ännu – alla förfrågningar sparas här."
      : "E-postavisering är aktiverad för nya förfrågningar.";
    render();
  }

  function render() {
    const counts = { alla: inquiries.length, ny: 0, kontaktad: 0, klar: 0 };
    inquiries.forEach((q) => { if (counts[q.status] !== undefined) counts[q.status]++; });
    document.querySelectorAll("[data-count]").forEach((c) => { c.textContent = counts[c.dataset.count]; });

    const list = filter === "alla" ? inquiries : inquiries.filter((q) => q.status === filter);
    const cards = $("cards");
    cards.replaceChildren();
    $("empty").hidden = list.length > 0;
    list.forEach((q) => cards.appendChild(card(q)));
  }

  function card(q) {
    const c = el("article", "card is-" + q.status);
    c.dataset.id = q.id;

    const top = el("div", "card-top");
    const badges = el("div", "badges");
    (q.services || []).forEach((s) => badges.appendChild(el("span", "badge", s)));
    top.appendChild(badges);
    top.appendChild(el("span", "status-pill status-" + q.status, STATUS_LABEL[q.status] || q.status));
    c.appendChild(top);

    c.appendChild(el("h2", "", q.name));
    const metaBits = [];
    if (q.city) metaBits.push(q.city);
    metaBits.push(fmt.format(new Date(q.createdAt)));
    c.appendChild(el("p", "meta", metaBits.join(" · ")));

    c.appendChild(el("p", "message", q.message));

    const lines = el("div", "contact-lines");
    if (q.phone) lines.appendChild(el("span", "", "Tel: " + q.phone));
    if (q.email) lines.appendChild(el("span", "", "E-post: " + q.email));
    lines.appendChild(el("span", "mail-flag", q.emailSent ? "✉ Aviserad via e-post" : ""));
    c.appendChild(lines);

    const actions = el("div", "actions");
    if (q.phone) {
      const a = el("a", "action", "Ring");
      a.href = "tel:" + q.phone.replace(/[^\d+]/g, "");
      actions.appendChild(a);
    }
    if (q.email) {
      const a = el("a", "action", "Mejla");
      a.href = "mailto:" + encodeURIComponent(q.email) + "?subject=" + encodeURIComponent("Din förfrågan till Zokis VVS & Måleri");
      actions.appendChild(a);
    }
    const mk = el("button", "action action-solid", "Skapa faktura");
    mk.type = "button";
    mk.addEventListener("click", () => {
      setTab("fakturor", { keepEditor: true });
      openEditor(null, q);
    });
    actions.appendChild(mk);
    c.appendChild(actions);

    const row = el("div", "status-row");
    row.appendChild(el("span", "label", "Status:"));
    ["ny", "kontaktad", "klar"].forEach((s) => {
      const b = el("button", "status-btn", STATUS_LABEL[s]);
      b.type = "button";
      b.dataset.status = s;
      b.setAttribute("aria-pressed", q.status === s ? "true" : "false");
      b.addEventListener("click", async () => {
        if (q.status === s) return;
        const { res, data } = await api("/api/admin/inquiries/" + encodeURIComponent(q.id), { method: "PATCH", body: JSON.stringify({ status: s }) });
        if (res.ok) { Object.assign(q, data.inquiry); render(); }
        else if (res.status === 401) show("login");
      });
      row.appendChild(b);
    });
    c.appendChild(row);

    const noteRow = el("div", "note-row");
    const lbl = el("label", "", "Intern anteckning");
    const ta = el("textarea");
    ta.id = "note-" + q.id;
    lbl.htmlFor = ta.id;
    ta.value = q.note || "";
    ta.maxLength = 1000;
    ta.placeholder = "T.ex. ringde 14/1, återkommer nästa vecka...";
    noteRow.appendChild(lbl);
    noteRow.appendChild(ta);
    c.appendChild(noteRow);

    const foot = el("div", "card-foot");
    const saved = el("span", "saved", "");
    ta.addEventListener("blur", async () => {
      if (ta.value === (q.note || "")) return;
      const { res, data } = await api("/api/admin/inquiries/" + encodeURIComponent(q.id), { method: "PATCH", body: JSON.stringify({ note: ta.value }) });
      if (res.ok) { q.note = data.inquiry.note; saved.textContent = "Anteckning sparad"; setTimeout(() => { saved.textContent = ""; }, 2500); }
    });
    foot.appendChild(saved);
    const del = el("button", "link-danger", "Ta bort");
    del.type = "button";
    del.addEventListener("click", async () => {
      if (!window.confirm("Ta bort förfrågan från " + q.name + "? Det går inte att ångra.")) return;
      const { res } = await api("/api/admin/inquiries/" + encodeURIComponent(q.id), { method: "DELETE" });
      if (res.ok) { inquiries = inquiries.filter((x) => x.id !== q.id); render(); }
    });
    foot.appendChild(del);
    c.appendChild(foot);
    return c;
  }

  // ---------- invoices ----------
  function isExampleSettings(s) {
    if (!s) return false;
    return /EXEMPEL/i.test([s.companyName, s.orgNr, s.vatNr, s.footerNote, s.bankgiro].join(" "));
  }

  async function loadInvoices() {
    const { res, data } = await api("/api/admin/invoices");
    if (res.status === 401) return show("login");
    if (!res.ok) return;
    invoices = data.invoices || [];
    invoiceMailMode = data.invoiceMailMode || "none";
    today = data.today || new Date().toISOString().slice(0, 10);
    settings = data.settings || settings;
    $("invoice-example-banner").hidden = !isExampleSettings(settings);
    $("invoice-mail-note").textContent = invoiceMailMode === "none"
      ? "E-postutskick är inte konfigurerat ännu – du kan skapa och ladda ner PDF-fakturor, och skicka dem själv."
      : "Fakturor kan skickas med e-post direkt härifrån (PDF bifogas).";
    renderInvoices();
  }

  document.querySelectorAll("#invoice-filters .filter").forEach((btn) => {
    btn.addEventListener("click", () => {
      ifilter = btn.dataset.ifilter;
      document.querySelectorAll("#invoice-filters .filter").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-selected", on ? "true" : "false");
      });
      renderInvoices();
    });
  });

  function flash(msg, isError) {
    const f = $("invoice-flash");
    f.textContent = msg || "";
    f.hidden = !msg;
    f.classList.toggle("is-error", Boolean(isError));
  }

  function renderInvoices() {
    const counts = { alla: invoices.length, utkast: 0, skickad: 0, betald: 0 };
    invoices.forEach((q) => { if (counts[q.status] !== undefined) counts[q.status]++; });
    document.querySelectorAll("[data-icount]").forEach((c) => { c.textContent = counts[c.dataset.icount]; });
    const list = ifilter === "alla" ? invoices : invoices.filter((q) => q.status === ifilter);
    const box = $("invoice-list");
    box.replaceChildren();
    $("invoice-empty").hidden = list.length > 0;
    list.forEach((inv) => box.appendChild(invoiceCard(inv)));
  }

  function invoiceCard(inv) {
    const c = el("article", "card invoice-card is-inv-" + inv.status);
    c.dataset.id = inv.id;
    const top = el("div", "card-top");
    top.appendChild(el("span", "inv-number", "Faktura " + inv.invoiceNumber));
    top.appendChild(el("span", "status-pill inv-" + inv.status, INV_LABEL[inv.status] || inv.status));
    c.appendChild(top);
    c.appendChild(el("h2", "", inv.customer.name));
    const bits = ["Fakturadatum " + inv.invoiceDate, "Förfaller " + inv.dueDate];
    if (inv.customer.postalCity) bits.push(inv.customer.postalCity);
    c.appendChild(el("p", "meta", bits.join(" · ")));

    const sums = el("div", "inv-sums");
    const a = el("div", "inv-sum");
    a.appendChild(el("span", "k", "Att betala"));
    a.appendChild(el("strong", "v", sek(inv.totals.toPayOre)));
    sums.appendChild(a);
    if (inv.rotEnabled) {
      const r = el("div", "inv-sum");
      r.appendChild(el("span", "k", "ROT-avdrag"));
      r.appendChild(el("span", "v rot", "− " + sek(inv.totals.rotOre)));
      sums.appendChild(r);
    }
    c.appendChild(sums);
    if (inv.sentAt) c.appendChild(el("p", "mail-flag", "Skickad " + fmt.format(new Date(inv.sentAt)) + (inv.sentTo ? " till " + inv.sentTo : "")));

    const actions = el("div", "actions");
    const pdf = el("a", "action", "Visa PDF");
    pdf.href = "/api/admin/invoices/" + encodeURIComponent(inv.id) + "/pdf";
    pdf.target = "_blank";
    pdf.rel = "noopener";
    actions.appendChild(pdf);
    const dl = el("a", "action", "Ladda ner");
    dl.href = "/api/admin/invoices/" + encodeURIComponent(inv.id) + "/pdf?download=1";
    actions.appendChild(dl);
    if (inv.status === "utkast") {
      const ed = el("button", "action", "Redigera");
      ed.type = "button";
      ed.addEventListener("click", () => openEditor(inv));
      actions.appendChild(ed);
    }
    const send = el("button", "action action-solid", inv.status === "utkast" ? "Skicka med e-post" : "Skicka igen");
    send.type = "button";
    send.addEventListener("click", async () => {
      let to = inv.customer.email;
      if (!to) {
        to = window.prompt("Kunden saknar e-postadress. Ange e-postadress att skicka till:", "") || "";
        if (!to) return;
      } else if (!window.confirm("Skicka faktura " + inv.invoiceNumber + " till " + to + "?")) return;
      send.disabled = true;
      const { res, data } = await api("/api/admin/invoices/" + encodeURIComponent(inv.id) + "/send", { method: "POST", body: JSON.stringify({ to }) });
      send.disabled = false;
      if (res.ok) { flash("Faktura " + inv.invoiceNumber + " skickades till " + data.sentTo + "."); loadInvoices(); }
      else if (res.status === 401) show("login");
      else flash(data.error || "Kunde inte skicka fakturan.", true);
    });
    actions.appendChild(send);
    c.appendChild(actions);

    const row = el("div", "status-row");
    row.appendChild(el("span", "label", "Status:"));
    ["utkast", "skickad", "betald"].forEach((s) => {
      const b = el("button", "status-btn", INV_LABEL[s]);
      b.type = "button";
      b.setAttribute("aria-pressed", inv.status === s ? "true" : "false");
      b.addEventListener("click", async () => {
        if (inv.status === s) return;
        const { res, data } = await api("/api/admin/invoices/" + encodeURIComponent(inv.id), { method: "PATCH", body: JSON.stringify({ status: s }) });
        if (res.ok) { Object.assign(inv, data.invoice); renderInvoices(); }
        else if (res.status === 401) show("login");
        else flash(data.error || "Kunde inte ändra status.", true);
      });
      row.appendChild(b);
    });
    c.appendChild(row);

    const foot = el("div", "card-foot");
    foot.appendChild(el("span", "saved", ""));
    const del = el("button", "link-danger", "Ta bort");
    del.type = "button";
    del.addEventListener("click", async () => {
      if (!window.confirm("Ta bort faktura " + inv.invoiceNumber + " för " + inv.customer.name + "? Det går inte att ångra.")) return;
      const { res } = await api("/api/admin/invoices/" + encodeURIComponent(inv.id), { method: "DELETE" });
      if (res.ok) { invoices = invoices.filter((x) => x.id !== inv.id); renderInvoices(); }
    });
    foot.appendChild(del);
    c.appendChild(foot);
    return c;
  }

  // ---------- editor ----------
  function itemRow(it) {
    it = it || {};
    const row = el("div", "item-row");
    const mkField = (label, node, cls) => {
      const w = el("div", "ifield " + (cls || ""));
      w.appendChild(el("span", "ilabel", label));
      w.appendChild(node);
      row.appendChild(w);
      return node;
    };
    const desc = document.createElement("textarea");
    desc.rows = 1;
    desc.className = "it-desc"; desc.placeholder = "T.ex. Byte av köksblandare"; desc.value = it.description || ""; desc.maxLength = 200;
    mkField("Beskrivning", desc, "if-desc");

    const type = document.createElement("select");
    type.className = "it-type";
    [["arbete", "Arbete"], ["material", "Material"]].forEach(([v, t]) => { const o = new Option(t, v); type.appendChild(o); });
    type.value = it.type || "arbete";
    mkField("Typ", type);

    const qty = document.createElement("input");
    qty.className = "it-qty"; qty.inputMode = "decimal"; qty.value = it.quantity !== undefined ? String(it.quantity).replace(".", ",") : "1";
    mkField("Antal", qty);

    const unit = document.createElement("select");
    unit.className = "it-unit";
    UNITS.forEach((u) => unit.appendChild(new Option(u, u)));
    unit.value = it.unit || "tim";
    mkField("Enhet", unit);

    const price = document.createElement("input");
    price.className = "it-price"; price.inputMode = "decimal"; price.placeholder = "0,00";
    price.value = it.unitPriceOre !== undefined ? (it.unitPriceOre / 100).toFixed(2).replace(".", ",") : "";
    mkField("À-pris exkl. moms", price);

    const amt = el("div", "ifield if-amt");
    amt.appendChild(el("span", "ilabel", "Belopp"));
    amt.appendChild(el("span", "it-amount", "0,00 kr"));
    row.appendChild(amt);

    const rm = el("button", "item-remove", "×");
    rm.type = "button";
    rm.setAttribute("aria-label", "Ta bort rad");
    rm.addEventListener("click", () => {
      row.remove();
      if (!$("items").children.length) $("items").appendChild(itemRow());
      recalc();
    });
    row.appendChild(rm);
    const grow = () => { desc.style.height = "auto"; desc.style.height = (desc.scrollHeight + 22) + "px"; };
    desc.addEventListener("input", grow);
    setTimeout(grow, 0);
    row.growDesc = grow;
    row.addEventListener("input", recalc);
    row.addEventListener("change", recalc);
    return row;
  }

  function collectItems() {
    return [...$("items").querySelectorAll(".item-row")].map((r) => ({
      description: r.querySelector(".it-desc").value,
      type: r.querySelector(".it-type").value,
      quantity: r.querySelector(".it-qty").value,
      unit: r.querySelector(".it-unit").value,
      unitPrice: r.querySelector(".it-price").value,
    }));
  }

  function recalc() {
    let labor = 0, material = 0;
    $("items").querySelectorAll(".item-row").forEach((r) => {
      const q = parseNum(r.querySelector(".it-qty").value);
      const p = parseNum(r.querySelector(".it-price").value);
      const amount = Number.isFinite(q) && Number.isFinite(p) ? Math.round(q * Math.round(p * 100)) : 0;
      r.querySelector(".it-amount").textContent = sek(amount);
      if (r.querySelector(".it-type").value === "arbete") labor += amount; else material += amount;
    });
    const subtotal = labor + material;
    const vat = Math.round(subtotal * 0.25);
    const total = subtotal + vat;
    const rotOn = $("i-rot").checked;
    const persons = Number($("i-rot-persons").value) || 1;
    const laborIncl = labor + Math.round(labor * 0.25);
    const rot = rotOn ? Math.min(Math.round(laborIncl * 0.3), 5000000 * persons, total) : 0;
    const rows = [
      ["Summa exkl. moms", sek(subtotal)],
      ["Moms 25 %", sek(vat)],
      ["Totalt inkl. moms", sek(total)],
    ];
    if (rotOn) rows.push(["ROT-avdrag (30 % av arbete inkl. moms)", "− " + sek(rot), "rot"]);
    const box = $("totals");
    box.replaceChildren();
    rows.forEach(([k, v, cls]) => {
      const d = el("div", "t-row" + (cls ? " " + cls : ""));
      d.appendChild(el("span", "", k));
      d.appendChild(el("span", "", v));
      box.appendChild(d);
    });
    const pay = el("div", "t-row t-pay");
    pay.appendChild(el("span", "", "Att betala"));
    pay.appendChild(el("strong", "", sek(total - rot)));
    box.appendChild(pay);

    const date = $("i-date").value;
    $("i-due").value = date ? addDays(date, Number($("i-days").value) || 30) : "";
  }

  function openEditor(inv, inquiry) {
    editing = inv || null;
    $("invoice-list-panel").hidden = true;
    $("invoice-editor").hidden = false;
    $("editor-error").hidden = true;
    flash("");
    $("items").replaceChildren();
    const c = (inv && inv.customer) || {};
    $("editor-title").textContent = inv ? "Redigera faktura " + inv.invoiceNumber : "Ny faktura";
    $("editor-sub").textContent = inv ? "" : (inquiry ? "Förifylld från förfrågan från " + inquiry.name : "");
    $("c-name").value = inv ? c.name || "" : inquiry ? inquiry.name || "" : "";
    $("c-email").value = inv ? c.email || "" : inquiry ? inquiry.email || "" : "";
    $("c-phone").value = inv ? c.phone || "" : inquiry ? inquiry.phone || "" : "";
    $("c-address").value = c.address || "";
    $("c-city").value = inv ? c.postalCity || "" : inquiry ? inquiry.city || "" : "";
    $("c-fastighet").value = c.propertyDesignation || "";
    $("c-personnr").value = c.personalNumber || "";
    $("i-date").value = inv ? inv.invoiceDate : (today || new Date().toISOString().slice(0, 10));
    $("i-days").value = String(inv ? inv.paymentDays : (settings && settings.defaultPaymentDays) || 30);
    $("i-ref").value = inv ? inv.reference || "" : "";
    $("i-notes").value = inv ? inv.notes || "" : "";
    $("i-rot").checked = inv ? Boolean(inv.rotEnabled) : false;
    $("i-rot-persons").value = String(inv ? inv.rotPersons || 1 : 1);
    $("rot-fields").hidden = !$("i-rot").checked;
    if (inv) inv.items.forEach((it) => $("items").appendChild(itemRow(it)));
    else if (inquiry) {
      const svc = (inquiry.services || []).join(", ");
      $("items").appendChild(itemRow({ description: (svc ? svc + ": " : "") + (inquiry.message || ""), type: "arbete", quantity: 1, unit: "fast pris" }));
    } else $("items").appendChild(itemRow());
    const pv = $("preview-pdf");
    if (inv) { pv.hidden = false; pv.href = "/api/admin/invoices/" + encodeURIComponent(inv.id) + "/pdf"; } else pv.hidden = true;
    $("invoice-form").dataset.inquiryId = inquiry ? inquiry.id : (inv && inv.inquiryId) || "";
    recalc();
    window.scrollTo({ top: 0 });
    $("c-name").focus({ preventScroll: true });
  }

  function closeEditor() {
    editing = null;
    $("invoice-editor").hidden = true;
    $("invoice-list-panel").hidden = false;
  }

  $("new-invoice-btn").addEventListener("click", () => openEditor(null));
  $("editor-back").addEventListener("click", closeEditor);
  $("editor-cancel").addEventListener("click", closeEditor);
  $("add-item").addEventListener("click", () => { const r = itemRow(); $("items").appendChild(r); r.querySelector(".it-desc").focus(); recalc(); });
  $("i-rot").addEventListener("change", () => { $("rot-fields").hidden = !$("i-rot").checked; recalc(); });
  ["i-date", "i-days", "i-rot-persons"].forEach((id) => $(id).addEventListener("change", recalc));

  $("invoice-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("editor-error");
    err.hidden = true;
    const payload = {
      customer: {
        name: $("c-name").value, email: $("c-email").value, phone: $("c-phone").value, address: $("c-address").value,
        postalCity: $("c-city").value, propertyDesignation: $("c-fastighet").value, personalNumber: $("c-personnr").value,
      },
      invoiceDate: $("i-date").value,
      paymentDays: Number($("i-days").value),
      reference: $("i-ref").value,
      notes: $("i-notes").value,
      rotEnabled: $("i-rot").checked,
      rotPersons: Number($("i-rot-persons").value),
      inquiryId: $("invoice-form").dataset.inquiryId || "",
      items: collectItems(),
    };
    const btn = $("save-invoice");
    btn.disabled = true;
    const { res, data } = editing
      ? await api("/api/admin/invoices/" + encodeURIComponent(editing.id), { method: "PATCH", body: JSON.stringify(payload) })
      : await api("/api/admin/invoices", { method: "POST", body: JSON.stringify(payload) });
    btn.disabled = false;
    if (res.ok) {
      closeEditor();
      await loadInvoices();
      flash("Faktura " + data.invoice.invoiceNumber + " sparad som utkast.");
      return;
    }
    if (res.status === 401) return show("login");
    err.textContent = data.error || "Kunde inte spara fakturan.";
    err.hidden = false;
    err.scrollIntoView({ block: "center", behavior: "smooth" });
  });

  // ---------- settings ----------
  const S_FIELDS = ["companyName", "contactPerson", "orgNr", "vatNr", "address", "phone", "email", "bankgiro", "swish", "footerNote"];
  async function loadSettings() {
    const { res, data } = await api("/api/admin/settings");
    if (res.status === 401) return show("login");
    if (!res.ok) return;
    settings = data.settings;
    S_FIELDS.forEach((k) => { $("s-" + k).value = settings[k] || ""; });
    $("s-days").value = String(settings.defaultPaymentDays || 30);
    $("s-fSkatt").checked = Boolean(settings.fSkatt);
    $("settings-example-banner").hidden = !isExampleSettings(settings);
    $("settings-saved").textContent = "";
  }

  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("settings-error");
    err.hidden = true;
    const payload = {};
    S_FIELDS.forEach((k) => { payload[k] = $("s-" + k).value; });
    payload.defaultPaymentDays = Number($("s-days").value);
    payload.fSkatt = $("s-fSkatt").checked;
    const { res, data } = await api("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
    if (res.ok) {
      settings = data.settings;
      $("settings-example-banner").hidden = !isExampleSettings(settings);
      $("settings-saved").textContent = "Sparat";
      setTimeout(() => { $("settings-saved").textContent = ""; }, 2500);
      return;
    }
    if (res.status === 401) return show("login");
    err.textContent = data.error || "Kunde inte spara.";
    err.hidden = false;
  });

  init();
})();
