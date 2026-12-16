const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../src/server');
const {
  createScratchSessionToken,
  getMaintenancePhaseState,
  hashScratchPassword,
  verifyScratchPasswordHash,
  verifyScratchSessionToken
} = require('../src/services/maintenanceService');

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

test('getMaintenancePhaseState transitions across off, 7-day notice, final 24h timer, and permanent lock', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0);
  const offState = getMaintenancePhaseState({ enabled: false }, now);
  assert.equal(offState.enabled, false);
  assert.equal(offState.phase, 'off');
  assert.equal(offState.isLocked, false);

  const startsIn7Days = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString();
  const baseCfg = {
    enabled: true,
    activatedAt: new Date(now).toISOString(),
    maintenanceStartsAt: startsIn7Days,
    noticeDays: 7,
    timerLastHours: 24
  };

  // Day 0 -> Day 5: Notice phase (closable, timer hidden)
  const day0 = getMaintenancePhaseState(baseCfg, now);
  assert.equal(day0.phase, 'notice');
  assert.equal(day0.isClosable, true);
  assert.equal(day0.showTimer, false);
  assert.equal(day0.isLocked, false);

  const day5 = getMaintenancePhaseState(baseCfg, now + 5 * 24 * 60 * 60 * 1000);
  assert.equal(day5.phase, 'notice');
  assert.equal(day5.isClosable, true);
  assert.equal(day5.showTimer, false);

  // Last 1 day (<= 24h remaining): final_day phase (closable, timer visible)
  const final24h = getMaintenancePhaseState(baseCfg, now + (6 * 24 + 2) * 60 * 60 * 1000);
  assert.equal(final24h.phase, 'final_day');
  assert.equal(final24h.isClosable, true);
  assert.equal(final24h.showTimer, true);
  assert.equal(final24h.isLocked, false);
  assert.equal(final24h.remainingMs, 22 * 60 * 60 * 1000);

  // After 7 days: locked permanently until disabled
  const locked = getMaintenancePhaseState(baseCfg, now + 7 * 24 * 60 * 60 * 1000 + 1000);
  assert.equal(locked.phase, 'locked');
  assert.equal(locked.isClosable, false);
  assert.equal(locked.showTimer, false);
  assert.equal(locked.isLocked, true);
  assert.equal(locked.remainingMs, 0);
});

test('scrypt password hashing and HMAC scratch token verification reject invalid inputs', () => {
  const { saltHex, hashHex } = hashScratchPassword('test-pass-value');
  assert.equal(verifyScratchPasswordHash('test-pass-value', saltHex, hashHex), true);
  assert.equal(verifyScratchPasswordHash('wrong-pass', saltHex, hashHex), false);

  const secret = 'test-signing-secret-hex';
  const now = 1_700_000_000_000;
  const token = createScratchSessionToken({
    username: 'unanimus',
    secret,
    ttlSeconds: 3600,
    nowMs: now
  });

  const valid = verifyScratchSessionToken(token, secret, now + 60_000);
  assert.equal(valid?.sub, 'unanimus');
  assert.equal(valid?.role, 'maintenance_admin');
  assert.equal(verifyScratchSessionToken(token, 'different-secret', now + 60_000), null);
  assert.equal(verifyScratchSessionToken(token, secret, now + 4_000_000), null);
});

test('Maintenance API routes enforce validation, reject unauthenticated toggles, and expose public status', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const statusRes = await fetch(`${baseUrl}/api/maintenance/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.ok, true);
    assert.ok(statusBody.maintenance);

    const unauthToggle = await fetch(`${baseUrl}/api/maintenance/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    assert.equal(unauthToggle.status, 401);

    const badLogin = await fetch(`${baseUrl}/api/maintenance/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'wrong', password: 'wrong' })
    });
    assert.equal(badLogin.status, 401);
  } finally {
    server.close();
  }
});
