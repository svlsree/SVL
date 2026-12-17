import { escapeHtml, initSharedShell, showQuoteSuccessToast } from "./shared-shell.js";
import { buildAbsoluteProductUrl } from "./svl-api.js";
import {
  attachImageFallback,
  getLiveCategories,
  getLiveLeadershipProfiles,
  getLiveSiteInfo,
  submitQuoteRequest,
  subscribeStoreChanges
} from "./svl-store.js";

const gsap = window.gsap;
const ScrollTrigger = window.ScrollTrigger;
const Lenis = window.Lenis;

if (gsap && ScrollTrigger) {
  gsap.registerPlugin(ScrollTrigger);
}

const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const lenis = Lenis
  ? new Lenis({
      duration: prefersReducedMotion ? 0.01 : 1.05,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: !prefersReducedMotion,
      wheelMultiplier: 1,
      touchMultiplier: 1.25
    })
  : null;

if (typeof window !== "undefined") {
  window.__svlLenis = lenis;
}

if (lenis && ScrollTrigger) {
  lenis.on("scroll", ScrollTrigger.update);
}

function scrollToTarget(target, offset = -72) {
  if (lenis) {
    lenis.scrollTo(target, { offset, duration: prefersReducedMotion ? 0 : 0.85 });
  } else if (typeof target === "number") {
    window.scrollTo({ top: target, behavior: "smooth" });
  } else {
    document.querySelector(target)?.scrollIntoView({ behavior: "smooth" });
  }
}

initSharedShell({
  activeNav: "home",
  onQuoteJump: () => scrollToTarget("#quote", -72)
});

// Populate 10-category quote select + live services headings + 3 leadership cards
const quoteCategorySelect = document.getElementById("quote-category");
const quoteForm = document.getElementById("svl-quote-form");
const quoteStatusMsg = document.getElementById("quote-status-msg");
const leadershipGridEl = document.getElementById("leadership-grid");

function renderHomeLiveSections() {
  const liveCats = getLiveCategories();
  const homeCats = liveCats.filter((c) => c.slug !== "other-equipments");
  const otherCat = liveCats.find((c) => c.slug === "other-equipments") || {
    code: "11",
    slug: "other-equipments",
    title: "Other Equipments"
  };
  const quoteDropdownCats = [...homeCats, otherCat];

  // Sync homepage 10 category overview titles (never include other-equipments on homepage)
  document.querySelectorAll("#services-overview .svl-service-box").forEach((box) => {
    const href = box.getAttribute("href") || "";
    const slugMatch = href.match(/cat=([^&]+)/);
    if (!slugMatch) return;
    const cat = homeCats.find((c) => c.slug === decodeURIComponent(slugMatch[1]));
    const h3 = box.querySelector("h3");
    if (cat && h3) h3.textContent = cat.title;
  });

  // Sync quote category dropdown (includes 11. Other Equipments at the end)
  if (quoteCategorySelect) {
    const prevVal = quoteCategorySelect.value;
    quoteCategorySelect.innerHTML =
      `<option value="" disabled ${prevVal ? "" : "selected"}>Product Category</option>` +
      quoteDropdownCats
        .map(
          (c) => `<option value="${escapeHtml(c.slug)}">${escapeHtml(c.code || "11")}. ${escapeHtml(c.title)}</option>`
        )
        .join("");
    if (prevVal) quoteCategorySelect.value = prevVal;
  }

  // Sync 3 permanent leadership profile cards
  if (leadershipGridEl) {
    const profiles = getLiveLeadershipProfiles();
    leadershipGridEl.innerHTML = profiles
      .map((card) => {
        const hasImg = Boolean(card.image);
        return `
          <article class="team-card ${card.isDirector ? "is-director" : ""}">
            <div class="team-photo-wrap ${hasImg ? "" : "is-empty"}">
              ${
                hasImg
                  ? `<img src="${escapeHtml(card.image)}" alt="${escapeHtml(card.name)}" loading="lazy">`
                  : ""
              }
              <span class="team-role-pill"><i class="${escapeHtml(card.pillIcon || "fas fa-award")}"></i> ${escapeHtml(card.pill)}</span>
            </div>
            <div class="team-body">
              <h3 class="team-name">${escapeHtml(card.name)}</h3>
              ${card.designation ? `<div class="team-title">${escapeHtml(card.designation)}</div>` : ""}
              ${card.description ? `<p class="team-desc">${escapeHtml(card.description)}</p>` : ""}
              <div class="team-credentials">
                ${(card.tags || []).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}
              </div>
            </div>
          </article>
        `;
      })
      .join("");
    attachImageFallback(leadershipGridEl);
  }
}

