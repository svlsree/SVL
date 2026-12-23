const crypto = require('node:crypto');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { env } = require('../config/env');
const { getSupabaseAdmin, requireAdmin } = require('../lib/supabase');
const { sendQuotationNotification } = require('../services/emailService');
const { queueSyncOperation } = require('../services/driveService');
const logger = require('../lib/logger');

const router = express.Router();

const quoteSubmitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    ok: false,
    error: 'Too many quotation requests from this network. Please wait a few minutes or call our inquiry desk.'
  }
});

const submitQuoteSchema = z.object({
  source: z.string().trim().max(120).optional(),
  customerName: z.string().trim().min(2, 'Full name is required.').max(140),
  companyName: z.string().trim().max(160).optional().default(''),
  email: z.string().trim().email('Valid email address is required.').max(160),
  phone: z.string().trim().min(6, 'Valid phone number is required.').max(40),
  location: z.string().trim().max(160).optional().default(''),
  productCategorySlug: z.string().trim().max(120).optional().default(''),
  productCategory: z.string().trim().max(200).optional().default(''),
  productId: z.union([z.number(), z.string()]).optional(),
  productSlug: z.string().trim().max(200).optional().default(''),
  productName: z.string().trim().max(240).optional().default(''),
  productImage: z.string().trim().max(1000).optional().default(''),
  productUrl: z.string().trim().max(1000).optional().default(''),
  description: z.string().trim().max(4000).optional().default(''),
  message: z.string().trim().max(4000).optional().default(''),
  idempotencyKey: z.string().trim().max(128).optional(),
  captchaToken: z.string().trim().max(4096).optional(),
  website_hp: z.string().max(200).optional()
});

const updateQuoteSchema = z.object({
  status: z.enum(['New', 'In Review', 'Quoted', 'Closed']).optional(),
  adminNote: z.string().trim().min(1).max(2000).optional(),
  author: z.string().trim().max(120).optional()
});

async function verifyCaptchaIfConfigured(token, remoteIp) {
  if (!env.captchaProvider || env.captchaProvider === 'none' || !env.captchaSecretKey) {
    return { ok: true };
  }
  if (!token) {
    return { ok: false, error: 'Please complete the verification challenge before submitting.' };
  }

  try {
    const endpoint =
      env.captchaProvider === 'turnstile'
        ? 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
        : 'https://www.google.com/recaptcha/api/siteverify';

    const form = new URLSearchParams({
      secret: env.captchaSecretKey,
      response: token,
      ...(remoteIp ? { remoteip: remoteIp } : {})
    });

    const resp = await fetch(endpoint, {
      method: 'POST',
      body: form
    });
    const json = await resp.json();
    if (!json?.success) {
      return { ok: false, error: 'Verification challenge failed. Please try again.' };
    }
    return { ok: true };
  } catch (err) {
    logger.error('captcha_verification_error', { message: err.message });
    return { ok: false, error: 'Could not verify anti-spam challenge.' };
  }
}

function formatQuoteRow(row) {
  return {
    id: row.request_code,
    dbId: row.id,
    requestCode: row.request_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    source: row.source,
    status: row.status,
    customerName: row.customer_name,
    companyName: row.company_name,
    company: row.company_name,
    email: row.email,
    phone: row.phone,
    location: row.location,
    productCategorySlug: row.category_slug,
    productCategory: row.category_title,
    productId: row.product_slug || (row.product_id ? String(row.product_id) : ''),
    productName: row.product,
    productImage: row.product_image,
    productUrl: row.product_url,
    description: row.message,
    message: row.message,
    messages: Array.isArray(row.messages) ? row.messages : [],
    emailStatus: row.email_status,
    emailError: row.email_error,
    emailAttempts: row.email_attempts,
    emailSentAt: row.email_sent_at
  };
}

