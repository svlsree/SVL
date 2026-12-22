const express = require('express');
const { z } = require('zod');
const { getSupabaseAdmin, requireAdmin } = require('../lib/supabase');
const { safeDeleteDriveFile, buildPublicImageUrl, renameDriveFile } = require('../services/driveService');
const { invalidateSitemapCache } = require('../services/sitemapService');
const logger = require('../lib/logger');

const router = express.Router();

const updateProfileSchema = z.object({
  slot: z.coerce.number().int().min(1).max(3),
  pill: z.string().trim().min(1).max(80).optional(),
  pillIcon: z.string().trim().max(80).optional(),
  isDirector: z.boolean().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  designation: z.string().trim().max(240).optional(),
  description: z.string().trim().max(1500).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
  googleDriveFileId: z.string().trim().max(160).nullable().optional(),
  imageUrl: z.string().trim().max(1000).optional(),
  displayOrder: z.coerce.number().int().min(1).max(10).optional(),
  isActive: z.boolean().optional()
});

function formatProfile(row) {
  return {
    id: row.id,
    slot: row.slot,
    profileType: row.profile_type,
    pill: row.pill,
    pillIcon: row.pill_icon,
    isDirector: Boolean(row.is_director),
    name: row.name,
    designation: row.designation || '',
    description: row.description || '',
    tags: Array.isArray(row.tags) ? row.tags : [],
    googleDriveFileId: row.google_drive_file_id || null,
    driveFolderId: row.drive_folder_id || null,
    image: row.google_drive_file_id
      ? buildPublicImageUrl(row.google_drive_file_id)
      : row.image_url || '',
    imageUrl: row.google_drive_file_id
      ? buildPublicImageUrl(row.google_drive_file_id)
      : row.image_url || '',
    displayOrder: row.display_order,
    isActive: row.is_active,
    updatedAt: row.updated_at
  };
}

router.get('/', async (_req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const { data, error } = await sb
    .from('leadership_profiles')
    .select('*')
    .eq('is_active', true)
    .order('display_order', { ascending: true })
    .order('slot', { ascending: true });

  if (error) {
    logger.error('leadership_list_failed', { message: error.message });
    return res.status(500).json({ ok: false, error: 'Failed to load leadership profiles.' });
  }

  res.json({
    ok: true,
    profiles: (data || []).map(formatProfile)
  });
});

async function handleUpdateLeadership(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const payload = { ...req.body };
  if (req.params.slot !== undefined) {
    payload.slot = req.params.slot;
  }

  const parsed = updateProfileSchema.safeParse(payload);
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Invalid leadership profile payload.'
    });
  }

  const v = parsed.data;
  const { data: existing, error: fetchErr } = await sb
    .from('leadership_profiles')
    .select('*')
    .eq('slot', v.slot)
    .maybeSingle();

  if (fetchErr || !existing) {
    return res.status(404).json({ ok: false, error: `Leadership profile slot ${v.slot} not found.` });
  }

  const nextDriveFileId =
    v.googleDriveFileId !== undefined ? v.googleDriveFileId : existing.google_drive_file_id;
  const nextImageUrl =
    v.googleDriveFileId === null
      ? (v.imageUrl ?? '')
      : v.googleDriveFileId
        ? buildPublicImageUrl(v.googleDriveFileId)
        : v.imageUrl !== undefined
          ? v.imageUrl
          : existing.image_url;

  const updates = {
    ...(v.pill !== undefined ? { pill: v.pill } : {}),
    ...(v.pillIcon !== undefined ? { pill_icon: v.pillIcon } : {}),
    ...(v.isDirector !== undefined ? { is_director: v.isDirector } : {}),
    ...(v.name !== undefined ? { name: v.name } : {}),
    ...(v.designation !== undefined ? { designation: v.designation } : {}),
    ...(v.description !== undefined ? { description: v.description } : {}),
    ...(v.tags !== undefined ? { tags: v.tags } : {}),
    ...(v.displayOrder !== undefined ? { display_order: v.displayOrder } : {}),
    ...(v.isActive !== undefined ? { is_active: v.isActive } : {}),
    google_drive_file_id: nextDriveFileId,
    image_url: nextImageUrl
  };

  const { data: updated, error: updateErr } = await sb
    .from('leadership_profiles')
    .update(updates)
    .eq('slot', v.slot)
    .select()
    .single();

  if (updateErr) {
    logger.error('leadership_update_failed', { slot: v.slot, message: updateErr.message });
    return res.status(500).json({ ok: false, error: 'Failed to update leadership profile.' });
  }

  let driveCleanup = null;
  if (
    existing.google_drive_file_id &&
    existing.google_drive_file_id !== updated.google_drive_file_id
  ) {
    driveCleanup = await safeDeleteDriveFile(existing.google_drive_file_id, {
      leadershipSlot: v.slot
    });
  }

  if (
    updated.google_drive_file_id &&
    (existing.name !== updated.name || existing.google_drive_file_id !== updated.google_drive_file_id)
  ) {
    await renameDriveFile(updated.google_drive_file_id, updated.name || `leadership-slot-${v.slot}`);
  }

  invalidateSitemapCache();

  res.json({
    ok: true,
    profile: formatProfile(updated),
    driveCleanup
  });
}

router.put('/update', requireAdmin, handleUpdateLeadership);
router.patch('/:slot', requireAdmin, handleUpdateLeadership);

module.exports = router;
