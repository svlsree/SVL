const logger = require('../lib/logger');

const SETTING_KEY_SITE_INFO = 'site_contact_info';

const DEFAULT_SITE_INFO = Object.freeze({
  displayEmail: 'info@svlmachines.com',
  displayPhone: '+91 9019727556'
});

function sanitizeDisplayPhone(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeDisplayEmail(raw) {
  return String(raw || '').trim().toLowerCase();
}

function formatSiteInfo(rawValue, updatedAt = null) {
  const email = sanitizeDisplayEmail(rawValue?.displayEmail) || DEFAULT_SITE_INFO.displayEmail;
  const phone = sanitizeDisplayPhone(rawValue?.displayPhone) || DEFAULT_SITE_INFO.displayPhone;
  return {
    displayEmail: email,
    displayPhone: phone,
    updatedAt: rawValue?.updatedAt || updatedAt || null
  };
}

async function getSiteInfo(sb) {
  if (!sb) {
    return formatSiteInfo(DEFAULT_SITE_INFO);
  }
  const { data, error } = await sb
    .from('content_settings')
    .select('setting_value, updated_at')
    .eq('setting_key', SETTING_KEY_SITE_INFO)
    .maybeSingle();

  if (error) {
    logger.warn('site_info_read_failed', { message: error.message });
    return formatSiteInfo(DEFAULT_SITE_INFO);
  }
  if (!data?.setting_value) {
    return formatSiteInfo(DEFAULT_SITE_INFO);
  }
  return formatSiteInfo(data.setting_value, data.updated_at);
}

async function saveSiteInfo({ displayEmail, displayPhone, updatedBy = 'admin' }, sb) {
  if (!sb) {
    const err = new Error('Catalog database service is temporarily unavailable.');
    err.status = 503;
    throw err;
  }

  const nowIso = new Date().toISOString();
  const settingValue = {
    displayEmail: sanitizeDisplayEmail(displayEmail) || DEFAULT_SITE_INFO.displayEmail,
    displayPhone: sanitizeDisplayPhone(displayPhone) || DEFAULT_SITE_INFO.displayPhone,
    updatedAt: nowIso,
    updatedBy
  };

  const { data, error } = await sb
    .from('content_settings')
    .upsert(
      {
        setting_key: SETTING_KEY_SITE_INFO,
        setting_value: settingValue
      },
      { onConflict: 'setting_key' }
    )
    .select('setting_value, updated_at')
    .single();

  if (error) {
    const err = new Error(error.message || 'Unable to save storefront contact info.');
    err.status = 500;
    throw err;
  }

  return formatSiteInfo(data?.setting_value || settingValue, data?.updated_at || nowIso);
}

module.exports = {
  SETTING_KEY_SITE_INFO,
  DEFAULT_SITE_INFO,
  sanitizeDisplayEmail,
  sanitizeDisplayPhone,
  formatSiteInfo,
  getSiteInfo,
  saveSiteInfo
};
