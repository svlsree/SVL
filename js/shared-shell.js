import {
  COMPANY,
  buildCategoryUrl,
  buildProductUrl
} from "./slv-catalog.js";
import { buildTelHref, getLiveCategories, getLiveSiteInfo, subscribeStoreChanges } from "./svl-store.js";
import { searchCatalog } from "./svl-search.js";
import { initMaintenanceGate } from "./svl-maintenance.js";

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

let quoteToastTimer = null;
export function lockPageScroll() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const state = (window.__svlScrollLockState = window.__svlScrollLockState || { count: 0 });
  state.count += 1;
  if (state.count === 1) {
    document.documentElement.classList.add("svl-scroll-locked");
    document.body.classList.add("svl-scroll-locked");
    try {
      window.__svlLenis?.stop();
    } catch {
      // Ignore if Lenis is absent
    }
  }
}

export function unlockPageScroll() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const state = (window.__svlScrollLockState = window.__svlScrollLockState || { count: 0 });
  state.count = Math.max(0, state.count - 1);
  if (state.count === 0) {
    document.documentElement.classList.remove("svl-scroll-locked");
    document.body.classList.remove("svl-scroll-locked");
    try {
      window.__svlLenis?.start();
    } catch {
      // Ignore if Lenis is absent
    }
  }
}

function isPointOverVisibleImage(x, y) {
  if (typeof document === "undefined") return false;
  const imgs = document.querySelectorAll("img");
  for (const img of imgs) {
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
      return true;
    }
  }
  return false;
}

function hardenImageElement(img) {
  if (!img || img.nodeType !== 1) return;
  img.setAttribute("draggable", "false");
  img.draggable = false;
}

export function initImageProtection() {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__svlImageProtectionActive) return;
  window.__svlImageProtectionActive = true;

  document.querySelectorAll("img").forEach(hardenImageElement);

  const observer = new MutationObserver((mutations) => {
    for (const mut of mutations) {
      for (const node of mut.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === "IMG") {
          hardenImageElement(node);
        } else if (node.querySelectorAll) {
          node.querySelectorAll("img").forEach(hardenImageElement);
        }
      }
    }
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener(
    "dragstart",
    (e) => {
      if (
        e.target?.tagName === "IMG" ||
        e.target?.closest?.(
          "img, .product-thumb-box, .dir-cat-thumb, .pdp-main-frame, .pdp-thumb-btn, .svl-marquee-img-box, .svl-quick-modal-media, .svl-quick-thumb-btn, .team-photo-wrap, .search-result-item"
        )
      ) {
        e.preventDefault();
      }
    },
    true
  );

  document.addEventListener(
    "contextmenu",
    (e) => {
      const target = e.target;
      const inProtectedMedia = target?.closest?.(
        "img, .product-thumb-box, .dir-cat-thumb, .pdp-main-frame, .pdp-thumb-btn, .svl-marquee-img-box, .svl-quick-modal-media, .svl-quick-thumb-btn, .team-photo-wrap, .search-result-item img, picture, figure"
      );
      if (inProtectedMedia || isPointOverVisibleImage(e.clientX, e.clientY)) {
        e.preventDefault();
      }
    },
    true
  );
}

export function showQuoteSuccessToast(message = "Quote request sent.") {
  if (typeof document === "undefined") return;
  let toast = document.getElementById("svl-floating-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "svl-floating-toast";
    toast.className = "svl-floating-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
  }
  toast.innerHTML = `<i class="fas fa-circle-check" aria-hidden="true"></i><span>${escapeHtml(message)}</span>`;
  toast.classList.add("is-visible");
  window.clearTimeout(quoteToastTimer);
  quoteToastTimer = window.setTimeout(() => {
    toast.classList.remove("is-visible");
  }, 2000);
}

function getNavItems(activeNav) {
  return [
    { key: "home", label: "Home", href: "/" },
    { key: "profile", label: "About Us", href: "/profile" },
    { key: "products", label: "Products", href: "/products-and-services" },
    { key: "accessories", label: "Accessories & Attachments", href: buildCategoryUrl("power-tools") },
    { key: "components", label: "Components & Spare Parts", href: buildCategoryUrl("components-parts") },
    { key: "imports-exports", label: "Imports and Exports", isStaticRich: true },
    { key: "contact", label: "Contact Us", href: "#contact" }
  ];
}

export function getSavedQuoteCount() {
  try {
    const raw = JSON.parse(localStorage.getItem("svl_rfq_items") || "[]");
    return Array.isArray(raw) ? raw.length : 0;
  } catch {
    return 0;
  }
}

