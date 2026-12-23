const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/server');
const { env } = require('../src/config/env');
const {
  buildQuotationEmailHtml,
  buildQuotationEmailSubject
} = require('../src/services/emailService');
const {
  buildPublicImageUrl,
  sanitizeProductFolderName
} = require('../src/services/driveService');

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

test('GET / returns backend service info without exposing secrets', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, 'svl-machines-backend');
    assert.equal(body.health, '/api/health');
  } finally {
    server.close();
  }
});

test('GET /api/health returns service status without exposing secrets', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.service, 'svl-machines-backend');
    assert.ok(body.integrations);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes('ADMIN_EMAIL'), false);
    assert.equal(serialized.includes('sb_secret'), false);
  } finally {
    server.close();
  }
});

test('Protected admin routes reject unauthenticated callers', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const endpoints = [
      { method: 'GET', path: '/api/auth/verify' },
      { method: 'GET', path: '/api/admin/dashboard' },
      { method: 'GET', path: '/api/quotations' },
      { method: 'POST', path: '/api/quotations/bulk-delete' },
      { method: 'DELETE', path: '/api/quotations' },
      { method: 'POST', path: '/api/products/create' },
      { method: 'POST', path: '/api/products/bulk-status' },
      { method: 'POST', path: '/api/categories' },
      { method: 'PUT', path: '/api/leadership/update' },
      { method: 'PUT', path: '/api/site-info' },
      { method: 'GET', path: '/api/drive/folders' }
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
      assert.equal(res.status, 401, `${ep.method} ${ep.path} should require auth`);
    }
  } finally {
    server.close();
  }
});

test('GET /api/drive/images/:fileId rejects invalid IDs and unapproved access', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const badRes = await fetch(`${baseUrl}/api/drive/images/abc`);
    assert.equal(badRes.status, 400);

    const unapprovedRes = await fetch(`${baseUrl}/api/drive/images/1234567890abcdef`);
    assert.ok([403, 503].includes(unapprovedRes.status));
  } finally {
    server.close();
  }
});

test('POST /api/quotations/submit validates fields and triggers honeypot safely', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const invalidRes = await fetch(`${baseUrl}/api/quotations/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerName: 'A', email: 'not-an-email', phone: '12' })
    });
    assert.ok([400, 503].includes(invalidRes.status));

    const hpRes = await fetch(`${baseUrl}/api/quotations/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerName: 'Bot User',
        email: 'bot@example.com',
        phone: '9999999999',
        website_hp: 'http://spam.example.com'
      })
    });
    assert.ok([202, 503].includes(hpRes.status));
  } finally {
    server.close();
  }
});

test('Quotation email uses request code in subject, includes product link, and omits Supabase footer', () => {
  const quote = {
    request_code: 'REQ-20261213-1903',
    source: 'Homepage Product Quick Modal',
    customer_name: 'Ramesh',
    company_name: 'SVL Client',
    email: 'buyer@example.com',
    phone: '+91 9876543210',
    category_slug: 'power-tools',
    category_title: 'Hardware, Power Tools & Equipments',
    product_slug: 'power-tools-alternators-and-starter-motors',
    product: 'Alternators and Starter Motors',
    product_url: 'product.html?cat=power-tools&id=power-tools-alternators-and-starter-motors',
    message: 'Need 5 units',
    created_at: '2026-12-13T10:00:00.000Z'
  };

  const subject = buildQuotationEmailSubject(quote);
  assert.equal(subject, 'REQ-20261213-1903 — SVL Machines');

  const html = buildQuotationEmailHtml(quote);
  assert.equal(html.includes('Saved in Supabase'), false);
  assert.equal(html.includes('Source:'), false);
  assert.equal(html.includes('Hardware, Power Tools &amp; Equipments'), true);
  assert.equal(html.includes('Alternators and Starter Motors'), true);
  assert.equal(
    html.includes(`${env.customerSiteUrl}/product?cat=power-tools&amp;id=power-tools-alternators-and-starter-motors`),
    true
  );
});

test('buildPublicImageUrl returns same-origin proxy path without exposing backend host', () => {
  const url = buildPublicImageUrl('1Mol_aZ8PcdzQ6u8qBeWFUZpU9nSN7f7e');
  assert.equal(url, '/api/drive/images/1Mol_aZ8PcdzQ6u8qBeWFUZpU9nSN7f7e');
  assert.equal(url.includes('onrender.com'), false);
});

test('sanitizeProductFolderName cleans reserved folder characters and enforces fallback', () => {
  assert.equal(sanitizeProductFolderName('Rice Mill / Flour: Grinder * Pro?'), 'Rice Mill Flour Grinder Pro');
  assert.equal(sanitizeProductFolderName('   '), 'Product Images');
  assert.equal(sanitizeProductFolderName('A'.repeat(140)).length, 110);
});

test('Invalid image stream errors do not expose internal storage vendor names', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/drive/images/bad`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(/google\s*drive|supabase/i.test(body.error || ''), false);
  } finally {
    server.close();
  }
});

test('GET /api/site-info returns public Display Email and Display Number', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/site-info`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.info?.displayEmail);
    assert.ok(body.info?.displayPhone);
  } finally {
    server.close();
  }
});
