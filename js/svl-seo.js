export const CANONICAL_ORIGIN = "https://svlmachines.com";

export function buildCanonicalUrl(pathAndQuery = "/") {
  const clean = String(pathAndQuery || "/").trim();
  if (/^https?:\/\//i.test(clean)) return clean;
  const normalized = clean.startsWith("/") ? clean : `/${clean}`;
  return `${CANONICAL_ORIGIN}${normalized}`;
}

export function resolvePublicAssetUrl(urlOrPath) {
  const raw = String(urlOrPath || "").trim();
  if (!raw) return `${CANONICAL_ORIGIN}/SVL%20Logo.png`;
  if (/^https?:\/\//i.test(raw)) return raw;
  const encoded = raw.startsWith("/") ? raw : `/${raw}`;
  return `${CANONICAL_ORIGIN}${encoded.replaceAll(" ", "%20")}`;
}

function upsertMeta(selectorAttr, selectorVal, content) {
  if (typeof document === "undefined" || !content) return;
  let el = document.head.querySelector(`meta[${selectorAttr}="${selectorVal}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(selectorAttr, selectorVal);
    document.head.appendChild(el);
  }
  el.setAttribute("content", String(content));
}

export function setCanonicalLink(href) {
  if (typeof document === "undefined" || !href) return;
  let link = document.head.querySelector('link[rel="canonical"]');
  if (!link) {
    link = document.createElement("link");
    link.setAttribute("rel", "canonical");
    document.head.appendChild(link);
  }
  link.setAttribute("href", href);
}

export function setDynamicJsonLd(schemaObj, id = "svl-dynamic-jsonld") {
  if (typeof document === "undefined" || !schemaObj) return;
  let script = document.getElementById(id);
  if (!script) {
    script = document.createElement("script");
    script.type = "application/ld+json";
    script.id = id;
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(schemaObj);
}

export function applyPageSeo({
  title,
  description,
  canonicalUrl,
  ogType = "website",
  ogImage = `${CANONICAL_ORIGIN}/SVL%20Logo.png`,
  robots = "index, follow, max-image-preview:large",
  jsonLd = null
} = {}) {
  if (typeof document === "undefined") return;
  if (title) document.title = title;
  if (description) upsertMeta("name", "description", description);
  if (robots) upsertMeta("name", "robots", robots);
  if (canonicalUrl) setCanonicalLink(canonicalUrl);

  upsertMeta("property", "og:site_name", "SVL Machines");
  upsertMeta("property", "og:type", ogType);
  if (title) upsertMeta("property", "og:title", title);
  if (description) upsertMeta("property", "og:description", description);
  if (canonicalUrl) upsertMeta("property", "og:url", canonicalUrl);
  if (ogImage) upsertMeta("property", "og:image", resolvePublicAssetUrl(ogImage));

  upsertMeta("name", "twitter:card", "summary_large_image");
  if (title) upsertMeta("name", "twitter:title", title);
  if (description) upsertMeta("name", "twitter:description", description);
  if (ogImage) upsertMeta("name", "twitter:image", resolvePublicAssetUrl(ogImage));

  if (jsonLd) setDynamicJsonLd(jsonLd);
}

export function buildOrganizationRef() {
  return { "@id": `${CANONICAL_ORIGIN}/#organization` };
}

export function buildBreadcrumbSchema(items = []) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: buildCanonicalUrl(item.url)
    }))
  };
}

export function buildCategorySeoGraph({ category, canonicalUrl }) {
  const models = Array.isArray(category?.models) ? category.models : [];
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "CollectionPage",
        "@id": `${canonicalUrl}#webpage`,
        url: canonicalUrl,
        name: `${category.title} — SVL Machines`,
        description: category.metaDescription || category.introText || `${category.title} industrial machinery and equipment supplied by SVL Machines.`,
        isPartOf: { "@id": `${CANONICAL_ORIGIN}/#website` },
        about: buildOrganizationRef()
      },
      buildBreadcrumbSchema([
        { name: "Home", url: "/" },
        { name: "Products & Services", url: "/products-and-services" },
        { name: category.title, url: `/category?cat=${encodeURIComponent(category.slug)}` }
      ]),
      {
        "@type": "ItemList",
        name: `${category.title} Equipment Models`,
        numberOfItems: models.length,
        itemListElement: models.slice(0, 25).map((m, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          name: m.name,
          url: buildCanonicalUrl(`/product?cat=${encodeURIComponent(m._catSlug || category.slug)}&id=${encodeURIComponent(m.id)}`)
        }))
      }
    ]
  };
}

export function buildProductSeoGraph({ product, category, canonicalUrl, imageUrls = [] }) {
  const imgs = (imageUrls.length ? imageUrls : [product.mainImage || category.fallbackHeroImage])
    .filter(Boolean)
    .map(resolvePublicAssetUrl);

  const cleanDesc =
    String(product.description || "").trim() ||
    `${product.name} in ${category.title} supplied by SVL Machinery and Equipment Trading India Pvt Ltd. Request quotation, technical specifications and domestic or global dispatch.`;

  const numericPriceMatch = String(product.price || "").replace(/,/g, "").match(/\b(\d+(?:\.\d{1,2})?)\b/);
  const hasExplicitNumericPrice = Boolean(product.numericPrice || (numericPriceMatch && !/price on request/i.test(product.price || "")));

  const offer = {
    "@type": "Offer",
    url: canonicalUrl,
    availability: "https://schema.org/InStock",
    seller: {
      "@type": "Organization",
      name: "SVL Machinery and Equipment Trading India Pvt Ltd",
      url: `${CANONICAL_ORIGIN}/`
    }
  };
  if (hasExplicitNumericPrice && numericPriceMatch) {
    offer.price = numericPriceMatch[1];
    offer.priceCurrency = "INR";
  }

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Product",
        "@id": `${canonicalUrl}#product`,
        name: product.name,
        description: cleanDesc,
        sku: product.id,
        category: category.title,
        image: imgs,
        brand: {
          "@type": "Brand",
          name: "SVL Machines"
        },
        offers: offer
      },
      buildBreadcrumbSchema([
        { name: "Home", url: "/" },
        { name: "Products & Services", url: "/products-and-services" },
        { name: category.title, url: `/category?cat=${encodeURIComponent(category.slug)}` },
        { name: product.name, url: `/product?cat=${encodeURIComponent(category.slug)}&id=${encodeURIComponent(product.id)}` }
      ])
    ]
  };
}
