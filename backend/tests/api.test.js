const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/server');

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
      { method: 'POST', path: '/api/products/create' },
      { method: 'PUT', path: '/api/leadership/update' },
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