router.post('/submit', quoteSubmitLimiter, async (req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) {
    return res.status(503).json({ ok: false, error: 'Quotation service is temporarily unavailable.' });
  }

  const parsed = submitQuoteSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Please check the quotation form fields.'
    });
  }

  const v = parsed.data;

  // Honeypot spam trap: bots fill hidden fields; return generic 202 without sending email
  if (v.website_hp && v.website_hp.trim().length > 0) {
    return res.status(202).json({
      ok: true,
      requestCode: 'REQ-RECEIVED',
      message: 'Quotation request received.'
    });
  }

  const captchaCheck = await verifyCaptchaIfConfigured(v.captchaToken, req.ip);
  if (!captchaCheck.ok) {
    return res.status(400).json({ ok: false, error: captchaCheck.error });
  }

  const messageText = v.message || v.description || '';
  const requestedProduct = v.productName || v.productCategory || 'General Machinery Inquiry';

  const idempotencyKey =
    (req.headers['x-idempotency-key'] ? String(req.headers['x-idempotency-key']).trim() : '') ||
    v.idempotencyKey ||
    crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          email: v.email.toLowerCase(),
          phone: v.phone,
          product: requestedProduct,
          message: messageText,
          bucket: Math.floor(Date.now() / 60000)
        })
      )
      .digest('hex');

  // Prevent duplicate email notifications when the same request is retried
  const { data: existingQuote } = await sb
    .from('quotation_requests')
    .select('*')
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();

  if (existingQuote) {
    return res.status(200).json({
      ok: true,
      deduplicated: true,
      requestCode: existingQuote.request_code,
      emailStatus: existingQuote.email_status,
      message: 'Quotation request has already been recorded.'
    });
  }

  // Resolve optional category/product FKs cleanly
  let categoryId = null;
  let categorySlug = v.productCategorySlug || '';
  let categoryTitle = v.productCategory || '';

  if (categorySlug) {
    const { data: catRow } = await sb
      .from('categories')
      .select('id, slug, name')
      .eq('slug', categorySlug)
      .maybeSingle();
    if (catRow) {
      categoryId = catRow.id;
      categorySlug = catRow.slug;
      categoryTitle = categoryTitle || catRow.name;
    }
  }

  let productId = null;
  let productSlug = v.productSlug || (typeof v.productId === 'string' ? v.productId : '');
  if (productSlug) {
    const { data: prodRow } = await sb
      .from('products')
      .select('id, slug, title, category_id')
      .eq('slug', productSlug)
      .maybeSingle();
    if (prodRow) {
      productId = prodRow.id;
      productSlug = prodRow.slug;
      if (!categoryId && prodRow.category_id) categoryId = prodRow.category_id;
    }
  } else if (typeof v.productId === 'number') {
    productId = v.productId;
  }

  const now = new Date();
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomInt(1000, 9999);
  const requestCode = `REQ-${stamp}-${rand}`;

  const initialMessages = [
    {
      id: `msg-${Date.now()}`,
      sender: 'customer',
      author: v.customerName,
      text: messageText || `Requested quote for ${requestedProduct}`,
      timestamp: now.toISOString()
    }
  ];

  const rawProductUrl = String(v.productUrl || '').trim();
  const cleanRelUrl = rawProductUrl.replace(/^\/+/, '').replace(/^product\.html(\?|$)/i, 'product$1');
  const normalizedProductUrl = /^https?:\/\//i.test(rawProductUrl)
    ? rawProductUrl.replace(/\/product\.html(\?|$)/i, '/product$1')
    : cleanRelUrl.startsWith('product')
      ? `${env.customerSiteUrl}/${cleanRelUrl}`
      : productSlug && categorySlug
        ? `${env.customerSiteUrl}/product?cat=${encodeURIComponent(categorySlug)}&id=${encodeURIComponent(productSlug)}`
        : rawProductUrl;

  const { data: inserted, error: insertErr } = await sb
    .from('quotation_requests')
    .insert({
      request_code: requestCode,
      source: v.source || 'Website Quote Form',
      customer_name: v.customerName,
      company_name: v.companyName || '',
      email: v.email,
      phone: v.phone,
      location: v.location || '',
      category_id: categoryId,
      category_slug: categorySlug,
      category_title: categoryTitle,
      product_id: productId,
      product_slug: productSlug,
      product: requestedProduct,
      product_image: v.productImage || '',
      product_url: normalizedProductUrl,
      message: messageText,
      messages: initialMessages,
      status: 'New',
      email_status: 'pending',
      email_attempts: 0,
      idempotency_key: idempotencyKey
    })
    .select()
    .single();

  if (insertErr || !inserted) {
    logger.error('quotation_insert_failed', { message: insertErr?.message });
    return res.status(500).json({ ok: false, error: 'Failed to save quotation request.' });
  }

  // Send notification to ADMIN_EMAIL (server-side only; never expose ADMIN_EMAIL in response)
  const emailResult = await sendQuotationNotification(inserted);
  const nextEmailStatus = emailResult.sent ? 'sent' : 'failed';

  await sb
    .from('quotation_requests')
    .update({
      email_status: nextEmailStatus,
      email_attempts: 1,
      email_error: emailResult.sent ? null : emailResult.error,
      email_sent_at: emailResult.sent ? new Date().toISOString() : null
    })
    .eq('id', inserted.id);

  if (!emailResult.sent) {
    await queueSyncOperation(
      'retry_quote_email',
      String(inserted.id),
      { requestCode: inserted.request_code },
      emailResult.error
    );
  }

  return res.status(201).json({
    ok: true,
    requestCode: inserted.request_code,
    emailStatus: nextEmailStatus,
    message: 'Quotation request submitted successfully. Our engineering desk will respond shortly.'
  });
});