renderHomeLiveSections();
subscribeStoreChanges(renderHomeLiveSections);

if (quoteForm) {
  quoteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = quoteForm.querySelector('button[type="submit"]');
    const name = document.getElementById("quote-name")?.value.trim() || "Partner";
    const companyName = document.getElementById("quote-company")?.value.trim() || "";
    const email = document.getElementById("quote-email")?.value.trim() || "";
    const phone = document.getElementById("quote-phone")?.value.trim() || "";
    const catSlug = quoteCategorySelect?.value || "";
    const catText = quoteCategorySelect?.options[quoteCategorySelect.selectedIndex]?.text || "Machinery Equipment";
    const modelRef = document.getElementById("quote-model")?.value.trim() || "";
    const notes = document.getElementById("quote-notes")?.value.trim() || "";
    const websiteHp = document.getElementById("quote-website-hp")?.value || "";

    if (submitBtn) submitBtn.disabled = true;
    if (quoteStatusMsg) {
      quoteStatusMsg.hidden = false;
      quoteStatusMsg.textContent = "Submitting your quotation request...";
    }

    try {
      const catObj = getLiveCategories().find((c) => c.slug === catSlug);
      const matchedProduct = modelRef
        ? (catObj?.models || []).find((m) => m.name.toLowerCase() === modelRef.toLowerCase())
        : null;

      await submitQuoteRequest({
        source: "Homepage Quote Form",
        customerName: name,
        companyName,
        email,
        phone,
        productCategorySlug: catSlug,
        productCategory: catText.replace(/^\d+\.\s*/, ""),
        productId: matchedProduct?.dbId,
        productSlug: matchedProduct?.id,
        productName: modelRef || `${catText.replace(/^\d+\.\s*/, "")} Inquiry`,
        productUrl: matchedProduct ? buildAbsoluteProductUrl(catSlug, matchedProduct.id) : "",
        message: notes,
        website_hp: websiteHp
      });

      if (quoteStatusMsg) {
        quoteStatusMsg.hidden = true;
        quoteStatusMsg.textContent = "";
      }
      quoteForm.reset();
      showQuoteSuccessToast("Quote request sent.");
    } catch (err) {
      if (quoteStatusMsg) {
        const contactPhone = getLiveSiteInfo().displayPhone;
        quoteStatusMsg.hidden = false;
        quoteStatusMsg.textContent = err.message || `Could not submit quotation request. Please try again or call ${contactPhone}.`;
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// Smooth anchor scrolling for local anchors (#products, #quote)
document.querySelectorAll('a[href^="#"]').forEach((link) => {
  link.addEventListener("click", (e) => {
    const href = link.getAttribute("href");
    if (!href || href === "#") return;
    if (document.querySelector(href)) {
      e.preventDefault();
      scrollToTarget(href, -72);
    }
  });
});

// Hero right-stage interactive vertical stack slider is mounted by js/hero-slider.bundle.js into #hero-visual-stage

// ============================================================================
// GSAP SCROLL PROGRESS & SCENE CHOREOGRAPHY
// ============================================================================
// (#products editorial sticky card stack is rendered by js/editorial-stack.bundle.js via React + Framer Motion)
if (gsap && ScrollTrigger) {
  gsap.to(".scroll-progress-bar", {
    scaleX: 1,
    ease: "none",
    scrollTrigger: {
      trigger: document.body,
      start: "top top",
      end: "bottom bottom",
      scrub: true
    }
  });
}

if (gsap) {
  const onTick = (time) => {
    if (lenis) lenis.raf(time * 1000);
  };
  gsap.ticker.add(onTick);
  gsap.ticker.lagSmoothing(0);
}

window.addEventListener("resize", () => {
  if (lenis) lenis.resize();
  if (ScrollTrigger) ScrollTrigger.refresh();
});

window.addEventListener("load", () => {
  if (lenis) lenis.resize();
  if (ScrollTrigger) ScrollTrigger.refresh();
  if (window.location.hash === "#quote" || window.location.hash === "#contact") {
    setTimeout(() => scrollToTarget(window.location.hash, -72), 140);
  }
});
