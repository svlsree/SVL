const fs = require('node:fs');
const path = require('node:path');
const { getSupabaseAdmin } = require('../lib/supabase');
const {
  LEADERSHIP_SUBFOLDERS,
  ensureFolderHierarchy,
  resolveTargetFolder,
  uploadImageToDrive
} = require('../services/driveService');

const REPO_ROOT = path.resolve(__dirname, '../../../');

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    force: false,
    limit: 0,
    concurrency: 4
  };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--force') opts.force = true;
    else if (arg.startsWith('--limit=')) {
      const val = Number.parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(val) && val > 0) opts.limit = val;
    } else if (arg.startsWith('--concurrency=')) {
      const val = Number.parseInt(arg.slice('--concurrency='.length), 10);
      if (Number.isFinite(val) && val >= 1) opts.concurrency = Math.min(6, val);
    }
  }
  return opts;
}

function normalizeLocalRelPath(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('/api/')) {
    return null;
  }
  return trimmed.replace(/^\/+/, '').split('?')[0].split('#')[0];
}

function extractDriveFileIdFromUrl(url) {
  const match = String(url || '').match(/\/api\/drive\/images\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function detectImageMimeType(buffer, relPath) {
  if (buffer && buffer.length >= 12) {
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      return 'image/png';
    }
    if (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
  }

  const ext = path.extname(String(relPath || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

function collectProductSources(product) {
  const entries = [];
  const seenLocal = new Set();
  const seenDrive = new Set();

  const pushRaw = (item) => {
    if (!item) return;
    if (typeof item === 'object' && item.fileId) {
      const fid = String(item.fileId).trim();
      if (fid && !seenDrive.has(fid)) {
        seenDrive.add(fid);
        entries.push({ kind: 'drive', fileId: fid });
      }
      return;
    }

    const rawUrl = typeof item === 'string' ? item : item.url;
    const urlStr = String(rawUrl || '').trim();
    if (!urlStr) return;

    const existingId = extractDriveFileIdFromUrl(urlStr);
    if (existingId) {
      if (!seenDrive.has(existingId)) {
        seenDrive.add(existingId);
        entries.push({ kind: 'drive', fileId: existingId });
      }
      return;
    }

    const rel = normalizeLocalRelPath(urlStr);
    if (rel && !seenLocal.has(rel)) {
      seenLocal.add(rel);
      entries.push({ kind: 'local', relPath: rel });
    }
  };

  if (product.google_drive_file_id) {
    pushRaw({ fileId: product.google_drive_file_id });
  }
  pushRaw(product.image_url);

  if (Array.isArray(product.gallery_images)) {
    for (const item of product.gallery_images) {
      pushRaw(item);
    }
  }

  return entries;
}

function isRetryableError(err) {
  const status = err?.code || err?.response?.status || err?.status;
  if ([403, 429, 500, 502, 503, 504].includes(Number(status))) {
    const msg = String(err?.message || '').toLowerCase();
    // Do not retry permanent permission / auth errors like invalid_grant
    if (msg.includes('invalid_grant') || msg.includes('unauthorized_client')) {
      return false;
    }
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('socket hang up') ||
    msg.includes('rate limit') ||
    msg.includes('quota')
  );
}

async function withRetry(fn, label, maxAttempts = 5) {
  let attempt = 0;
  let lastError;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (!isRetryableError(err) || attempt >= maxAttempts) {
        throw err;
      }
      const delayMs = Math.min(25000, 1500 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 400);
      console.warn(`[retry ${attempt}/${maxAttempts}] ${label}: ${err.message} (waiting ${delayMs}ms)`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function resolveSafeRepoFile(relPath) {
  const absPath = path.resolve(REPO_ROOT, relPath);
  if (!absPath.startsWith(REPO_ROOT)) {
    throw new Error(`Invalid local asset path outside repository: ${relPath}`);
  }
  return absPath;
}

async function fetchAllRows(sb, table, columns, orderCols = []) {
  const pageSize = 500;
  let offset = 0;
  const rows = [];
  while (true) {
    let query = sb.from(table).select(columns).range(offset, offset + pageSize - 1);
    for (const col of orderCols) {
      query = query.order(col, { ascending: true });
    }
    const { data, error } = await query;
    if (error) throw error;
    if (!data || !data.length) break;
    rows.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}

async function migrateLeadership(sb, folderMap, opts) {
  const { data: profiles, error } = await sb
    .from('leadership_profiles')
    .select('*')
    .order('slot', { ascending: true });
  if (error) throw error;

  let migrated = 0;
  let skipped = 0;

  for (const profile of profiles || []) {
    const relPath = normalizeLocalRelPath(profile.image_url);
    const alreadyMigrated = Boolean(profile.google_drive_file_id) && !opts.force;
    if (alreadyMigrated || !relPath) {
      skipped += 1;
      continue;
    }

    const absPath = resolveSafeRepoFile(relPath);
    if (!fs.existsSync(absPath)) {
      console.warn(`Leadership slot ${profile.slot}: local file missing at ${relPath}, skipping.`);
      skipped += 1;
      continue;
    }

    const sub = LEADERSHIP_SUBFOLDERS.find((s) => s.slot === profile.slot) || LEADERSHIP_SUBFOLDERS[0];
    const folderKey = profile.drive_folder_key || sub.key;
    const targetFolderId = profile.drive_folder_id || folderMap.leadership[folderKey];

    if (opts.dryRun) {
      console.log(`[dry-run] Leadership slot ${profile.slot} (${profile.name}): ${relPath} -> ${folderKey}`);
      migrated += 1;
      continue;
    }

    const buffer = await fs.promises.readFile(absPath);
    const mimeType = detectImageMimeType(buffer, relPath);
    const uploaded = await withRetry(
      () =>
        uploadImageToDrive({
          buffer,
          fileName: path.basename(absPath),
          mimeType,
          folderKey,
          targetFolderId,
          targetFolderKey: folderKey,
          customName: profile.name || sub.folderName
        }),
      `leadership:${profile.slot}:${profile.name}`
    );

    const relativeUrl = `/api/drive/images/${uploaded.fileId}`;
    const { error: updateErr } = await sb
      .from('leadership_profiles')
      .update({
        google_drive_file_id: uploaded.fileId,
        drive_folder_id: uploaded.folderId,
        image_url: relativeUrl
      })
      .eq('id', profile.id);
    if (updateErr) throw updateErr;

    migrated += 1;
    console.log(`Leadership slot ${profile.slot} (${profile.name}) -> ${uploaded.fileName} (${uploaded.fileId})`);
  }

  return { migrated, skipped };
}

async function runPool(items, concurrency, workerFn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      await workerFn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const sb = getSupabaseAdmin();
  if (!sb) {
    throw new Error('Supabase admin client is not configured (check backend/.env or .env).');
  }

  console.log('Ensuring Google Drive folder hierarchy...');
  const folderMap = await ensureFolderHierarchy();

  const categories = await fetchAllRows(
    sb,
    'categories',
    'id, slug, name, fallback_hero_image, google_drive_folder_id, display_order',
    ['display_order']
  );
  const categoryById = new Map(categories.map((c) => [c.id, c]));

  for (const cat of categories) {
    if (!folderMap.categories[cat.slug]) {
      const resolved = await resolveTargetFolder({
        categorySlug: cat.slug,
        categoryName: cat.name
      });
      folderMap.categories[cat.slug] = resolved.folderId;
    }
  }

  const leadershipSummary = await migrateLeadership(sb, folderMap, opts);

  const allProducts = await fetchAllRows(
    sb,
    'products',
    'id, slug, title, category_id, image_url, gallery_images, google_drive_file_id, display_order',
    ['category_id', 'display_order']
  );

  const pendingProducts = [];
  let skippedProducts = 0;
  for (const prod of allProducts) {
    const sources = collectProductSources(prod);
    const hasLocal = sources.some((s) => s.kind === 'local');
    const needsMigration = opts.force || !prod.google_drive_file_id || hasLocal;
    if (!needsMigration || !sources.length) {
      skippedProducts += 1;
    } else {
      pendingProducts.push({ prod, sources });
    }
  }

  const targetList = opts.limit > 0 ? pendingProducts.slice(0, opts.limit) : pendingProducts;
  console.log(
    `Products total=${allProducts.length}, skipped=${skippedProducts}, queued=${targetList.length}, concurrency=${opts.concurrency}, dryRun=${opts.dryRun}`
  );

  let migratedProducts = 0;
  let uploadedImages = 0;
  let completedCount = 0;
  const failures = [];
  const uploadedByLocalPath = new Map();

  await runPool(targetList, opts.concurrency, async ({ prod, sources }) => {
    const cat = categoryById.get(prod.category_id);
    if (!cat) {
      failures.push({ id: prod.id, title: prod.title, error: `Missing category ${prod.category_id}` });
      completedCount += 1;
      return;
    }

    const targetFolderId = folderMap.categories[cat.slug] || cat.google_drive_folder_id;
    const targetFolderKey = `category:${cat.slug}`;

    try {
      if (opts.dryRun) {
        const localCount = sources.filter((s) => s.kind === 'local').length;
        console.log(`[dry-run] ${cat.slug} / ${prod.title}: ${localCount} file(s) -> ${cat.name}`);
        migratedProducts += 1;
        completedCount += 1;
        return;
      }

      const uploadedEntries = [];
      let imageIndex = 0;

      for (const source of sources) {
        if (source.kind === 'drive' && !opts.force) {
          uploadedEntries.push({
            fileId: source.fileId,
            url: `/api/drive/images/${source.fileId}`
          });
          imageIndex += 1;
          continue;
        }

        if (source.kind !== 'local') continue;

        const absPath = resolveSafeRepoFile(source.relPath);
        if (!fs.existsSync(absPath)) {
          throw new Error(`Missing local file: ${source.relPath}`);
        }

        const buffer = await fs.promises.readFile(absPath);
        const mimeType = detectImageMimeType(buffer, source.relPath);
        const customName = imageIndex === 0 ? prod.title : `${prod.title}-${imageIndex + 1}`;

        const res = await withRetry(
          () =>
            uploadImageToDrive({
              buffer,
              fileName: path.basename(absPath),
              mimeType,
              categorySlug: cat.slug,
              categoryName: cat.name,
              targetFolderId,
              targetFolderKey,
              customName
            }),
          `product:${cat.slug}:${prod.slug}:${imageIndex}`
        );

        uploadedByLocalPath.set(source.relPath, res.fileId);
        uploadedEntries.push({
          fileId: res.fileId,
          url: `/api/drive/images/${res.fileId}`
        });
        uploadedImages += 1;
        imageIndex += 1;
      }

      if (!uploadedEntries.length) {
        throw new Error('No images were resolved or uploaded for product.');
      }

      const primary = uploadedEntries[0];
      const { error: updateErr } = await sb
        .from('products')
        .update({
          google_drive_file_id: primary.fileId,
          image_url: primary.url,
          gallery_images: uploadedEntries
        })
        .eq('id', prod.id);
      if (updateErr) throw updateErr;

      migratedProducts += 1;
    } catch (err) {
      failures.push({ id: prod.id, slug: prod.slug, title: prod.title, error: err.message });
      console.error(`[error] ${prod.slug} (${prod.title}): ${err.message}`);
    } finally {
      completedCount += 1;
      if (completedCount % 25 === 0 || completedCount === targetList.length) {
        console.log(
          `Progress: ${completedCount}/${targetList.length} products processed (migrated=${migratedProducts}, images=${uploadedImages}, failed=${failures.length})`
        );
      }
    }
  });

  let updatedHeroes = 0;
  if (!opts.dryRun) {
    for (const cat of categories) {
      const rel = normalizeLocalRelPath(cat.fallback_hero_image);
      if (!rel) continue;
      let heroFileId = uploadedByLocalPath.get(rel);
      if (!heroFileId) {
        const { data: firstProd } = await sb
          .from('products')
          .select('google_drive_file_id')
          .eq('category_id', cat.id)
          .not('google_drive_file_id', 'is', null)
          .order('display_order', { ascending: true })
          .limit(1)
          .maybeSingle();
        if (firstProd?.google_drive_file_id) {
          heroFileId = firstProd.google_drive_file_id;
        }
      }
      if (heroFileId) {
        const { error: heroErr } = await sb
          .from('categories')
          .update({ fallback_hero_image: `/api/drive/images/${heroFileId}` })
          .eq('id', cat.id);
        if (!heroErr) updatedHeroes += 1;
      }
    }
  }

  console.log('Migration summary:', JSON.stringify({
    leadership: leadershipSummary,
    totalProducts: allProducts.length,
    skippedProducts,
    migratedProducts,
    uploadedImages,
    updatedHeroes,
    failedCount: failures.length
  }, null, 2));

  if (failures.length > 0) {
    console.error('Failed products:', JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