function matchesSearchQuery(row, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const noteTexts = Array.isArray(row.messages)
    ? row.messages.map((m) => m?.text || '').join(' ')
    : '';
  const hay = `${row.requestCode} ${row.customerName} ${row.companyName} ${row.email} ${row.phone} ${row.location} ${row.productName} ${row.productCategory} ${row.source} ${row.status} ${row.message} ${noteTexts}`.toLowerCase();
  if (hay.includes(q)) return true;

  const qDigits = q.replace(/\D+/g, '');
  if (qDigits.length >= 3) {
    const phoneDigits = String(row.phone || '').replace(/\D+/g, '');
    if (phoneDigits.includes(qDigits)) return true;
  }
  return false;
}

router.get('/', requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const { status, categorySlug, source, search } = req.query;
  const pageSize = 1000;
  let offset = 0;
  const allRows = [];

  while (true) {
    let query = sb
      .from('quotation_requests')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + pageSize - 1);

    if (status && status !== 'all') query = query.eq('status', String(status));
    if (categorySlug && categorySlug !== 'all') query = query.eq('category_slug', String(categorySlug));
    if (source && source !== 'all') query = query.eq('source', String(source));

    const { data, error } = await query;
    if (error) {
      logger.error('quotations_list_failed', { message: error.message });
      return res.status(500).json({ ok: false, error: 'Failed to load quotation requests.' });
    }
    if (!Array.isArray(data) || !data.length) break;
    allRows.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }

  let rows = allRows.map(formatQuoteRow);
  if (search && String(search).trim()) {
    rows = rows.filter((r) => matchesSearchQuery(r, search));
  }

  res.json({ ok: true, requests: rows });
});

async function findQuotationByParam(sb, idOrCode) {
  const isNumeric = /^\d+$/.test(String(idOrCode));
  const col = isNumeric ? 'id' : 'request_code';
  const val = isNumeric ? Number(idOrCode) : String(idOrCode);
  return sb.from('quotation_requests').select('*').eq(col, val).maybeSingle();
}

router.patch('/:id', requireAdmin, async (req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const parsed = updateQuoteSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: 'Invalid quotation update payload.' });
  }

  const { data: existing, error: findErr } = await findQuotationByParam(sb, req.params.id);
  if (findErr || !existing) {
    return res.status(404).json({ ok: false, error: 'Quotation request not found.' });
  }

  const v = parsed.data;
  const nextMessages = Array.isArray(existing.messages) ? [...existing.messages] : [];
  if (v.adminNote) {
    nextMessages.push({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      sender: 'admin',
      author: v.author || req.admin.email || 'SVL Admin',
      text: v.adminNote,
      timestamp: new Date().toISOString()
    });
  }

  const { data: updated, error: updateErr } = await sb
    .from('quotation_requests')
    .update({
      ...(v.status ? { status: v.status } : {}),
      messages: nextMessages
    })
    .eq('id', existing.id)
    .select()
    .single();

  if (updateErr) {
    return res.status(500).json({ ok: false, error: 'Failed to update quotation request.' });
  }

  res.json({ ok: true, request: formatQuoteRow(updated) });
});

