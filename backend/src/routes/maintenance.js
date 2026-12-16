const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { getSupabaseAdmin, requireMaintenanceAdmin } = require('../lib/supabase');
const {
  createScratchSessionToken,
  getMaintenanceState,
  getTokenSigningSecret,
  setMaintenanceEnabled,
  verifyScratchCredentials
} = require('../services/maintenanceService');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Too many login attempts. Please wait a minute and try again.' }
});

const loginSchema = z.object({
  username: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(200)
});

const toggleSchema = z.object({
  enabled: z.boolean()
});

router.get('/status', async (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const sb = getSupabaseAdmin();
  const maintenance = await getMaintenanceState(sb);
  res.json({
    ok: true,
    maintenance
  });
});

router.post('/login', loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'Please enter both Username and Password.'
    });
  }

  const sb = getSupabaseAdmin();
  const result = await verifyScratchCredentials(parsed.data.username, parsed.data.password, sb);
  if (!result.valid) {
    return res.status(401).json({
      ok: false,
      error: 'Invalid username or password.'
    });
  }

  const secret = await getTokenSigningSecret(sb);
  const token = createScratchSessionToken({
    username: result.username,
    secret
  });
  const maintenance = await getMaintenanceState(sb);

  return res.json({
    ok: true,
    token,
    admin: {
      id: 'maintenance-admin',
      username: result.username,
      email: result.username,
      role: 'maintenance_admin'
    },
    maintenance
  });
});

router.post('/toggle', requireMaintenanceAdmin, async (req, res) => {
  const parsed = toggleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid maintenance state payload.'
    });
  }

  try {
    const sb = getSupabaseAdmin();
    const maintenance = await setMaintenanceEnabled(
      {
        enabled: parsed.data.enabled,
        activatedBy: req.admin?.email || 'unanimus'
      },
      sb
    );
    return res.json({
      ok: true,
      maintenance
    });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || 'Unable to update maintenance state.'
    });
  }
});

module.exports = router;
