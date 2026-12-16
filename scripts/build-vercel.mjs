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
  "SVL Logo.png",
  "SVL-Logo-cropped.png",
  "SVL-Logo-trans.png"
];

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
  "css/tailwind-hero.bundle.css",
  "js/home-app.bundle.js",
  "js/supabase-client.bundle.js",
  "js/runtime-config.js",
  "js/svl-api.js",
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

process.stdout.write(`Frontend dist ready (${HTML_PAGES.length} pages, ${requiredVideos.length} background videos).\n`);
