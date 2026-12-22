const express = require('express');
const { z } = require('zod');
const { attachOptionalAdmin, getSupabaseAdmin, requireAdmin } = require('../lib/supabase');
const {
  buildPublicImageUrl,
  ensureFolderHierarchy,
  queueSyncOperation,
  resolveTargetFolder,
  safeDeleteDriveFile,
  syncProductMediaStructure
} = require('../services/driveService');
const { collectProductImageRecords } = require('../lib/sitemapXmlBuilder');
const { invalidateSitemapCache, fetchAssetMetaMap } = require('../services/sitemapService');
const logger = require('../lib/logger');

const router = express.Router();

function slugify(value) {
  return String(value || 'item')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function collectProductFileIds(row) {
  const ids = new Set();
  if (row?.google_drive_file_id) ids.add(row.google_drive_file_id);
  if (Array.isArray(row?.gallery_images)) {
    for (const item of row.gallery_images) {
      if (item && typeof item === 'object' && item.fileId) {
        ids.add(item.fileId);
      }
    }
  }
  return Array.from(ids);
}

function normalizeGalleryEntries(galleryInput, primaryFileId, primaryImageUrl) {
  const entries = [];
  const list = Array.isArray(galleryInput) ? galleryInput : [];

  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      const match = item.match(/\/api\/drive\/images\/([^/?#]+)/);
      entries.push(
        match
          ? { fileId: decodeURIComponent(match[1]), url: buildPublicImageUrl(decodeURIComponent(match[1])) }
          : { fileId: null, url: item.trim() }
      );
    } else if (item && typeof item === 'object') {
      const fid = item.fileId ? String(item.fileId).trim() : null;
      const url = fid ? buildPublicImageUrl(fid) : String(item.url || '').trim();
      if (url) entries.push({ fileId: fid, url });
    }
  }

  if (!entries.length && (primaryFileId || primaryImageUrl)) {
    entries.push({
      fileId: primaryFileId || null,
      url: primaryFileId ? buildPublicImageUrl(primaryFileId) : primaryImageUrl
    });
  }

  return entries;
}

function formatCategory(row, count = null) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    title: row.name,
    slug: row.slug,
    shortName: row.short_name || row.name.split('&')[0].trim(),
    tagline: row.tagline || '',
    description: row.description || '',
    introText: row.description || '',
    accent: row.accent || '#20B8F0',
    fallbackHeroImage: row.fallback_hero_image || '',
    googleDriveFolderId: row.google_drive_folder_id || null,
    driveFolderName: row.drive_folder_name || row.name,
    displayOrder: row.display_order,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(count !== null ? { productCount: count } : {})
  };
}

function formatProduct(row, categoryRow = null, assetMetaMap = null) {
  const galleryEntries = normalizeGalleryEntries(
    row.gallery_images,
    row.google_drive_file_id,
    row.image_url
  );
  const mainImage = row.google_drive_file_id
    ? buildPublicImageUrl(row.google_drive_file_id)
    : row.image_url || galleryEntries[0]?.url || categoryRow?.fallback_hero_image || '';
  const seoImages = collectProductImageRecords({
    product: row,
    categoryTitle: categoryRow?.name || '',
    assetMetaMap: assetMetaMap || new Map()
  }).map((img) => img.loc);

  return {
    id: row.slug,
    dbId: row.id,
    categoryId: row.category_id,
    categorySlug: categoryRow?.slug || '',
    categoryTitle: categoryRow?.name || '',
    slug: row.slug,
    title: row.title,
    name: row.title,
    price: row.price_label || 'Price on Request',
    priceLabel: row.price_label || 'Price on Request',
    description: row.description || '',
    specs: Array.isArray(row.specs) ? row.specs : [],
    standards: Array.isArray(row.standards) ? row.standards : [],
    videoCode: row.video_code || null,
    googleDriveFileId: row.google_drive_file_id || null,
    imageUrl: mainImage,
    mainImage,
    galleryImages: galleryEntries.map((g) => g.url),
    galleryEntries,
    seoImages,
    status: row.status,
    displayOrder: row.display_order,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

// ============================================================================
// CATEGORIES ROUTES
// ============================================================================
const createCategorySchema = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().max(100).optional(),
  code: z.string().trim().max(12).optional(),
  tagline: z.string().trim().max(240).optional().default(''),
  description: z.string().trim().max(2000).optional().default(''),
  accent: z.string().trim().max(24).optional().default('#20B8F0'),
  displayOrder: z.coerce.number().int().min(0).max(999).optional(),
  isActive: z.boolean().optional().default(true)
});

const updateCategorySchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  tagline: z.string().trim().max(240).optional(),
  description: z.string().trim().max(2000).optional(),
  displayOrder: z.coerce.number().int().min(0).max(999).optional(),
  isActive: z.boolean().optional(),
  syncDriveFolder: z.boolean().optional()
});

async function fetchAllProductRows(sb, { includeDrafts = false, categoryId = null } = {}) {
  const pageSize = 1000;
  let offset = 0;
  const all = [];
  while (true) {
    let query = sb
      .from('products')
      .select('*')
      .order('display_order', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (!includeDrafts) {
      query = query.eq('is_active', true).eq('status', 'published');
    }
    if (categoryId) {
      query = query.eq('category_id', categoryId);
    }

    const { data, error } = await query;
    if (error) throw error;
    if (!data || !data.length) break;
    all.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

router.get('/categories', attachOptionalAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const includeInactive = Boolean(req.admin && req.query.includeInactive === 'true');
  let catQuery = sb
    .from('categories')
    .select('*')
    .order('display_order', { ascending: true })
    .order('id', { ascending: true });

  if (!includeInactive) {
    catQuery = catQuery.eq('is_active', true);
  }

  const { data: categories, error } = await catQuery;
  if (error) {
    logger.error('categories_list_failed', { message: error.message });
    return res.status(500).json({ ok: false, error: 'Failed to load categories.' });
  }

  if (req.query.withProducts === 'true') {
    const includeDrafts = Boolean(req.admin && req.query.includeDrafts === 'true');
    let products;
    let assetMetaMap = new Map();
    try {
      [products, assetMetaMap] = await Promise.all([
        fetchAllProductRows(sb, { includeDrafts }),
        fetchAssetMetaMap(sb)
      ]);
    } catch (prodErr) {
      logger.error('categories_with_products_failed', { message: prodErr.message });
      return res.status(500).json({ ok: false, error: 'Failed to load products.' });
    }

    const byCat = new Map();
    for (const p of products || []) {
      const list = byCat.get(p.category_id) || [];
      list.push(p);
      byCat.set(p.category_id, list);
    }

    return res.json({
      ok: true,
      categories: (categories || []).map((c) => {
        const models = (byCat.get(c.id) || []).map((p) => formatProduct(p, c, assetMetaMap));
        return {
          ...formatCategory(c, models.length),
          models
        };
      })
    });
  }

  res.json({
    ok: true,
    categories: (categories || []).map((c) => formatCategory(c))
  });
});

router.post('/categories', requireAdmin, async (_req, res) => {
  return res.status(403).json({
    ok: false,
    error: 'Creating new categories is disabled; only the 11 SVL product categories are supported.'
  });
});

async function handleUpdateCategory(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const idOrSlug = req.params.id;
  const isNumeric = /^\d+$/.test(String(idOrSlug));
  const { data: existing } = await sb
    .from('categories')
    .select('*')
    .eq(isNumeric ? 'id' : 'slug', isNumeric ? Number(idOrSlug) : String(idOrSlug))
    .maybeSingle();

  if (!existing) {
    return res.status(404).json({ ok: false, error: 'Category not found.' });
  }

  const parsed = updateCategorySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid category update payload.'
    });
  }

  const v = parsed.data;
  const updates = {
    ...(v.name !== undefined
      ? { name: v.name, short_name: v.name.split('&')[0].trim() }
      : {}),
    ...(v.tagline !== undefined ? { tagline: v.tagline } : {}),
    ...(v.description !== undefined ? { description: v.description } : {}),
    ...(v.displayOrder !== undefined ? { display_order: v.displayOrder } : {}),
    ...(v.isActive !== undefined ? { is_active: v.isActive } : {})
  };

  if (v.syncDriveFolder || !existing.google_drive_folder_id) {
    try {
      const folderRes = await resolveTargetFolder({
        categorySlug: existing.slug,
        categoryName: existing.drive_folder_name || existing.name
      });
      updates.google_drive_folder_id = folderRes.folderId;
    } catch (err) {
      logger.warn('category_drive_sync_failed', { slug: existing.slug, message: err.message });
    }
  }

  const { data: updated, error } = await sb
    .from('categories')
    .update(updates)
    .eq('id', existing.id)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }

  invalidateSitemapCache();
  res.json({ ok: true, category: formatCategory(updated) });
}

