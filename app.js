(() => {
  const header = document.querySelector(".site-header");
  const toggleBtn = document.getElementById("menu-toggle");
  const closeBtn = document.getElementById("drawer-close");
  const drawer = document.getElementById("mobile-drawer");
  const backdrop = document.getElementById("drawer-backdrop");

  const setDrawer = (open) => {
    if (!drawer || !backdrop || !toggleBtn) return;
    drawer.classList.toggle("is-open", open);
    backdrop.classList.toggle("is-open", open);
    document.body.classList.toggle("drawer-open", open);
    toggleBtn.setAttribute("aria-expanded", String(open));
    drawer.setAttribute("aria-hidden", String(!open));
    if (open) {
      closeBtn?.focus();
    } else {
      toggleBtn.focus();
    }
  };

  toggleBtn?.addEventListener("click", () => {
    const isOpen = drawer?.classList.contains("is-open");
    setDrawer(!isOpen);
  });

  closeBtn?.addEventListener("click", () => setDrawer(false));
  backdrop?.addEventListener("click", () => setDrawer(false));

  drawer?.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => setDrawer(false));
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drawer?.classList.contains("is-open")) {
      setDrawer(false);
    }
  });

  const onScroll = () => {
    if (!header) return;
    header.classList.toggle("is-scrolled", window.scrollY > 10);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Lightweight progressive scroll-reveal (only below initial viewport + failsafe)
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const targets = Array.from(document.querySelectorAll("[data-reveal]"));
  if (!reducedMotion && "IntersectionObserver" in window && targets.length > 0) {
    const vh = window.innerHeight || 900;
    const belowFold = targets.filter((el) => el.getBoundingClientRect().top > vh * 0.96);

    belowFold.forEach((el) => el.classList.add("reveal-pending"));

    const reveal = (el) => {
      el.classList.remove("reveal-pending");
      el.classList.add("reveal-visible");
    };

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            reveal(entry.target);
            observer.unobserve(entry.target);
          }
        });
      },
      { rootMargin: "0px 0px -30px 0px", threshold: 0.05 }
    );

    belowFold.forEach((el) => observer.observe(el));

    // Failsafe so full-page captures or fast jumps never leave anything hidden
    window.setTimeout(() => {
      belowFold.forEach((el) => {
        if (el.classList.contains("reveal-pending")) {
          reveal(el);
          observer.unobserve(el);
        }
      });
    }, 900);
  }

  // ===== Begär kontakt — inquiry form =====
  const form = document.getElementById("inquiry-form");
  if (form) {
    const serviceChips = Array.from(form.querySelectorAll("#service-chips .chip"));
    const cityChips = Array.from(form.querySelectorAll("#city-chips .chip"));
    const cityOther = document.getElementById("inq-city-other");
    const nameInput = document.getElementById("inq-name");
    const phoneInput = document.getElementById("inq-phone");
    const emailInput = document.getElementById("inq-email");
    const messageInput = document.getElementById("inq-message");
    const submitBtn = document.getElementById("inq-submit");
    const submitLabel = submitBtn.querySelector(".btn-label");
    const formError = document.getElementById("form-error");
    const successCard = document.getElementById("inquiry-success");
    const againBtn = document.getElementById("inquiry-again");

    const showError = (id, text) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text || "";
      el.hidden = !text;
    };

    serviceChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        const on = chip.getAttribute("aria-pressed") === "true";
        chip.setAttribute("aria-pressed", on ? "false" : "true");
        if (serviceChips.some((c) => c.getAttribute("aria-pressed") === "true")) showError("services-error", "");
      });
    });

    const selectCity = (chip) => {
      const already = chip.getAttribute("aria-checked") === "true";
      cityChips.forEach((c) => c.setAttribute("aria-checked", "false"));
      if (!already) chip.setAttribute("aria-checked", "true");
      const other = !already && chip.dataset.city === "Annan ort";
      cityOther.hidden = !other;
      if (other) cityOther.focus();
    };
    cityChips.forEach((chip) => chip.addEventListener("click", () => selectCity(chip)));

    const emailOk = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
    const phoneOk = (v) => v.replace(/\D/g, "").length >= 6;

    const validate = () => {
      let firstBad = null;
      const fail = (el) => { if (!firstBad && el) firstBad = el; };

      const services = serviceChips.filter((c) => c.getAttribute("aria-pressed") === "true");
      showError("services-error", services.length ? "" : "Välj minst en tjänst.");
      if (!services.length) fail(serviceChips[0]);

      const name = nameInput.value.trim();
      const nameBad = name.length < 2;
      showError("name-error", nameBad ? "Skriv ditt namn." : "");
      nameInput.setAttribute("aria-invalid", nameBad ? "true" : "false");
      if (nameBad) fail(nameInput);

      const phone = phoneInput.value.trim();
      const email = emailInput.value.trim();
      let contactMsg = "";
      if (!phone && !email) contactMsg = "Fyll i telefonnummer eller e-postadress så att Zoki kan nå dig.";
      else if (phone && !phoneOk(phone)) contactMsg = "Kontrollera telefonnumret.";
      else if (email && !emailOk(email)) contactMsg = "Kontrollera e-postadressen.";
      showError("contact-error", contactMsg);
      phoneInput.setAttribute("aria-invalid", contactMsg && (!email || phone) ? "true" : "false");
      emailInput.setAttribute("aria-invalid", contactMsg && !phone ? "true" : "false");
      if (contactMsg) fail(phone && !phoneOk(phone) ? phoneInput : email && !emailOk(email) ? emailInput : phoneInput);

      const message = messageInput.value.trim();
      const msgBad = message.length < 5;
      showError("message-error", msgBad ? "Beskriv kort vad du behöver hjälp med." : "");
      messageInput.setAttribute("aria-invalid", msgBad ? "true" : "false");
      if (msgBad) fail(messageInput);

      if (firstBad) {
        firstBad.focus({ preventScroll: true });
        firstBad.scrollIntoView({ behavior: "smooth", block: "center" });
        return null;
      }

      const cityChip = cityChips.find((c) => c.getAttribute("aria-checked") === "true");
      let city = cityChip ? cityChip.dataset.city : "";
      if (city === "Annan ort" && cityOther.value.trim()) city = cityOther.value.trim();

      return {
        services: services.map((c) => c.dataset.service),
        name,
        phone,
        email,
        city,
        message,
        website: (form.elements.website && form.elements.website.value) || "",
      };
    };

    const setLoading = (on) => {
      submitBtn.disabled = on;
      submitBtn.classList.toggle("is-loading", on);
      submitLabel.textContent = on ? "Skickar..." : "Skicka förfrågan";
    };

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      formError.hidden = true;
      const payload = validate();
      if (!payload) return;
      setLoading(true);
      try {
        const res = await fetch("/api/inquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(payload),
        });
        let data = {};
        try { data = await res.json(); } catch (_) {}
        if (res.ok && data.ok) {
          form.hidden = true;
          successCard.hidden = false;
          successCard.focus({ preventScroll: true });
          successCard.scrollIntoView({ behavior: "smooth", block: "center" });
        } else if (res.status === 429) {
          formError.textContent = "För många försök på kort tid. Vänta en stund och försök igen.";
          formError.hidden = false;
        } else if (res.status === 400 && data.error) {
          formError.textContent = data.error;
          formError.hidden = false;
        } else {
          formError.textContent = "Något gick fel när förfrågan skulle skickas. Försök igen om en liten stund.";
          formError.hidden = false;
        }
      } catch (_) {
        formError.textContent = "Kunde inte nå servern. Kontrollera din uppkoppling och försök igen.";
        formError.hidden = false;
      } finally {
        setLoading(false);
      }
    });

    againBtn?.addEventListener("click", () => {
      form.reset();
      serviceChips.forEach((c) => c.setAttribute("aria-pressed", "false"));
      cityChips.forEach((c) => c.setAttribute("aria-checked", "false"));
      cityOther.hidden = true;
      successCard.hidden = true;
      form.hidden = false;
      serviceChips[0].focus({ preventScroll: true });
    });
  }
})();
