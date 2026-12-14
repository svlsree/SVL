const express = require('express');
const { z } = require('zod');
const { getIntegrationStatus } = require('../config/env');
const { getSupabaseAdmin, requireAdmin } = require('../lib/supabase');
const {
  buildPublicImageUrl,
  safeDeleteDriveFile
} = require('../services/driveService');
const { sendQuotationNotification } = require('../services/emailService');
const logger = require('../lib/logger');

const router = express.Router();

router.get('/dashboard', requireAdmin, async (_req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const [
    catCountRes,
    prodCountRes,
    draftCountRes,
    assetCountRes,
    profCountRes,
    quoteCountRes,
    pendingOpsRes,
    recentProductsRes,
    recentQuotesRes
  ] = await Promise.all([
    sb.from('categories').select('id', { count: 'exact', head: true }),
    sb.from('products').select('id', { count: 'exact', head: true }),
    sb.from('products').select('id', { count: 'exact', head: true }).eq('status', 'draft'),
    sb.from('drive_assets').select('id', { count: 'exact', head: true }),
    sb.from('leadership_profiles').select('id', { count: 'exact', head: true }),
    sb.from('quotation_requests').select('id', { count: 'exact', head: true }),
    sb.from('drive_sync_operations').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    sb.from('products').select('id, slug, title, status, updated_at').order('updated_at', { ascending: false }).limit(5),
    sb.from('quotation_requests').select('request_code, customer_name, product, status, email_status, created_at').order('created_at', { ascending: false }).limit(5)
  ]);

  const status = getIntegrationStatus();

  res.json({
    ok: true,
    metrics: {
      totalCategories: catCountRes.count || 0,
      totalProducts: prodCountRes.count || 0,
      draftProducts: draftCountRes.count || 0,
      totalDriveImages: assetCountRes.count || 0,
      leadershipProfiles: profCountRes.count || 0,
      totalQuotations: quoteCountRes.count || 0,
      pendingSyncOperations: pendingOpsRes.count || 0
    },
    recentUpdates: {
      products: recentProductsRes.data || [],
      quotations: recentQuotesRes.data || []
    },
    integrations: {
      supabase: 'connected',
      googleDrive: status.driveConfigured ? 'configured' : 'not_configured',
      googlePicker: status.pickerConfigured ? 'configured' : 'not_configured',
      email: status.emailConfigured ? `configured (${status.emailProvider})` : 'not_configured',
      backend: 'online'
    }
  });
});

router.get('/sync-operations', requireAdmin, async (_req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const { data, error } = await sb
    .from('drive_sync_operations')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) return res.status(500).json({ ok: false, error: error.message });
  res.json({ ok: true, operations: data || [] });
});

router.post('/reconcile', requireAdmin, async (_req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const { data: pending } = await sb
    .from('drive_sync_operations')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(25);

  const summary = { processed: 0, succeeded: 0, failed: 0 };

  for (const op of pending || []) {
    summary.processed += 1;
    try {
      if (op.operation_type === 'delete_drive_file' || op.operation_type === 'cleanup_orphan') {
        const resDel = await safeDeleteDriveFile(op.target_id, op.payload?.exclude || {});
        if (resDel.deleted || resDel.reason === 'still_referenced') {
          await sb
            .from('drive_sync_operations')
            .update({ status: 'completed', last_error: null, attempts: op.attempts + 1 })
            .eq('id', op.id);
          summary.succeeded += 1;
        } else {
          await sb
            .from('drive_sync_operations')
            .update({
              attempts: op.attempts + 1,
              last_error: resDel.error || resDel.reason
            })
            .eq('id', op.id);
          summary.failed += 1;
        }
      } else if (op.operation_type === 'retry_quote_email') {
        const { data: quote } = await sb
          .from('quotation_requests')
          .select('*')
          .eq('id', Number(op.target_id))
          .maybeSingle();

        if (!quote || quote.email_status === 'sent') {
          await sb.from('drive_sync_operations').update({ status: 'completed' }).eq('id', op.id);
          summary.succeeded += 1;
          continue;
        }

        const emailRes = await sendQuotationNotification(quote);
        if (emailRes.sent) {
          await sb
            .from('quotation_requests')
            .update({
              email_status: 'sent',
              email_attempts: Number(quote.email_attempts || 0) + 1,
              email_error: null,
              email_sent_at: new Date().toISOString()
            })
            .eq('id', quote.id);
          await sb.from('drive_sync_operations').update({ status: 'completed', last_error: null }).eq('id', op.id);
          summary.succeeded += 1;
        } else {
          await sb
            .from('drive_sync_operations')
            .update({ attempts: op.attempts + 1, last_error: emailRes.error })
            .eq('id', op.id);
          summary.failed += 1;
        }
      }
    } catch (err) {
      logger.error('reconcile_op_failed', { id: op.id, message: err.message });
      summary.failed += 1;
    }
  }

  res.json({ ok: true, summary });
});

// Website Gallery CRUD
const gallerySchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional().default(''),
  categoryId: z.coerce.number().int().positive().nullable().optional(),
  googleDriveFileId: z.string().trim().min(5).max(160),
  displayOrder: z.coerce.number().int().min(0).max(9999).optional().default(0)
});

router.get('/gallery', requireAdmin, async (_req, res) => {
  const sb = getSupabaseAdmin();
  const { data, error } = await sb
    .from('gallery_images')
    .select('*')
    .order('display_order', { ascending: true })
    .order('id', { ascending: false });
  if (error) return res.status(500).json({ ok: false, error: error.message });
  res.json({ ok: true, items: data || [] });
});

router.post('/gallery', requireAdmin, async (req, res) => {
  const sb = getSupabaseAdmin();
  const parsed = gallerySchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid gallery item.' });
  }
  const v = parsed.data;
  const { data, error } = await sb
    .from('gallery_images')
    .insert({
      title: v.title,
      description: v.description,
      category_id: v.categoryId ?? null,
      google_drive_file_id: v.googleDriveFileId,
      image_url: buildPublicImageUrl(v.googleDriveFileId),
      folder_key: 'website_gallery',
      display_order: v.displayOrder,
      is_active: true
    })
    .select()
    .single();
  if (error) return res.status(400).json({ ok: false, error: error.message });
  res.status(201).json({ ok: true, item: data });
});

router.delete('/gallery/:id', requireAdmin, async (req, res) => {
  const sb = getSupabaseAdmin();
  const id = Number(req.params.id);
  const { data: existing } = await sb.from('gallery_images').select('*').eq('id', id).maybeSingle();
  if (!existing) return res.status(404).json({ ok: false, error: 'Gallery item not found.' });

  const { error } = await sb.from('gallery_images').delete().eq('id', id);
  if (error) return res.status(500).json({ ok: false, error: error.message });

  const driveCleanup = await safeDeleteDriveFile(existing.google_drive_file_id, { galleryId: id });
  res.json({ ok: true, driveCleanup });
});

module.exports = router;