export function addSavedQuoteItem(name) {
  try {
    const raw = JSON.parse(localStorage.getItem("svl_rfq_items") || "[]");
    const list = Array.isArray(raw) ? raw : [];
    if (name && !list.includes(name)) list.push(name);
    localStorage.setItem("svl_rfq_items", JSON.stringify(list));
    const el = document.getElementById("rfq-count");
    if (el) el.textContent = `${list.length} ${list.length === 1 ? "Item" : "Items"}`;
    return list.length;
  } catch {
    return 0;
  }
}

export function initSharedShell({ activeNav = "home", onQuoteJump = null } = {}) {
  initImageProtection();
  initMaintenanceGate({ mode: "storefront" });
  const headerSlot = document.getElementById("site-header-slot");
  const footerSlot = document.getElementById("site-footer-slot");
  const navItems = getNavItems(activeNav);
  const itemCount = getSavedQuoteCount();
  const siteInfo = getLiveSiteInfo();
  const telHref = buildTelHref(siteInfo.displayPhone);
  const quoteTargetHref = activeNav === "home" ? "#quote" : "/#quote";

  if (headerSlot) {
    const navLinksHtml = navItems
      .map((item) =>
        item.isStaticRich
          ? `<li><span class="nav-rich-badge" aria-label="${escapeHtml(item.label)}"><i class="fas fa-globe" aria-hidden="true"></i><span>${escapeHtml(item.label)}</span></span></li>`
          : `<li><a href="${item.href}" class="${activeNav === item.key ? "is-active" : ""}">${escapeHtml(item.label)}</a></li>`
      )
      .join("");

    const mobileLinksHtml = navItems
      .map((item, idx) =>
        item.isStaticRich
          ? `<li><span class="mobile-nav-rich"><span>${String(idx + 1).padStart(2, "0")}. ${escapeHtml(item.label)}</span><i class="fas fa-globe" aria-hidden="true"></i></span></li>`
          : `<li><a href="${item.href}"><span>${String(idx + 1).padStart(2, "0")}. ${escapeHtml(item.label)}</span><i class="fas fa-chevron-right"></i></a></li>`
      )
      .join("");

    headerSlot.innerHTML = `
      <div class="top-bar">
        <div class="container top-bar-inner">
          <div class="contact-info">
            <a href="${escapeHtml(telHref)}" data-svl-display-phone-link data-svl-has-icon><i class="fas fa-phone"></i> <span data-svl-display-phone-text>${escapeHtml(siteInfo.displayPhone)}</span></a>
            <a href="mailto:${escapeHtml(siteInfo.displayEmail)}" data-svl-display-email-link data-svl-has-icon><i class="fas fa-envelope"></i> <span data-svl-display-email-text>${escapeHtml(siteInfo.displayEmail)}</span></a>
          </div>
          <div class="top-bar-right">
            <div class="top-bar-socials" aria-label="Social Media Channels">
              <a href="https://www.facebook.com/" target="_blank" rel="noopener noreferrer" class="top-social-btn" aria-label="Facebook"><i class="fab fa-facebook-f"></i></a>
              <a href="https://twitter.com/" target="_blank" rel="noopener noreferrer" class="top-social-btn" aria-label="Twitter"><i class="fab fa-twitter"></i></a>
              <a href="https://www.google.com/" target="_blank" rel="noopener noreferrer" class="top-social-btn" aria-label="Google"><i class="fab fa-google-plus-g"></i></a>
              <a href="https://www.instagram.com/" target="_blank" rel="noopener noreferrer" class="top-social-btn" aria-label="Instagram"><i class="fab fa-instagram"></i></a>
              <a href="/sitemap" target="_blank" rel="noopener noreferrer" class="top-social-btn" aria-label="Sitemap Feed"><i class="fas fa-rss"></i></a>
            </div>
            <a href="${quoteTargetHref}" class="rfq-pill-btn" id="rfq-pill-btn">
              <i class="fas fa-shopping-cart"></i>
              <span id="rfq-count">${itemCount} ${itemCount === 1 ? "Item" : "Items"}</span>
            </a>
          </div>
        </div>
      </div>

      <header class="site-header">
        <div class="container header-inner">
          <a href="/" class="brand-logo" aria-label="${escapeHtml(COMPANY.legalName)} Home">
            <img src="SVL Logo.png" alt="${escapeHtml(COMPANY.brandName)}">
          </a>

          <nav class="main-nav" aria-label="Primary Navigation">
            <ul>${navLinksHtml}</ul>
          </nav>

          <div class="header-actions">
            <button type="button" class="icon-btn" id="search-open-btn" aria-label="Search Products & Categories" title="Search Products (Ctrl+K)">
              <i class="fas fa-search"></i>
            </button>
            <a href="${quoteTargetHref}" class="btn-primary-nav" id="header-quote-cta">
              <span>Request a Quote</span>
            </a>
            <button type="button" class="hamburger-btn" id="hamburger-btn" aria-label="Toggle Menu" aria-expanded="false" aria-controls="mobile-drawer">
              <i class="fas fa-bars"></i>
            </button>
          </div>
        </div>
        <div class="scroll-progress-bar" aria-hidden="true"></div>

        <nav class="mobile-drawer" id="mobile-drawer" aria-label="Mobile Navigation">
          <ul>
            ${mobileLinksHtml}
          </ul>
        </nav>
      </header>
    `;
  }

  function renderFooterCategories() {
    if (!footerSlot) return;
    const liveCats = getLiveCategories().filter((c) => c.slug !== "other-equipments");
    const quickCats = liveCats.slice(0, 5)
      .map(
        (cat) =>
          `<li><a href="${buildCategoryUrl(cat.slug)}">${escapeHtml(cat.code)}. ${escapeHtml(cat.title)}</a></li>`
      )
      .join("");
    const moreCats = liveCats.slice(5, 10)
      .map(
        (cat) =>
          `<li><a href="${buildCategoryUrl(cat.slug)}">${escapeHtml(cat.code)}. ${escapeHtml(cat.title)}</a></li>`
      )
      .join("");
    const col1 = footerSlot.querySelector("[data-footer-cat-col='1']");
    const col2 = footerSlot.querySelector("[data-footer-cat-col='2']");
    if (col1) col1.innerHTML = quickCats;
    if (col2) col2.innerHTML = moreCats;
  }

  if (footerSlot) {
    const liveCats = getLiveCategories().filter((c) => c.slug !== "other-equipments");
    const quickCats = liveCats.slice(0, 5)
      .map(
        (cat) =>
          `<li><a href="${buildCategoryUrl(cat.slug)}">${escapeHtml(cat.code)}. ${escapeHtml(cat.title)}</a></li>`
      )
      .join("");
    const moreCats = liveCats.slice(5, 10)
      .map(
        (cat) =>
          `<li><a href="${buildCategoryUrl(cat.slug)}">${escapeHtml(cat.code)}. ${escapeHtml(cat.title)}</a></li>`
      )
      .join("");

    footerSlot.innerHTML = `
      <footer class="site-footer" id="contact">
        <div class="container">
          <div class="footer-grid">
            <div class="footer-brand">
              <img src="SVL Logo.png" alt="SVL Machinery and Equipment Trading India Pvt Ltd">
              <p class="footer-legal-name">SVL Machinery and Equipment Trading India Pvt Ltd</p>
              <div class="footer-contact-list">
                <a href="${escapeHtml(telHref)}" data-svl-display-phone-link data-svl-has-icon><i class="fas fa-phone"></i> <span data-svl-display-phone-text>${escapeHtml(siteInfo.displayPhone)}</span></a>
                <a href="mailto:${escapeHtml(siteInfo.displayEmail)}" data-svl-display-email-link data-svl-has-icon><i class="fas fa-envelope"></i> <span data-svl-display-email-text>${escapeHtml(siteInfo.displayEmail)}</span></a>
                <span><i class="fas fa-location-dot"></i> # 3rd Floor, No.49 A, Sri Sai Garden Layout, T C Palya Main Road, Ramurthy Nagar, Bangalore-560016.</span>
              </div>
            </div>

            <div class="footer-col">
              <h4>Company</h4>
              <ul>
                <li><a href="/">Home</a></li>
                <li><a href="/profile">About Us</a></li>
                <li><a href="/products-and-services">Products &amp; Services</a></li>
                <li><a href="${buildCategoryUrl("power-tools")}">Accessories &amp; Attachments</a></li>
                <li><a href="${buildCategoryUrl("components-parts")}">Components &amp; Spare Parts</a></li>
                <li><a href="${quoteTargetHref}">Request a Quote</a></li>
                <li><a href="/sitemap">Sitemap</a></li>
                <li><a href="/privacy-policy">Privacy Policy</a></li>
                <li><a href="/terms-of-service">Terms of Service</a></li>
              </ul>
            </div>

            <div class="footer-col">
              <h4>Product Categories</h4>
              <ul data-footer-cat-col="1">${quickCats}</ul>
            </div>

            <div class="footer-col">
              <h4>Machinery &amp; Parts</h4>
              <ul data-footer-cat-col="2">${moreCats}</ul>
            </div>
          </div>

          <div class="footer-bottom">
            <span>&copy; ${new Date().getFullYear()} SVL Machinery and Equipment Trading India Pvt Ltd. All Rights Reserved.</span>
          </div>
        </div>
      </footer>
    `;
    subscribeStoreChanges(renderFooterCategories);
  }

  function applyLiveSiteInfoToDom() {
    const info = getLiveSiteInfo();
    const hrefPhone = buildTelHref(info.displayPhone);
    const hrefEmail = `mailto:${info.displayEmail}`;

    document.querySelectorAll("[data-svl-display-phone-link]").forEach((el) => {
      el.setAttribute("href", hrefPhone);
      if (el.hasAttribute("data-svl-has-icon")) {
        const span = el.querySelector("[data-svl-display-phone-text]");
        if (span) span.textContent = info.displayPhone;
      } else {
        el.textContent = info.displayPhone;
      }
    });

    document.querySelectorAll("[data-svl-display-email-link]").forEach((el) => {
      el.setAttribute("href", hrefEmail);
      if (el.hasAttribute("data-svl-has-icon")) {
        const span = el.querySelector("[data-svl-display-email-text]");
        if (span) span.textContent = info.displayEmail;
      } else {
        el.textContent = info.displayEmail;
      }
    });

    document.querySelectorAll("[data-svl-pdp-call-link]").forEach((el) => {
      el.setAttribute("href", hrefPhone);
      const label = el.querySelector("[data-svl-display-phone-call-text]");
      if (label) label.textContent = `Call ${info.displayPhone}`;
    });
  }

  applyLiveSiteInfoToDom();
  subscribeStoreChanges(applyLiveSiteInfoToDom);

  // Inject shared Search Modal once
  let searchModal = document.getElementById("search-modal");
  if (!searchModal) {
    searchModal = document.createElement("div");
    searchModal.id = "search-modal";
    searchModal.className = "search-modal";
    searchModal.hidden = true;
    searchModal.setAttribute("role", "dialog");
    searchModal.setAttribute("aria-modal", "true");
    searchModal.setAttribute("aria-label", "Search Equipment Catalog");
    searchModal.setAttribute("data-lenis-prevent", "");
    searchModal.innerHTML = `
      <div class="search-modal-card" data-lenis-prevent>
        <div class="search-modal-top">
          <i class="fas fa-search"></i>
          <input type="search" id="search-modal-input" placeholder="Search any category or product (e.g., Concrete, Baler, CNC)...">
          <button type="button" class="search-close-btn" id="search-close-btn" aria-label="Close Search"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="search-results" id="search-results" data-lenis-prevent></div>
      </div>
    `;
    document.body.appendChild(searchModal);
  }

  // Keep main navbar always fixed on scroll; hide .top-bar smoothly once scrolled past top
  const syncTopBarVisibility = () => {
    if (headerSlot) {
      headerSlot.classList.toggle("is-scrolled", window.scrollY > 12);
    }
  };
  syncTopBarVisibility();
  window.addEventListener("scroll", syncTopBarVisibility, { passive: true });

  // Wire header mobile drawer
  const mobileDrawer = document.getElementById("mobile-drawer");
  const hamburgerBtn = document.getElementById("hamburger-btn");
  if (hamburgerBtn && mobileDrawer) {
    const closeDrawer = () => {
      if (!mobileDrawer.classList.contains("is-open")) return;
      mobileDrawer.classList.remove("is-open");
      hamburgerBtn.setAttribute("aria-expanded", "false");
    };
    hamburgerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = !mobileDrawer.classList.contains("is-open");
      mobileDrawer.classList.toggle("is-open", open);
      hamburgerBtn.setAttribute("aria-expanded", String(open));
    });
    mobileDrawer.querySelectorAll("a").forEach((a) => {
      a.addEventListener("click", closeDrawer);
    });
    document.addEventListener("click", (e) => {
      if (!mobileDrawer.contains(e.target) && !hamburgerBtn.contains(e.target)) {
        closeDrawer();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeDrawer();
    });
  }

  // Smooth scroll if CTA clicked on same page
  const quoteNavLinks = document.querySelectorAll('#header-quote-cta, #rfq-pill-btn, a[href="#quote"]');
  if (activeNav === "home" && typeof onQuoteJump === "function") {
    quoteNavLinks.forEach((lnk) => {
      lnk.addEventListener("click", (e) => {
        e.preventDefault();
        onQuoteJump();
      });
    });
  }
  const contactNavLinks = document.querySelectorAll('a[href="#contact"]');
  contactNavLinks.forEach((lnk) => {
    lnk.addEventListener("click", (e) => {
      const contactEl = document.getElementById("contact");
      if (contactEl) {
        e.preventDefault();
        contactEl.scrollIntoView({ behavior: "smooth" });
      }
    });
  });

  // Wire Search Modal
  const searchOpenBtn = document.getElementById("search-open-btn");
  const searchCloseBtn = document.getElementById("search-close-btn");
  const searchInput = document.getElementById("search-modal-input");
  const searchResults = document.getElementById("search-results");
  let lastTrigger = null;

  function renderSearch(query) {
    if (!searchResults) return;
    const rawQuery = (query || "").trim();
    const { matchedCategories, matchedProducts } = searchCatalog(getLiveCategories(), rawQuery, {
      categoryLimit: 6,
      productLimit: 24
    });

    if (rawQuery && !matchedCategories.length && !matchedProducts.length) {
      searchResults.innerHTML = `
        <div class="search-empty-state">
          <strong>No matching categories or products found for &ldquo;${escapeHtml(rawQuery)}&rdquo;</strong>
          <p>Please check your spelling or search for another category or product name (such as Concrete Testing, Power Tools, CNC, or Baler).</p>
        </div>
      `;
      return;
    }

    const sections = [];

    if (matchedCategories.length) {
      sections.push(`
        <div class="search-group-label">${rawQuery ? "Matching Categories" : "Browse Categories"}</div>
        <div class="search-category-list">
          ${matchedCategories
            .map(
              ({ cat }) => `
              <a href="${buildCategoryUrl(cat.slug)}" class="search-category-chip">
                <span class="search-category-code">${escapeHtml(cat.code)}</span>
                <span class="search-category-title">${escapeHtml(cat.title)}</span>
                <span class="search-category-count">${cat.models.length}</span>
              </a>
            `
            )
            .join("")}
        </div>
      `);
    }

    if (matchedProducts.length) {
      sections.push(`
        <div class="search-group-label">${rawQuery ? "Matching Products" : "Featured Products"}</div>
        ${matchedProducts
          .map(
            ({ cat, m }) => `
            <a href="${buildProductUrl(cat.slug, m.id)}" target="_blank" rel="noopener noreferrer" class="search-result-item">
              <img src="${escapeHtml(m.mainImage)}" alt="${escapeHtml(m.name)}" loading="lazy">
              <div class="search-result-meta">
                <div class="search-result-name">${escapeHtml(m.name)}</div>
                <div class="search-result-sub">${escapeHtml(cat.code)} • ${escapeHtml(cat.title)}</div>
              </div>
              <span class="search-result-price">${escapeHtml(m.price)}</span>
            </a>
          `
          )
          .join("")}
      `);
    }

    searchResults.innerHTML = sections.join("");
  }

  subscribeStoreChanges(() => {
    if (!searchModal.hidden) {
      renderSearch(searchInput?.value || "");
    }
  });

  function openSearch() {
    if (!searchModal.hidden) return;
    lastTrigger = document.activeElement;
    searchModal.hidden = false;
    lockPageScroll();
    renderSearch("");
    setTimeout(() => searchInput?.focus(), 40);
  }

  function closeSearch() {
    if (searchModal.hidden) return;
    searchModal.hidden = true;
    unlockPageScroll();
    if (lastTrigger && typeof lastTrigger.focus === "function") lastTrigger.focus();
  }

  // Prevent wheel/touch scrolling on backdrop or outside the results list from scrolling the page
  searchModal.addEventListener(
    "wheel",
    (e) => {
      if (!searchResults || !searchResults.contains(e.target)) {
        e.preventDefault();
        return;
      }
      if (searchResults.scrollHeight <= searchResults.clientHeight) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
  searchModal.addEventListener(
    "touchmove",
    (e) => {
      if (!searchResults || !searchResults.contains(e.target) || searchResults.scrollHeight <= searchResults.clientHeight) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  if (searchOpenBtn) searchOpenBtn.addEventListener("click", openSearch);
  if (searchCloseBtn) searchCloseBtn.addEventListener("click", closeSearch);
  searchModal.addEventListener("click", (e) => {
    if (e.target === searchModal) closeSearch();
  });
  if (searchInput) {
    searchInput.addEventListener("input", (e) => renderSearch(e.target.value));
  }
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (searchModal.hidden) openSearch();
      else closeSearch();
    } else if (e.key === "Escape") {
      closeSearch();
      if (mobileDrawer) mobileDrawer.classList.remove("is-open");
    }
  });
}
