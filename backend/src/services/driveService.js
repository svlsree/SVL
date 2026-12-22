const { Readable } = require('node:stream');
const crypto = require('node:crypto');
const { google } = require('googleapis');
const { env } = require('../config/env');
const logger = require('../lib/logger');
const { getSupabaseAdmin } = require('../lib/supabase');

const DRIVE_ROOT_NAME = 'SVL Machines';
const CATEGORY_FOLDER_DEFINITIONS = [
  { slug: 'agricultural', folderName: '1) Agricultural & Farm Equipment' },
  { slug: 'construction', folderName: '2) Construction & Mining Equipment' },
  { slug: 'industrial', folderName: '3) Industrial & Manufacturing Equipment' },
  { slug: 'food-processing', folderName: '4) Food Processing & Packaging Machinery' },
  { slug: 'printing-machinery', folderName: '5) Printing Machinery & Equipment' },
  { slug: 'medical-cleaning', folderName: '6) Medical & Cleaning Equipment' },
  { slug: 'recycling-waste', folderName: '7) Recycling & Waste Management Equipment' },
  { slug: 'commercial-vehicles', folderName: '8) Automobiles & Commercial Vehicles' },
  { slug: 'power-tools', folderName: '9) Hardware , Power Tools & Equipments' },
  { slug: 'components-parts', folderName: '10) Components, Accessories & Spare Parts' },
  { slug: 'other-equipments', folderName: '11) Other Equipments' }
];

const LEADERSHIP_SUBFOLDERS = [
  { key: 'leadership_director', slot: 1, folderName: 'Director' },
  { key: 'leadership_managing_director', slot: 2, folderName: 'Managing Director' },
  { key: 'leadership_third_profile', slot: 3, folderName: 'Third Leadership Profile' }
];

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp'
]);

const IMAGE_CACHE_MAX_ITEMS = 80;
const IMAGE_CACHE_MAX_BYTES = 4 * 1024 * 1024;
const imageCache = new Map();

function getCachedImage(fileId) {
  const entry = imageCache.get(fileId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    imageCache.delete(fileId);
    return null;
  }
  imageCache.delete(fileId);
  imageCache.set(fileId, entry);
  return entry;
}

function setCachedImage(fileId, entry) {
  if (!entry?.buffer || entry.buffer.length > IMAGE_CACHE_MAX_BYTES) return;
  if (imageCache.size >= IMAGE_CACHE_MAX_ITEMS) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey) imageCache.delete(oldestKey);
  }
  imageCache.set(fileId, {
    ...entry,
    expiresAt: Date.now() + 1000 * 60 * 30
  });
}

function invalidateCachedImage(fileId) {
  if (fileId) imageCache.delete(fileId);
}

function buildPublicImageUrl(fileId) {
  const cleanId = encodeURIComponent(String(fileId || '').trim());
  if (!cleanId) return '';
  return `/api/drive/images/${cleanId}`;
}

function getDriveClient() {
  if (!env.googleClientId || !env.googleClientSecret || !env.googleRefreshToken) {
    const err = new Error('Media storage service is temporarily unavailable.');
    err.status = 503;
    throw err;
  }
  const oauth2Client = new google.auth.OAuth2(
    env.googleClientId,
    env.googleClientSecret
  );
  oauth2Client.setCredentials({
    refresh_token: env.googleRefreshToken
  });
  return {
    oauth2Client,
    drive: google.drive({ version: 'v3', auth: oauth2Client })
  };
}

function escapeDriveQueryValue(val) {
  return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function verifyFolderExists(drive, folderId) {
  if (!folderId) return false;
  try {
    const res = await drive.files.get({
      fileId: folderId,
      fields: 'id, name, mimeType, trashed'
    });
    return (
      Boolean(res.data?.id) &&
      res.data.mimeType === 'application/vnd.google-apps.folder' &&
      !res.data.trashed
    );
  } catch {
    return false;
  }
}

async function findOrCreateFolder(drive, name, parentId = null) {
  const escapedName = escapeDriveQueryValue(name);
  const parentClause = parentId ? `'${escapeDriveQueryValue(parentId)}' in parents` : `'root' in parents`;
  const q = `name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and ${parentClause}`;

  const existing = await drive.files.list({
    q,
    fields: 'files(id, name)',
    pageSize: 5,
    spaces: 'drive'
  });

  if (existing.data?.files?.length) {
    return existing.data.files[0].id;
  }

  const created = await drive.files.create({
    requestBody: {
      name,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {})
    },
    fields: 'id, name'
  });
  return created.data.id;
}

