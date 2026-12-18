import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");

function readEnvLocalPublicOnly() {
  const out = {};
  for (const filename of [".env", ".env.local"]) {
    const envPath = path.join(ROOT, filename);
    if (!fs.existsSync(envPath)) continue;
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      // STRICT ALLOWLIST: never read secret keys or ADMIN_EMAIL into frontend builds
      if (
        [
          "VITE_SUPABASE_URL",
          "VITE_SUPABASE_ANON_KEY",
          "VITE_SUPABASE_PUBLISHABLE_KEY",
          "VITE_API_BASE_URL",
          "VITE_GOOGLE_CLIENT_ID",
          "VITE_GOOGLE_PICKER_API_KEY",
          "VITE_CUSTOMER_SITE_URL",
          "VITE_ADMIN_SITE_URL",
          "SUPABASE_URL",
          "SUPABASE_PUBLISHABLE_KEY",
          "SUPABASE_ANON_KEY"
        ].includes(k)
      ) {
        out[k] = v;
      }
    }
  }
  return out;
}

const localPublic = readEnvLocalPublicOnly();
const rawApiBase = (process.env.VITE_API_BASE_URL || localPublic.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const customerSiteUrl = (process.env.VITE_CUSTOMER_SITE_URL || localPublic.VITE_CUSTOMER_SITE_URL || "").replace(/\/+$/, "");
// Hide Render/remote backend origin in client bundle when running behind same-origin /api proxy
const apiBaseUrl = /onrender\.com/i.test(rawApiBase) ? "" : rawApiBase;

const runtimeConfig = {
  supabaseUrl: process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || localPublic.VITE_SUPABASE_URL || localPublic.SUPABASE_URL || "",
  supabaseAnonKey:
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    localPublic.VITE_SUPABASE_ANON_KEY ||
    localPublic.VITE_SUPABASE_PUBLISHABLE_KEY ||
    localPublic.SUPABASE_PUBLISHABLE_KEY ||
    localPublic.SUPABASE_ANON_KEY ||
    "",
  apiBaseUrl,
  googleClientId: process.env.VITE_GOOGLE_CLIENT_ID || localPublic.VITE_GOOGLE_CLIENT_ID || "",
  googlePickerApiKey: process.env.VITE_GOOGLE_PICKER_API_KEY || localPublic.VITE_GOOGLE_PICKER_API_KEY || "",
  customerSiteUrl,
  adminSiteUrl: (process.env.VITE_ADMIN_SITE_URL || localPublic.VITE_ADMIN_SITE_URL || "").replace(/\/+$/, "")
};

const runtimeConfigJs = `// Auto-generated public runtime configuration (contains NO secret keys)
window.__SVL_CONFIG__ = Object.freeze(${JSON.stringify(runtimeConfig, null, 2)});
`;

fs.writeFileSync(path.join(ROOT, "js", "runtime-config.js"), runtimeConfigJs, "utf8");

// Generate shared Admin Portal body markup module so special routes render identical DOM without extra CORS fetches
const adminHtmlRaw = fs.readFileSync(path.join(ROOT, "admin.html"), "utf8");
const adminBodyMatch = adminHtmlRaw.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
if (!adminBodyMatch) {
  throw new Error("Could not extract <body> markup from admin.html");
}
const adminBodyHtml = adminBodyMatch[1]
  .replace(/<script\b[\s\S]*?<\/script>/gi, "")
  .trim();
const adminShellMarkupJs = `// Auto-generated from admin.html during build — DO NOT EDIT MANUALLY
export const ADMIN_BODY_HTML = ${JSON.stringify(adminBodyHtml)};
`;
fs.writeFileSync(path.join(ROOT, "js", "admin-shell-markup.js"), adminShellMarkupJs, "utf8");

const HTML_PAGES = [
  "index.html",
  "category.html",
  "product.html",
  "products-and-services.html",
  "profile.html",
  "photos.html",
  "corporate-video.html",
  "testimonial.html",
  "sitemap.html",
  "admin.html",
  "privacy-policy.html",
  "terms-of-service.html"
];

const CATEGORY_ALIAS_PAGES = [
  "agricultural.html",
  "construction.html",
  "industrial.html",
  "food-processing.html",
  "printing-machinery.html",
  "medical-cleaning.html",
  "recycling-waste.html",
  "commercial-vehicles.html",
  "power-tools.html",
  "components-parts.html"
];

const STATIC_ROOT_FILES = [
  ".nojekyll",
  "robots.txt",
  "sitemap.xml",
  "SVL Logo.png",
  "SVL-Logo-cropped.png",
  "SVL-Logo-trans.png"
];

const CANONICAL_ORIGIN = "https://svlmachines.com";

function escapeXml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

async function fetchLiveSitemapCatalog(supabaseUrl, supabaseAnonKey) {
  if (!supabaseUrl || !supabaseAnonKey) return null;
  const headers = {
    apikey: supabaseAnonKey,
    Authorization: `Bearer ${supabaseAnonKey}`,
    Accept: "application/json"
  };

  try {
    const catRes = await fetch(
      `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/categories?select=id,slug,display_order,updated_at&is_active=eq.true&order=display_order.asc,id.asc`,
      { headers, signal: AbortSignal.timeout(8000) }
    );
    if (!catRes.ok) return null;
    const cats = await catRes.json();
    if (!Array.isArray(cats) || !cats.length) return null;

    const allProducts = [];
    let offset = 0;
    const pageSize = 1000;
    while (true) {
      const prodRes = await fetch(
        `${supabaseUrl.replace(/\/+$/, "")}/rest/v1/products?select=category_id,slug,display_order,updated_at&is_active=eq.true&status=eq.published&order=display_order.asc,id.asc&limit=${pageSize}&offset=${offset}`,
        { headers, signal: AbortSignal.timeout(8000) }
      );
      if (!prodRes.ok) break;
      const chunk = await prodRes.json();
      if (!Array.isArray(chunk) || !chunk.length) break;
      allProducts.push(...chunk);
      if (chunk.length < pageSize) break;
      offset += pageSize;
    }

    const byCatId = new Map();
    for (const p of allProducts) {
      if (!p?.slug || p.slug === "power-scratch-starter-motors") continue;
      const list = byCatId.get(p.category_id) || [];
      list.push(p);
      byCatId.set(p.category_id, list);
    }

    return cats
      .map((c) => ({
        slug: c.slug,
        updatedAt: c.updated_at || null,
        models: byCatId.get(c.id) || []
      }))
      .filter((c) => c.models.length > 0);
  } catch {
    return null;
  }
}

async function generateSitemapXmlFile() {
  const buildDateIso = new Date().toISOString().split("T")[0];
  let categories = await fetchLiveSitemapCatalog(
    runtimeConfig.supabaseUrl,
    runtimeConfig.supabaseAnonKey
  );

  if (!categories) {
    const { CATEGORIES } = await import("../js/slv-catalog.js");
    categories = (CATEGORIES || [])
      .filter((c) => Array.isArray(c.models) && c.models.length > 0)
      .map((c) => ({
        slug: c.slug,
        updatedAt: null,
        models: c.models.map((m) => ({ slug: m.id, updated_at: null }))
      }));
  }

  categories.sort((a, b) => {
    if (a.slug === "other-equipments" && b.slug !== "other-equipments") return 1;
    if (b.slug === "other-equipments" && a.slug !== "other-equipments") return -1;
    return 0;
  });

  const entries = [
    { loc: `${CANONICAL_ORIGIN}/`, lastmod: buildDateIso, changefreq: "weekly", priority: "1.0" },
    { loc: `${CANONICAL_ORIGIN}/profile`, lastmod: buildDateIso, changefreq: "monthly", priority: "0.9" },
    { loc: `${CANONICAL_ORIGIN}/products-and-services`, lastmod: buildDateIso, changefreq: "weekly", priority: "0.9" },
    { loc: `${CANONICAL_ORIGIN}/photos`, lastmod: buildDateIso, changefreq: "weekly", priority: "0.8" },
    { loc: `${CANONICAL_ORIGIN}/corporate-video`, lastmod: buildDateIso, changefreq: "monthly", priority: "0.7" },
    { loc: `${CANONICAL_ORIGIN}/testimonial`, lastmod: buildDateIso, changefreq: "monthly", priority: "0.7" },
    { loc: `${CANONICAL_ORIGIN}/sitemap`, lastmod: buildDateIso, changefreq: "weekly", priority: "0.6" },
    { loc: `${CANONICAL_ORIGIN}/privacy-policy`, lastmod: buildDateIso, changefreq: "yearly", priority: "0.3" },
    { loc: `${CANONICAL_ORIGIN}/terms-of-service`, lastmod: buildDateIso, changefreq: "yearly", priority: "0.3" }
  ];

  for (const cat of categories) {
    if (!cat.slug || cat.slug === "power-scratch-starter-motors") continue;
    const catLastMod = cat.updatedAt ? String(cat.updatedAt).slice(0, 10) : buildDateIso;
    entries.push({
      loc: `${CANONICAL_ORIGIN}/category?cat=${encodeURIComponent(cat.slug)}`,
      lastmod: catLastMod,
      changefreq: "weekly",
      priority: "0.85"
    });

    for (const model of cat.models) {
      if (!model.slug || model.slug === "power-scratch-starter-motors") continue;
      const prodLastMod = model.updated_at ? String(model.updated_at).slice(0, 10) : catLastMod;
      entries.push({
        loc: `${CANONICAL_ORIGIN}/product?cat=${encodeURIComponent(cat.slug)}&id=${encodeURIComponent(model.slug)}`,
        lastmod: prodLastMod,
        changefreq: "monthly",
        priority: "0.75"
      });
    }
  }

  const xmlBody = entries
    .map(
      (u) => `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${escapeXml(u.lastmod)}</lastmod>\n    <changefreq>${escapeXml(u.changefreq)}</changefreq>\n    <priority>${escapeXml(u.priority)}</priority>\n  </url>`
    )
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlBody}\n</urlset>\n`;
  fs.writeFileSync(path.join(ROOT, "sitemap.xml"), xml, "utf8");
  return entries.length;
}

const sitemapUrlCount = await generateSitemapXmlFile();

const STATIC_DIRS = ["css", "js", "vendor", "assets"];

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

for (const file of [...HTML_PAGES, ...STATIC_ROOT_FILES]) {
  const src = path.join(ROOT, file);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required root file for build: ${file}`);
  }
  fs.copyFileSync(src, path.join(DIST, file));
}

