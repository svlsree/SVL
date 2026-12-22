import {
  COMPANY,
  buildCategoryUrl,
  buildProductUrl
} from "./slv-catalog.js";
import { escapeHtml, initSharedShell, addSavedQuoteItem, showQuoteSuccessToast } from "./shared-shell.js";
import { buildAbsoluteProductUrl, isScratchAdminRoute } from "./svl-api.js";
import { applyPageSeo, buildCanonicalUrl, buildProductSeoGraph, buildSeoProductImageUrl } from "./svl-seo.js";
import {
  attachImageFallback,
  fetchSingleProductBySlug,
  findLiveProductExact,
  isStoreHydrated,
  resetImageFallbackState,
  submitQuoteRequest,
  subscribeStoreChanges
} from "./svl-store.js";

function ensureAdminHeadAssets() {
  document.title = "SVL Admin Console — Catalog & Storefront Portal";
  const robotsMeta = document.querySelector('meta[name="robots"]');
  if (robotsMeta) {
    robotsMeta.setAttribute("content", "noindex, nofollow");
  } else {
    const robots = document.createElement("meta");
    robots.name = "robots";
    robots.content = "noindex, nofollow";
    document.head.appendChild(robots);
  }
  document.querySelector('link[rel="canonical"]')?.remove();
  if (!document.querySelector('link[href="css/admin.css"]')) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "css/admin.css";
    document.head.appendChild(link);
  }
}

async function bootScratchAdminPortal() {
  ensureAdminHeadAssets();
  const { ADMIN_BODY_HTML } = await import("./admin-shell-markup.js");
  document.body.className = "admin-body";
  document.body.innerHTML = ADMIN_BODY_HTML;
  document.documentElement.classList.remove("svl-scratch-admin-pending");
  await import("./admin-portal.js");
}