async function getStoredFolderMap() {
  const sb = getSupabaseAdmin();
  if (!sb) return {};
  const { data } = await sb
    .from('content_settings')
    .select('setting_value')
    .eq('setting_key', 'drive_folder_map')
    .maybeSingle();
  return data?.setting_value && typeof data.setting_value === 'object' ? data.setting_value : {};
}

async function saveStoredFolderMap(map) {
  const sb = getSupabaseAdmin();
  if (!sb) return;
  await sb.from('content_settings').upsert(
    {
      setting_key: 'drive_folder_map',
      setting_value: map
    },
    { onConflict: 'setting_key' }
  );
}

async function ensureFolderHierarchy() {
  const { drive } = getDriveClient();
  const sb = getSupabaseAdmin();
  const cachedMap = await getStoredFolderMap();

  let rootFolderId = env.googleDriveRootFolderId || cachedMap.root;
  if (!(await verifyFolderExists(drive, rootFolderId))) {
    rootFolderId = await findOrCreateFolder(drive, DRIVE_ROOT_NAME, null);
  }

  const folderMap = {
    root: rootFolderId,
    categories: { ...(cachedMap.categories || {}) },
    leadershipRoot: cachedMap.leadershipRoot || '',
    leadership: { ...(cachedMap.leadership || {}) },
    websiteGallery: cachedMap.websiteGallery || '',
    otherImages: cachedMap.otherImages || ''
  };

  // Load categories from Supabase so custom categories get folders too
  let dbCategories = [];
  if (sb) {
    const { data } = await sb
      .from('categories')
      .select('id, slug, name, drive_folder_name, google_drive_folder_id')
      .order('display_order', { ascending: true });
    dbCategories = Array.isArray(data) ? data : [];
  }

  const categoryEntries = new Map();
  for (const def of CATEGORY_FOLDER_DEFINITIONS) {
    categoryEntries.set(def.slug, {
      slug: def.slug,
      folderName: def.folderName,
      existingId: folderMap.categories[def.slug] || ''
    });
  }
  for (const row of dbCategories) {
    const prev = categoryEntries.get(row.slug);
    categoryEntries.set(row.slug, {
      id: row.id,
      slug: row.slug,
      folderName: row.drive_folder_name || prev?.folderName || row.name,
      existingId: row.google_drive_folder_id || prev?.existingId || ''
    });
  }

  for (const [slug, entry] of categoryEntries.entries()) {
    let fId = entry.existingId;
    if (!(await verifyFolderExists(drive, fId))) {
      fId = await findOrCreateFolder(drive, entry.folderName, rootFolderId);
    }
    folderMap.categories[slug] = fId;
    if (sb && entry.id && entry.existingId !== fId) {
      await sb
        .from('categories')
        .update({ google_drive_folder_id: fId, drive_folder_name: entry.folderName })
        .eq('id', entry.id);
    }
  }

  if (!(await verifyFolderExists(drive, folderMap.leadershipRoot))) {
    folderMap.leadershipRoot = await findOrCreateFolder(drive, 'Leadership Profiles', rootFolderId);
  }

  for (const sub of LEADERSHIP_SUBFOLDERS) {
    let fId = folderMap.leadership[sub.key];
    if (!(await verifyFolderExists(drive, fId))) {
      fId = await findOrCreateFolder(drive, sub.folderName, folderMap.leadershipRoot);
    }
    folderMap.leadership[sub.key] = fId;
    if (sb) {
      await sb
        .from('leadership_profiles')
        .update({ drive_folder_id: fId })
        .eq('slot', sub.slot);
    }
  }

  if (!(await verifyFolderExists(drive, folderMap.websiteGallery))) {
    folderMap.websiteGallery = await findOrCreateFolder(drive, 'Website Gallery', rootFolderId);
  }

  if (!(await verifyFolderExists(drive, folderMap.otherImages))) {
    folderMap.otherImages = await findOrCreateFolder(drive, 'Other Images', rootFolderId);
  }

  await saveStoredFolderMap(folderMap);
  return folderMap;
}