for (const alias of CATEGORY_ALIAS_PAGES) {
  fs.copyFileSync(path.join(ROOT, "category.html"), path.join(DIST, alias));
}

for (const dir of STATIC_DIRS) {
  const src = path.join(ROOT, dir);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing required directory for build: ${dir}`);
  }
  fs.cpSync(src, path.join(DIST, dir), { recursive: true });
}

const requiredVideos = [
  "assets/bg-videos/construction-machinery.mp4",
  "assets/bg-videos/industrial-machinery.mp4",
  "assets/bg-videos/food-processing-machinery.mp4",
  "assets/bg-videos/printing-machinery.mp4",
  "assets/bg-videos/medical-equipment.mp4"
];

const requiredInDist = [
  "index.html",
  "admin.html",
  "privacy-policy.html",
  "terms-of-service.html",
  "robots.txt",
  "sitemap.xml",
  "css/tailwind-hero.bundle.css",
  "js/home-app.bundle.js",
  "js/supabase-client.bundle.js",
  "js/runtime-config.js",
  "js/svl-api.js",
  "js/svl-seo.js",
  "js/slv-catalog.js",
  "js/svl-store.js",
  "js/svl-maintenance.js",
  "js/admin-shell-markup.js",
  "js/admin-portal.js",
  ...requiredVideos
];

for (const rel of requiredInDist) {
  if (!fs.existsSync(path.join(DIST, rel))) {
    throw new Error(`Verification failed: ${rel} missing from dist/`);
  }
}

process.stdout.write(`Frontend dist ready (${HTML_PAGES.length} pages, ${sitemapUrlCount} XML sitemap URLs, ${requiredVideos.length} background videos).\n`);
