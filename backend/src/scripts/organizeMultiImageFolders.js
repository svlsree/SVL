const { getSupabaseAdmin } = require('../lib/supabase');
const {
  ensureFolderHierarchy,
  getDriveClient,
  sanitizeProductFolderName
} = require('../services/driveService');

function parseArgs(argv) {
  const opts = { dryRun: false, concurrency: 5, limit: 0 };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg.startsWith('--limit=')) {
      const n = Number.parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) opts.limit = n;
    } else if (arg.startsWith('--concurrency=')) {
      const n = Number.parseInt(arg.slice('--concurrency='.length), 10);
      if (Number.isFinite(n) && n >= 1) opts.concurrency = Math.min(6, n);
    }
  }
  return opts;
}

function escapeQueryVal(val) {
  return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function isRetryable(err) {
  const code = Number(err?.code || err?.response?.status || err?.status || 0);
  if ([403, 429, 500, 502, 503, 504].includes(code)) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('invalid_grant') || msg.includes('unauthorized_client')) return false;
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  return msg.includes('econnreset') || msg.includes('etimedout') || msg.includes('rate limit') || msg.includes('quota');
}

async function withRetry(fn, label, maxAttempts = 5) {
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      return await fn();
    } catch (err) {
      if (!isRetryable(err) || attempt >= maxAttempts) throw err;
      const delay = Math.min(25000, 1500 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 400);
      console.warn(`[retry ${attempt}/${maxAttempts}] ${label}: ${err.message} (waiting ${delay}ms)`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

async function findOrCreateSubfolderFast(drive, name, parentId) {
  const escaped = escapeQueryVal(name);
  const q = `name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and '${escapeQueryVal(parentId)}' in parents`;
  const existing = await withRetry(
    () => drive.files.list({ q, fields: 'files(id, name)', pageSize: 2, spaces: 'drive' }),
    `list:${name}`
  );
  if (existing.data?.files?.length) {
    return existing.data.files[0].id;
  }
  const created = await withRetry(
    () =>
      drive.files.create({
        requestBody: {
          name,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId]
        },
        fields: 'id, name'
      }),
    `mkdir:${name}`
  );
  return created.data.id;
}

async function fetchAllRows(sb, table, columns, orderCols = []) {
  const pageSize = 1000;
  let offset = 0;
  const rows = [];
  while (true) {
    let q = sb.from(table).select(columns).range(offset, offset + pageSize - 1);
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

function getOrderedProductFileIds(prod) {
  const ids = [];
  const seen = new Set();
  const push = (fid) => {
    const c = String(fid || '').trim();
    if (c && !seen.has(c)) {
      seen.add(c);
      ids.push(c);
    }
  };
  push(prod.google_drive_file_id);
  if (Array.isArray(prod.gallery_images)) {
    for (const g of prod.gallery_images) {
      if (g && typeof g === 'object' && g.fileId) push(g.fileId);
    }
  }
  return ids;
}

async function runPool(items, concurrency, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const sb = getSupabaseAdmin();
  if (!sb) throw new Error('Database client not configured.');

  const { drive } = getDriveClient();
  const folderMap = await ensureFolderHierarchy();
  const categories = await fetchAllRows(sb, 'categories', 'id, slug, name, google_drive_folder_id', ['id']);
  const catById = new Map(categories.map((c) => [c.id, c]));

  const products = await fetchAllRows(
    sb,
    'products',
    'id, slug, title, category_id, google_drive_file_id, gallery_images',
    ['category_id', 'display_order', 'id']
  );

  const multiProducts = products
    .map((prod) => ({ prod, fileIds: getOrderedProductFileIds(prod) }))
    .filter(({ fileIds }) => fileIds.length > 1);

  const queue = opts.limit > 0 ? multiProducts.slice(0, opts.limit) : multiProducts;
  console.log(`Found ${multiProducts.length} multi-image products; processing ${queue.length} (dryRun=${opts.dryRun})`);

  let organizedProducts = 0;
  let movedFiles = 0;
  let skippedAlreadyInSubfolder = 0;
  let completed = 0;
  const failures = [];

  await runPool(queue, opts.concurrency, async ({ prod, fileIds }) => {
    const cat = catById.get(prod.category_id);
    if (!cat) {
      failures.push({ slug: prod.slug, error: 'Missing category' });
      completed += 1;
      return;
    }

    const catFolderId = folderMap.categories[cat.slug] || cat.google_drive_folder_id;
    const subFolderName = sanitizeProductFolderName(prod.title);
    const folderKey = `category:${cat.slug}:product`;

    try {
      if (opts.dryRun) {
        console.log(`[dry-run] ${cat.slug} / ${subFolderName}: ${fileIds.length} files`);
        organizedProducts += 1;
        completed += 1;
        return;
      }

      // Inspect first file parent quickly; if already in a subfolder (not catFolderId), verify & skip extra work
      const firstMeta = await withRetry(
        () => drive.files.get({ fileId: fileIds[0], fields: 'id, parents, trashed' }),
        `get:${fileIds[0]}`
      );
      const firstParents = firstMeta.data?.parents || [];
      let subFolderId = firstParents.find((p) => p !== catFolderId) || null;

      if (subFolderId) {
        try {
          const sfMeta = await withRetry(
            () => drive.files.get({ fileId: subFolderId, fields: 'id, name, parents, trashed' }),
            `checkFolder:${subFolderId}`
          );
          if (
            sfMeta.data &&
            !sfMeta.data.trashed &&
            sfMeta.data.name === subFolderName &&
            (sfMeta.data.parents || []).includes(catFolderId)
          ) {
            // Check all files in this product are already in subFolderId
            let allInSub = true;
            for (const fid of fileIds) {
              const m = fid === fileIds[0]
                ? firstMeta
                : await withRetry(() => drive.files.get({ fileId: fid, fields: 'id, parents' }), `get:${fid}`);
              if (!(m.data?.parents || []).includes(subFolderId)) {
                allInSub = false;
                break;
              }
            }
            if (allInSub) {
              skippedAlreadyInSubfolder += 1;
              completed += 1;
              return;
            }
          } else {
            subFolderId = null;
          }
        } catch {
          subFolderId = null;
        }
      }

      if (!subFolderId) {
        subFolderId = await findOrCreateSubfolderFast(drive, subFolderName, catFolderId);
      }

      for (const fid of fileIds) {
        const meta = fid === fileIds[0]
          ? firstMeta
          : await withRetry(() => drive.files.get({ fileId: fid, fields: 'id, parents' }), `get:${fid}`);
        const curParents = meta.data?.parents || [];
        if (!(curParents.includes(subFolderId) && curParents.length === 1)) {
          const removeParents = curParents.filter((p) => p !== subFolderId).join(',');
          await withRetry(
            () =>
              drive.files.update({
                fileId: fid,
                addParents: curParents.includes(subFolderId) ? undefined : subFolderId,
                ...(removeParents ? { removeParents } : {}),
                fields: 'id, parents'
              }),
            `move:${fid}`
          );
          movedFiles += 1;
        }
        await sb
          .from('drive_assets')
          .update({ folder_key: folderKey, google_drive_folder_id: subFolderId })
          .eq('google_drive_file_id', fid);
      }

      organizedProducts += 1;
    } catch (err) {
      failures.push({ slug: prod.slug, title: prod.title, error: err.message });
      console.error(`[error] ${prod.slug}: ${err.message}`);
    } finally {
      completed += 1;
      if (completed % 25 === 0 || completed === queue.length) {
        console.log(
          `Progress: ${completed}/${queue.length} (organized=${organizedProducts}, skipped=${skippedAlreadyInSubfolder}, movedFiles=${movedFiles}, failed=${failures.length})`
        );
      }
    }
  });

  console.log('Subfolder organization summary:', JSON.stringify({
    totalMultiProducts: multiProducts.length,
    organizedProducts,
    skippedAlreadyInSubfolder,
    movedFiles,
    failedCount: failures.length
  }, null, 2));

  if (failures.length > 0) {
    console.error('Failures:', JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Failed:', err);
  process.exit(1);
});