function sanitizeProductFolderName(title) {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return cleaned || 'Product Images';
}

async function resolveTargetFolder({ folderKey, categorySlug, categoryName, productFolderName = '' }) {
  const folderMap = await ensureFolderHierarchy();
  const sb = getSupabaseAdmin();

  if (categorySlug) {
    let categoryFolderId = folderMap.categories[categorySlug];
    if (!categoryFolderId) {
      const { drive } = getDriveClient();
      const folderName = categoryName || categorySlug;
      categoryFolderId = await findOrCreateFolder(drive, folderName, folderMap.root);
      folderMap.categories[categorySlug] = categoryFolderId;
      await saveStoredFolderMap(folderMap);
      if (sb) {
        await sb
          .from('categories')
          .update({ google_drive_folder_id: categoryFolderId })
          .eq('slug', categorySlug);
      }
    }

    const cleanSubName = productFolderName ? sanitizeProductFolderName(productFolderName) : '';
    if (cleanSubName) {
      const { drive } = getDriveClient();
      const productSubId = await findOrCreateFolder(drive, cleanSubName, categoryFolderId);
      return {
        folderId: productSubId,
        categoryFolderId,
        folderKey: `category:${categorySlug}:product`
      };
    }

    return {
      folderId: categoryFolderId,
      categoryFolderId,
      folderKey: `category:${categorySlug}`
    };
  }

  if (folderKey && folderMap.leadership[folderKey]) {
    return { folderId: folderMap.leadership[folderKey], folderKey };
  }
  if (folderKey === 'website_gallery') {
    return { folderId: folderMap.websiteGallery, folderKey };
  }
  if (folderKey === 'other_images') {
    return { folderId: folderMap.otherImages, folderKey };
  }

  return { folderId: folderMap.otherImages || folderMap.root, folderKey: folderKey || 'other_images' };
}

async function ensurePublicReadablePermission(drive, fileId) {
  try {
    await drive.permissions.create({
      fileId,
      requestBody: {
        role: 'reader',
        type: 'anyone'
      }
    });
  } catch (err) {
    // Some personal/restricted accounts or already-shared files may return 403/400; backend proxy still serves via OAuth
    logger.warn('drive_public_permission_warning', { fileId, message: err.message });
  }
}

function getImageExtension(fileName, mimeType) {
  const match = String(fileName || '').match(/\.(jpe?g|png|webp)$/i);
  if (match) return `.${match[1].toLowerCase().replace('jpeg', 'jpg')}`;
  const mime = String(mimeType || '').toLowerCase();
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  return '.jpg';
}

function buildSafeAssetFileName(customName, originalFileName, mimeType) {
  const ext = getImageExtension(originalFileName, mimeType);
  const rawBase = String(customName || '').trim()
    ? String(customName).trim()
    : String(originalFileName || `svl-image-${Date.now()}`).replace(/\.[a-z0-9]+$/i, '');
  const safeBase = rawBase
    .replace(/[^a-zA-Z0-9._ -]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 110) || `svl-image-${Date.now()}`;
  return `${safeBase}${ext}`;
}

