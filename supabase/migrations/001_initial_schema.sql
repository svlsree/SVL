-- SVL Machines CMS, Google Drive Image Library, Leadership & Quotation Schema
-- Compatible with PostgreSQL 17 / Supabase Free Plan

-- ============================================================================
-- 1. UTILITY TRIGGER FUNCTION FOR updated_at
-- ============================================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================================
-- 2. ADMIN USERS TABLE
-- ============================================================================
create table if not exists public.admin_users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  role text not null default 'admin' check (role in ('super_admin', 'admin', 'editor')),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.admin_users enable row level security;

create policy "admin_users_select_own"
  on public.admin_users
  for select
  to authenticated
  using (id = (select auth.uid()));

-- ============================================================================
-- 3. CATEGORIES TABLE
-- ============================================================================
create table if not exists public.categories (
  id bigint generated always as identity primary key,
  code text not null,
  name text not null,
  slug text not null unique,
  short_name text not null default '',
  tagline text not null default '',
  description text not null default '',
  accent text not null default '#20B8F0',
  fallback_hero_image text not null default '',
  google_drive_folder_id text,
  drive_folder_name text not null,
  display_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists categories_display_order_idx on public.categories (display_order, id);
create index if not exists categories_active_idx on public.categories (is_active, display_order);

drop trigger if exists trg_categories_updated_at on public.categories;
create trigger trg_categories_updated_at
  before update on public.categories
  for each row execute function public.set_updated_at();

alter table public.categories enable row level security;

create policy "categories_anon_select_active"
  on public.categories
  for select
  to anon
  using (is_active = true);

create policy "categories_auth_select"
  on public.categories
  for select
  to authenticated
  using (
    is_active = true
    or exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "categories_admin_insert"
  on public.categories
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "categories_admin_update"
  on public.categories
  for update
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "categories_admin_delete"
  on public.categories
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

-- ============================================================================
-- 4. PRODUCTS TABLE
-- ============================================================================
create table if not exists public.products (
  id bigint generated always as identity primary key,
  category_id bigint not null references public.categories(id) on delete restrict,
  slug text not null unique,
  title text not null,
  price_label text not null default 'Price on Request',
  description text not null default '',
  specs jsonb not null default '[]'::jsonb,
  standards jsonb not null default '[]'::jsonb,
  video_code text,
  google_drive_file_id text,
  image_url text not null default '',
  gallery_images jsonb not null default '[]'::jsonb,
  status text not null default 'published' check (status in ('draft', 'published')),
  display_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists products_category_id_idx on public.products (category_id, display_order, id);
create index if not exists products_published_idx on public.products (is_active, status, category_id);
create index if not exists products_drive_file_idx on public.products (google_drive_file_id) where google_drive_file_id is not null;

drop trigger if exists trg_products_updated_at on public.products;
create trigger trg_products_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

alter table public.products enable row level security;

create policy "products_anon_select_published"
  on public.products
  for select
  to anon
  using (is_active = true and status = 'published');

create policy "products_auth_select"
  on public.products
  for select
  to authenticated
  using (
    (is_active = true and status = 'published')
    or exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "products_admin_insert"
  on public.products
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "products_admin_update"
  on public.products
  for update
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "products_admin_delete"
  on public.products
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

-- ============================================================================
-- 5. LEADERSHIP PROFILES TABLE (3 PERMANENT SLOTS)
-- ============================================================================
create table if not exists public.leadership_profiles (
  id bigint generated always as identity primary key,
  slot integer not null unique check (slot between 1 and 3),
  profile_type text not null check (profile_type in ('director', 'managing_director', 'third_profile')),
  pill text not null default 'Managing Director',
  pill_icon text not null default 'fas fa-award',
  is_director boolean not null default false,
  name text not null,
  designation text not null default '',
  description text not null default '',
  tags jsonb not null default '[]'::jsonb,
  google_drive_file_id text,
  drive_folder_id text,
  image_url text not null default '',
  display_order integer not null default 1,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create index if not exists leadership_profiles_order_idx on public.leadership_profiles (display_order, slot);

drop trigger if exists trg_leadership_profiles_updated_at on public.leadership_profiles;
create trigger trg_leadership_profiles_updated_at
  before update on public.leadership_profiles
  for each row execute function public.set_updated_at();

alter table public.leadership_profiles enable row level security;

create policy "leadership_anon_select_active"
  on public.leadership_profiles
  for select
  to anon
  using (is_active = true);

create policy "leadership_auth_select"
  on public.leadership_profiles
  for select
  to authenticated
  using (
    is_active = true
    or exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "leadership_admin_insert"
  on public.leadership_profiles
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "leadership_admin_update"
  on public.leadership_profiles
  for update
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "leadership_admin_delete"
  on public.leadership_profiles
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

-- ============================================================================
-- 6. GALLERY IMAGES TABLE
-- ============================================================================
create table if not exists public.gallery_images (
  id bigint generated always as identity primary key,
  title text not null,
  description text not null default '',
  category_id bigint references public.categories(id) on delete set null,
  google_drive_file_id text not null,
  image_url text not null,
  folder_key text not null default 'website_gallery',
  display_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists gallery_images_category_idx on public.gallery_images (category_id, display_order);
create index if not exists gallery_images_drive_file_idx on public.gallery_images (google_drive_file_id);

alter table public.gallery_images enable row level security;

create policy "gallery_anon_select_active"
  on public.gallery_images
  for select
  to anon
  using (is_active = true);

create policy "gallery_auth_select"
  on public.gallery_images
  for select
  to authenticated
  using (
    is_active = true
    or exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "gallery_admin_insert"
  on public.gallery_images
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "gallery_admin_update"
  on public.gallery_images
  for update
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "gallery_admin_delete"
  on public.gallery_images
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

-- ============================================================================
-- 7. QUOTATION REQUESTS TABLE
-- ============================================================================
create table if not exists public.quotation_requests (
  id bigint generated always as identity primary key,
  request_code text not null unique,
  source text not null default 'Website Quote Form',
  customer_name text not null,
  company_name text not null default '',
  email text not null,
  phone text not null,
  location text not null default '',
  category_id bigint references public.categories(id) on delete set null,
  category_slug text not null default '',
  category_title text not null default '',
  product_id bigint references public.products(id) on delete set null,
  product_slug text not null default '',
  product text not null,
  product_image text not null default '',
  product_url text not null default '',
  message text not null default '',
  messages jsonb not null default '[]'::jsonb,
  status text not null default 'New' check (status in ('New', 'In Review', 'Quoted', 'Closed')),
  email_status text not null default 'pending' check (email_status in ('pending', 'sent', 'failed')),
  email_error text,
  email_attempts integer not null default 0,
  email_sent_at timestamptz,
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists quotation_requests_created_idx on public.quotation_requests (created_at desc);
create index if not exists quotation_requests_status_idx on public.quotation_requests (status, created_at desc);
create index if not exists quotation_requests_category_idx on public.quotation_requests (category_id);
create index if not exists quotation_requests_product_idx on public.quotation_requests (product_id);

drop trigger if exists trg_quotation_requests_updated_at on public.quotation_requests;
create trigger trg_quotation_requests_updated_at
  before update on public.quotation_requests
  for each row execute function public.set_updated_at();

alter table public.quotation_requests enable row level security;

create policy "quotations_admin_all"
  on public.quotation_requests
  for all
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

-- ============================================================================
-- 8. CONTENT SETTINGS TABLE (DRIVE FOLDER IDS & SITE CONFIGURATION)
-- ============================================================================
create table if not exists public.content_settings (
  id bigint generated always as identity primary key,
  setting_key text not null unique,
  setting_value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_content_settings_updated_at on public.content_settings;
create trigger trg_content_settings_updated_at
  before update on public.content_settings
  for each row execute function public.set_updated_at();

alter table public.content_settings enable row level security;

create policy "content_settings_anon_read"
  on public.content_settings
  for select
  to anon
  using (setting_key not like 'private_%');

create policy "content_settings_auth_select"
  on public.content_settings
  for select
  to authenticated
  using (
    setting_key not like 'private_%'
    or exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "content_settings_admin_insert"
  on public.content_settings
  for insert
  to authenticated
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "content_settings_admin_update"
  on public.content_settings
  for update
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create policy "content_settings_admin_delete"
  on public.content_settings
  for delete
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

-- ============================================================================
-- 9. APPROVED DRIVE ASSETS & RETRY OPERATIONS LOG
-- ============================================================================
create table if not exists public.drive_assets (
  id bigint generated always as identity primary key,
  google_drive_file_id text not null unique,
  file_name text not null,
  mime_type text not null default 'image/jpeg',
  folder_key text not null,
  google_drive_folder_id text not null,
  size_bytes bigint,
  sha256 text,
  is_approved boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists drive_assets_folder_idx on public.drive_assets (folder_key, created_at desc);

alter table public.drive_assets enable row level security;

create policy "drive_assets_admin_all"
  on public.drive_assets
  for all
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );

create table if not exists public.drive_sync_operations (
  id bigint generated always as identity primary key,
  operation_type text not null check (operation_type in ('delete_drive_file', 'cleanup_orphan', 'retry_quote_email', 'sync_folder')),
  target_id text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed')),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists drive_sync_operations_pending_idx on public.drive_sync_operations (status, created_at);

drop trigger if exists trg_drive_sync_operations_updated_at on public.drive_sync_operations;
create trigger trg_drive_sync_operations_updated_at
  before update on public.drive_sync_operations
  for each row execute function public.set_updated_at();

alter table public.drive_sync_operations enable row level security;

create policy "drive_sync_operations_admin_all"
  on public.drive_sync_operations
  for all
  to authenticated
  using (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  )
  with check (
    exists (
      select 1 from public.admin_users au
      where au.id = (select auth.uid()) and au.is_active = true
    )
  );