router.patch('/categories/:id', requireAdmin, handleUpdateCategory);
router.put('/categories/:id', requireAdmin, handleUpdateCategory);

// ============================================================================
// PRODUCTS ROUTES
// ============================================================================
const productPayloadSchema = z.object({
  categoryId: z.coerce.number().int().positive().optional(),
  categorySlug: z.string().trim().min(1).max(120).optional(),
  title: z.string().trim().min(1).max(240).optional(),
  name: z.string().trim().min(1).max(240).optional(),
  slug: z.string().trim().max(240).optional(),
  priceLabel: z.string().trim().max(120).optional(),
  price: z.string().trim().max(120).optional(),
  description: z.string().trim().max(4000).optional(),
  specs: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  standards: z.array(z.string()).optional(),
  videoCode: z.string().trim().max(64).nullable().optional(),
  googleDriveFileId: z.string().trim().max(160).nullable().optional(),
  imageUrl: z.string().trim().max(1000).optional(),
  galleryImages: z.array(z.any()).optional(),
  status: z.enum(['draft', 'published']).optional(),
  displayOrder: z.coerce.number().int().min(0).max(999999).optional(),
  isActive: z.boolean().optional(),
  id: z.union([z.number(), z.string()]).optional(),
  cleanupOnFail: z.boolean().optional()
});

async function resolveCategoryRow(sb, { categoryId, categorySlug }) {
  if (categoryId) {
    const { data } = await sb.from('categories').select('*').eq('id', categoryId).maybeSingle();
    return data;
  }
  if (categorySlug) {
    const { data } = await sb.from('categories').select('*').eq('slug', categorySlug).maybeSingle();
    return data;
  }
  return null;
}

async function findProductRow(sb, idOrSlug) {
  const isNumeric = /^\d+$/.test(String(idOrSlug));
  const { data } = await sb
    .from('products')
    .select('*')
    .eq(isNumeric ? 'id' : 'slug', isNumeric ? Number(idOrSlug) : String(idOrSlug))
    .maybeSingle();
  return data;
}

async function reorderCategoryProducts(sb, categoryId, movedProductId = null, targetOrder = null) {
  const { data: rows, error } = await sb
    .from('products')
    .select('id, display_order')
    .eq('category_id', categoryId)
    .order('display_order', { ascending: true })
    .order('id', { ascending: true });

  if (error || !Array.isArray(rows) || rows.length === 0) return;

  let ordered = rows.map((r) => ({ id: r.id, prevOrder: r.display_order }));
  if (movedProductId !== null && movedProductId !== undefined) {
    const existingItem = ordered.find((r) => r.id === movedProductId) || { id: movedProductId, prevOrder: null };
    const others = ordered.filter((r) => r.id !== movedProductId);
    const hasExplicitTarget = Number.isFinite(Number(targetOrder)) && Number(targetOrder) >= 1;
    const insertIdx = hasExplicitTarget
      ? Math.max(0, Math.min(others.length, Math.round(Number(targetOrder)) - 1))
      : others.length;
    ordered = [...others.slice(0, insertIdx), existingItem, ...others.slice(insertIdx)];
  }

  const updates = [];
  for (let idx = 0; idx < ordered.length; idx++) {
    const nextOrder = idx + 1;
    if (ordered[idx].prevOrder !== nextOrder) {
      updates.push(
        sb.from('products').update({ display_order: nextOrder }).eq('id', ordered[idx].id)
      );
    }
  }
  const CHUNK = 25;
  for (let i = 0; i < updates.length; i += CHUNK) {
    await Promise.all(updates.slice(i, i + CHUNK));
  }
}