async function uploadImageToDrive({
  buffer,
  fileName,
  mimeType,
  folderKey,
  categorySlug,
  categoryName,
  productFolderName,
  customName,
  targetFolderId,
  targetFolderKey
}) {
  const normalizedMime = String(mimeType || '').toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES.has(normalizedMime)) {
    const err = new Error('Only JPG, JPEG, PNG, and WebP images are supported.');
    err.status = 400;
    throw err;
  }
  if (!buffer || !buffer.length) {
    const err = new Error('Uploaded image file is empty.');
    err.status = 400;
    throw err;
  }

  const { drive } = getDriveClient();
  let folderId = targetFolderId;
  let resolvedKey = targetFolderKey;
  if (!folderId) {
    const resolved = await resolveTargetFolder({
      folderKey,
      categorySlug,
      categoryName,
      productFolderName
    });
    folderId = resolved.folderId;
    resolvedKey = resolved.folderKey;
  } else if (!resolvedKey) {
    resolvedKey = categorySlug ? `category:${categorySlug}` : folderKey || 'other_images';
  }

  const safeName = buildSafeAssetFileName(customName, fileName, normalizedMime);

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  const created = await drive.files.create({
    requestBody: {
      name: safeName,
      parents: [folderId]
    },
    media: {
      mimeType: normalizedMime === 'image/jpg' ? 'image/jpeg' : normalizedMime,
      body: Readable.from(buffer)
    },
    fields: 'id, name, mimeType, size, parents'
  });

  const fileId = created.data.id;
  await ensurePublicReadablePermission(drive, fileId);

  const sb = getSupabaseAdmin();
  if (sb) {
    const { error } = await sb.from('drive_assets').upsert(
      {
        google_drive_file_id: fileId,
        file_name: created.data.name || safeName,
        mime_type: created.data.mimeType || normalizedMime,
        folder_key: resolvedKey,
        google_drive_folder_id: folderId,
        size_bytes: Number(created.data.size || buffer.length),
        sha256,
        is_approved: true
      },
      { onConflict: 'google_drive_file_id' }
    );
    if (error) {
      logger.error('drive_asset_db_insert_failed', { fileId, message: error.message });
    }
  }

  return {
    fileId,
    fileName: created.data.name || safeName,
    mimeType: created.data.mimeType || normalizedMime,
    folderId,
    folderKey: resolvedKey,
    imageUrl: buildPublicImageUrl(fileId)
  };
}

async function listDriveImages({ folderId, folderKey, categorySlug, query, pageToken } = {}) {
  const { drive } = getDriveClient();
  const folderMap = await ensureFolderHierarchy();

  let targetFolderId = folderId || '';
  if (!targetFolderId && categorySlug && folderMap.categories[categorySlug]) {
    targetFolderId = folderMap.categories[categorySlug];
  } else if (!targetFolderId && folderKey && folderMap.leadership[folderKey]) {
    targetFolderId = folderMap.leadership[folderKey];
  } else if (!targetFolderId && folderKey === 'website_gallery') {
    targetFolderId = folderMap.websiteGallery;
  } else if (!targetFolderId && folderKey === 'other_images') {
    targetFolderId = folderMap.otherImages;
  }

  const allApprovedFolderIds = new Set(
    [
      folderMap.root,
      folderMap.leadershipRoot,
      folderMap.websiteGallery,
      folderMap.otherImages,
      ...Object.values(folderMap.categories || {}),
      ...Object.values(folderMap.leadership || {})
    ].filter(Boolean)
  );

  if (targetFolderId && !allApprovedFolderIds.has(targetFolderId)) {
    const valid = await isFolderInsideSvlTree(drive, targetFolderId, folderMap.root);
    if (!valid) {
      const err = new Error('Requested folder is outside the approved SVL Machines media library.');
      err.status = 403;
      throw err;
    }
  }

  const filters = [
    `mimeType contains 'image/'`,
    'trashed = false'
  ];

  if (targetFolderId) {
    filters.push(`'${escapeDriveQueryValue(targetFolderId)}' in parents`);
  } else {
    const parentOr = Array.from(allApprovedFolderIds)
      .map((id) => `'${escapeDriveQueryValue(id)}' in parents`)
      .join(' or ');
    if (parentOr) filters.push(`(${parentOr})`);
  }

  if (query) {
    filters.push(`name contains '${escapeDriveQueryValue(query)}'`);
  }

  const res = await drive.files.list({
    q: filters.join(' and '),
    fields: 'nextPageToken, files(id, name, mimeType, size, thumbnailLink, parents, createdTime)',
    orderBy: 'createdTime desc',
    pageSize: 48,
    ...(pageToken ? { pageToken } : {})
  });

  const files = (res.data?.files || []).map((f) => ({
    fileId: f.id,
    fileName: f.name,
    mimeType: f.mimeType,
    sizeBytes: Number(f.size || 0),
    thumbnailLink: f.thumbnailLink || '',
    imageUrl: buildPublicImageUrl(f.id),
    parents: f.parents || [],
    createdTime: f.createdTime || null
  }));

  return {
    files,
    nextPageToken: res.data?.nextPageToken || null,
    folderMap
  };
}

