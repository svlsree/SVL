import { CATEGORIES, buildCategoryUrl, buildProductUrl } from "./slv-catalog.js";
import { buildApiUrl, getSupabaseClient, resolveMediaUrl } from "./svl-api.js";

const REQUESTS_KEY = "svl_quote_requests_v1";
const SYNC_CHANNEL_NAME = "svl_store_sync_v1";

export const DEFAULT_LEADERSHIP_PROFILES = Object.freeze([
  {
    slot: 1,
    profileType: "director",
    pill: "Managing Director",
    pillIcon: "fas fa-award",
    isDirector: true,
    image: "assets/team/managing-director.jpg",
    name: "Reddamma S",
    designation: "Managing Director — SVL Machines",
    description: "",
    tags: ["Managing Director", "Domestic Trading", "Global Trade & Export"]
  },
  {
    slot: 2,
    profileType: "managing_director",
    pill: "Managing Director",
    pillIcon: "fas fa-award",
    isDirector: false,
    image: "",
    name: "Reddamma S",
    designation: "Managing Director — SVL Machines",
    description: "",
    tags: ["Managing Director", "Domestic Trading", "Global Trade & Export"]
  },
  {
    slot: 3,
    profileType: "third_profile",
    pill: "Managing Director",
    pillIcon: "fas fa-award",
    isDirector: false,
    image: "",
    name: "Reddamma S",
    designation: "Managing Director — SVL Machines",
    description: "",
    tags: ["Managing Director", "Domestic Trading", "Global Trade & Export"]
  }
]);

export const REQUEST_STATUSES = ["New", "In Review", "Quoted", "Closed"];

let syncChannel = null;
try {
  if (typeof BroadcastChannel !== "undefined") {
    syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
  }
} catch {
  syncChannel = null;
}

const remoteState = {
  hydrated: false,
  hydratingPromise: null,
  categories: null,
  profiles: null
};

export function notifyStoreChange(scope = "all") {
  try {
    if (syncChannel) syncChannel.postMessage({ scope, at: Date.now() });
  } catch {
    // Ignore restricted contexts
  }
  try {
    window.dispatchEvent(new CustomEvent("svl:store-updated", { detail: { scope, at: Date.now() } }));
  } catch {
    // Ignore event errors
  }
}

export function subscribeStoreChanges(callback) {
  if (typeof callback !== "function") return () => {};

  const onCustom = (e) => callback(e.detail || { scope: "local" });
  const onChannel = (e) => {
    if (e?.data?.scope === "remote-invalidate") {
      hydratePublicStore({ force: true });
    }
    callback(e.data || { scope: "channel" });
  };

  window.addEventListener("svl:store-updated", onCustom);
  if (syncChannel) syncChannel.addEventListener("message", onChannel);

  return () => {
    window.removeEventListener("svl:store-updated", onCustom);
    if (syncChannel) syncChannel.removeEventListener("message", onChannel);
  };
}

function normalizeRemoteCategory(cat) {
  const baseMatch = CATEGORIES.find((b) => b.slug === cat.slug);
  const models = Array.isArray(cat.models)
    ? cat.models.map((m) => {
        const rawGallery = Array.isArray(m.galleryImages) ? m.galleryImages : [];
        const gallery = rawGallery.map((g) => resolveMediaUrl(typeof g === "object" ? g?.url : g)).filter(Boolean);
        const mainImage = resolveMediaUrl(m.mainImage || m.imageUrl || gallery[0] || cat.fallbackHeroImage || baseMatch?.fallbackHeroImage || "");
        return {
          ...m,
          id: m.slug || m.id,
          name: m.title || m.name,
          price: m.priceLabel || m.price || "Price on Request",
          mainImage,
          galleryImages: gallery.length ? gallery : mainImage ? [mainImage] : []
        };
      })
    : [];

  return {
    ...(baseMatch || {}),
    id: cat.id,
    code: cat.code || baseMatch?.code || "01",
    slug: cat.slug,
    title: cat.title || cat.name || baseMatch?.title || "",
    shortName: cat.shortName || (cat.title || cat.name || "").split("&")[0].trim(),
    tagline: cat.tagline ?? baseMatch?.tagline ?? "",
    introText: cat.description ?? cat.introText ?? baseMatch?.introText ?? "",
    metaDescription: cat.description ?? baseMatch?.metaDescription ?? "",
    accent: cat.accent || baseMatch?.accent || "#20B8F0",
    fallbackHeroImage: resolveMediaUrl(
      models[0]?.mainImage || cat.fallbackHeroImage || baseMatch?.fallbackHeroImage || ""
    ),
    models
  };
}

