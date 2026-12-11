const REDACT_KEYS = new Set([
  'password',
  'secret',
  'token',
  'refresh_token',
  'access_token',
  'authorization',
  'cookie',
  'service_role',
  'admin_email',
  'api_key',
  'app_password'
]);

function sanitizeMeta(value, depth = 0) {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 500) return `${value.slice(0, 500)}...[truncated]`;
    return value;
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeMeta(item, depth + 1));

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const lower = k.toLowerCase();
    const shouldRedact = Array.from(REDACT_KEYS).some((rk) => lower.includes(rk));
    out[k] = shouldRedact ? '[REDACTED]' : sanitizeMeta(v, depth + 1);
  }
  return out;
}

function writeLog(level, event, meta = {}) {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...sanitizeMeta(meta)
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

module.exports = {
  info: (event, meta) => writeLog('info', event, meta),
  warn: (event, meta) => writeLog('warn', event, meta),
  error: (event, meta) => writeLog('error', event, meta)
};