router.post('/:id/retry-email', requireAdmin, async (req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const { data: existing, error: findErr } = await findQuotationByParam(sb, req.params.id);
  if (findErr || !existing) {
    return res.status(404).json({ ok: false, error: 'Quotation request not found.' });
  }

  if (existing.email_status === 'sent' && req.body?.force !== true) {
    return res.json({
      ok: true,
      alreadySent: true,
      request: formatQuoteRow(existing)
    });
  }

  const result = await sendQuotationNotification(existing);
  const { data: updated } = await sb
    .from('quotation_requests')
    .update({
      email_status: result.sent ? 'sent' : 'failed',
      email_attempts: Number(existing.email_attempts || 0) + 1,
      email_error: result.sent ? null : result.error,
      email_sent_at: result.sent ? new Date().toISOString() : existing.email_sent_at
    })
    .eq('id', existing.id)
    .select()
    .single();

  if (result.sent) {
    await sb
      .from('drive_sync_operations')
      .update({ status: 'completed', last_error: null })
      .eq('operation_type', 'retry_quote_email')
      .eq('target_id', String(existing.id));
  }

  res.status(result.sent ? 200 : 502).json({
    ok: result.sent,
    error: result.sent ? undefined : result.error,
    request: formatQuoteRow(updated || existing)
  });
});

const bulkDeleteQuotesSchema = z.object({
  ids: z.array(z.union([z.number().int().positive(), z.string().trim().min(1).max(80)])).min(1).max(500)
});

async function handleBulkDeleteQuotations(req, res) {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const parsed = bulkDeleteQuotesSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({
      ok: false,
      error: parsed.error.issues[0]?.message || 'Select at least one quotation request to delete.'
    });
  }

  const numericIds = [];
  const requestCodes = [];
  for (const rawKey of parsed.data.ids) {
    if (typeof rawKey === 'number' || /^\d+$/.test(String(rawKey))) {
      numericIds.push(Number(rawKey));
    } else {
      requestCodes.push(String(rawKey).trim());
    }
  }

  const targetIds = new Set();
  const deletedCodes = [];

  if (numericIds.length) {
    const { data: rowsById, error } = await sb
      .from('quotation_requests')
      .select('id, request_code')
      .in('id', numericIds);
    if (error) {
      logger.error('quotations_bulk_lookup_failed', { message: error.message });
      return res.status(500).json({ ok: false, error: 'Failed to look up quotation requests.' });
    }
    for (const r of rowsById || []) {
      if (!targetIds.has(r.id)) {
        targetIds.add(r.id);
        deletedCodes.push(r.request_code);
      }
    }
  }

  if (requestCodes.length) {
    const { data: rowsByCode, error } = await sb
      .from('quotation_requests')
      .select('id, request_code')
      .in('request_code', requestCodes);
    if (error) {
      logger.error('quotations_bulk_code_lookup_failed', { message: error.message });
      return res.status(500).json({ ok: false, error: 'Failed to look up quotation requests.' });
    }
    for (const r of rowsByCode || []) {
      if (!targetIds.has(r.id)) {
        targetIds.add(r.id);
        deletedCodes.push(r.request_code);
      }
    }
  }

  const idsToDelete = Array.from(targetIds);
  if (!idsToDelete.length) {
    return res.status(404).json({ ok: false, error: 'No matching quotation requests found.' });
  }

  const CHUNK_SIZE = 100;
  for (let i = 0; i < idsToDelete.length; i += CHUNK_SIZE) {
    const slice = idsToDelete.slice(i, i + CHUNK_SIZE);
    const { error: delErr } = await sb
      .from('quotation_requests')
      .delete()
      .in('id', slice);
    if (delErr) {
      logger.error('quotations_bulk_delete_failed', { message: delErr.message });
      return res.status(500).json({ ok: false, error: 'Failed to delete selected quotation requests.' });
    }
  }

  logger.info('quotations_bulk_deleted', { count: idsToDelete.length, admin: req.admin?.email || 'admin' });
  return res.json({
    ok: true,
    deletedCount: idsToDelete.length,
    deletedIds: deletedCodes
  });
}

router.post('/bulk-delete', requireAdmin, handleBulkDeleteQuotations);
router.delete('/', requireAdmin, handleBulkDeleteQuotations);

router.delete('/:id', requireAdmin, async (req, res) => {
  const sb = getSupabaseAdmin();
  if (!sb) return res.status(503).json({ ok: false, error: 'Catalog database service is temporarily unavailable.' });

  const { data: existing } = await findQuotationByParam(sb, req.params.id);
  if (!existing) {
    return res.status(404).json({ ok: false, error: 'Quotation request not found.' });
  }

  const { error } = await sb.from('quotation_requests').delete().eq('id', existing.id);
  if (error) {
    return res.status(500).json({ ok: false, error: 'Failed to delete quotation request.' });
  }

  res.json({ ok: true, deletedId: existing.request_code });
});

module.exports = router;