function normalizeRemoteProfile(p, idx) {
  const def = DEFAULT_LEADERSHIP_PROFILES[idx] || DEFAULT_LEADERSHIP_PROFILES[0];
  return {
    slot: p.slot || idx + 1,
    profileType: p.profileType || p.profile_type || def.profileType,
    pill: p.pill || def.pill,
    pillIcon: p.pillIcon || p.pill_icon || def.pillIcon,
    isDirector: typeof p.isDirector === "boolean" ? p.isDirector : Boolean(p.is_director),
    image: resolveMediaUrl(p.image || p.imageUrl || p.image_url || ""),
    name: p.name || def.name,
    designation: p.designation || "",
    description: p.description || "",
    tags: Array.isArray(p.tags) ? p.tags : [...def.tags]
  };
}

async function fetchFromBackend() {
  const [catRes, profRes] = await Promise.all([
    fetch(buildApiUrl("/api/categories?withProducts=true")),
    fetch(buildApiUrl("/api/leadership"))
  ]);
  if (!catRes.ok || !profRes.ok) {
    throw new Error("Backend catalog unavailable");
  }
  const catJson = await catRes.json();
  const profJson = await profRes.json();
  return {
    categories: Array.isArray(catJson.categories)
      ? catJson.categories.map(normalizeRemoteCategory)
      : null,
    profiles: Array.isArray(profJson.profiles)
      ? profJson.profiles.map(normalizeRemoteProfile)
      : null
  };
}

async function fetchFromSupabaseDirect() {
  const sb = getSupabaseClient();
  if (!sb) return null;

  const [catRes, prodRes, profRes] = await Promise.all([
    sb
      .from("categories")
      .select("*")
      .eq("is_active", true)
      .order("display_order", { ascending: true })
      .order("id", { ascending: true }),
    sb
      .from("products")
      .select("*")
      .eq("is_active", true)
      .eq("status", "published")
      .order("display_order", { ascending: true })
      .order("id", { ascending: true }),
    sb
      .from("leadership_profiles")
      .select("*")
      .eq("is_active", true)
      .order("display_order", { ascending: true })
      .order("slot", { ascending: true })
  ]);

  if (catRes.error || prodRes.error) return null;

  const byCat = new Map();
  for (const p of prodRes.data || []) {
    const arr = byCat.get(p.category_id) || [];
    arr.push({
      ...p,
      id: p.slug,
      dbId: p.id,
      title: p.title,
      priceLabel: p.price_label,
      mainImage: p.google_drive_file_id
        ? `/api/drive/images/${encodeURIComponent(p.google_drive_file_id)}`
        : p.image_url,
      galleryImages: Array.isArray(p.gallery_images)
        ? p.gallery_images.map((g) => (typeof g === "object" && g?.fileId ? `/api/drive/images/${encodeURIComponent(g.fileId)}` : g?.url || g))
        : []
    });
    byCat.set(p.category_id, arr);
  }

  const categories = (catRes.data || []).map((c) =>
    normalizeRemoteCategory({
      ...c,
      title: c.name,
      shortName: c.short_name,
      fallbackHeroImage: c.fallback_hero_image,
      models: byCat.get(c.id) || []
    })
  );

  const profiles = Array.isArray(profRes.data) && profRes.data.length
    ? profRes.data.map((p, idx) =>
        normalizeRemoteProfile(
          {
            ...p,
            image: p.google_drive_file_id
              ? `/api/drive/images/${encodeURIComponent(p.google_drive_file_id)}`
              : p.image_url
          },
          idx
        )
      )
    : null;

  return { categories, profiles };
}

