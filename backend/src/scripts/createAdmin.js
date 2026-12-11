const { getSupabaseAdmin } = require('../lib/supabase');

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (arg.startsWith('--email=')) out.email = arg.slice('--email='.length).trim();
    if (arg.startsWith('--password=')) out.password = arg.slice('--password='.length);
    if (arg.startsWith('--role=')) out.role = arg.slice('--role='.length).trim();
  }
  return out;
}

async function run() {
  const sb = getSupabaseAdmin();
  if (!sb) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in environment.');
  }

  const args = parseArgs(process.argv.slice(2));
  const email = (args.email || process.env.ADMIN_USER_EMAIL || '').trim().toLowerCase();
  const password = args.password || process.env.ADMIN_USER_PASSWORD || '';
  const role = args.role || 'super_admin';

  if (!email) {
    throw new Error('Provide --email=admin@domain.com (and --password=... for new user creation).');
  }

  const { data: usersList, error: listErr } = await sb.auth.admin.listUsers({
    page: 1,
    perPage: 200
  });
  if (listErr) throw listErr;

  let user = (usersList?.users || []).find((u) => (u.email || '').toLowerCase() === email);

  if (!user) {
    if (!password || password.length < 10) {
      throw new Error('User does not exist yet in Supabase Auth. Pass --password=<min 10 chars> to create them securely.');
    }
    const { data: created, error: createErr } = await sb.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: { role }
    });
    if (createErr) throw createErr;
    user = created.user;
    process.stdout.write(`Created Supabase Auth user for ${email} (${user.id}).\n`);
  } else {
    process.stdout.write(`Found existing Supabase Auth user ${email} (${user.id}).\n`);
  }

  const { error: upsertErr } = await sb
    .from('admin_users')
    .upsert(
      {
        id: user.id,
        email,
        role,
        is_active: true
      },
      { onConflict: 'id' }
    );

  if (upsertErr) throw upsertErr;
  process.stdout.write(`Promoted ${email} as active ${role} in public.admin_users.\n`);
}

run().catch((err) => {
  process.stderr.write(`Admin setup error: ${err.message}\n`);
  process.exit(1);
});
