const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

// Load backend/.env first, then root .env.local and root .env as fallbacks for local development
const backendEnvPath = path.resolve(__dirname, '../../.env');
const rootEnvLocalPath = path.resolve(__dirname, '../../../.env.local');
const rootEnvPath = path.resolve(__dirname, '../../../.env');

if (fs.existsSync(backendEnvPath)) {
  dotenv.config({ path: backendEnvPath });
}
if (fs.existsSync(rootEnvLocalPath)) {
  dotenv.config({ path: rootEnvLocalPath, override: false });
}
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, override: false });
}

function splitOrigins(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const env = {
  port: Number(process.env.PORT) || 4000,
  nodeEnv: process.env.NODE_ENV || 'development',

  supabaseUrl: (process.env.SUPABASE_URL || '').trim(),
  supabaseJwksUrl: (
    process.env.SUPABASE_JWKS_URL ||
    (process.env.SUPABASE_URL
      ? `${process.env.SUPABASE_URL.trim().replace(/\/+$/, '')}/auth/v1/.well-known/jwks.json`
      : '')
  ).trim(),
  supabaseAnonKey: (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim(),
  supabaseServiceRoleKey: (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY ||
    ''
  ).trim(),

  googleClientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
  googleClientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
  googleRefreshToken: (process.env.GOOGLE_REFRESH_TOKEN || '').trim(),
  googleDriveRootFolderId: (process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '').trim(),
  googlePickerApiKey: (process.env.GOOGLE_PICKER_API_KEY || '').trim(),

  adminEmail: (process.env.ADMIN_EMAIL || '').trim(),

  emailProvider: (process.env.EMAIL_PROVIDER || 'gmail_api').trim().toLowerCase(),
  emailFromName: (process.env.EMAIL_FROM_NAME || 'SVL Machines Quotation Desk').trim(),
  emailClientId: (process.env.EMAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || '').trim(),
  emailClientSecret: (process.env.EMAIL_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || '').trim(),
  emailRefreshToken: (process.env.EMAIL_REFRESH_TOKEN || process.env.GOOGLE_REFRESH_TOKEN || '').trim(),
  emailSmtpUser: (process.env.EMAIL_SMTP_USER || '').trim(),
  emailSmtpAppPassword: (process.env.EMAIL_SMTP_APP_PASSWORD || '').trim(),

  allowedOrigins: [
    ...splitOrigins(process.env.FRONTEND_URL),
    ...splitOrigins(process.env.ADMIN_FRONTEND_URL)
  ],
  customerSiteUrl: (
    process.env.CUSTOMER_SITE_URL ||
    splitOrigins(process.env.FRONTEND_URL).find(
      (u) => !u.includes('localhost') && !u.includes('127.0.0.1') && !u.includes('://www.')
    ) ||
    splitOrigins(process.env.FRONTEND_URL).find(
      (u) => !u.includes('localhost') && !u.includes('127.0.0.1')
    ) ||
    'https://svlmachines.com'
  ).replace(/\/+$/, ''),

  captchaProvider: (process.env.CAPTCHA_PROVIDER || 'none').trim().toLowerCase(),
  captchaSecretKey: (process.env.CAPTCHA_SECRET_KEY || '').trim(),
  backendPublicUrl: (process.env.BACKEND_PUBLIC_URL || '').trim().replace(/\/+$/, ''),

  scratchAdminUsername: (process.env.SCRATCH_ADMIN_USERNAME || '').trim(),
  scratchAdminPassword: process.env.SCRATCH_ADMIN_PASSWORD || '',
  maintenanceTokenSecret: (process.env.MAINTENANCE_TOKEN_SECRET || '').trim()
};

function getIntegrationStatus() {
  const supabaseConfigured = Boolean(env.supabaseUrl && env.supabaseServiceRoleKey);
  const driveConfigured = Boolean(
    env.googleClientId && env.googleClientSecret && env.googleRefreshToken
  );
  const emailConfigured = Boolean(
    env.adminEmail &&
      ((env.emailProvider === 'gmail_api' &&
        env.emailClientId &&
        env.emailClientSecret &&
        env.emailRefreshToken) ||
        (env.emailProvider === 'gmail_smtp' &&
          env.emailSmtpUser &&
          env.emailSmtpAppPassword))
  );

  return {
    supabaseConfigured,
    driveConfigured,
    pickerConfigured: Boolean(env.googleClientId && env.googlePickerApiKey),
    emailConfigured,
    emailProvider: env.emailProvider
  };
}

function validateStartupEnv(logger) {
  const status = getIntegrationStatus();
  if (!status.supabaseConfigured) {
    logger.warn('startup_config_incomplete', {
      missing: ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].filter(
        (k) => !(k === 'SUPABASE_URL' ? env.supabaseUrl : env.supabaseServiceRoleKey)
      )
    });
  }
  if (!status.driveConfigured) {
    logger.warn('drive_config_incomplete', {
      message: 'Google Drive OAuth credentials are not fully configured; Drive uploads/listing will report unavailable until configured.'
    });
  }
  if (!status.emailConfigured) {
    logger.warn('email_config_incomplete', {
      provider: env.emailProvider,
      message: 'Email delivery credentials or ADMIN_EMAIL are not configured; quotation emails will be marked failed and queued for retry.'
    });
  }
  return status;
}

module.exports = {
  env,
  getIntegrationStatus,
  validateStartupEnv
};
