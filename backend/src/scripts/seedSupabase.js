const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { env } = require('../config/env');
const { getSupabaseAdmin } = require('../lib/supabase');
const { CATEGORY_FOLDER_DEFINITIONS } = require('../services/driveService');

function loadCatalogCategories(catalogPath) {
  const raw = fs.readFileSync(catalogPath, 'utf8');
  const transformed = raw
    .replace(/export\s+const\s+/g, 'const ')
    .replace(/export\s+function\s+/g, 'function ')
    + '\nmodule.exports = { CATEGORIES };';
  const sandbox = { module: { exports: {} }, exports: {} };
  vm.runInNewContext(transformed, sandbox, { filename: catalogPath });
  return sandbox.module.exports.CATEGORIES || [];
}

const DEFAULT_LEADERSHIP = [
  {
    slot: 1,
    profile_type: 'director',
    pill: 'Managing Director',
    pill_icon: 'fas fa-award',
    is_director: true,
    name: 'Reddamma S',
    designation: 'Managing Director — SVL Machines',
    description: '',
    tags: ['Managing Director', 'Domestic Trading', 'Global Trade & Export'],
    image_url: 'assets/team/managing-director.jpg',
    display_order: 1,
    is_active: true
  },
  {
    slot: 2,
    profile_type: 'managing_director',
    pill: 'Managing Director',
    pill_icon: 'fas fa-award',
    is_director: false,
    name: 'Reddamma S',
    designation: 'Managing Director — SVL Machines',
    description: '',
    tags: ['Managing Director', 'Domestic Trading', 'Global Trade & Export'],
    image_url: '',
    display_order: 2,
    is_active: true
  },
  {
    slot: 3,
    profile_type: 'third_profile',
    pill: 'Managing Director',
    pill_icon: 'fas fa-award',
    is_director: false,
    name: 'Reddamma S',
    designation: 'Managing Director — SVL Machines',
    description: '',
    tags: ['Managing Director', 'Domestic Trading', 'Global Trade & Export'],
    image_url: '',
    display_order: 3,
    is_active: true
  }
];

async function runSeed() {
  const sb = getSupabaseAdmin();
  if (!sb) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.');
  }

  const catalogPath = path.resolve(__dirname, '../../../js/slv-catalog.js');
  const categories = loadCatalogCategories(catalogPath);
  if (!categories.length) {
    throw new Error('Could not load CATEGORIES from js/slv-catalog.js');
  }

  const folderNameBySlug = new Map(
    CATEGORY_FOLDER_DEFINITIONS.map((d) => [d.slug, d.folderName])
  );

  const categoryRows = categories.map((c, idx) => ({
    code: c.code || String(idx + 1).padStart(2, '0'),
    name: c.title,
    slug: c.slug,
    short_name: c.shortName || c.title.split('&')[0].trim(),
    tagline: c.tagline || '',
    description: c.introText || c.metaDescription || '',
    accent: c.accent || '#20B8F0',
    fallback_hero_image: c.fallbackHeroImage || '',
    drive_folder_name: folderNameBySlug.get(c.slug) || `${idx + 1}) ${c.title}`,
    display_order: Number(c.index || idx + 1),
    is_active: true
  }));

  // Ensure 11th folder category exists in DB (visibility on storefront is restricted to quote dropdown + products page when populated)
  categoryRows.push({
    code: '11',
    name: 'Other Equipments',
    slug: 'other-equipments',
    short_name: 'Other Equipments',
    tagline: 'Specialized Machinery & Custom Sourcing',
    description: 'Additional industrial machinery, custom-engineered systems, and specialized trade equipment.',
    accent: '#20B8F0',
    fallback_hero_image: categories[0]?.fallbackHeroImage || '',
    drive_folder_name: folderNameBySlug.get('other-equipments') || '11) Other Equipments',
    display_order: 11,
    is_active: true
  });

  const { data: upsertedCats, error: catErr } = await sb
    .from('categories')
    .upsert(categoryRows, { onConflict: 'slug' })
    .select('id, slug');

  if (catErr) throw new Error(`Category seed failed: ${catErr.message}`);

  const catIdBySlug = new Map((upsertedCats || []).map((c) => [c.slug, c.id]));

  const productRows = [];
  for (const cat of categories) {
    const categoryId = catIdBySlug.get(cat.slug);
    if (!categoryId) continue;

    (cat.models || []).forEach((m, idx) => {
      const gallery = (Array.isArray(m.galleryImages) && m.galleryImages.length
        ? m.galleryImages
        : [m.mainImage || cat.fallbackHeroImage]
      )
        .filter(Boolean)
        .map((url) => ({ fileId: null, url }));

      productRows.push({
        category_id: categoryId,
        slug: m.id,
        title: m.name,
        price_label: m.price || 'Price on Request',
        description: m.description || '',
        specs: Array.isArray(m.specs) ? m.specs : [],
        standards: Array.isArray(m.standards) ? m.standards : [],
        video_code: m.videoCode || null,
        google_drive_file_id: null,
        image_url: m.mainImage || gallery[0]?.url || cat.fallbackHeroImage || '',
        gallery_images: gallery,
        status: 'published',
        display_order: idx + 1,
        is_active: true
      });
    });
  }

  // Upsert products in batches of 150
  const BATCH_SIZE = 150;
  for (let i = 0; i < productRows.length; i += BATCH_SIZE) {
    const chunk = productRows.slice(i, i + BATCH_SIZE);
    const { error: prodErr } = await sb
      .from('products')
      .upsert(chunk, { onConflict: 'slug' });
    if (prodErr) {
      throw new Error(`Product seed failed at batch ${i}: ${prodErr.message}`);
    }
  }

  const { error: profErr } = await sb
    .from('leadership_profiles')
    .upsert(DEFAULT_LEADERSHIP, { onConflict: 'slot' });

  if (profErr) {
    throw new Error(`Leadership profile seed failed: ${profErr.message}`);
  }

  process.stdout.write(
    `Seeded ${categoryRows.length} categories, ${productRows.length} products, and ${DEFAULT_LEADERSHIP.length} leadership profiles into ${env.supabaseUrl}.\n`
  );
}

runSeed().catch((err) => {
  process.stderr.write(`Seed error: ${err.message}\n`);
  process.exit(1);
});
