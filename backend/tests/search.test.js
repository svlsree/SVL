const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const searchSource = fs.readFileSync(
  path.resolve(__dirname, '../../js/svl-search.js'),
  'utf8'
);
let searchModulePromise;
function loadSearchModule() {
  if (!searchModulePromise) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(searchSource).toString('base64')}`;
    searchModulePromise = import(dataUrl);
  }
  return searchModulePromise;
}

const SAMPLE_CATEGORIES = [
  {
    code: '01',
    slug: 'agricultural',
    title: 'Agricultural & Farm Equipment',
    tagline: 'Precision farm machinery and post-harvest equipment',
    introText: 'Heavy-duty equipment for tillage, harvesting, and storage.',
    displayOrder: 1,
    models: [
      {
        id: 'agri-baler',
        name: 'Agricultural Baler',
        price: '₹ 4,50,000',
        description: 'Hydraulic hay and crop residue baler.',
        specs: [{ label: 'Range', value: '30-45 HP' }]
      },
      {
        id: 'tractor-sprayer',
        name: 'Air Blast Orchard Sprayer',
        price: '₹ 2,10,000',
        description: 'High-pressure orchard mist sprayer.',
        specs: [{ label: 'Capacity', value: '600 L' }]
      }
    ]
  },
  {
    code: '02',
    slug: 'construction',
    title: 'Construction & Mining Equipment',
    tagline: 'Concrete mixers, compactors, and site machinery',
    introText: 'Built for demanding civil and mining infrastructure.',
    displayOrder: 2,
    models: [
      {
        id: 'concrete-mixer',
        name: 'Concrete Mixer 500L',
        price: '₹ 1,85,000',
        description: 'Heavy-duty tilting drum mixer.',
        specs: [{ label: 'Capacity', value: '500 Liters' }]
      },
      {
        id: 'compression-tester',
        name: 'Hydraulic Compression Machine',
        price: '₹ 3,40,000',
        description: 'Apply uniform load for cube strength testing.',
        specs: [{ label: 'Load Range', value: '2000 kN' }]
      }
    ]
  },
  {
    code: '09',
    slug: 'power-tools',
    title: 'Hardware, Power Tools & Equipments',
    tagline: 'Industrial drills, grinders, and workshop gear',
    introText: 'Professional power tools for manufacturing and maintenance.',
    displayOrder: 9,
    models: [
      {
        id: 'alternators-starter',
        name: 'Alternators and Starter Motors',
        price: '₹ 18,500',
        description: 'Heavy commercial electrical assemblies.',
        specs: [{ label: 'Voltage', value: '24V' }]
      }
    ]
  },
  {
    code: '11',
    slug: 'other-equipments',
    title: 'Other Equipments',
    tagline: 'Specialized custom machinery',
    introText: 'Additional specialized industrial equipment.',
    displayOrder: 11,
    models: []
  }
];

test('searchCatalog matches categories and products with typos and merged words', async () => {
  const { searchCatalog } = await loadSearchModule();

  // Category typo: "agricutural" -> Agricultural & Farm Equipment
  const catTypo = searchCatalog(SAMPLE_CATEGORIES, 'agricutural');
  assert.equal(catTypo.matchedCategories[0]?.cat.slug, 'agricultural');
  assert.ok(catTypo.matchedProducts.length >= 1);

  // Merged category words + typo: "powr tols" and "powertools"
  const splitTypo = searchCatalog(SAMPLE_CATEGORIES, 'powr tols');
  assert.equal(splitTypo.matchedCategories[0]?.cat.slug, 'power-tools');
  assert.equal(splitTypo.matchedProducts[0]?.m.id, 'alternators-starter');

  const merged = searchCatalog(SAMPLE_CATEGORIES, 'powertools');
  assert.equal(merged.matchedCategories[0]?.cat.slug, 'power-tools');

  // Transposition & spelling mistakes on product names
  const balerTypo = searchCatalog(SAMPLE_CATEGORIES, 'balre');
  assert.equal(balerTypo.matchedProducts[0]?.m.id, 'agri-baler');

  const mixerTypo = searchCatalog(SAMPLE_CATEGORIES, 'concrte mixr');
  assert.equal(mixerTypo.matchedProducts[0]?.m.id, 'concrete-mixer');

  const compTypo = searchCatalog(SAMPLE_CATEGORIES, 'hydralic compresion');
  assert.equal(compTypo.matchedProducts[0]?.m.id, 'compression-tester');
});

test('searchCatalog returns empty results for completely wrong or unrelated words', async () => {
  const { searchCatalog } = await loadSearchModule();

  const wrongQueries = ['asdfghjkl', 'pineapple', 'banana', 'orange', 'qwertyuiop', 'zzzz', 'xx'];
  for (const q of wrongQueries) {
    const res = searchCatalog(SAMPLE_CATEGORIES, q);
    assert.equal(res.matchedCategories.length, 0, `Expected 0 categories for "${q}"`);
    assert.equal(res.matchedProducts.length, 0, `Expected 0 products for "${q}"`);
  }

  // Mixed query with one unrelated word should not match unrelated products
  const partialJunk = searchCatalog(SAMPLE_CATEGORIES, 'agricultural qwertyuiop');
  assert.equal(partialJunk.matchedCategories.length, 0);
  assert.equal(partialJunk.matchedProducts.length, 0);
});

test('searchCatalog hides empty other-equipments and shows it only when populated', async () => {
  const { searchCatalog } = await loadSearchModule();

  const emptyOther = searchCatalog(SAMPLE_CATEGORIES, 'other equipments');
  assert.equal(
    emptyOther.matchedCategories.some((c) => c.cat.slug === 'other-equipments'),
    false
  );

  const populatedCats = SAMPLE_CATEGORIES.map((c) =>
    c.slug === 'other-equipments'
      ? { ...c, models: [{ id: 'custom-unit', name: 'Custom Heat Gun', price: 'POR', description: '', specs: [] }] }
      : c
  );

  const withOther = searchCatalog(populatedCats, 'other equpments');
  assert.equal(
    withOther.matchedCategories.some((c) => c.cat.slug === 'other-equipments'),
    true
  );
  assert.equal(withOther.matchedProducts[0]?.m.id, 'custom-unit');
});
