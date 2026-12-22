const express = require('express');
const multer = require('multer');
const { getIntegrationStatus } = require('../config/env');
const { getSupabaseAdmin, requireAdmin } = require('../lib/supabase');
const {
  ensureFolderHierarchy,
  getShortLivedPickerToken,
  listDriveImages,
  registerPickerSelection,
  safeDeleteDriveFile,
  streamApprovedDriveImage,
  uploadImageToDrive
} = require('../services/driveService');
const logger = require('../lib/logger');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10 MB per image
  },
  fileFilter: (_req, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mime)) {
      cb(null, true);
    } else {
      cb(new Error('Only JPG, JPEG, PNG, and WebP images are allowed.'));
    }
  }
});

router.get('/status', requireAdmin, async (_req, res) => {
  const status = getIntegrationStatus();
  let folderMap = null;
  let error = null;

  if (status.driveConfigured) {
    try {
      folderMap = await ensureFolderHierarchy();
    } catch (err) {
      error = err.message;
    }
  }

  res.json({
    ok: true,
    driveConfigured: status.driveConfigured,
    pickerConfigured: status.pickerConfigured,
    connected: Boolean(folderMap && !error),
    error,
    folderMap
  });
});

router.get('/folders', requireAdmin, async (_req, res) => {
  try {
    const folderMap = await ensureFolderHierarchy();
    res.json({ ok: true, folderMap });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.post('/folders/sync', requireAdmin, async (_req, res) => {
  try {
    const folderMap = await ensureFolderHierarchy();
    res.json({ ok: true, folderMap });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.get('/picker-token', requireAdmin, async (_req, res) => {
  try {
    const tokenInfo = await getShortLivedPickerToken();
    const folderMap = await ensureFolderHierarchy();
    res.json({
      ok: true,
      accessToken: tokenInfo.accessToken,
      pickerApiKey: tokenInfo.pickerApiKey,
      clientId: tokenInfo.clientId,
      rootFolderId: folderMap.root,
      folderMap
    });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.post('/picker/select', requireAdmin, async (req, res) => {
  try {
    const asset = await registerPickerSelection({
      fileId: req.body?.fileId,
      folderKey: req.body?.folderKey || 'picker_selected'
    });
    res.json({ ok: true, asset });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.post('/upload', requireAdmin, (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ ok: false, error: err.message || 'Invalid image upload.' });
    }
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'Image file ("image") is required.' });
    }

    const categorySlug = String(req.body?.categorySlug || '').trim();
    const folderKey = String(req.body?.folderKey || '').trim();
    const productFolderName = String(req.body?.productFolderName || '').trim();
    const customName = String(req.body?.productName || req.body?.assetName || '').trim();
    let categoryName = String(req.body?.categoryName || '').trim();

    if (categorySlug && !categoryName) {
      const sb = getSupabaseAdmin();
      if (sb) {
        const { data: cat } = await sb
          .from('categories')
          .select('drive_folder_name, name')
          .eq('slug', categorySlug)
          .maybeSingle();
        if (cat) categoryName = cat.drive_folder_name || cat.name;
      }
    }

    const uploaded = await uploadImageToDrive({
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      folderKey,
      categorySlug,
      categoryName,
      productFolderName,
      customName
    });

    res.status(201).json({ ok: true, asset: uploaded });
  } catch (err) {
    logger.error('drive_upload_error', { message: err.message });
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

router.get('/images', requireAdmin, async (req, res) => {
  try {
    const result = await listDriveImages({
      folderId: req.query.folderId ? String(req.query.folderId) : undefined,
      folderKey: req.query.folderKey ? String(req.query.folderKey) : undefined,
      categorySlug: req.query.categorySlug ? String(req.query.categorySlug) : undefined,
      query: req.query.query ? String(req.query.query) : undefined,
      pageToken: req.query.pageToken ? String(req.query.pageToken) : undefined
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.status || 500).json({ ok: false, error: err.message });
  }
});

// Public image delivery endpoint for approved SVL media library files
async function handlePublicImageStream(req, res) {
  try {
    await streamApprovedDriveImage(req.params.fileId, req, res, {
      inlineFileName: req.params.seoFileName || ''
    });
  } catch (err) {
    logger.error('drive_stream_failed', { fileId: req.params.fileId, message: err.message });
    if (!res.headersSent) {
      res.status(err.status || 500).json({ ok: false, error: 'Image could not be loaded.' });
    }
  }
}

router.get('/images/products/:fileId/:seoFileName', handlePublicImageStream);
router.get('/images/products/:fileId', handlePublicImageStream);
router.get('/images/:fileId', handlePublicImageStream);

const seoImagesRouter = express.Router();
seoImagesRouter.get('/products/:fileId/:seoFileName', handlePublicImageStream);
seoImagesRouter.get('/products/:fileId', handlePublicImageStream);

router.delete('/delete/:fileId', requireAdmin, async (req, res) => {
  try {
    const result = await safeDeleteDriveFile(req.params.fileId);
    res.status(result.reason === 'still_referenced' ? 409 : 200).json({
      ok: Boolean(result.deleted),
      ...result
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

router.seoImagesRouter = seoImagesRouter;
module.exports = router;