export async function hydratePublicStore({ force = false } = {}) {
  if (typeof window === "undefined") return;
  if (remoteState.hydratingPromise && !force) {
    return remoteState.hydratingPromise;
  }

  remoteState.hydratingPromise = (async () => {
    try {
      let data = null;
      try {
        data = await fetchFromBackend();
      } catch {
        data = await fetchFromSupabaseDirect();
      }

      if (data?.categories?.length) {
        remoteState.categories = data.categories;
      }
      if (data?.profiles?.length) {
        remoteState.profiles = data.profiles;
      }
      remoteState.hydrated = true;
      notifyStoreChange("remote");
    } catch {
      // Keep baseline static catalog as safe fallback
    } finally {
      remoteState.hydratingPromise = null;
    }
  })();

  return remoteState.hydratingPromise;
}

if (typeof window !== "undefined") {
  hydratePublicStore();
}

export function getLiveCategories() {
  if (Array.isArray(remoteState.categories) && remoteState.categories.length) {
    return remoteState.categories;
  }
  return CATEGORIES;
}

export function getLiveCategoryBySlug(slug) {
  const cats = getLiveCategories();
  if (!slug) return cats[0];
  const clean = String(slug).replace(/\.html?$/i, "").replace(/^\/+/, "");
  return cats.find((c) => c.slug === clean) || cats[0];
}

export function getLiveProductByParams(catSlug, prodId) {
  const category = getLiveCategoryBySlug(catSlug);
  const product =
    (category.models || []).find((m) => m.id === prodId || String(m.dbId) === String(prodId)) ||
    (category.models || [])[0];
  return { category, product };
}

export function getLiveProductsFlat() {
  const cats = getLiveCategories();
  const list = [];
  for (const category of cats) {
    for (const product of category.models || []) {
      list.push({ category, product });
    }
  }
  return list;
}

export function getLiveLeadershipProfiles() {
  if (Array.isArray(remoteState.profiles) && remoteState.profiles.length) {
    return remoteState.profiles;
  }
  return DEFAULT_LEADERSHIP_PROFILES.map((d) => ({ ...d, tags: [...d.tags] }));
}

export async function submitQuoteRequest(payload) {
  const idempotencyKey =
    payload.idempotencyKey ||
    (window.crypto?.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const response = await fetch(buildApiUrl("/api/quotations/submit"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Idempotency-Key": idempotencyKey
    },
    body: JSON.stringify({
      ...payload,
      idempotencyKey
    })
  });

  const text = await response.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { ok: false, error: "Unexpected response from quotation server." };
  }

  if (!response.ok || json.ok === false) {
    throw new Error(json.error || `Failed to submit quotation request (${response.status}).`);
  }

  return json;
}

export function attachImageFallback(rootEl = document) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") return;
  rootEl.querySelectorAll("img").forEach((img) => {
    if (img.dataset.svlFallbackBound === "1") return;
    img.dataset.svlFallbackBound = "1";
    img.addEventListener("error", () => {
      if (img.dataset.svlFallbackApplied === "1") return;
      img.dataset.svlFallbackApplied = "1";
      img.src = "assets/favicon.png";
      img.alt = img.alt || "SVL Machines Image Unavailable";
    });
  });
}

export function compressImageFile(file, { maxSide = 900, quality = 0.82 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type || !file.type.startsWith("image/")) {
      reject(new Error("Please choose a valid image file (PNG, JPG, WEBP)."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read selected image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported or corrupted image file."));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        let dataUrl = canvas.toDataURL("image/webp", quality);
        if (!dataUrl.startsWith("data:image/webp")) {
          dataUrl = canvas.toDataURL("image/jpeg", quality);
        }
        resolve(dataUrl);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export { buildCategoryUrl, buildProductUrl, REQUESTS_KEY };
