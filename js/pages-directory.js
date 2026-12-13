import { buildCategoryUrl, buildProductUrl } from "./slv-catalog.js";
import { escapeHtml, initSharedShell } from "./shared-shell.js";
import {
  attachImageFallback,
  getLiveCategories,
  subscribeStoreChanges
} from "./svl-store.js";

initSharedShell({ activeNav: "products" });

const gridEl = document.getElementById("directory-grid");
const filterInput = document.getElementById("dir-filter-input");
const countLabel = document.getElementById("dir-count-label");

function renderDirectory(query = "") {
  const q = query.trim().toLowerCase();
  const liveCats = getLiveCategories();
  const standardCats = liveCats.filter((c) => c.slug !== "other-equipments");
  const otherCat = liveCats.find((c) => c.slug === "other-equipments");
  const hasOtherProducts = Boolean(otherCat && Array.isArray(otherCat.models) && otherCat.models.length > 0);

  const matchesQuery = (cat) => {
    if (!q) return true;
    const matchCat = `${cat.title} ${cat.tagline} ${cat.introText}`.toLowerCase().includes(q);
    const matchModels = (cat.models || []).some((m) => m.name.toLowerCase().includes(q));
    return matchCat || matchModels;
  };

  const filtered = standardCats.filter(matchesQuery);
  const showOtherCard = hasOtherProducts && matchesQuery(otherCat);
  const visibleCats = showOtherCard ? [...filtered, otherCat] : filtered;

  if (countLabel) {
    const totalListings = visibleCats.reduce((acc, c) => acc + c.models.length, 0);
    countLabel.textContent = `${visibleCats.length} Product Categories • ${totalListings} Products`;
  }

  if (!gridEl) return;
  if (!visibleCats.length) {
    gridEl.innerHTML = `<div class="catalog-empty-state"><p>No product categories matched "${escapeHtml(query)}".</p><button type="button" class="catalog-reset-btn" id="dir-reset-btn">Clear Filter</button></div>`;
    const resetBtn = document.getElementById("dir-reset-btn");
    if (resetBtn && filterInput) {
      resetBtn.addEventListener("click", () => {
        filterInput.value = "";
        renderDirectory("");
      });
    }
    return;
  }

  const standardCardsHtml = filtered
    .map((cat) => {
      const topModels = cat.models.slice(0, 3);
      return `
        <article class="dir-cat-card">
          <div class="dir-cat-header">
            <span class="dir-cat-code">PRODUCT CATEGORY ${escapeHtml(cat.code)}</span>
            <span class="dir-cat-count">${cat.models.length} Product${cat.models.length > 1 ? "s" : ""}</span>
          </div>
          <div class="dir-cat-heading">
            <h2 class="dir-cat-title"><a href="${buildCategoryUrl(cat.slug)}">${escapeHtml(cat.title)}</a></h2>
            <p class="dir-cat-tagline">${escapeHtml(cat.tagline)}</p>
          </div>
          <div class="dir-cat-thumbs">
            ${topModels
              .map(
                (m) => `
              <a href="${buildProductUrl(cat.slug, m.id)}" target="_blank" rel="noopener noreferrer" class="dir-cat-thumb" title="${escapeHtml(m.name)}">
                <img src="${escapeHtml(m.mainImage)}" alt="${escapeHtml(m.name)}" loading="lazy">
              </a>
            `
              )
              .join("")}
          </div>
          <div class="dir-cat-links">
            ${topModels
              .map(
                (m) => {
                  const metaText = m.numericPrice ? m.price : "View Product";
                  return `
              <a href="${buildProductUrl(cat.slug, m.id)}" target="_blank" rel="noopener noreferrer" class="dir-cat-item-link">
                <span class="dir-cat-item-name">${escapeHtml(m.name)}</span>
                <span class="dir-cat-item-meta">${escapeHtml(metaText)} <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></span>
              </a>
            `;
                }
              )
              .join("")}
          </div>
          <div class="dir-cat-footer">
            <a href="${buildCategoryUrl(cat.slug)}" class="dir-cat-cta">
              <span>Explore ${cat.models.length} Products in Category</span>
              <i class="fas fa-arrow-right"></i>
            </a>
          </div>
        </article>
      `;
    })
    .join("");

  const otherCardHtml = showOtherCard
    ? `
        <article class="dir-cat-card">
          <div class="dir-cat-header">
            <span class="dir-cat-code">PRODUCT CATEGORY ${escapeHtml(otherCat.code || "11")}</span>
            <span class="dir-cat-count">${otherCat.models.length} Product${otherCat.models.length > 1 ? "s" : ""}</span>
          </div>
          <div class="dir-cat-heading">
            <h2 class="dir-cat-title"><a href="${buildCategoryUrl(otherCat.slug)}">${escapeHtml(otherCat.title || "Other Equipments")}</a></h2>
            <p class="dir-cat-tagline">Click to see products</p>
          </div>
          <div class="dir-cat-footer">
            <a href="${buildCategoryUrl(otherCat.slug)}" class="dir-cat-cta">
              <span>Click to see products</span>
              <i class="fas fa-arrow-right"></i>
            </a>
          </div>
        </article>
      `
    : "";

  gridEl.innerHTML = standardCardsHtml + otherCardHtml;
  attachImageFallback(gridEl);
}

renderDirectory();
subscribeStoreChanges(() => renderDirectory(filterInput?.value || ""));
if (filterInput) {
  filterInput.addEventListener("input", (e) => renderDirectory(e.target.value));
}
