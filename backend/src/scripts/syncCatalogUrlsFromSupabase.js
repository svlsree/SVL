const fs = require('node:fs');
const path = require('node:path');
const { getSupabaseAdmin } = require('../lib/supabase');

const REPO_ROOT = path.resolve(__dirname, '../../../');
const CATALOG_PATH = path.join(REPO_ROOT, 'js', 'slv-catalog.js');

async function fetchAllRows(sb, table, orderCols) {
  const pageSize = 1000;
  let offset = 0;
  const rows = [];
  while (true) {
    let q = sb.from(table).select('*').range(offset, offset + pageSize - 1);
    for (const col of orderCols) q = q.order(col, { ascending: true });
    const { data, error } = await q;
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

function buildRelDriveUrl(fileId) {
  return `/api/drive/images/${encodeURIComponent(String(fileId).trim())}`;
}

async function main() {
  const sb = getSupabaseAdmin();
  if (!sb) throw new Error('Supabase admin client is not configured.');

  const rawCatalog = fs.readFileSync(CATALOG_PATH, 'utf8');
  const catalogMod = await import(
    `data:text/javascript;base64,${Buffer.from(rawCatalog).toString('base64')}`
  );

  const dbCats = await fetchAllRows(sb, 'categories', ['display_order', 'id']);
  const dbProds = await fetchAllRows(sb, 'products', ['display_order', 'id']);

  const prodBySlug = new Map(dbProds.map((p) => [p.slug, p]));
  const catBySlug = new Map(dbCats.map((c) => [c.slug, c]));

  let replacedProducts = 0;
  let replacedCats = 0;

  const updatedCategories = (catalogMod.CATEGORIES || []).map((cat) => {
    const dbCat = catBySlug.get(cat.slug);
    const updatedModels = (cat.models || []).map((model) => {
      const dbProd = prodBySlug.get(model.id);
      if (!dbProd || !dbProd.google_drive_file_id) {
        return model;
      }
      const primaryUrl = buildRelDriveUrl(dbProd.google_drive_file_id);
      const galleryUrls = Array.isArray(dbProd.gallery_images)
        ? dbProd.gallery_images
            .map((g) => (typeof g === 'object' && g?.fileId ? buildRelDriveUrl(g.fileId) : g?.url || g))
            .filter(Boolean)
        : [];
      replacedProducts += 1;
      return {
        ...model,
        description: dbProd.description ?? '',
        mainImage: primaryUrl,
        galleryImages: galleryUrls.length ? galleryUrls : [primaryUrl]
      };
    });

    const heroUrl =
      dbCat?.fallback_hero_image && String(dbCat.fallback_hero_image).startsWith('/api/drive/images/')
        ? dbCat.fallback_hero_image
        : updatedModels[0]?.mainImage || cat.fallbackHeroImage;
    if (heroUrl !== cat.fallbackHeroImage) replacedCats += 1;

    return {
      ...cat,
      fallbackHeroImage: heroUrl,
      models: updatedModels
    };
  });

  const markerStart = 'export const CATEGORIES = ';
  const markerEnd = '\nexport const REVIEWS = ';
  const startIdx = rawCatalog.indexOf(markerStart);
  const endIdx = rawCatalog.indexOf(markerEnd, startIdx);
  if (startIdx < 0 || endIdx < 0) {
    throw new Error('Could not locate CATEGORIES boundaries inside js/slv-catalog.js');
  }

  const nextCatalog =
    rawCatalog.slice(0, startIdx) +
    markerStart +
    JSON.stringify(updatedCategories, null, 2) +
    ';\n' +
    rawCatalog.slice(endIdx);

  fs.writeFileSync(CATALOG_PATH, nextCatalog, 'utf8');
  console.log(
    JSON.stringify({ replacedCats, replacedProducts, totalBaselineCats: updatedCategories.length })
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
