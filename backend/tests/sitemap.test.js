const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/server');
const {
  buildSeoProductImageUrl,
  buildSitemapXml,
  extensionFromMimeOrName
} = require('../src/lib/sitemapXmlBuilder');
const { generateLiveSitemapXml } = require('../src/services/sitemapService');

function startTestServer() {
  const app = createApp();
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`
      });
    });
  });
}

test('buildSeoProductImageUrl generates canonical SVL image URLs without Render or Drive domains', () => {
  const jpgUrl = buildSeoProductImageUrl({
    fileId: '1Mol_aZ8PcdzQ6u8qBeWFUZpU9nSN7f7e',
    productTitle: 'Hydraulic Crawler Excavator',
    mimeType: 'image/webp'
  });
  assert.equal(
    jpgUrl,
    'https://svlmachines.com/images/products/1Mol_aZ8PcdzQ6u8qBeWFUZpU9nSN7f7e/hydraulic-crawler-excavator.webp'
  );
  assert.equal(jpgUrl.includes('onrender.com'), false);
  assert.equal(jpgUrl.includes('drive.google.com'), false);

  const sanitizedLegacy = buildSeoProductImageUrl({
    fallbackUrl: 'https://svl-kzxa.onrender.com/api/drive/images/1xjDhCHclc_ErZayo1p3Gwx09vSJ0rCz3',
    productTitle: 'Borewell Equipment',
    index: 1,
    mimeType: 'image/png'
  });
  assert.equal(
    sanitizedLegacy,
    'https://svlmachines.com/images/products/1xjDhCHclc_ErZayo1p3Gwx09vSJ0rCz3/borewell-equipment-2.png'
  );
  assert.equal(extensionFromMimeOrName('image/jpeg', 'test.webp'), '.jpg');
});

test('buildSitemapXml emits Google image sitemap namespace and multi-angle product image tags', () => {
  const assetMetaMap = new Map([
    ['fileid123456789', { mime_type: 'image/webp', file_name: 'excavator-main.webp' }],
    ['fileid987654321', { mime_type: 'image/png', file_name: 'excavator-side.png' }]
  ]);

  const { xml, urlCount, imageCount } = buildSitemapXml({
    categories: [
      {
        id: 2,
        slug: 'construction',
        name: 'Construction & Mining Equipment',
        display_order: 2,
        updated_at: '2026-12-20T00:00:00Z',
        models: [
          {
            id: 101,
            slug: 'hydraulic-crawler-excavator',
            title: 'Hydraulic Crawler Excavator',
            description: 'Heavy-duty hydraulic excavator for construction sites.',
            google_drive_file_id: 'fileid123456789',
            gallery_images: [
              { fileId: 'fileid123456789', url: '/api/drive/images/fileid123456789' },
              { fileId: 'fileid987654321', url: '/api/drive/images/fileid987654321' }
            ],
            updated_at: '2026-12-22T00:00:00Z'
          },
          {
            id: 999,
            slug: 'power-scratch-starter-motors',
            title: 'Excluded Scratch Route',
            google_drive_file_id: 'fileid000000000'
          }
        ]
      }
    ],
    assetMetaMap,
    buildDateIso: '2026-12-22',
    productImagesOnly: false
  });

  assert.ok(xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
  assert.ok(xml.includes('<image:loc>https://svlmachines.com/images/products/fileid123456789/hydraulic-crawler-excavator.webp</image:loc>'));
  assert.ok(xml.includes('<image:loc>https://svlmachines.com/images/products/fileid987654321/hydraulic-crawler-excavator-2.png</image:loc>'));
  assert.ok(xml.includes('<image:title>Hydraulic Crawler Excavator — Construction &amp; Mining Equipment | SVL Machines</image:title>'));
  assert.equal(xml.includes('power-scratch-starter-motors'), false);
  assert.equal(xml.includes('onrender.com'), false);
  assert.equal(xml.includes('drive.google.com'), false);
  assert.equal(urlCount, 11); // 9 static + 1 category + 1 product
  assert.ok(imageCount >= 3);
});

test('generateLiveSitemapXml automatically includes newly added products across pagination', async () => {
  const newProducts = Array.from({ length: 105 }, (_, i) => ({
    id: i + 1,
    category_id: 1,
    slug: `auto-added-machine-${i + 1}`,
    title: `Auto Added Machine ${i + 1}`,
    description: `Industrial unit ${i + 1}`,
    google_drive_file_id: `mockfileid_${String(i + 1).padStart(6, '0')}`,
    gallery_images: [{ fileId: `mockfileid_${String(i + 1).padStart(6, '0')}` }],
    updated_at: '2026-12-22T00:00:00Z'
  }));

  const mockSupabase = {
    from(table) {
      let fromIdx = 0;
      let toIdx = 999;
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        order() { return chain; },
        range(f, t) {
          fromIdx = f;
          toIdx = t;
          return Promise.resolve(execute());
        },
        then(resolve, reject) {
          return Promise.resolve(execute()).then(resolve, reject);
        }
      };

      function execute() {
        if (table === 'categories') {
          return {
            data: [{ id: 1, slug: 'agricultural', name: 'Agricultural & Farm Equipment', display_order: 1 }],
            error: null
          };
        }
        if (table === 'products') {
          return {
            data: newProducts.slice(fromIdx, toIdx + 1),
            error: null
          };
        }
        if (table === 'drive_assets') {
          return { data: [], error: null };
        }
        if (table === 'leadership_profiles') {
          return { data: [], error: null };
        }
        return { data: [], error: null };
      }

      return chain;
    }
  };

  const result = await generateLiveSitemapXml(mockSupabase, { productImagesOnly: true, skipCache: true });
  assert.equal(result.urlCount, 105);
  assert.equal(result.imageCount, 105);
  assert.ok(result.xml.includes('auto-added-machine-105'));
  assert.ok(result.xml.includes('https://svlmachines.com/images/products/mockfileid_000105/auto-added-machine-105.jpg'));
});

test('Backend SEO image and sitemap routes enforce validation and serve XML', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const badImg = await fetch(`${baseUrl}/images/products/bad/bad.jpg`);
    assert.equal(badImg.status, 400);

    const unapprovedImg = await fetch(`${baseUrl}/images/products/1234567890abcdef/sample.jpg`);
    assert.ok([403, 503].includes(unapprovedImg.status));

    const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
    assert.ok([200, 503].includes(sitemapRes.status));
    if (sitemapRes.status === 200) {
      assert.ok((sitemapRes.headers.get('content-type') || '').includes('xml'));
      const xml = await sitemapRes.text();
      assert.ok(xml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
      assert.ok(xml.includes('<image:loc>https://svlmachines.com/images/products/'));
    }

    const imageSitemapRes = await fetch(`${baseUrl}/api/image-sitemap.xml`);
    assert.ok([200, 503].includes(imageSitemapRes.status));
    if (imageSitemapRes.status === 200) {
      const imgXml = await imageSitemapRes.text();
      assert.ok(imgXml.includes('<image:image>'));
      assert.equal(imgXml.includes('<loc>https://svlmachines.com/privacy-policy</loc>'), false);
    }
  } finally {
    server.close();
  }
});
