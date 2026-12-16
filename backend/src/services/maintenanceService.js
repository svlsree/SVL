const crypto = require('node:crypto');
const { env } = require('../config/env');
const logger = require('../lib/logger');

const SETTING_KEY_MAINTENANCE = 'site_maintenance';
const SETTING_KEY_SCRATCH_AUTH = 'private_scratch_admin_auth';
const SCRATCH_TOKEN_PREFIX = 'svl_scratch.';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const NOTICE_DAYS = 7;
const LAST_TIMER_HOURS = 24;

let cachedSigningSecret = '';

function safeStringEqual(left, right) {
  const key = Buffer.from('svl-constant-time-compare', 'utf8');
  const a = crypto.createHmac('sha256', key).update(String(left ?? ''), 'utf8').digest();
  const b = crypto.createHmac('sha256', key).update(String(right ?? ''), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function hashScratchPassword(password, saltHex = crypto.randomBytes(16).toString('hex')) {
  const hashHex = crypto.scryptSync(String(password ?? ''), saltHex, 64).toString('hex');
  return { saltHex, hashHex };
}

function verifyScratchPasswordHash(password, saltHex, hashHex) {
  if (!saltHex || !hashHex || typeof password !== 'string') return false;
  try {
    const derived = crypto.scryptSync(password, saltHex, 64);
    const stored = Buffer.from(String(hashHex), 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

function encodeBase64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/g, '');
}

function decodeBase64Url(input) {
  const normalized = String(input || '')
    .replaceAll('-', '+')
    .replaceAll('_', '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${'='.repeat(padLen)}`, 'base64').toString('utf8');
}

function createScratchSessionToken({ username, secret, ttlSeconds = 12 * 3600, nowMs = Date.now() }) {
  if (!username || !secret) {
    throw new Error('Cannot issue maintenance session token without username and signing secret.');
  }
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const payload = encodeBase64Url(
    JSON.stringify({
      typ: 'maintenance_admin',
      sub: username,
      role: 'maintenance_admin',
      iat,
      exp
    })
  );
  const sig = encodeBase64Url(
    crypto.createHmac('sha256', secret).update(`${SCRATCH_TOKEN_PREFIX}${payload}`).digest()
  );
  return `${SCRATCH_TOKEN_PREFIX}${payload}.${sig}`;
}

function verifyScratchSessionToken(token, secret, nowMs = Date.now()) {
  if (!token || !secret || typeof token !== 'string' || !token.startsWith(SCRATCH_TOKEN_PREFIX)) {
    return null;
  }
  const rest = token.slice(SCRATCH_TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) return null;

  const payloadB64 = rest.slice(0, dotIdx);
  const sigB64 = rest.slice(dotIdx + 1);
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = encodeBase64Url(
    crypto.createHmac('sha256', secret).update(`${SCRATCH_TOKEN_PREFIX}${payloadB64}`).digest()
  );
  if (!safeStringEqual(sigB64, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(decodeBase64Url(payloadB64));
    if (
      !parsed ||
      parsed.typ !== 'maintenance_admin' ||
      parsed.role !== 'maintenance_admin' ||
      !parsed.sub ||
      Number(parsed.exp || 0) <= Math.floor(nowMs / 1000)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function getMaintenancePhaseState(config, nowMs = Date.now()) {
  const serverNow = new Date(nowMs).toISOString();
  if (!config || !config.enabled) {
    return {
      enabled: false,
      phase: 'off',
      activatedAt: null,
      maintenanceStartsAt: null,
      noticeDays: NOTICE_DAYS,
      timerLastHours: LAST_TIMER_HOURS,
      remainingMs: 0,
      isClosable: true,
      showTimer: false,
      isLocked: false,
      updatedAt: config?.updatedAt || null,
      serverNow
    };
  }

  const noticeDays = Number(config.noticeDays) > 0 ? Number(config.noticeDays) : NOTICE_DAYS;
  const timerLastHours =
    Number(config.timerLastHours) > 0 ? Number(config.timerLastHours) : LAST_TIMER_HOURS;
  const activatedAtMs = Date.parse(config.activatedAt) || nowMs;
  const startsAtMs =
    Date.parse(config.maintenanceStartsAt) || activatedAtMs + noticeDays * DAY_MS;
  const remainingMs = Math.max(0, startsAtMs - nowMs);
  const timerWindowMs = timerLastHours * HOUR_MS;

  let phase = 'notice';
  let isClosable = true;
  let showTimer = false;
  let isLocked = false;

  if (remainingMs <= 0) {
    phase = 'locked';
    isClosable = false;
    showTimer = false;
    isLocked = true;
  } else if (remainingMs <= timerWindowMs) {
    phase = 'final_day';
    isClosable = true;
    showTimer = true;
    isLocked = false;
  }

  return {
    enabled: true,
    phase,
    activatedAt: new Date(activatedAtMs).toISOString(),
    maintenanceStartsAt: new Date(startsAtMs).toISOString(),
    noticeDays,
    timerLastHours,
    remainingMs,
    isClosable,
    showTimer,
    isLocked,
    updatedAt: config.updatedAt || serverNow,
    serverNow
  };
}

async function readSettingValue(sb, settingKey) {
  if (!sb) return null;
  const { data, error } = await sb
    .from('content_settings')
    .select('setting_value, updated_at')
    .eq('setting_key', settingKey)
    .maybeSingle();

  if (error) {
    logger.warn('content_settings_read_failed', { settingKey, message: error.message });
    return null;
  }
  if (!data) return null;
  return {
    ...(data.setting_value || {}),
    updatedAt: data.setting_value?.updatedAt || data.updated_at || null
  };
}

async function writeSettingValue(sb, settingKey, settingValue) {
  const { data, error } = await sb
    .from('content_settings')
    .upsert(
      {
        setting_key: settingKey,
        setting_value: settingValue
      },
      { onConflict: 'setting_key' }
    )
    .select('setting_value, updated_at')
    .single();

  if (error) {
    const err = new Error(error.message || 'Unable to persist maintenance configuration.');
    err.status = 500;
    throw err;
  }
  return {
    ...(data?.setting_value || settingValue),
    updatedAt: data?.updated_at || new Date().toISOString()
  };
}

async function getTokenSigningSecret(sb) {
  if (env.maintenanceTokenSecret) return env.maintenanceTokenSecret;
  if (cachedSigningSecret) return cachedSigningSecret;

  const stored = await readSettingValue(sb, SETTING_KEY_SCRATCH_AUTH);
  if (stored?.tokenSecret) {
    cachedSigningSecret = String(stored.tokenSecret);
    return cachedSigningSecret;
  }

  if (env.supabaseServiceRoleKey) {
    cachedSigningSecret = crypto
      .createHmac('sha256', env.supabaseServiceRoleKey)
      .update('svl-maintenance-token-signing-key')
      .digest('hex');
    return cachedSigningSecret;
  }

  cachedSigningSecret = crypto.randomBytes(32).toString('hex');
  return cachedSigningSecret;
}

async function verifyScratchCredentials(username, password, sb) {
  const cleanUser = String(username || '').trim();
  const rawPass = String(password || '');
  if (!cleanUser || !rawPass) return { valid: false };

  if (env.scratchAdminUsername && env.scratchAdminPassword) {
    const userMatch = safeStringEqual(cleanUser.toLowerCase(), env.scratchAdminUsername.toLowerCase());
    const passMatch = safeStringEqual(rawPass, env.scratchAdminPassword);
    if (userMatch && passMatch) {
      return { valid: true, username: env.scratchAdminUsername };
    }
  }

  const stored = await readSettingValue(sb, SETTING_KEY_SCRATCH_AUTH);
  if (stored?.username && stored?.passwordSalt && stored?.passwordHash) {
    const userMatch = safeStringEqual(cleanUser.toLowerCase(), String(stored.username).trim().toLowerCase());
    const passMatch = verifyScratchPasswordHash(rawPass, stored.passwordSalt, stored.passwordHash);
    if (userMatch && passMatch) {
      return { valid: true, username: String(stored.username).trim() };
    }
  }

  return { valid: false };
}

async function getMaintenanceState(sb, nowMs = Date.now()) {
  const config = await readSettingValue(sb, SETTING_KEY_MAINTENANCE);
  return getMaintenancePhaseState(config, nowMs);
}

async function setMaintenanceEnabled({ enabled, activatedBy = 'unanimus', nowMs = Date.now() }, sb) {
  if (!sb) {
    const err = new Error('Maintenance configuration database is unavailable.');
    err.status = 503;
    throw err;
  }

  const nowIso = new Date(nowMs).toISOString();
  const payload = enabled
    ? {
        enabled: true,
        activatedAt: nowIso,
        maintenanceStartsAt: new Date(nowMs + NOTICE_DAYS * DAY_MS).toISOString(),
        noticeDays: NOTICE_DAYS,
        timerLastHours: LAST_TIMER_HOURS,
        updatedAt: nowIso,
        updatedBy: activatedBy
      }
    : {
        enabled: false,
        activatedAt: null,
        maintenanceStartsAt: null,
        noticeDays: NOTICE_DAYS,
        timerLastHours: LAST_TIMER_HOURS,
        updatedAt: nowIso,
        updatedBy: activatedBy
      };

  const saved = await writeSettingValue(sb, SETTING_KEY_MAINTENANCE, payload);
  return getMaintenancePhaseState(saved, nowMs);
}

module.exports = {
  SETTING_KEY_MAINTENANCE,
  SETTING_KEY_SCRATCH_AUTH,
  SCRATCH_TOKEN_PREFIX,
  NOTICE_DAYS,
  LAST_TIMER_HOURS,
  safeStringEqual,
  hashScratchPassword,
  verifyScratchPasswordHash,
  createScratchSessionToken,
  verifyScratchSessionToken,
  getMaintenancePhaseState,
  getTokenSigningSecret,
  verifyScratchCredentials,
  getMaintenanceState,
  setMaintenanceEnabled
};
