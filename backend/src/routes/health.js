const express = require('express');
const { getIntegrationStatus } = require('../config/env');
const { getSupabaseAdmin } = require('../lib/supabase');

const router = express.Router();

router.get('/', async (_req, res) => {
  const status = getIntegrationStatus();
  const sb = getSupabaseAdmin();
  let supabaseReachable = false;

  if (sb) {
    try {
      const { error } = await sb.from('categories').select('id', { count: 'exact', head: true });
      supabaseReachable = !error;
    } catch {
      supabaseReachable = false;
    }
  }

  res.json({
    ok: true,
    service: 'svl-machines-backend',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    integrations: {
      supabase: supabaseReachable ? 'connected' : status.supabaseConfigured ? 'configured_unreachable' : 'not_configured',
      googleDrive: status.driveConfigured ? 'configured' : 'not_configured',
      googlePicker: status.pickerConfigured ? 'configured' : 'not_configured',
      email: status.emailConfigured ? `configured (${status.emailProvider})` : 'not_configured'
    }
  });
});

module.exports = router;
