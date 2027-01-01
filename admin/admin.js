(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const views = { setup: $("setup-view"), login: $("login-view"), inbox: $("inbox-view") };
  const topActions = $("topbar-actions");
  let inquiries = [];
  let filter = "alla";
  const STATUS_LABEL = { ny: "Ny", kontaktad: "Kontaktad", klar: "Klar" };

  function show(view) {
    Object.entries(views).forEach(([k, el]) => { el.hidden = k !== view; });
    topActions.hidden = view !== "inbox";
  }

  const fmt = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", dateStyle: "medium", timeStyle: "short" });

  async function api(url, opts) {
    const res = await fetch(url, Object.assign({ headers: { "Content-Type": "application/json", Accept: "application/json" }, credentials: "same-origin" }, opts || {}));
    let data = {};
    try { data = await res.json(); } catch (_) {}
    return { res, data };
  }

  async function init() {
    const { data } = await api("/api/admin/session");
    if (!data.configured) return show("setup");
    if (!data.authenticated) return show("login");
    show("inbox");
    load();
  }

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("login-error");
    err.hidden = true;
    const password = $("password").value;
    if (!password) { err.textContent = "Ange lösenordet."; err.hidden = false; return; }
    const { res, data } = await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password }) });
    if (res.ok) { $("password").value = ""; show("inbox"); load(); return; }
    err.textContent = res.status === 429 ? "För många försök. Vänta en stund och försök igen." : (data.error || "Inloggningen misslyckades.");
    err.hidden = false;
  });

  $("logout-btn").addEventListener("click", async () => {
    await api("/api/admin/logout", { method: "POST" });
    inquiries = [];
    show("login");
  });

  $("refresh-btn").addEventListener("click", () => load());

  document.querySelectorAll(".filter").forEach((btn) => {
    btn.addEventListener("click", () => {
      filter = btn.dataset.filter;
      document.querySelectorAll(".filter").forEach((b) => {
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
    const note = $("email-note");
    note.textContent = data.emailMode === "none"
      ? "E-postavisering är inte aktiverad ännu – alla förfrågningar sparas här."
      : "E-postavisering är aktiverad för nya förfrågningar.";
    render();
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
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

  init();
})();
