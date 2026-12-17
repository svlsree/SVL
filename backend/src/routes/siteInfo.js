const express = require('express');
const { z } = require('zod');
const { getSupabaseAdmin, requireAdmin } = require('../lib/supabase');
const { getSiteInfo, saveSiteInfo } = require('../services/siteInfoService');

const router = express.Router();

const updateSiteInfoSchema = z.object({
  displayEmail: z.string().trim().email('Please enter a valid Display Email address.').max(160),
  displayPhone: z
    .string()
    .trim()
    .min(6, 'Please enter a valid Display Number.')
    .max(60, 'Display Number is too long.')
    .regex(/^[+0-9()\s\-./•]+$/, 'Display Number contains invalid characters.')
});

router.get('/site-info', async (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const sb = getSupabaseAdmin();
  const info = await getSiteInfo(sb);
  res.json({ ok: true, info });
});

router.put('/site-info', requireAdmin, async (req, res) => {
  const parsed = updateSiteInfoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid Display Email or Display Number.'
    });
  }

  try {
    const sb = getSupabaseAdmin();
    const info = await saveSiteInfo(
      {
        displayEmail: parsed.data.displayEmail,
        displayPhone: parsed.data.displayPhone,
        updatedBy: req.admin?.email || 'admin'
      },
      sb
    );
    return res.json({ ok: true, info });
  } catch (err) {
    return res.status(err.status || 500).json({
      ok: false,
      error: err.message || 'Unable to update storefront contact info.'
    });
  }
});

module.exports = router;
