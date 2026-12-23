import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildSitemapXml } = require("../backend/src/lib/sitemapXmlBuilder.js");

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
  "image-sitemap.xml",
  "SVL Logo.png",
  "SVL-Logo-cropped.png",
  "SVL-Logo-trans.png"
];

async function fetchPaginatedSupabaseRest(baseUrl, resourcePath, headers) {
  const all = [];
  let offset = 0;
  const pageSize = 1000;
  while (true) {
    const sep = resourcePath.includes("?") ? "&" : "?";
    const res = await fetch(`${baseUrl}${resourcePath}${sep}limit=${pageSize}&offset=${offset}`, {
      headers,
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) break;
    const chunk = await res.json();
    if (!Array.isArray(chunk) || !chunk.length) break;
    all.push(...chunk);
    if (chunk.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

async function fetchLiveSitemapCatalog(supabaseUrl, supabaseAnonKey) {
  if (!supabaseUrl || !supabaseAnonKey) return null;
  const baseUrl = supabaseUrl.replace(/\/+$/, "");
  const headers = {
    apikey: supabaseAnonKey,
    Authorization: `Bearer ${supabaseAnonKey}`,
    Accept: "application/json"
  };

  try {
    const [catRes, allProducts, assets, profRes] = await Promise.all([
      fetch(
        `${baseUrl}/rest/v1/categories?select=id,slug,name,display_order,updated_at&is_active=eq.true&order=display_order.asc,id.asc`,
        { headers, signal: AbortSignal.timeout(8000) }
      ),
      fetchPaginatedSupabaseRest(
        baseUrl,
        "/rest/v1/products?select=id,category_id,slug,title,description,google_drive_file_id,image_url,gallery_images,display_order,updated_at&is_active=eq.true&status=eq.published&order=display_order.asc,id.asc",
        headers
      ),
      fetchPaginatedSupabaseRest(
        baseUrl,
        "/rest/v1/drive_assets?select=google_drive_file_id,file_name,mime_type",
        headers
      ).catch(() => []),
      fetch(
        `${baseUrl}/rest/v1/leadership_profiles?select=name,designation,google_drive_file_id,image_url&is_active=eq.true&order=display_order.asc,slot.asc`,
        { headers, signal: AbortSignal.timeout(8000) }
      ).catch(() => null)
    ]);

    if (!catRes.ok) return null;
    const cats = await catRes.json();
    if (!Array.isArray(cats) || !cats.length) return null;
    const profiles = profRes && profRes.ok ? await profRes.json().catch(() => []) : [];

    const assetMetaMap = new Map();
    for (const a of assets || []) {
      if (a?.google_drive_file_id) {
        assetMetaMap.set(a.google_drive_file_id, a);
      }
    }

    const byCatId = new Map();
    for (const p of allProducts) {
      if (!p?.slug || p.slug === "power-scratch-starter-motors") continue;
      const list = byCatId.get(p.category_id) || [];
      list.push(p);
      byCatId.set(p.category_id, list);
    }

    return {
      categories: cats
        .map((c) => ({
          ...c,
          models: byCatId.get(c.id) || []
        }))
        .filter((c) => c.models.length > 0),
      assetMetaMap,
      profiles: Array.isArray(profiles) ? profiles : []
    };
  } catch {
    return null;
  }
}

async function generateSitemapXmlFile() {
  const buildDateIso = new Date().toISOString().split("T")[0];
  let liveData = await fetchLiveSitemapCatalog(
    runtimeConfig.supabaseUrl,
    runtimeConfig.supabaseAnonKey
  );

  if (!liveData) {
    const { CATEGORIES } = await import("../js/slv-catalog.js");
    liveData = {
      categories: (CATEGORIES || [])
        .filter((c) => Array.isArray(c.models) && c.models.length > 0)
        .map((c) => ({
          slug: c.slug,
          name: c.title,
          display_order: c.displayOrder || 0,
          updated_at: null,
          models: c.models.map((m) => ({
            slug: m.id,
            title: m.name,
            description: m.description || "",
            image_url: m.mainImage,
            gallery_images: m.galleryImages || []
          }))
        })),
      assetMetaMap: new Map(),
      profiles: []
    };
  }

  const fullSitemap = buildSitemapXml({
    ...liveData,
    buildDateIso,
    productImagesOnly: false
  });
  const imageSitemap = buildSitemapXml({
    ...liveData,
    buildDateIso,
    productImagesOnly: true
  });

  fs.writeFileSync(path.join(ROOT, "sitemap.xml"), fullSitemap.xml, "utf8");
  fs.writeFileSync(path.join(ROOT, "image-sitemap.xml"), imageSitemap.xml, "utf8");
  return {
    urlCount: fullSitemap.urlCount,
    imageCount: fullSitemap.imageCount
  };
}

const sitemapStats = await generateSitemapXmlFile();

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
  "image-sitemap.xml",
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
  "js/admin-quotes-utils.js",
  "js/admin-portal.js",
  ...requiredVideos
];

for (const rel of requiredInDist) {
  if (!fs.existsSync(path.join(DIST, rel))) {
    throw new Error(`Verification failed: ${rel} missing from dist/`);
  }
}

process.stdout.write(`Frontend dist ready (${HTML_PAGES.length} pages, ${sitemapStats.urlCount} XML sitemap URLs, ${sitemapStats.imageCount} indexed images, ${requiredVideos.length} background videos).\n`);
