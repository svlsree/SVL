const { createClient } = require('@supabase/supabase-js');
const { env } = require('../config/env');
const logger = require('./logger');
const {
  SCRATCH_TOKEN_PREFIX,
  getTokenSigningSecret,
  verifyScratchSessionToken
} = require('../services/maintenanceService');

let supabaseAdmin = null;

function getSupabaseAdmin() {
  if (supabaseAdmin) return supabaseAdmin;
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) {
    return null;
  }
  supabaseAdmin = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
  return supabaseAdmin;
}

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

async function resolveAdminFromToken(token) {
  if (!token) {
    const err = new Error('Missing Authorization Bearer token.');
    err.status = 401;
    throw err;
  }

  const sb = getSupabaseAdmin();

  if (token.startsWith(SCRATCH_TOKEN_PREFIX)) {
    const secret = await getTokenSigningSecret(sb);
    const scratchPayload = verifyScratchSessionToken(token, secret);
    if (!scratchPayload) {
      const err = new Error('Invalid or expired maintenance administrator session.');
      err.status = 401;
      throw err;
    }
    return {
      id: 'maintenance-admin',
      email: scratchPayload.sub,
      role: 'maintenance_admin',
      isScratchAdmin: true
    };
  }

  if (!sb) {
    const err = new Error('Supabase backend is not configured.');
    err.status = 503;
    throw err;
  }

  const { data: userData, error: authErr } = await sb.auth.getUser(token);
  if (authErr || !userData?.user) {
    const err = new Error('Invalid or expired Supabase session.');
    err.status = 401;
    throw err;
  }

  const { data: adminRow, error: adminErr } = await sb
    .from('admin_users')
    .select('id, email, role, is_active')
    .eq('id', userData.user.id)
    .maybeSingle();

  if (adminErr) {
    logger.error('admin_lookup_failed', { message: adminErr.message });
    const err = new Error('Failed to verify administrator permissions.');
    err.status = 500;
    throw err;
  }

  if (!adminRow || !adminRow.is_active) {
    const err = new Error('Forbidden: account is not an active administrator.');
    err.status = 403;
    throw err;
  }

  return {
    id: adminRow.id,
    email: adminRow.email,
    role: adminRow.role
  };
}

async function requireAdmin(req, res, next) {
  try {
    const token = extractBearerToken(req);
    req.admin = await resolveAdminFromToken(token);
    next();
  } catch (err) {
    res.status(err.status || 401).json({
      ok: false,
      error: err.message || 'Unauthorized'
    });
  }
}

async function attachOptionalAdmin(req, _res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    req.admin = null;
    return next();
  }
  try {
    req.admin = await resolveAdminFromToken(token);
  } catch {
    req.admin = null;
  }
  next();
}

async function requireMaintenanceAdmin(req, res, next) {
  try {
    const token = extractBearerToken(req);
    const admin = await resolveAdminFromToken(token);
    if (!admin?.isScratchAdmin || admin.role !== 'maintenance_admin') {
      return res.status(403).json({
        ok: false,
        error: 'Forbidden: maintenance control credentials required.'
      });
    }
    req.admin = admin;
    next();
  } catch (err) {
    res.status(err.status || 401).json({
      ok: false,
      error: err.message || 'Unauthorized'
    });
  }
}

module.exports = {
  getSupabaseAdmin,
  requireAdmin,
  requireMaintenanceAdmin,
  attachOptionalAdmin,
  resolveAdminFromToken
};