async function syncProductDriveMetadata(row, category) {
  const fileIds = collectProductFileIds(row);
  if (!fileIds.length || !category) return;
  await syncProductMediaStructure(row, category, fileIds);
}

router.get('/products', attachOptionalAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const includeDrafts = Boolean(req.admin && req.query.includeDrafts === 'true');
  const categorySlug = String(req.query.category || req.query.categorySlug || '').trim();
  const search = String(req.query.search || '').trim().toLowerCase();

  const { data: categories } = await sb.from('categories').select('*');
  const catById = new Map((categories || []).map((c) => [c.id, c]));
  const catBySlug = new Map((categories || []).map((c) => [c.slug, c]));

  const targetCategoryId =
    categorySlug && catBySlug.has(categorySlug) ? catBySlug.get(categorySlug).id : null;

  let products;
  try {
    products = await fetchAllProductRows(sb, { includeDrafts, categoryId: targetCategoryId });
  } catch {
    return res.status(500).json({ ok: false, error: 'Failed to load products.' });
  }

  let formatted = (products || []).map((p) => formatProduct(p, catById.get(p.category_id)));
  if (!includeDrafts) {
    formatted = formatted.filter((p) => {
      const cat = catById.get(p.categoryId);
      return !cat || cat.is_active;
    });
  }
  if (search) {
    formatted = formatted.filter((p) =>
      `${p.title} ${p.description} ${p.categoryTitle}`.toLowerCase().includes(search)
    );
  }

  res.json({ ok: true, products: formatted });
});

router.get('/products/:id', attachOptionalAdmin, async (req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const row = await findProductRow(sb, req.params.id);
  if (!row) return res.status(404).json({ ok: false, error: 'Product not found.' });
  if (!req.admin && (!row.is_active || row.status !== 'published')) {
    return res.status(404).json({ ok: false, error: 'Product not found.' });
  }

  const { data: cat } = await sb
    .from('categories')
    .select('*')
    .eq('id', row.category_id)
    .maybeSingle();

  res.json({ ok: true, product: formatProduct(row, cat) });
});

async function handleCreateProduct(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const parsed = productPayloadSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid product payload.'
    });
  }

  const v = parsed.data;
  const title = v.title || v.name;
  if (!title) {
    return res.status(400).json({ ok: false, error: 'Product title is required.' });
  }

  const category = await resolveCategoryRow(sb, v);
  if (!category) {
    return res.status(400).json({ ok: false, error: 'Valid category is required.' });
  }

  const galleryEntries = normalizeGalleryEntries(
    v.galleryImages,
    v.googleDriveFileId,
    v.imageUrl
  );
  const primaryFileId =
    v.googleDriveFileId || galleryEntries.find((g) => g.fileId)?.fileId || null;
  const primaryImageUrl = primaryFileId
    ? buildPublicImageUrl(primaryFileId)
    : galleryEntries[0]?.url || v.imageUrl || category.fallback_hero_image || '';

  const baseSlug = v.slug || `${category.slug}-${slugify(title)}`;
  const uniqueSlug = `${baseSlug}-${Date.now().toString(36)}`;

  const { data: created, error } = await sb
    .from('products')
    .insert({
      category_id: category.id,
      slug: v.slug ? v.slug : uniqueSlug,
      title,
      price_label: v.priceLabel || v.price || 'Price on Request',
      description: v.description || '',
      specs: v.specs || [],
      standards: v.standards || ['ISO 9001:2015', 'SVL Verified'],
      video_code: v.videoCode || null,
      google_drive_file_id: primaryFileId,
      image_url: primaryImageUrl,
      gallery_images: galleryEntries,
      status: v.status || 'published',
      display_order: v.displayOrder ?? 0,
      is_active: v.isActive ?? true
    })
    .select()
    .single();

  if (error) {
    logger.error('product_create_failed', { message: error.message });
    // Rollback/queue cleanup for freshly uploaded Drive files if DB insertion failed
    if (v.cleanupOnFail && primaryFileId) {
      const cleanup = await safeDeleteDriveFile(primaryFileId);
      if (!cleanup.deleted && !cleanup.queuedRetry) {
        await queueSyncOperation('cleanup_orphan', primaryFileId, { reason: 'product_insert_failed' }, error.message);
      }
    }
    return res.status(400).json({ ok: false, error: error.message });
  }

  await syncProductDriveMetadata(created, category, { renamedTitle: true });
  await reorderCategoryProducts(
    sb,
    category.id,
    created.id,
    v.displayOrder !== undefined && Number(v.displayOrder) >= 1 ? Number(v.displayOrder) : null
  );
  const refreshed = (await findProductRow(sb, created.id)) || created;
  invalidateSitemapCache();

  res.status(201).json({ ok: true, product: formatProduct(refreshed, category) });
}

