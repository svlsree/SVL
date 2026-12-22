const CANONICAL_ORIGIN = 'https://svlmachines.com';
const EXCLUDED_SLUG = 'power-scratch-starter-motors';
const MAX_IMAGES_PER_URL = 1000;

function escapeXml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function slugifySeoToken(value, fallback = 'svl-machinery') {
  const cleaned = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function extractDriveFileId(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const apiMatch = raw.match(/\/api\/drive\/images\/([a-zA-Z0-9_-]{8,128})(?:[/?#]|$)/);
  if (apiMatch) return apiMatch[1];
  const seoMatch = raw.match(/\/images\/products\/([a-zA-Z0-9_-]{8,128})(?:\/|$)/);
  if (seoMatch) return seoMatch[1];
  return '';
}

function extensionFromMimeOrName(mimeType, fileName) {
  const mime = String(mimeType || '').toLowerCase();
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/png') return '.png';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return '.jpg';

  const extMatch = String(fileName || '').match(/\.(webp|png|jpe?g)$/i);
  if (extMatch) {
    const ext = extMatch[1].toLowerCase();
    return ext === 'jpeg' ? '.jpg' : `.${ext}`;
  }
  return '.jpg';
}

function resolveCanonicalStaticAsset(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  if (/onrender\.com|drive\.google\.com|googleusercontent\.com/i.test(raw)) {
    const fid = extractDriveFileId(raw);
    return fid ? `${CANONICAL_ORIGIN}/images/products/${encodeURIComponent(fid)}/svl-equipment.jpg` : '';
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/^https?:\/\/www\.svlmachines\.com/i, CANONICAL_ORIGIN);
  }
  const normalized = raw.startsWith('/') ? raw : `/${raw}`;
  return `${CANONICAL_ORIGIN}${normalized.replaceAll(' ', '%20')}`;
}

/**
 * Builds a clean, descriptive first-party SEO image URL on svlmachines.com
 * without exposing upstream storage or backend hosts.
 */
function buildSeoProductImageUrl({
  fileId = '',
  fallbackUrl = '',
  productTitle = '',
  productSlug = '',
  index = 0,
  mimeType = '',
  fileName = ''
} = {}) {
  const resolvedFid = String(fileId || '').trim() || extractDriveFileId(fallbackUrl);
  const seoToken = slugifySeoToken(productTitle || productSlug, 'svl-industrial-machinery');
  const suffix = index > 0 ? `-${index + 1}` : '';
  const ext = extensionFromMimeOrName(mimeType, fileName);

  if (resolvedFid) {
    return `${CANONICAL_ORIGIN}/images/products/${encodeURIComponent(resolvedFid)}/${seoToken}${suffix}${ext}`;
  }

  return resolveCanonicalStaticAsset(fallbackUrl);
}

function collectProductImageRecords({ product, categoryTitle = '', assetMetaMap = new Map() }) {
  const title = String(product.title || product.name || '').trim() || 'Industrial Machinery';
  const prodSlug = String(product.slug || product.id || '').trim();
  const cleanDesc = String(product.description || '').trim();
  const catLabel = String(categoryTitle || product.categoryTitle || '').trim();
  const caption = cleanDesc
    ? `${title} — ${cleanDesc.slice(0, 220)}`
    : catLabel
      ? `${title} in ${catLabel} supplied by SVL Machines`
      : `${title} supplied by SVL Machines`;

  const rawSources = [];
  if (product.google_drive_file_id) {
    rawSources.push({ fileId: product.google_drive_file_id, url: '' });
  }
  if (Array.isArray(product.gallery_images)) {
    for (const item of product.gallery_images) {
      if (item && typeof item === 'object') {
        const fid = String(item.fileId || extractDriveFileId(item.url) || '').trim();
        rawSources.push({ fileId: fid, url: String(item.url || '').trim() });
      } else if (typeof item === 'string' && item.trim()) {
        rawSources.push({ fileId: extractDriveFileId(item), url: item.trim() });
      }
    }
  } else if (Array.isArray(product.galleryImages)) {
    for (const item of product.galleryImages) {
      if (typeof item === 'string' && item.trim()) {
        rawSources.push({ fileId: extractDriveFileId(item), url: item.trim() });
      }
    }
  }

  const fallbackSingleUrl = product.image_url || product.mainImage || '';
  if (!rawSources.length && fallbackSingleUrl) {
    rawSources.push({ fileId: extractDriveFileId(fallbackSingleUrl), url: fallbackSingleUrl });
  }

  const seen = new Set();
  const images = [];

  for (const src of rawSources) {
    const key = src.fileId || resolveCanonicalStaticAsset(src.url);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const meta = src.fileId && assetMetaMap instanceof Map ? assetMetaMap.get(src.fileId) : null;
    const loc = buildSeoProductImageUrl({
      fileId: src.fileId,
      fallbackUrl: src.url,
      productTitle: title,
      productSlug: prodSlug,
      index: images.length,
      mimeType: meta?.mime_type || meta?.mimeType || '',
      fileName: meta?.file_name || meta?.fileName || ''
    });

    if (!loc) continue;
    const imgTitle =
      images.length === 0
        ? (catLabel ? `${title} — ${catLabel} | SVL Machines` : `${title} | SVL Machines`)
        : `${title} View ${images.length + 1} | SVL Machines`;

    images.push({
      loc,
      title: imgTitle,
      caption
    });

    if (images.length >= MAX_IMAGES_PER_URL) break;
  }

  return images;
}

function buildSitemapXml({
  categories = [],
  assetMetaMap = new Map(),
  profiles = [],
  buildDateIso = new Date().toISOString().split('T')[0],
  productImagesOnly = false
} = {}) {
  const sortedCategories = [...(categories || [])]
    .filter((c) => Array.isArray(c.models) && c.models.length > 0)
    .sort((a, b) => {
      if (a.slug === 'other-equipments' && b.slug !== 'other-equipments') return 1;
      if (b.slug === 'other-equipments' && a.slug !== 'other-equipments') return -1;
      return Number(a.display_order ?? a.displayOrder ?? 0) - Number(b.display_order ?? b.displayOrder ?? 0);
    });

  const entries = [];

  if (!productImagesOnly) {
    const profileImages = (profiles || [])
      .map((p, idx) => {
        const fid = p.google_drive_file_id || extractDriveFileId(p.image_url || p.image || '');
        if (!fid) return null;
        const meta = assetMetaMap instanceof Map ? assetMetaMap.get(fid) : null;
        const loc = buildSeoProductImageUrl({
          fileId: fid,
          productTitle: p.name || `svl-leadership-${idx + 1}`,
          mimeType: meta?.mime_type || '',
          fileName: meta?.file_name || ''
        });
        return loc ? { loc, title: `${p.name || 'SVL Leadership'} — SVL Machines`, caption: p.designation || 'SVL Machines Leadership' } : null;
      })
      .filter(Boolean);

    entries.push(
      {
        loc: `${CANONICAL_ORIGIN}/`,
        lastmod: buildDateIso,
        changefreq: 'weekly',
        priority: '1.0',
        images: [
          {
            loc: `${CANONICAL_ORIGIN}/SVL%20Logo.png`,
            title: 'SVL Machinery and Equipment Trading India Pvt Ltd',
            caption: 'SVL Machines industrial, agricultural, construction, and manufacturing machinery catalog'
          }
        ]
      },
      {
        loc: `${CANONICAL_ORIGIN}/profile`,
        lastmod: buildDateIso,
        changefreq: 'monthly',
        priority: '0.9',
        images: profileImages
      },
      { loc: `${CANONICAL_ORIGIN}/products-and-services`, lastmod: buildDateIso, changefreq: 'weekly', priority: '0.9', images: [] },
      { loc: `${CANONICAL_ORIGIN}/photos`, lastmod: buildDateIso, changefreq: 'weekly', priority: '0.8', images: [] },
      { loc: `${CANONICAL_ORIGIN}/corporate-video`, lastmod: buildDateIso, changefreq: 'monthly', priority: '0.7', images: [] },
      { loc: `${CANONICAL_ORIGIN}/testimonial`, lastmod: buildDateIso, changefreq: 'monthly', priority: '0.7', images: [] },
      { loc: `${CANONICAL_ORIGIN}/sitemap`, lastmod: buildDateIso, changefreq: 'weekly', priority: '0.6', images: [] },
      { loc: `${CANONICAL_ORIGIN}/privacy-policy`, lastmod: buildDateIso, changefreq: 'yearly', priority: '0.3', images: [] },
      { loc: `${CANONICAL_ORIGIN}/terms-of-service`, lastmod: buildDateIso, changefreq: 'yearly', priority: '0.3', images: [] }
    );
  }

  for (const cat of sortedCategories) {
    if (!cat.slug || cat.slug === EXCLUDED_SLUG) continue;
    const catTitle = String(cat.title || cat.name || cat.slug).trim();
    const catLastMod = cat.updatedAt || cat.updated_at ? String(cat.updatedAt || cat.updated_at).slice(0, 10) : buildDateIso;
    const leadProd = cat.models[0];
    const leadImages = leadProd ? collectProductImageRecords({ product: leadProd, categoryTitle: catTitle, assetMetaMap }).slice(0, 1) : [];

    if (!productImagesOnly) {
      entries.push({
        loc: `${CANONICAL_ORIGIN}/category?cat=${encodeURIComponent(cat.slug)}`,
        lastmod: catLastMod,
        changefreq: 'weekly',
        priority: '0.85',
        images: leadImages
      });
    }

    for (const model of cat.models) {
      const prodSlug = String(model.slug || model.id || '').trim();
      if (!prodSlug || prodSlug === EXCLUDED_SLUG) continue;
      const prodLastMod = model.updated_at || model.updatedAt ? String(model.updated_at || model.updatedAt).slice(0, 10) : catLastMod;
      const images = collectProductImageRecords({ product: model, categoryTitle: catTitle, assetMetaMap });
      if (productImagesOnly && !images.length) continue;

      entries.push({
        loc: `${CANONICAL_ORIGIN}/product?cat=${encodeURIComponent(cat.slug)}&id=${encodeURIComponent(prodSlug)}`,
        lastmod: prodLastMod,
        changefreq: 'monthly',
        priority: '0.75',
        images
      });
    }
  }

  const xmlBody = entries
    .map((u) => {
      const imgTags = (u.images || [])
        .map(
          (img) =>
            `    <image:image>\n      <image:loc>${escapeXml(img.loc)}</image:loc>\n      <image:title>${escapeXml(img.title)}</image:title>\n      <image:caption>${escapeXml(img.caption)}</image:caption>\n    </image:image>`
        )
        .join('\n');

      return `  <url>\n    <loc>${escapeXml(u.loc)}</loc>\n    <lastmod>${escapeXml(u.lastmod)}</lastmod>\n    <changefreq>${escapeXml(u.changefreq)}</changefreq>\n    <priority>${escapeXml(u.priority)}</priority>${imgTags ? `\n${imgTags}` : ''}\n  </url>`;
    })
    .join('\n');

  return {
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${xmlBody}\n</urlset>\n`,
    urlCount: entries.length,
    imageCount: entries.reduce((sum, u) => sum + (u.images ? u.images.length : 0), 0)
  };
}

module.exports = {
  CANONICAL_ORIGIN,
  escapeXml,
  slugifySeoToken,
  extractDriveFileId,
  extensionFromMimeOrName,
  buildSeoProductImageUrl,
  collectProductImageRecords,
  buildSitemapXml
};
