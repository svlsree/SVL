const { getSupabaseAdmin } = require('../lib/supabase');
const { DEFAULT_SITE_INFO, SETTING_KEY_SITE_INFO } = require('../services/siteInfoService');

async function run() {
  const sb = getSupabaseAdmin();
  if (!sb) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.');
  }

  const { error } = await sb.from('content_settings').upsert(
    {
      setting_key: SETTING_KEY_SITE_INFO,
      setting_value: {
        displayEmail: DEFAULT_SITE_INFO.displayEmail,
        displayPhone: DEFAULT_SITE_INFO.displayPhone,
        updatedAt: new Date().toISOString(),
        updatedBy: 'seed'
      }
    },
    { onConflict: 'setting_key' }
  );

  if (error) throw error;
  process.stdout.write(
    `Seeded ${SETTING_KEY_SITE_INFO}: ${DEFAULT_SITE_INFO.displayEmail} | ${DEFAULT_SITE_INFO.displayPhone}\n`
  );
}

run().catch((err) => {
  process.stderr.write(`Site info seed failed: ${err.message}\n`);
  process.exit(1);
});
