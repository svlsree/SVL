const crypto = require('node:crypto');
const { env } = require('../config/env');
const { getSupabaseAdmin } = require('../lib/supabase');
const {
  SETTING_KEY_MAINTENANCE,
  SETTING_KEY_SCRATCH_AUTH,
  hashScratchPassword
} = require('../services/maintenanceService');

async function run() {
  const sb = getSupabaseAdmin();
  if (!sb) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in environment.');
  }

  const username = env.scratchAdminUsername || process.argv.find((a) => a.startsWith('--username='))?.slice(11).trim();
  const password = env.scratchAdminPassword || process.argv.find((a) => a.startsWith('--password='))?.slice(11);

  if (!username || !password) {
    throw new Error(
      'Set SCRATCH_ADMIN_USERNAME and SCRATCH_ADMIN_PASSWORD in backend/.env or pass --username=... --password=...'
    );
  }

  const { data: existingAuth } = await sb
    .from('content_settings')
    .select('setting_value')
    .eq('setting_key', SETTING_KEY_SCRATCH_AUTH)
    .maybeSingle();

  const { saltHex, hashHex } = hashScratchPassword(password);
  const tokenSecret =
    env.maintenanceTokenSecret ||
    existingAuth?.setting_value?.tokenSecret ||
    crypto.randomBytes(32).toString('hex');

  const { error: authUpsertErr } = await sb
    .from('content_settings')
    .upsert(
      {
        setting_key: SETTING_KEY_SCRATCH_AUTH,
        setting_value: {
          username,
          passwordSalt: saltHex,
          passwordHash: hashHex,
          tokenSecret,
          updatedAt: new Date().toISOString()
        }
      },
      { onConflict: 'setting_key' }
    );

  if (authUpsertErr) throw authUpsertErr;

  const { data: existingMaint } = await sb
    .from('content_settings')
    .select('setting_value')
    .eq('setting_key', SETTING_KEY_MAINTENANCE)
    .maybeSingle();

  if (!existingMaint) {
    const { error: maintErr } = await sb.from('content_settings').insert({
      setting_key: SETTING_KEY_MAINTENANCE,
      setting_value: {
        enabled: false,
        activatedAt: null,
        maintenanceStartsAt: null,
        noticeDays: 7,
        timerLastHours: 24,
        updatedAt: new Date().toISOString(),
        updatedBy: null
      }
    });
    if (maintErr) throw maintErr;
  }

  process.stdout.write(
    `Configured private scratch maintenance credentials for "${username}" and initialized ${SETTING_KEY_MAINTENANCE}.\n`
  );
}

run().catch((err) => {
  process.stderr.write(`Scratch maintenance setup failed: ${err.message}\n`);
  process.exit(1);
});
