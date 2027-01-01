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
})();