function bootStorefrontProductPage() {
  initSharedShell({ activeNav: "products" });

  const params = new URLSearchParams(window.location.search);
  const requestedCat = params.get("cat");
  const requestedId = params.get("id");
  let currentCategory = null;
  let currentProduct = null;
  let currentImages = [];
  let singleFetchTriggered = false;
  let activeImageSwapId = 0;

  function setMainImageSrc(nextSrc, altText = "") {
    const mainFrame = document.getElementById("pdp-main-frame");
    const mainImg = document.getElementById("pdp-main-img");
    if (!mainImg || !nextSrc) return;
    if (altText) mainImg.alt = altText;

    if (
      mainImg.dataset.svlRequestedSrc === nextSrc &&
      !mainFrame?.classList.contains("is-image-unavailable")
    ) {
      if (mainImg.complete && mainImg.naturalWidth > 0) {
        mainImg.classList.remove("is-image-pending");
        mainFrame?.classList.remove("is-image-loading", "is-image-unavailable");
      }
      return;
    }

    const swapId = ++activeImageSwapId;
    mainImg.dataset.svlRequestedSrc = nextSrc;
    resetImageFallbackState(mainImg);
    mainFrame?.classList.remove("is-image-unavailable");
    mainFrame?.classList.add("is-image-loading");
    mainImg.classList.add("is-image-pending");

    const revealIfReady = () => {
      if (swapId !== activeImageSwapId) return;
      mainImg.classList.remove("is-image-pending");
      mainFrame?.classList.remove("is-image-loading", "is-image-unavailable");
    };

    const handleUnavailable = () => {
      if (swapId !== activeImageSwapId) return;
      const fallbackIdx = currentImages.findIndex((u) => u && u !== nextSrc);
      if (fallbackIdx >= 0) {
        setMainImageSrc(currentImages[fallbackIdx], altText);
        return;
      }
      mainFrame?.classList.remove("is-image-loading");
      mainFrame?.classList.add("is-image-unavailable");
      mainImg.classList.add("is-image-pending");
    };

    mainImg.addEventListener("load", revealIfReady, { once: true });
    mainImg.addEventListener("svl:image-unavailable", handleUnavailable, { once: true });
    mainImg.src = nextSrc;

    if (mainImg.complete && mainImg.naturalWidth > 0) {
      revealIfReady();
    }
  }

  function renderProductPage() {
    const match = findLiveProductExact(requestedCat, requestedId);
    const { category, product, exactMatch } = match;

    if (!product || (!exactMatch && requestedId && !isStoreHydrated())) {
      if (requestedId && !singleFetchTriggered) {
        singleFetchTriggered = true;
        fetchSingleProductBySlug(requestedId, window.__svlEarlyProductFetch || null);
      }
      return;
    }

    document.documentElement.classList.remove("svl-pdp-booting");
    currentCategory = category;
    currentProduct = product;
    if (!category || !product) return;

    document.title = `${product.name} — ${COMPANY.legalName}`;

    const catUrl = buildCategoryUrl(category.slug);
    const catBreadcrumb = document.getElementById("pdp-cat-breadcrumb");
    const prodBreadcrumb = document.getElementById("pdp-prod-breadcrumb");
    const catPill = document.getElementById("pdp-category-pill");
    const titleEl = document.getElementById("pdp-title");
    const descEl = document.getElementById("pdp-description");
    const thumbStrip = document.getElementById("pdp-thumb-strip");
    const videoCard = document.getElementById("pdp-video-card");
    const videoIframe = document.getElementById("pdp-video-iframe");
    const quoteSubtitle = document.getElementById("pdp-quote-subtitle");

    if (catBreadcrumb) {
      catBreadcrumb.textContent = category.title;
      catBreadcrumb.href = catUrl;
    }
    if (prodBreadcrumb) prodBreadcrumb.textContent = product.name;
    if (catPill) {
      catPill.textContent = `${category.code} • ${category.title}`;
      catPill.href = catUrl;
    }
    if (titleEl) titleEl.textContent = product.name;
    if (descEl) {
      const cleanDesc = String(product.description || "").trim();
      descEl.textContent = cleanDesc;
      descEl.hidden = !cleanDesc;
    }
    if (quoteSubtitle) quoteSubtitle.textContent = `Request price & dispatch availability for ${product.name}.`;

    currentImages = product.galleryImages?.length ? product.galleryImages : [product.mainImage];
    attachImageFallback(document.querySelector("main"));
    if (currentImages[0]) {
      setMainImageSrc(currentImages[0], product.name);
    }

    const canonicalUrl = buildCanonicalUrl(`/product?cat=${encodeURIComponent(category.slug)}&id=${encodeURIComponent(product.id)}`);
    const metaDesc =
      String(product.description || "").trim() ||
      `${product.name} in ${category.title} supplied by SVL Machinery and Equipment Trading India Pvt Ltd. Request pricing, technical specs and dispatch availability.`;
    const seoGraph = buildProductSeoGraph({
      product,
      category,
      canonicalUrl,
      imageUrls: currentImages
    });
    const primarySeoImg =
      seoGraph["@graph"]?.[0]?.image?.[0] ||
      buildSeoProductImageUrl({
        urlOrPath: currentImages[0] || product.mainImage || category.fallbackHeroImage || "",
        productName: product.name,
        productSlug: product.id,
        index: 0
      });
    applyPageSeo({
      title: `${product.name} — ${category.title} | SVL Machines`,
      description: metaDesc,
      canonicalUrl,
      ogType: "product",
      ogImage: primarySeoImg,
      jsonLd: seoGraph
    });

    if (thumbStrip && currentImages.length > 0) {
      thumbStrip.innerHTML = currentImages
        .map(
          (imgPath, idx) => `
          <button type="button" class="pdp-thumb-btn ${idx === 0 ? "is-active" : ""}" data-img="${escapeHtml(imgPath)}" aria-label="View angle ${idx + 1}">
            <img src="${escapeHtml(imgPath)}" alt="${escapeHtml(product.name)} view ${idx + 1}">
          </button>
        `
        )
        .join("");

      thumbStrip.querySelectorAll(".pdp-thumb-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          setMainImageSrc(btn.dataset.img, product.name);
          thumbStrip.querySelectorAll(".pdp-thumb-btn").forEach((b) => b.classList.remove("is-active"));
          btn.classList.add("is-active");
        });
      });
    }

    if (product.videoCode && videoCard && videoIframe) {
      videoCard.hidden = false;
      videoIframe.src = `https://www.youtube.com/embed/${encodeURIComponent(product.videoCode)}?rel=0`;
    }

    const relatedSection = document.getElementById("pdp-related-section");
    const relatedGrid = document.getElementById("pdp-related-grid");
    const relatedAllLink = document.getElementById("pdp-related-all-link");
    const relatedHeading = document.getElementById("pdp-related-heading");

    if (relatedAllLink) relatedAllLink.href = catUrl;
    if (relatedHeading) relatedHeading.textContent = `Suggested Products in ${category.title}`;

    if (relatedGrid) {
      const siblings = category.models.filter((m) => m.id !== product.id).slice(0, 4);
      if (!siblings.length && relatedSection) {
        relatedSection.style.display = "none";
      } else {
        if (relatedSection) relatedSection.style.display = "";
        relatedGrid.innerHTML = siblings
          .map((m) => {
            const u = buildProductUrl(category.slug, m.id);
            return `
              <article class="product-card">
                <a href="${u}" target="_blank" rel="noopener noreferrer" class="product-thumb-box" title="Open ${escapeHtml(m.name)}">
                  <img src="${escapeHtml(m.mainImage)}" alt="${escapeHtml(m.name)}" loading="lazy">
                </a>
                <div class="product-card-body">
                  <span class="product-card-cat">${escapeHtml(category.title)}</span>
                  <h3 class="product-card-title"><a href="${u}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.name)}</a></h3>
                  <div class="product-card-footer">
                    <a href="${u}" target="_blank" rel="noopener noreferrer" class="btn-view-product">
                      <span>View &amp; Request Quote</span>
                      <i class="fas fa-arrow-up-right-from-square"></i>
                    </a>
                  </div>
                </div>
              </article>
            `;
          })
          .join("");
      }
    }

    attachImageFallback(document.querySelector("main"));
  }

  renderProductPage();
  subscribeStoreChanges(renderProductPage);

  const pdpForm = document.getElementById("pdp-quote-form");
  const pdpStatus = document.getElementById("pdp-q-status");
  if (pdpForm) {
    pdpForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!currentProduct || !currentCategory) return;

      const submitBtn = pdpForm.querySelector('button[type="submit"]');
      const buyer = document.getElementById("pdp-q-name")?.value.trim() || "Buyer";
      const companyName = document.getElementById("pdp-q-company")?.value.trim() || "";
      const buyerEmail = document.getElementById("pdp-q-email")?.value.trim() || "";
      const buyerPhone = document.getElementById("pdp-q-phone")?.value.trim() || "";
      const buyerNotes = document.getElementById("pdp-q-notes")?.value.trim() || "";
      const websiteHp = document.getElementById("pdp-q-website-hp")?.value || "";

      if (submitBtn) submitBtn.disabled = true;
      if (pdpStatus) {
        pdpStatus.hidden = false;
        pdpStatus.textContent = "Submitting quotation request...";
      }

      try {
        await submitQuoteRequest({
          source: "Product Specification Page",
          customerName: buyer,
          companyName,
          email: buyerEmail,
          phone: buyerPhone,
          productId: currentProduct.dbId,
          productSlug: currentProduct.id,
          productName: currentProduct.name,
          productCategory: currentCategory.title,
          productCategorySlug: currentCategory.slug,
          productImage: currentImages[0] || currentProduct.mainImage || currentCategory.fallbackHeroImage,
          productUrl: buildAbsoluteProductUrl(currentCategory.slug, currentProduct.id),
          message: buyerNotes,
          website_hp: websiteHp
        });

        addSavedQuoteItem(currentProduct.name);
        if (pdpStatus) {
          pdpStatus.hidden = true;
          pdpStatus.textContent = "";
        }
        pdpForm.reset();
        showQuoteSuccessToast("Quote request sent.");
      } catch (err) {
        if (pdpStatus) {
          pdpStatus.hidden = false;
          pdpStatus.textContent = err.message || "Could not submit quotation request. Please try again.";
        }
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }
}

if (isScratchAdminRoute()) {
  bootScratchAdminPortal().catch((err) => {
    document.documentElement.classList.remove("svl-scratch-admin-pending");
    console.error("Failed to initialize maintenance admin portal:", err);
  });
} else {
  bootStorefrontProductPage();
}
