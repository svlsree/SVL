import { CATEGORIES, buildCategoryUrl, buildProductUrl } from "./slv-catalog.js";
import { buildApiUrl, getSupabaseClient, resolveMediaUrl } from "./svl-api.js";

const REQUESTS_KEY = "svl_quote_requests_v1";
const SYNC_CHANNEL_NAME = "svl_store_sync_v1";
const PUBLIC_CACHE_KEY = "svl_public_store_cache_v1";
const CACHE_INVALIDATE_KEY = "svl_catalog_invalidate_at";
const PUBLIC_CACHE_TTL_MS = 15 * 60 * 1000;
export const SITE_INFO_SYNC_KEY = "svl_site_info_sync_signal";

export const DEFAULT_SITE_INFO = Object.freeze({
  displayEmail: "info@svlmachines.com",
  displayPhone: "+91 9019727556"
});

export function buildTelHref(phoneStr) {
  const raw = String(phoneStr || DEFAULT_SITE_INFO.displayPhone).trim();
  const primary = raw.split(/[\/|,•]/)[0].trim();
  const cleaned = primary.replace(/[^+\d]/g, "");
  return `tel:${cleaned || "+919019727556"}`;
}

export const DEFAULT_LEADERSHIP_PROFILES = Object.freeze([
  {
    slot: 1,
    profileType: "director",
    pill: "Managing Director",
    pillIcon: "fas fa-award",
    isDirector: true,
    image: "/api/drive/images/16lUCLPA5SJCpNC7MllzRcRbZpuv_BlYv",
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
  cachePreloaded: false,
  hydratingPromise: null,
  categories: null,
  profiles: null,
  siteInfo: null,
  singleProducts: new Map()
};

function getLastInvalidateTimestamp() {
  if (typeof window === "undefined") return 0;
  try {
    return Number(window.localStorage?.getItem(CACHE_INVALIDATE_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

function clearPublicStoreCache() {
  if (typeof window === "undefined") return;
  try {
    window.localStorage?.setItem(CACHE_INVALIDATE_KEY, String(Date.now()));
    window.localStorage?.removeItem(PUBLIC_CACHE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

function buildCompactCachePayload(categories, siteInfo) {
  return {
    savedAt: Date.now(),
    siteInfo: siteInfo || null,
    categories: (categories || []).map((c) => ({
      id: c.id,
      code: c.code,
      slug: c.slug,
      title: c.title,
      shortName: c.shortName,
      tagline: c.tagline,
      introText: c.introText,
      metaDescription: c.metaDescription,
      accent: c.accent,
      displayOrder: c.displayOrder,
      fallbackHeroImage: c.fallbackHeroImage,
      models: (c.models || []).map((m) => ({
        id: m.id,
        dbId: m.dbId,
        slug: m.slug || m.id,
        title: m.title || m.name,
        name: m.name || m.title,
        price: m.price,
        priceLabel: m.priceLabel,
        numericPrice: m.numericPrice ?? null,
        description: m.description || "",
        mainImage: m.mainImage || "",
        galleryImages: Array.isArray(m.galleryImages) ? m.galleryImages : [],
        seoImages: Array.isArray(m.seoImages) ? m.seoImages : [],
        videoCode: m.videoCode || null
      }))
    }))
  };
}

function savePublicStoreCache() {
  if (typeof window === "undefined" || !Array.isArray(remoteState.categories) || !remoteState.categories.length) return;
  try {
    const payload = buildCompactCachePayload(remoteState.categories, remoteState.siteInfo);
    window.localStorage?.setItem(PUBLIC_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function loadPublicStoreCacheSync() {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage?.getItem(PUBLIC_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.categories) || !parsed.categories.length) return false;
    const savedAt = Number(parsed.savedAt || 0);
    if (!savedAt || Date.now() - savedAt > PUBLIC_CACHE_TTL_MS) return false;
    if (savedAt < getLastInvalidateTimestamp()) return false;

    remoteState.categories = parsed.categories.map(normalizeRemoteCategory);
    if (parsed.siteInfo) {
      remoteState.siteInfo = normalizeSiteInfo(parsed.siteInfo);
    }
    remoteState.cachePreloaded = true;
    return true;
  } catch {
    return false;
  }
}

export function notifyStoreChange(scope = "all") {
  if (scope === "remote-invalidate") {
    remoteState.singleProducts.clear();
    clearPublicStoreCache();
    try {
      window.dispatchEvent(new CustomEvent("svl:force-rehydrate"));
    } catch {
      // Ignore event errors
    }
  }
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
      hydrateSiteInfo();
      hydratePublicStore({ force: true });
    } else if (e?.data?.scope === "site-info") {
      hydrateSiteInfo();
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

function normalizeSiteInfo(raw) {
  const email = String(raw?.displayEmail || "").trim() || DEFAULT_SITE_INFO.displayEmail;
  const phone = String(raw?.displayPhone || "").trim() || DEFAULT_SITE_INFO.displayPhone;
  return {
    displayEmail: email,
    displayPhone: phone
  };
}

async function fetchFromBackend() {
  const init = {
    cache: "no-store",
    ...(typeof AbortSignal !== "undefined" && AbortSignal.timeout
      ? { signal: AbortSignal.timeout(4500) }
      : {})
  };
  const [catRes, profRes, infoRes] = await Promise.all([
    fetch(buildApiUrl("/api/categories?withProducts=true"), init),
    fetch(buildApiUrl("/api/leadership"), init),
    fetch(`${buildApiUrl("/api/site-info")}?t=${Date.now()}`, init).catch(() => null)
  ]);
  if (!catRes.ok || !profRes.ok) {
    throw new Error("Backend catalog unavailable");
  }
  const catJson = await catRes.json();
  const profJson = await profRes.json();
  const infoJson = infoRes && infoRes.ok ? await infoRes.json().catch(() => null) : null;
  return {
    categories: Array.isArray(catJson.categories)
      ? catJson.categories.map(normalizeRemoteCategory)
      : null,
    profiles: Array.isArray(profJson.profiles)
      ? profJson.profiles.map(normalizeRemoteProfile)
      : null,
    siteInfo: infoJson?.ok && infoJson?.info ? normalizeSiteInfo(infoJson.info) : null
  };
}

async function fetchAllPublishedProductsSupabase(sb) {
  const pageSize = 1000;
  let offset = 0;
  const rows = [];
  while (true) {
    const { data, error } = await sb
      .from("products")
      .select("*")
      .eq("is_active", true)
      .eq("status", "published")
      .order("display_order", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) return { data: null, error };
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return { data: rows, error: null };
}

async function fetchFromSupabaseDirect() {
  const sb = getSupabaseClient();
  if (!sb) return null;

  const [catRes, prodRes, profRes, infoRes] = await Promise.all([
    sb
      .from("categories")
      .select("*")
      .eq("is_active", true)
      .order("display_order", { ascending: true })
      .order("id", { ascending: true }),
    fetchAllPublishedProductsSupabase(sb),
    sb
      .from("leadership_profiles")
      .select("*")
      .eq("is_active", true)
      .order("display_order", { ascending: true })
      .order("slot", { ascending: true }),
    sb
      .from("content_settings")
      .select("setting_value")
      .eq("setting_key", "site_contact_info")
      .maybeSingle()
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

  const siteInfo = infoRes?.data?.setting_value
    ? normalizeSiteInfo(infoRes.data.setting_value)
    : null;

  return { categories, profiles, siteInfo };
}

function getCatalogFingerprint(categories) {
  if (!Array.isArray(categories)) return "";
  return categories
    .map(
      (c) =>
        `${c.slug}:${c.title}:${(c.models || [])
          .map((m) => `${m.id}:${m.name}:${m.description || ""}:${m.mainImage}:${(m.galleryImages || []).join(";")}`)
          .join(",")}`
    )
    .join("|");
}

export async function hydrateSiteInfo() {
  if (typeof window === "undefined") return null;
  let nextInfo = null;
  try {
    const res = await fetch(`${buildApiUrl("/api/site-info")}?t=${Date.now()}`, {
      cache: "no-store",
      headers: { Accept: "application/json" }
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.ok && json.info) {
        nextInfo = normalizeSiteInfo(json.info);
      }
    }
  } catch {
    // Fall back to direct public setting read below
  }

  if (!nextInfo) {
    try {
      const sb = getSupabaseClient();
      if (sb) {
        const { data, error } = await sb
          .from("content_settings")
          .select("setting_value")
          .eq("setting_key", "site_contact_info")
          .maybeSingle();
        if (!error && data?.setting_value) {
          nextInfo = normalizeSiteInfo(data.setting_value);
        }
      }
    } catch {
      // Keep default site info
    }
  }

  if (nextInfo) {
    const prev = remoteState.siteInfo;
    if (
      !prev ||
      prev.displayEmail !== nextInfo.displayEmail ||
      prev.displayPhone !== nextInfo.displayPhone
    ) {
      remoteState.siteInfo = nextInfo;
      notifyStoreChange("site-info");
    }
  }
  return nextInfo;
}

export async function hydratePublicStore({ force = false } = {}) {
  if (typeof window === "undefined") return;
  if (remoteState.hydratingPromise && !force) {
    return remoteState.hydratingPromise;
  }

  remoteState.hydratingPromise = (async () => {
    try {
      let currentFingerprint = getCatalogFingerprint(remoteState.categories);
      let appliedFromSource = false;

      const applyData = (data, { preferIfAlreadyApplied = false } = {}) => {
        if (!data) return false;
        let changed = false;
        if (data.categories?.length) {
          const nextFp = getCatalogFingerprint(data.categories);
          if ((!appliedFromSource && nextFp !== currentFingerprint) || (!appliedFromSource && !remoteState.cachePreloaded) || (preferIfAlreadyApplied && nextFp !== currentFingerprint)) {
            const actuallyChanged = nextFp !== currentFingerprint;
            remoteState.categories = data.categories;
            currentFingerprint = nextFp;
            appliedFromSource = true;
            if (actuallyChanged) changed = true;
          } else if (nextFp === currentFingerprint) {
            appliedFromSource = true;
          }
          savePublicStoreCache();
        }
        if (data.profiles?.length) {
          remoteState.profiles = data.profiles;
          changed = true;
        }
        if (data.siteInfo) {
          const prev = remoteState.siteInfo;
          if (
            !prev ||
            prev.displayEmail !== data.siteInfo.displayEmail ||
            prev.displayPhone !== data.siteInfo.displayPhone
          ) {
            remoteState.siteInfo = data.siteInfo;
            savePublicStoreCache();
            changed = true;
          }
        }
        const wasHydrated = remoteState.hydrated;
        remoteState.hydrated = true;
        if (changed || !wasHydrated) {
          notifyStoreChange("remote");
        }
        return changed;
      };

      const pSupabase = fetchFromSupabaseDirect()
        .then((d) => {
          applyData(d, { preferIfAlreadyApplied: false });
          return d;
        })
        .catch(() => null);

      const pBackend = fetchFromBackend()
        .then((d) => {
          applyData(d, { preferIfAlreadyApplied: true });
          return d;
        })
        .catch(() => null);

      await Promise.allSettled([pSupabase, pBackend]);
      if (!remoteState.hydrated) {
        remoteState.hydrated = true;
        notifyStoreChange("remote");
      }
    } catch {
      remoteState.hydrated = true;
    } finally {
      remoteState.hydratingPromise = null;
    }
  })();

  return remoteState.hydratingPromise;
}

if (typeof window !== "undefined") {
  loadPublicStoreCacheSync();
  hydrateSiteInfo();
  hydratePublicStore();

  let lastRehydrateAt = Date.now();
  const refreshIfStale = () => {
    hydrateSiteInfo();
    const now = Date.now();
    if (now - lastRehydrateAt < 3000) return;
    lastRehydrateAt = now;
    hydratePublicStore({ force: true });
  };

  window.addEventListener("svl:force-rehydrate", () => {
    hydrateSiteInfo();
    hydratePublicStore({ force: true });
  });
  window.addEventListener("focus", refreshIfStale);
  window.addEventListener("storage", (e) => {
    if (e.key === SITE_INFO_SYNC_KEY) {
      hydrateSiteInfo();
    }
  });
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refreshIfStale();
    });
  }
}

export function getLiveSiteInfo() {
  if (remoteState.siteInfo) {
    return { ...remoteState.siteInfo };
  }
  return { ...DEFAULT_SITE_INFO };
}

export function broadcastSiteInfoSync() {
  try {
    window.localStorage?.setItem(SITE_INFO_SYNC_KEY, String(Date.now()));
  } catch {
    // Ignore storage restrictions
  }
  notifyStoreChange("site-info");
  notifyStoreChange("remote-invalidate");
}

export function getLiveCategories() {
  if (Array.isArray(remoteState.categories) && remoteState.categories.length) {
    return remoteState.categories;
  }
  return CATEGORIES.map((c) => ({
    ...c,
    fallbackHeroImage: resolveMediaUrl(c.fallbackHeroImage),
    models: (c.models || []).map((m) => ({
      ...m,
      mainImage: resolveMediaUrl(m.mainImage),
      galleryImages: (m.galleryImages || []).map((u) => resolveMediaUrl(u))
    }))
  }));
}

export function getLiveCategoryBySlug(slug) {
  const cats = getLiveCategories();
  if (!slug) return cats[0];
  const clean = String(slug).replace(/\.html?$/i, "").replace(/^\/+/, "");
  return cats.find((c) => c.slug === clean) || cats[0];
}

export function isStoreHydrated() {
  return Boolean(remoteState.hydrated);
}

export function getLiveProductByParams(catSlug, prodId) {
  const { category, product } = findLiveProductExact(catSlug, prodId);
  return { category, product };
}

export function findLiveProductExact(catSlug, prodId) {
  const cats = getLiveCategories();
  const cleanCat = catSlug ? String(catSlug).replace(/\.html?$/i, "").replace(/^\/+/, "") : "";
  const matchedCat = cleanCat ? cats.find((c) => c.slug === cleanCat) || null : null;
  const cachedSingle = prodId ? remoteState.singleProducts.get(String(prodId)) : null;

  if (cachedSingle?.product) {
    return {
      category: matchedCat || cachedSingle.category || cats[0],
      product: cachedSingle.product,
      exactMatch: true,
      fromRemote: true,
      hydrated: Boolean(remoteState.hydrated)
    };
  }

  let foundProduct = null;
  let ownerCategory = matchedCat;
  if (matchedCat && prodId) {
    foundProduct =
      (matchedCat.models || []).find((m) => m.id === prodId || String(m.dbId) === String(prodId)) || null;
  }

  if (!foundProduct && prodId) {
    for (const c of cats) {
      const m = (c.models || []).find((item) => item.id === prodId || String(item.dbId) === String(prodId));
      if (m) {
        foundProduct = m;
        ownerCategory = c;
        break;
      }
    }
  }

  const category = ownerCategory || cats[0];
  const fallbackProduct = !prodId || remoteState.hydrated ? (category?.models || [])[0] : null;
  return {
    category,
    product: foundProduct || fallbackProduct,
    exactMatch: Boolean(foundProduct || !prodId),
    fromRemote: Boolean(remoteState.categories),
    hydrated: Boolean(remoteState.hydrated)
  };
}

export async function fetchSingleProductBySlug(prodId, earlyFetchPromise = null) {
  const cleanId = String(prodId || "").trim();
  if (!cleanId) return null;

  const normalizeSingle = (rawProd, rawCat = null) => {
    if (!rawProd) return null;
    const baseCat = rawCat ? normalizeRemoteCategory({ ...rawCat, models: [rawProd] }) : null;
    const normalizedProd = baseCat?.models?.[0] || normalizeRemoteCategory({ slug: rawProd.categorySlug || "", models: [rawProd] }).models[0];
    if (!normalizedProd) return null;
    const entry = {
      category: baseCat || getLiveCategoryBySlug(rawProd.categorySlug || ""),
      product: normalizedProd
    };
    remoteState.singleProducts.set(cleanId, entry);
    return entry;
  };

  const tryApi = async () => {
    try {
      const json = earlyFetchPromise ? await earlyFetchPromise : null;
      if (json?.ok && json.product) {
        const cats = getLiveCategories();
        const catMatch = cats.find((c) => c.slug === json.product.categorySlug) || {
          id: json.product.categoryId,
          slug: json.product.categorySlug,
          name: json.product.categoryTitle,
          title: json.product.categoryTitle
        };
        return normalizeSingle(json.product, catMatch);
      }
      if (!earlyFetchPromise) {
        const res = await fetch(buildApiUrl(`/api/products/${encodeURIComponent(cleanId)}`), {
          cache: "no-store"
        });
        if (res.ok) {
          const body = await res.json();
          if (body?.ok && body.product) {
            const cats = getLiveCategories();
            const catMatch = cats.find((c) => c.slug === body.product.categorySlug) || {
              id: body.product.categoryId,
              slug: body.product.categorySlug,
              name: body.product.categoryTitle,
              title: body.product.categoryTitle
            };
            return normalizeSingle(body.product, catMatch);
          }
        }
      }
    } catch {
      // Ignore transient API error and allow Supabase fallback below
    }
    return null;
  };

  const trySupabase = async () => {
    try {
      const sb = getSupabaseClient();
      if (!sb) return null;
      const isNumeric = /^\d+$/.test(cleanId);
      const { data: prodRow, error } = await sb
        .from("products")
        .select("*")
        .eq(isNumeric ? "id" : "slug", isNumeric ? Number(cleanId) : cleanId)
        .eq("is_active", true)
        .eq("status", "published")
        .maybeSingle();
      if (error || !prodRow) return null;
      const { data: catRow } = await sb
        .from("categories")
        .select("*")
        .eq("id", prodRow.category_id)
        .maybeSingle();
      return normalizeSingle(
        {
          ...prodRow,
          id: prodRow.slug,
          dbId: prodRow.id,
          title: prodRow.title,
          priceLabel: prodRow.price_label,
          mainImage: prodRow.google_drive_file_id
            ? `/api/drive/images/${encodeURIComponent(prodRow.google_drive_file_id)}`
            : prodRow.image_url,
          galleryImages: Array.isArray(prodRow.gallery_images)
            ? prodRow.gallery_images.map((g) => (typeof g === "object" && g?.fileId ? `/api/drive/images/${encodeURIComponent(g.fileId)}` : g?.url || g))
            : []
        },
        catRow ? { ...catRow, title: catRow.name } : null
      );
    } catch {
      return null;
    }
  };

  const hit = (await tryApi()) || (await trySupabase());
  if (hit) {
    notifyStoreChange("single-product");
  }
  return hit;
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
  return DEFAULT_LEADERSHIP_PROFILES.map((d) => ({
    ...d,
    image: resolveMediaUrl(d.image),
    tags: [...d.tags]
  }));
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

export function resetImageFallbackState(img) {
  if (!img) return;
  delete img.dataset.svlFallbackApplied;
  delete img.dataset.svlRetryCount;
}

export function attachImageFallback(rootEl = document) {
  if (!rootEl || typeof rootEl.querySelectorAll !== "function") return;
  rootEl.querySelectorAll("img").forEach((img) => {
    if (img.dataset.svlFallbackBound === "1") return;
    img.dataset.svlFallbackBound = "1";
    img.addEventListener("error", () => {
      const currentSrc = img.getAttribute("src") || "";
      if (!currentSrc || currentSrc.startsWith("data:") || currentSrc.endsWith("assets/favicon.png")) {
        return;
      }

      const isDriveMedia = currentSrc.includes("/api/drive/images/") || currentSrc.includes("/images/products/");
      if (isDriveMedia && img.dataset.svlRetryCount !== "1") {
        img.dataset.svlRetryCount = "1";
        window.setTimeout(() => {
          const latestSrc = img.getAttribute("src") || "";
          if (latestSrc === currentSrc) {
            const sep = currentSrc.includes("?") ? "&" : "?";
            img.src = `${currentSrc}${sep}retry=1`;
          }
        }, 650);
        return;
      }

      if (img.hasAttribute("data-no-logo-fallback")) {
        img.dataset.svlFallbackApplied = "1";
        img.dispatchEvent(new CustomEvent("svl:image-unavailable", { bubbles: true }));
        return;
      }

      if (img.dataset.svlFallbackApplied === "1" && img.dataset.svlFallbackForSrc === currentSrc) {
        return;
      }
      img.dataset.svlFallbackApplied = "1";
      img.dataset.svlFallbackForSrc = currentSrc;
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
