const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const esbuild = require('../../node_modules/esbuild');
const { createApp } = require('../src/server');

function loadQuoteUtils() {
  const src = fs.readFileSync(path.resolve(__dirname, '../../js/admin-quotes-utils.js'), 'utf8');
  const out = esbuild.transformSync(src, { format: 'cjs' });
  const mod = { exports: {} };
  new Function('exports', 'module', out.code)(mod.exports, mod);
  return mod.exports;
}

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

test('admin-quotes-utils filters last 3 days by default and supports All Quotes pagination of 20', () => {
  const utils = loadQuoteUtils();
  const now = new Date(2026, 11, 23, 18, 0, 0); // Dec 23, 2026 local

  const mkQuote = (idx, dayOffset) => {
    const d = new Date(2026, 11, 23 - dayOffset, 10, idx % 60, 0);
    return {
      id: `REQ-202612-${String(idx).padStart(4, '0')}`,
      requestCode: `REQ-202612-${String(idx).padStart(4, '0')}`,
      createdAt: d.toISOString(),
      customerName: idx === 42 ? 'Arjun Mech Works' : `Customer ${idx}`,
      phone: idx === 42 ? '+91 90197 27556' : `+91 98000 00${String(idx).padStart(3, '0')}`,
      email: `buyer${idx}@example.com`,
      companyName: `Company ${idx}`,
      productName: `Machine ${idx}`,
      productCategory: 'Agricultural & Farm Equipment',
      productCategorySlug: 'agricultural',
      status: idx % 2 === 0 ? 'New' : 'Quoted',
      source: 'Product Specification Page',
      message: idx === 42 ? 'Need heavy duty export crusher quote' : `Standard order notes ${idx}`,
      messages: idx === 42 ? [{ text: 'VIP follow up requested' }] : []
    };
  };

  // 25 quotes in last 3 days (dayOffset 0, 1, 2) + 20 quotes 10 days ago (dayOffset 10)
  const allQuotes = [
    ...Array.from({ length: 25 }, (_, i) => mkQuote(i + 1, i % 3)),
    ...Array.from({ length: 20 }, (_, i) => mkQuote(i + 26, 10))
  ];

  // Default: last 3 days
  const defRes = utils.filterAndSortQuotes(allQuotes, { viewMode: 'list', dateScope: '3d', now });
  assert.equal(defRes.items.length, 25);

  const page1Def = utils.paginateQuotes(defRes.items, 1, 20);
  const page2Def = utils.paginateQuotes(defRes.items, 2, 20);
  assert.equal(page1Def.items.length, 20);
  assert.equal(page2Def.items.length, 5);
  assert.equal(page1Def.totalPages, 2);

  // All quotes view: all 45 across 3 pages of 20
  const allRes = utils.filterAndSortQuotes(allQuotes, { viewMode: 'list', dateScope: 'all', now });
  assert.equal(allRes.items.length, 45);
  assert.equal(utils.paginateQuotes(allRes.items, 1, 20).totalPages, 3);
  assert.equal(utils.paginateQuotes(allRes.items, 3, 20).items.length, 5);

  // Search by normalized phone digits, name, or note text
  assert.equal(utils.filterAndSortQuotes(allQuotes, { viewMode: 'list', dateScope: 'all', search: '9019727556', now }).items.length, 1);
  assert.equal(utils.filterAndSortQuotes(allQuotes, { viewMode: 'list', dateScope: 'all', search: 'VIP follow up', now }).items[0].id, 'REQ-202612-0042');

  // Calendar view: group by local date and filter exact selected date
  const grouped = utils.groupQuotesByDate(allQuotes);
  const oldDateKey = utils.toLocalDateKey(new Date(2026, 11, 13, 10, 0, 0));
  assert.equal(grouped.get(oldDateKey)?.length, 20);
  const calRes = utils.filterAndSortQuotes(allQuotes, { viewMode: 'calendar', selectedDate: oldDateKey, now });
  assert.equal(calRes.items.length, 20);
});

test('buildCalendarMonthCells builds complete December 2026 month grid', () => {
  const utils = loadQuoteUtils();
  const cells = utils.buildCalendarMonthCells(2026, 11, new Date(2026, 11, 23));
  assert.ok(cells.length === 35 || cells.length === 42);
  const dec23 = cells.find((c) => c.dateKey === '2026-12-23');
  assert.ok(dec23 && dec23.inCurrentMonth && dec23.isToday);
});

test('Quotation bulk-delete route requires admin auth', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/quotations/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: ['REQ-20261223-1000'] })
    });
    assert.equal(res.status, 401);
  } finally {
    server.close();
  }
});
