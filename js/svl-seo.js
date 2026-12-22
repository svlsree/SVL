export const CANONICAL_ORIGIN = "https://svlmachines.com";

export function buildCanonicalUrl(pathAndQuery = "/") {
  const clean = String(pathAndQuery || "/").trim();
  if (/^https?:\/\//i.test(clean)) return clean;
  const normalized = clean.startsWith("/") ? clean : `/${clean}`;
  return `${CANONICAL_ORIGIN}${normalized}`;
}

function slugifySeoToken(value, fallback = "svl-machinery") {
  const cleaned = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

function extractDriveFileId(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const apiMatch = raw.match(/\/api\/drive\/images\/([a-zA-Z0-9_-]{8,128})(?:[/?#]|$)/);
  if (apiMatch) return apiMatch[1];
  const seoMatch = raw.match(/\/images\/products\/([a-zA-Z0-9_-]{8,128})(?:\/|$)/);
  if (seoMatch) return seoMatch[1];
  return "";
}

export function resolvePublicAssetUrl(urlOrPath) {
  const raw = String(urlOrPath || "").trim();
  if (!raw) return `${CANONICAL_ORIGIN}/SVL%20Logo.png`;
  if (/onrender\.com|drive\.google\.com|googleusercontent\.com/i.test(raw)) {
    const fid = extractDriveFileId(raw);
    return fid
      ? `${CANONICAL_ORIGIN}/images/products/${encodeURIComponent(fid)}/svl-equipment.jpg`
      : `${CANONICAL_ORIGIN}/SVL%20Logo.png`;
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/^https?:\/\/www\.svlmachines\.com/i, CANONICAL_ORIGIN);
  }
  const encoded = raw.startsWith("/") ? raw : `/${raw}`;
  return `${CANONICAL_ORIGIN}${encoded.replaceAll(" ", "%20")}`;
}

export function buildSeoProductImageUrl({ urlOrPath, productName = "", productSlug = "", index = 0 } = {}) {
  const raw = String(urlOrPath || "").trim();
  if (!raw) return `${CANONICAL_ORIGIN}/SVL%20Logo.png`;
  if (/\/images\/products\/[a-zA-Z0-9_-]+/.test(raw) && !/onrender\.com/i.test(raw)) {
    return resolvePublicAssetUrl(raw);
  }
  const fid = extractDriveFileId(raw);
  if (fid) {
    const token = slugifySeoToken(productName || productSlug, "svl-industrial-machinery");
    const suffix = index > 0 ? `-${index + 1}` : "";
    return `${CANONICAL_ORIGIN}/images/products/${encodeURIComponent(fid)}/${token}${suffix}.jpg`;
  }
  return resolvePublicAssetUrl(raw);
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
  const preferredSeoList = Array.isArray(product?.seoImages) && product.seoImages.length
    ? product.seoImages
    : imageUrls.length
      ? imageUrls
      : [product.mainImage || category.fallbackHeroImage];

  const imgs = Array.from(
    new Set(
      preferredSeoList
        .filter(Boolean)
        .map((urlOrPath, idx) =>
          buildSeoProductImageUrl({
            urlOrPath,
            productName: product.name,
            productSlug: product.id,
            index: idx
          })
        )
    )
  );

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
        url: canonicalUrl,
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
