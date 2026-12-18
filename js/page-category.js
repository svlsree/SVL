import {
  buildCategoryUrl,
  buildProductUrl
} from "./slv-catalog.js";
import { escapeHtml, initSharedShell } from "./shared-shell.js";
import { applyPageSeo, buildCanonicalUrl, buildCategorySeoGraph } from "./svl-seo.js";
import {
  attachImageFallback,
  getLiveCategories,
  getLiveCategoryBySlug,
  subscribeStoreChanges
} from "./svl-store.js";
import { scoreWeightedFields } from "./svl-search.js";

const params = new URLSearchParams(window.location.search);
let slug = params.get("cat");
if (!slug) {
  const pathName = window.location.pathname.replace(/^\/+|\/+$/g, "");
  if (pathName && pathName !== "category.html" && pathName !== "category") {
    slug = pathName.replace(/\.html?$/i, "");
  }
}

const slugsList = (slug || "").split(",").map((s) => s.trim()).filter(Boolean);
const isCombined = slugsList.length > 1;
const customTitle = params.get("title");
function resolveActiveCat() {
  const liveCats = getLiveCategories();
  const baseCats = isCombined
    ? slugsList.map((s) => getLiveCategoryBySlug(s))
    : [getLiveCategoryBySlug(slug)];

  return {
    liveCats,
    activeCat: isCombined
      ? {
          ...baseCats[0],
          title: customTitle || baseCats.map((c) => c.title).join(" & "),
          tagline: baseCats.map((c) => c.shortName).join(" • "),
          introText: baseCats.map((c) => c.introText).join(" "),
          models: baseCats.flatMap((c) =>
            c.models.map((m) => ({ ...m, _catSlug: c.slug, _catTitle: c.title }))
          )
        }
      : {
          ...baseCats[0],
          title: customTitle || baseCats[0].title,
          models: baseCats[0].models.map((m) => ({
            ...m,
            _catSlug: baseCats[0].slug,
            _catTitle: baseCats[0].title
          }))
        }
  };
}

let { liveCats: CATEGORIES, activeCat } = resolveActiveCat();

const activeNavKey =
  activeCat.slug === "power-tools"
    ? "accessories"
    : activeCat.slug === "components-parts"
      ? "components"
      : "products";

initSharedShell({ activeNav: activeNavKey });
document.title = `${activeCat.title} (${activeCat.models.length} Products) — SVL Machines`;

const breadcrumbTitle = document.getElementById("cat-breadcrumb-title");
const pageCode = document.getElementById("cat-page-code");
const pageTagline = document.getElementById("cat-page-tagline");
const pageTitle = document.getElementById("cat-page-title");
const pageIntro = document.getElementById("cat-page-intro");
const switchSelect = document.getElementById("cat-switch-select");
const filterInput = document.getElementById("cat-filter-input");
const gridEl = document.getElementById("cat-products-grid");

function syncCategoryHeaderAndSelect() {
  const resolved = resolveActiveCat();
  CATEGORIES = resolved.liveCats;
  activeCat = resolved.activeCat;
  const canonicalUrl = buildCanonicalUrl(`/category?cat=${encodeURIComponent(activeCat.slug)}`);
  const metaDesc =
    activeCat.metaDescription ||
    activeCat.introText ||
    `Explore ${activeCat.models.length} industrial models under ${activeCat.title} supplied by SVL Machinery and Equipment Trading India Pvt Ltd.`;
  applyPageSeo({
    title: `${activeCat.title} (${activeCat.models.length} Products) — SVL Machines`,
    description: metaDesc,
    canonicalUrl,
    ogImage: activeCat.fallbackHeroImage || "",
    jsonLd: buildCategorySeoGraph({ category: activeCat, canonicalUrl })
  });
  if (breadcrumbTitle) breadcrumbTitle.textContent = activeCat.title;
  if (pageCode) pageCode.textContent = `Product Category ${activeCat.code} / ${String(CATEGORIES.length).padStart(2, "0")} • ${activeCat.models.length} Products`;
  if (pageTagline) pageTagline.textContent = activeCat.tagline;
  if (pageTitle) pageTitle.textContent = activeCat.title;
  if (pageIntro) pageIntro.textContent = activeCat.introText || activeCat.metaDescription;
  if (switchSelect) {
    const visibleSwitchCats = CATEGORIES.filter(
      (c) => c.slug !== "other-equipments" || c.models.length > 0 || c.slug === activeCat.slug
    );
    switchSelect.innerHTML = visibleSwitchCats.map(
      (c) => `<option value="${escapeHtml(c.slug)}" ${c.slug === activeCat.slug ? "selected" : ""}>${escapeHtml(c.code)}. ${escapeHtml(c.title)} (${c.models.length})</option>`
    ).join("");
  }
}

syncCategoryHeaderAndSelect();
if (switchSelect) {
  switchSelect.addEventListener("change", () => {
    window.location.href = buildCategoryUrl(switchSelect.value);
  });
}

function renderProducts() {
  if (!gridEl) return;
  const rawQuery = (filterInput?.value || "").trim();

  let list = [...activeCat.models];
  if (rawQuery) {
    list = list
      .map((m) => {
        const specTxt = (m.specs || []).map((s) => `${s.label} ${s.value}`).join(" ");
        const score = scoreWeightedFields(
          [
            { text: m.name, weight: 1.8, fuzzy: true },
            { text: m._catTitle || activeCat.title, weight: 1.1, fuzzy: true },
            { text: m.description, weight: 0.75, fuzzy: false },
            { text: specTxt, weight: 0.7, fuzzy: false }
          ],
          rawQuery
        );
        return { m, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.m);
  }

  if (!list.length) {
    gridEl.innerHTML = `<p style="color:var(--text-muted);padding:20px 0;">No products matched &ldquo;${escapeHtml(rawQuery)}&rdquo; in ${escapeHtml(activeCat.title)}. Please check your spelling or try a different keyword.</p>`;
    return;
  }

  gridEl.innerHTML = list
    .map((m) => {
      const mCatSlug = m._catSlug || activeCat.slug;
      const mCatTitle = m._catTitle || activeCat.title;
      const prodUrl = buildProductUrl(mCatSlug, m.id);
      return `
        <article class="product-card">
          <a href="${prodUrl}" target="_blank" rel="noopener noreferrer" class="product-thumb-box" title="Open ${escapeHtml(m.name)} in new tab">
            <img src="${escapeHtml(m.mainImage)}" alt="${escapeHtml(m.name)}" loading="lazy">
            ${m.videoCode ? `<span class="product-video-badge"><i class="fas fa-play"></i> Demo Video</span>` : ""}
          </a>
          <div class="product-card-body">
            <span class="product-card-cat">${escapeHtml(mCatTitle)}</span>
            <h2 class="product-card-title"><a href="${prodUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(m.name)}</a></h2>
            <div class="product-card-footer">
              <a href="${prodUrl}" target="_blank" rel="noopener noreferrer" class="btn-view-product">
                <span>View &amp; Request Quote</span>
                <i class="fas fa-arrow-up-right-from-square"></i>
              </a>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
  attachImageFallback(gridEl);
}

renderProducts();
subscribeStoreChanges(() => {
  syncCategoryHeaderAndSelect();
  renderProducts();
});
if (filterInput) filterInput.addEventListener("input", renderProducts);