async function handleUpdateProduct(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const parsed = productPayloadSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid product update payload.'
    });
  }

  const v = parsed.data;
  const lookupKey = req.params.id ?? v.id ?? v.slug;
  if (!lookupKey) {
    return res.status(400).json({ ok: false, error: 'Product id or slug is required.' });
  }

  const existing = await findProductRow(sb, lookupKey);
  if (!existing) {
    return res.status(404).json({ ok: false, error: 'Product not found.' });
  }

  let targetCategoryId = existing.category_id;
  if (v.categoryId || v.categorySlug) {
    const cat = await resolveCategoryRow(sb, v);
    if (!cat) return res.status(400).json({ ok: false, error: 'Target category not found.' });
    targetCategoryId = cat.id;
  }

  const nextGalleryEntries =
    v.galleryImages !== undefined
      ? normalizeGalleryEntries(v.galleryImages, v.googleDriveFileId, v.imageUrl)
      : v.googleDriveFileId !== undefined || v.imageUrl !== undefined
        ? normalizeGalleryEntries(
            [
              {
                fileId: v.googleDriveFileId ?? null,
                url: v.googleDriveFileId ? buildPublicImageUrl(v.googleDriveFileId) : v.imageUrl
              },
              ...(Array.isArray(existing.gallery_images) ? existing.gallery_images.slice(1) : [])
            ],
            v.googleDriveFileId,
            v.imageUrl
          )
        : existing.gallery_images;

  const nextPrimaryFileId =
    v.googleDriveFileId !== undefined
      ? v.googleDriveFileId || nextGalleryEntries.find((g) => g.fileId)?.fileId || null
      : existing.google_drive_file_id;

  const nextPrimaryUrl = nextPrimaryFileId
    ? buildPublicImageUrl(nextPrimaryFileId)
    : v.imageUrl !== undefined
      ? v.imageUrl
      : nextGalleryEntries[0]?.url || existing.image_url;

  const title = v.title || v.name;
  const { data: updated, error } = await sb
    .from('products')
    .update({
      category_id: targetCategoryId,
      ...(title !== undefined ? { title } : {}),
      ...(v.priceLabel !== undefined || v.price !== undefined
        ? { price_label: v.priceLabel || v.price || 'Price on Request' }
        : {}),
      ...(v.description !== undefined ? { description: v.description } : {}),
      ...(v.specs !== undefined ? { specs: v.specs } : {}),
      ...(v.standards !== undefined ? { standards: v.standards } : {}),
      ...(v.videoCode !== undefined ? { video_code: v.videoCode } : {}),
      ...(v.status !== undefined ? { status: v.status } : {}),
      ...(v.displayOrder !== undefined ? { display_order: v.displayOrder } : {}),
      ...(v.isActive !== undefined ? { is_active: v.isActive } : {}),
      google_drive_file_id: nextPrimaryFileId,
      image_url: nextPrimaryUrl,
      gallery_images: nextGalleryEntries
    })
    .eq('id', existing.id)
    .select()
    .single();

  if (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }

  const oldIds = collectProductFileIds(existing);
  const newIdSet = new Set(collectProductFileIds(updated));
  const cleanupResults = [];
  for (const oldFid of oldIds) {
    if (!newIdSet.has(oldFid)) {
      cleanupResults.push(await safeDeleteDriveFile(oldFid, { productId: existing.id }));
    }
  }

  const { data: category } = await sb
    .from('categories')
    .select('*')
    .eq('id', updated.category_id)
    .maybeSingle();

  const movedCategory = existing.category_id !== updated.category_id;
  await syncProductDriveMetadata(updated, category);

  if (movedCategory) {
    await reorderCategoryProducts(sb, existing.category_id, null, null);
    await reorderCategoryProducts(
      sb,
      updated.category_id,
      updated.id,
      v.displayOrder !== undefined && Number(v.displayOrder) >= 1 ? Number(v.displayOrder) : null
    );
  } else if (v.displayOrder !== undefined && Number(v.displayOrder) >= 1) {
    await reorderCategoryProducts(sb, updated.category_id, updated.id, Number(v.displayOrder));
  }

  const refreshed = (await findProductRow(sb, updated.id)) || updated;
  invalidateSitemapCache();

  res.json({
    ok: true,
    product: formatProduct(refreshed, category),
    driveCleanup: cleanupResults
  });
}