async function isFolderInsideSvlTree(drive, folderId, rootFolderId, depth = 0) {
  if (!folderId || !rootFolderId || depth > 5) return false;
  if (folderId === rootFolderId) return true;
  try {
    const res = await drive.files.get({
      fileId: folderId,
      fields: 'id, parents, trashed'
    });
    if (res.data?.trashed) return false;
    const parents = res.data?.parents || [];
    for (const p of parents) {
      if (p === rootFolderId) return true;
      if (await isFolderInsideSvlTree(drive, p, rootFolderId, depth + 1)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function registerPickerSelection({ fileId, folderKey = 'picker_selected' }) {
  const cleanId = String(fileId || '').trim();
  if (!cleanId) {
    const err = new Error('fileId is required.');
    err.status = 400;
    throw err;
  }

  const { drive } = getDriveClient();
  const folderMap = await ensureFolderHierarchy();
  const meta = await drive.files.get({
    fileId: cleanId,
    fields: 'id, name, mimeType, size, parents, trashed'
  });

  if (!meta.data || meta.data.trashed) {
    const err = new Error('Selected media file does not exist or is trashed.');
    err.status = 404;
    throw err;
  }

  if (!String(meta.data.mimeType || '').startsWith('image/')) {
    const err = new Error('Selected media file is not a supported image.');
    err.status = 400;
    throw err;
  }

  const parents = meta.data.parents || [];
  let inSvlTree = false;
  for (const p of parents) {
    if (await isFolderInsideSvlTree(drive, p, folderMap.root)) {
      inSvlTree = true;
      break;
    }
  }
  if (!inSvlTree) {
    const err = new Error('Please choose an image from inside the "SVL Machines" media library.');
    err.status = 403;
    throw err;
  }

  await ensurePublicReadablePermission(drive, cleanId);

  const sb = getSupabaseAdmin();
  if (sb) {
    await sb.from('drive_assets').upsert(
      {
        google_drive_file_id: cleanId,
        file_name: meta.data.name || cleanId,
        mime_type: meta.data.mimeType || 'image/jpeg',
        folder_key: folderKey,
        google_drive_folder_id: parents[0] || folderMap.root,
        size_bytes: Number(meta.data.size || 0),
        is_approved: true
      },
      { onConflict: 'google_drive_file_id' }
    );
  }

  return {
    fileId: cleanId,
    fileName: meta.data.name,
    mimeType: meta.data.mimeType,
    imageUrl: buildPublicImageUrl(cleanId)
  };
}

async function isApprovedFileId(fileId) {
  const sb = getSupabaseAdmin();
  if (!sb) return false;

  const { data: asset } = await sb
    .from('drive_assets')
    .select('google_drive_file_id, is_approved, mime_type')
    .eq('google_drive_file_id', fileId)
    .maybeSingle();

  if (asset?.is_approved) return asset;

  // Fallback check if fileId is directly stored on an active product, profile, or gallery item
  const [prodRes, profRes, galRes] = await Promise.all([
    sb
      .from('products')
      .select('id')
      .eq('google_drive_file_id', fileId)
      .limit(1)
      .maybeSingle(),
    sb
      .from('leadership_profiles')
      .select('id')
      .eq('google_drive_file_id', fileId)
      .limit(1)
      .maybeSingle(),
    sb
      .from('gallery_images')
      .select('id')
      .eq('google_drive_file_id', fileId)
      .limit(1)
      .maybeSingle()
  ]);

  if (prodRes.data || profRes.data || galRes.data) {
    return { google_drive_file_id: fileId, is_approved: true, mime_type: 'image/jpeg' };
  }

  // Also check gallery_images JSON array on products
  const { data: galMatch } = await sb
    .from('products')
    .select('id')
    .contains('gallery_images', [{ fileId }])
    .limit(1)
    .maybeSingle();

  if (galMatch) {
    return { google_drive_file_id: fileId, is_approved: true, mime_type: 'image/jpeg' };
  }

  return null;
}

function sanitizeInlineImageFilename(rawName, mimeType) {
  const ext = getImageExtension(rawName, mimeType);
  const base = String(rawName || '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return `${base || 'svl-machinery'}${ext}`;
}

async function streamApprovedDriveImage(fileId, req, res, options = {}) {
  const cleanId = String(fileId || '').trim();
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(cleanId)) {
    return res.status(400).json({ ok: false, error: 'Invalid image ID.' });
  }

  const approved = await isApprovedFileId(cleanId);
  if (!approved) {
    return res.status(403).json({ ok: false, error: 'Image is not in the approved SVL image library.' });
  }

  const etag = `"svl-drive-${cleanId}"`;
  if (req.headers['if-none-match'] === etag) {
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    res.setHeader('ETag', etag);
    return res.status(304).end();
  }

  const cached = getCachedImage(cleanId);
  if (cached) {
    const inlineName = sanitizeInlineImageFilename(options.inlineFileName, cached.mimeType);
    res.setHeader('Content-Type', cached.mimeType);
    res.setHeader('Content-Length', cached.buffer.length);
    res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    res.setHeader('ETag', etag);
    res.setHeader('Content-Disposition', `inline; filename="${inlineName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.status(200).send(cached.buffer);
  }

  const { drive } = getDriveClient();
  let meta;
  try {
    meta = await drive.files.get({
      fileId: cleanId,
      fields: 'id, name, mimeType, size, trashed'
    });
  } catch (err) {
    const code = err?.code || err?.response?.status;
    if (code === 404) {
      return res.status(404).json({ ok: false, error: 'Image not found.' });
    }
    throw err;
  }

  if (meta.data?.trashed) {
    return res.status(404).json({ ok: false, error: 'Image has been deleted.' });
  }

  const mimeType = meta.data?.mimeType || approved.mime_type || 'image/jpeg';
  const fileSize = Number(meta.data?.size || 0);
  const inlineName = sanitizeInlineImageFilename(options.inlineFileName || meta.data?.name, mimeType);

  const mediaRes = await drive.files.get(
    { fileId: cleanId, alt: 'media' },
    { responseType: fileSize > 0 && fileSize <= IMAGE_CACHE_MAX_BYTES ? 'arraybuffer' : 'stream' }
  );

  res.setHeader('Content-Type', mimeType);
  res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
  res.setHeader('ETag', etag);
  res.setHeader('Content-Disposition', `inline; filename="${inlineName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

  if (Buffer.isBuffer(mediaRes.data) || mediaRes.data instanceof ArrayBuffer) {
    const buf = Buffer.from(mediaRes.data);
    setCachedImage(cleanId, { buffer: buf, mimeType });
    res.setHeader('Content-Length', buf.length);
    return res.status(200).send(buf);
  }

  return mediaRes.data.on('error', (streamErr) => {
    logger.error('drive_image_stream_error', { fileId: cleanId, message: streamErr.message });
    if (!res.headersSent) {
      res.status(502).json({ ok: false, error: 'Failed to stream image.' });
    } else {
      res.destroy();
    }
  }).pipe(res);
}

async function countFileReferences(fileId, exclude = {}) {
  const sb = getSupabaseAdmin();
  if (!sb || !fileId) return 0;

  let count = 0;

  const { data: products } = await sb
    .from('products')
    .select('id, google_drive_file_id, gallery_images');

  for (const p of products || []) {
    if (exclude.productId && p.id === exclude.productId) continue;
    let referenced = p.google_drive_file_id === fileId;
    if (!referenced && Array.isArray(p.gallery_images)) {
      referenced = p.gallery_images.some((item) =>
        typeof item === 'object' && item !== null ? item.fileId === fileId : String(item).includes(fileId)
      );
    }
    if (referenced) count += 1;
  }

  const { data: profiles } = await sb
    .from('leadership_profiles')
    .select('id, slot, google_drive_file_id');

  for (const prof of profiles || []) {
    if (exclude.leadershipSlot && prof.slot === exclude.leadershipSlot) continue;
    if (prof.google_drive_file_id === fileId) count += 1;
  }

  const { data: gallery } = await sb
    .from('gallery_images')
    .select('id, google_drive_file_id');

  for (const g of gallery || []) {
    if (exclude.galleryId && g.id === exclude.galleryId) continue;
    if (g.google_drive_file_id === fileId) count += 1;
  }

  return count;
}

async function queueSyncOperation(operationType, targetId, payload = {}, lastError = null) {
  const sb = getSupabaseAdmin();
  if (!sb) return null;
  const { data } = await sb
    .from('drive_sync_operations')
    .insert({
      operation_type: operationType,
      target_id: String(targetId),
      payload,
      status: 'pending',
      attempts: 1,
      last_error: lastError ? String(lastError).slice(0, 500) : null
    })
    .select()
    .maybeSingle();
  return data;
}

async function cleanupEmptyProductSubfolders(drive, parentFolderIds = []) {
  const candidates = Array.from(new Set((parentFolderIds || []).filter(Boolean)));
  if (!candidates.length) return;

  const folderMap = await ensureFolderHierarchy();
  const categoryFolderIds = new Set(Object.values(folderMap.categories || {}).filter(Boolean));
  const protectedIds = new Set([
    folderMap.root,
    folderMap.leadershipRoot,
    folderMap.websiteGallery,
    folderMap.otherImages,
    ...categoryFolderIds,
    ...Object.values(folderMap.leadership || {})
  ].filter(Boolean));

  for (const folderId of candidates) {
    if (protectedIds.has(folderId)) continue;
    try {
      const meta = await drive.files.get({
        fileId: folderId,
        fields: 'id, mimeType, parents, trashed'
      });
      if (
        !meta.data ||
        meta.data.trashed ||
        meta.data.mimeType !== 'application/vnd.google-apps.folder'
      ) {
        continue;
      }
      const isChildOfCategory = (meta.data.parents || []).some((pid) => categoryFolderIds.has(pid));
      if (!isChildOfCategory) continue;

      const children = await drive.files.list({
        q: `'${escapeDriveQueryValue(folderId)}' in parents and trashed = false`,
        fields: 'files(id)',
        pageSize: 1,
        spaces: 'drive'
      });
      if (!children.data?.files?.length) {
        await drive.files.delete({ fileId: folderId });
      }
    } catch (err) {
      logger.warn('drive_cleanup_subfolder_warning', { folderId, message: err.message });
    }
  }
}

async function safeDeleteDriveFile(fileId, exclude = {}, { cleanEmptyFolder = true } = {}) {
  const cleanId = String(fileId || '').trim();
  if (!cleanId) return { deleted: false, reason: 'empty_file_id' };

  const refCount = await countFileReferences(cleanId, exclude);
  if (refCount > 0) {
    return { deleted: false, reason: 'still_referenced', refCount };
  }

  const sb = getSupabaseAdmin();
  try {
    const { drive } = getDriveClient();
    let previousParents = [];
    if (cleanEmptyFolder) {
      try {
        const meta = await drive.files.get({ fileId: cleanId, fields: 'id, parents' });
        previousParents = meta.data?.parents || [];
      } catch {
        previousParents = [];
      }
    }
    try {
      await drive.files.delete({ fileId: cleanId });
    } catch (err) {
      const code = err?.code || err?.response?.status;
      if (code !== 404) throw err;
    }
    invalidateCachedImage(cleanId);
    if (sb) {
      await sb.from('drive_assets').delete().eq('google_drive_file_id', cleanId);
    }
    if (cleanEmptyFolder && previousParents.length) {
      await cleanupEmptyProductSubfolders(drive, previousParents);
    }
    return { deleted: true, fileId: cleanId };
  } catch (err) {
    logger.error('drive_safe_delete_failed', { fileId: cleanId, message: err.message });
    await queueSyncOperation('delete_drive_file', cleanId, { exclude }, err.message);
    return { deleted: false, queuedRetry: true, error: err.message };
  }
}

async function renameDriveFile(fileId, newTitle) {
  const cleanId = String(fileId || '').trim();
  const cleanTitle = String(newTitle || '').trim();
  if (!cleanId || !cleanTitle) return { renamed: false, reason: 'missing_params' };

  try {
    const { drive } = getDriveClient();
    const meta = await drive.files.get({
      fileId: cleanId,
      fields: 'id, name, mimeType, trashed'
    });
    if (!meta.data || meta.data.trashed) {
      return { renamed: false, reason: 'not_found' };
    }
    const nextName = buildSafeAssetFileName(cleanTitle, meta.data.name, meta.data.mimeType);
    if (meta.data.name === nextName) {
      return { renamed: true, fileId: cleanId, fileName: nextName, unchanged: true };
    }
    await drive.files.update({
      fileId: cleanId,
      requestBody: { name: nextName },
      fields: 'id, name'
    });
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb
        .from('drive_assets')
        .update({ file_name: nextName })
        .eq('google_drive_file_id', cleanId);
    }
    return { renamed: true, fileId: cleanId, fileName: nextName };
  } catch (err) {
    logger.warn('drive_rename_failed', { fileId: cleanId, message: err.message });
    return { renamed: false, error: err.message };
  }
}

async function moveDriveFileToCategory(fileId, categorySlug, categoryName, productFolderName = '') {
  const cleanId = String(fileId || '').trim();
  if (!cleanId || !categorySlug) return { moved: false, reason: 'missing_params' };

  try {
    const { drive } = getDriveClient();
    const { folderId, folderKey } = await resolveTargetFolder({
      categorySlug,
      categoryName,
      productFolderName
    });
    const meta = await drive.files.get({
      fileId: cleanId,
      fields: 'id, parents, trashed'
    });
    if (!meta.data || meta.data.trashed) {
      return { moved: false, reason: 'not_found' };
    }
    const currentParents = meta.data.parents || [];
    if (currentParents.includes(folderId) && currentParents.length === 1) {
      return { moved: true, fileId: cleanId, folderId, unchanged: true, previousParents: currentParents };
    }
    const removeParents = currentParents.filter((p) => p !== folderId).join(',');
    await drive.files.update({
      fileId: cleanId,
      addParents: currentParents.includes(folderId) ? undefined : folderId,
      ...(removeParents ? { removeParents } : {}),
      fields: 'id, parents'
    });
    const sb = getSupabaseAdmin();
    if (sb) {
      await sb
        .from('drive_assets')
        .update({
          folder_key: folderKey,
          google_drive_folder_id: folderId
        })
        .eq('google_drive_file_id', cleanId);
    }
    const leftParents = currentParents.filter((p) => p !== folderId);
    if (leftParents.length) {
      await cleanupEmptyProductSubfolders(drive, leftParents);
    }
    return { moved: true, fileId: cleanId, folderId, previousParents: leftParents };
  } catch (err) {
    logger.warn('drive_move_failed', { fileId: cleanId, categorySlug, message: err.message });
    return { moved: false, error: err.message };
  }
}

async function syncProductMediaStructure(row, category, fileIds = []) {
  if (!category || !Array.isArray(fileIds) || !fileIds.length) return;
  const productFolderName = fileIds.length > 1 ? row.title : '';
  const categoryName = category.drive_folder_name || category.name;

  for (let i = 0; i < fileIds.length; i += 1) {
    const fid = fileIds[i];
    await moveDriveFileToCategory(fid, category.slug, categoryName, productFolderName);
    const targetName = i === 0 ? row.title : `${row.title}-${i + 1}`;
    await renameDriveFile(fid, targetName);
  }
}

async function getShortLivedPickerToken() {
  const { oauth2Client } = getDriveClient();
  const tokenRes = await oauth2Client.getAccessToken();
  const accessToken = typeof tokenRes === 'string' ? tokenRes : tokenRes?.token;
  if (!accessToken) {
    const err = new Error('Unable to obtain a temporary media access token.');
    err.status = 502;
    throw err;
  }
  return {
    accessToken,
    pickerApiKey: env.googlePickerApiKey,
    clientId: env.googleClientId
  };
}

module.exports = {
  DRIVE_ROOT_NAME,
  CATEGORY_FOLDER_DEFINITIONS,
  LEADERSHIP_SUBFOLDERS,
  getDriveClient,
  buildPublicImageUrl,
  buildSafeAssetFileName,
  sanitizeProductFolderName,
  ensureFolderHierarchy,
  resolveTargetFolder,
  uploadImageToDrive,
  renameDriveFile,
  moveDriveFileToCategory,
  syncProductMediaStructure,
  cleanupEmptyProductSubfolders,
  listDriveImages,
  registerPickerSelection,
  streamApprovedDriveImage,
  countFileReferences,
  safeDeleteDriveFile,
  queueSyncOperation,
  getShortLivedPickerToken,
  invalidateCachedImage
};
