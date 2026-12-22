const { getSupabaseAdmin } = require('../lib/supabase');
const { buildSitemapXml } = require('../lib/sitemapXmlBuilder');

const SITEMAP_CACHE_TTL_MS = 60 * 1000;
const sitemapCache = {
  full: null,
  imagesOnly: null
};

function invalidateSitemapCache() {
  sitemapCache.full = null;
  sitemapCache.imagesOnly = null;
}

async function fetchAllPaginated(buildQuery, pageSize = 1000) {
  const all = [];
  let offset = 0;
  while (true) {
    const { data, error } = await buildQuery(offset, offset + pageSize - 1);
    if (error) throw error;
    if (!Array.isArray(data) || !data.length) break;
    all.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

async function fetchAssetMetaMap(sb) {
  const assets = await fetchAllPaginated((from, to) =>
    sb
      .from('drive_assets')
      .select('google_drive_file_id, file_name, mime_type')
      .range(from, to)
  ).catch(() => []);

  const assetMetaMap = new Map();
  for (const asset of assets || []) {
    if (asset?.google_drive_file_id) {
      assetMetaMap.set(asset.google_drive_file_id, asset);
    }
  }
  return assetMetaMap;
}

async function fetchLiveSitemapCatalogData(sb) {
  const [{ data: categories, error: catError }, products, assetMetaMap, { data: profiles }] = await Promise.all([
    sb
      .from('categories')
      .select('id, slug, name, display_order, updated_at')
      .eq('is_active', true)
      .order('display_order', { ascending: true })
      .order('id', { ascending: true }),
    fetchAllPaginated((from, to) =>
      sb
        .from('products')
        .select('id, category_id, slug, title, description, google_drive_file_id, image_url, gallery_images, display_order, updated_at')
        .eq('is_active', true)
        .eq('status', 'published')
        .order('display_order', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    ),
    fetchAssetMetaMap(sb),
    sb
      .from('leadership_profiles')
      .select('name, designation, google_drive_file_id, image_url')
      .eq('is_active', true)
      .order('display_order', { ascending: true })
      .order('slot', { ascending: true })
  ]);

  if (catError) throw catError;

  const byCat = new Map();
  for (const prod of products || []) {
    const list = byCat.get(prod.category_id) || [];
    list.push(prod);
    byCat.set(prod.category_id, list);
  }

  const groupedCategories = (categories || []).map((c) => ({
    ...c,
    models: byCat.get(c.id) || []
  }));

  return {
    categories: groupedCategories,
    assetMetaMap,
    profiles: Array.isArray(profiles) ? profiles : []
  };
}

async function generateLiveSitemapXml(sbOverride = null, { productImagesOnly = false, skipCache = false } = {}) {
  const sb = sbOverride || getSupabaseAdmin();
  if (!sb) {
    const err = new Error('Catalog database service is temporarily unavailable.');
    err.status = 503;
    throw err;
  }

  const cacheKey = productImagesOnly ? 'imagesOnly' : 'full';
  const cached = !skipCache && !sbOverride ? sitemapCache[cacheKey] : null;
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }

  const data = await fetchLiveSitemapCatalogData(sb);
  const payload = buildSitemapXml({
    ...data,
    productImagesOnly
  });

  if (!sbOverride) {
    sitemapCache[cacheKey] = {
      payload,
      expiresAt: Date.now() + SITEMAP_CACHE_TTL_MS
    };
  }

  return payload;
}

module.exports = {
  generateLiveSitemapXml,
  fetchLiveSitemapCatalogData,
  fetchAssetMetaMap,
  invalidateSitemapCache
};