async function deleteProductRecords(sb, rows) {
  const deletedSlugs = [];
  const driveCleanup = [];
  const affectedCategoryIds = new Set();

  for (const row of rows) {
    const fileIds = collectProductFileIds(row);
    const { error } = await sb.from('products').delete().eq('id', row.id);
    if (error) {
      throw new Error(`Failed to delete product ${row.slug}: ${error.message}`);
    }
    affectedCategoryIds.add(row.category_id);
    deletedSlugs.push(row.slug);
    for (const fid of fileIds) {
      driveCleanup.push(await safeDeleteDriveFile(fid, { productId: row.id }));
    }
  }

  for (const catId of affectedCategoryIds) {
    await reorderCategoryProducts(sb, catId, null, null);
  }

  return { deletedSlugs, driveCleanup };
}

const bulkStatusSchema = z.object({
  ids: z.array(z.union([z.number(), z.string()])).min(1),
  status: z.enum(['draft', 'published'])
});

async function handleBulkStatus(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const parsed = bulkStatusSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid bulk status payload.'
    });
  }

  const { ids, status } = parsed.data;
  const foundIds = [];
  for (const key of ids) {
    const row = await findProductRow(sb, key);
    if (row) foundIds.push(row.id);
  }

  if (!foundIds.length) {
    return res.status(404).json({ ok: false, error: 'No matching products found.' });
  }

  const { error } = await sb
    .from('products')
    .update({ status, is_active: true })
    .in('id', foundIds);

  if (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }

  invalidateSitemapCache();

  res.json({
    ok: true,
    updatedCount: foundIds.length,
    status
  });
}

async function handleDeleteProduct(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const singleKey = req.params.id || req.body?.id || req.body?.slug;
  const bulkKeys = Array.isArray(req.body?.ids) ? req.body.ids : singleKey ? [singleKey] : [];

  if (!bulkKeys.length) {
    return res.status(400).json({ ok: false, error: 'Product id or slug is required.' });
  }

  const found = [];
  for (const key of bulkKeys) {
    const row = await findProductRow(sb, key);
    if (row) found.push(row);
  }

  if (!found.length) {
    return res.status(404).json({ ok: false, error: 'No matching products found.' });
  }

  try {
    const result = await deleteProductRecords(sb, found);
    invalidateSitemapCache();
    res.json({
      ok: true,
      deletedCount: result.deletedSlugs.length,
      deletedSlugs: result.deletedSlugs,
      driveCleanup: result.driveCleanup
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

router.post('/products', requireAdmin, handleCreateProduct);
router.post('/products/create', requireAdmin, handleCreateProduct);
router.put('/products/update', requireAdmin, handleUpdateProduct);
router.patch('/products/:id', requireAdmin, handleUpdateProduct);
router.put('/products/:id', requireAdmin, handleUpdateProduct);
router.delete('/products/delete', requireAdmin, handleDeleteProduct);
router.post('/products/bulk-delete', requireAdmin, handleDeleteProduct);
router.post('/products/bulk-status', requireAdmin, handleBulkStatus);
router.delete('/products/:id', requireAdmin, handleDeleteProduct);

// Utility route to ensure Drive folders match categories
router.post('/categories/sync-drive', requireAdmin, async (_req, res) => {
  try {
    const folderMap = await ensureFolderHierarchy();
    res.json({ ok: true, folderMap });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
