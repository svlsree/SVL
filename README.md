# SVL Machines — Dynamic CMS, Google Drive Storage, Supabase & Render Backend

Dynamic machinery catalog, leadership profile CMS, personal Google Drive image library, Supabase PostgreSQL + Auth + RLS, and quotation email notification platform for **SVL Machines**.

---

## Project Architecture

```text
G:\SVL\
├── index.html, category.html, product.html, ...   # Existing public storefront (preserved design & animations)
├── admin.html                                     # Secure Admin Portal (Supabase Auth + Drive Picker + CMS)
├── src/                                           # React/Tailwind hero & marquee bundles + Supabase browser entry
├── js/
│   ├── runtime-config.js                          # Generated public runtime config (NO secrets)
│   ├── svl-api.js                                 # API client, Supabase Auth session, Google Picker loader
│   ├── svl-store.js                               # Live DB/API store + fallback baseline + quote submission
│   ├── admin-portal.js                            # Admin Portal controller
│   └── ...                                        # Existing storefront page controllers
├── scripts/
│   └── build-vercel.mjs                           # Generates dist/ and js/runtime-config.js for Vercel/Netlify
├── backend/                                       # Node.js + Express.js backend (Deployable on Render)
│   ├── .env.example                               # Backend env template (no real credentials)
│   ├── package.json
│   ├── src/
│   │   ├── config/env.js
│   │   ├── lib/logger.js
│   │   ├── lib/supabase.js                        # Service-role client + JWT/admin_users verification
│   │   ├── services/driveService.js               # Google Drive OAuth, folder sync, upload, proxy, safe delete
│   │   ├── services/emailService.js               # Gmail API OAuth2 & Gmail SMTP App Password delivery
│   │   ├── routes/                                # /api/health, /api/auth, /api/categories, /api/products, /api/drive, /api/leadership, /api/quotations, /api/admin
│   │   ├── scripts/seedSupabase.js                # Seeds 11 categories, 823 products & 3 profiles
│   │   ├── scripts/createAdmin.js                 # Creates/promotes initial admin in Supabase Auth + admin_users
│   │   └── server.js
│   └── tests/api.test.js
├── supabase/migrations/001_initial_schema.sql     # PostgreSQL tables, indexes, triggers & RLS policies
├── vercel.json                                    # Vercel static build + /admin & admin subdomain rewrites
├── netlify.toml                                   # Netlify build, redirects & security headers
├── render.yaml                                    # Render Node.js web service blueprint
└── .env.example                                   # Frontend public env template
```

---

## Local Development Setup

### 1. Backend (`backend/`)
```powershell
cd backend
npm install
copy .env.example .env
# Fill in SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
# GOOGLE_*, ADMIN_EMAIL, EMAIL_*, FRONTEND_URL, ADMIN_FRONTEND_URL
npm run dev
```
Backend runs at `http://localhost:4000` with health check at `GET /api/health`.

### 2. Frontend (`G:\SVL`)
```powershell
npm install
copy .env.example .env.local
# Fill public VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_API_BASE_URL, VITE_GOOGLE_*
npm run build
npm run dev
```
Frontend runs at `http://localhost:3000` (and proxies `/api/*` to `http://127.0.0.1:4000`).
- Public website: `http://localhost:3000/`
- Admin Portal: `http://localhost:3000/admin` (or `http://localhost:3000/admin.html`)

---

## Supabase Setup & Initial Admin Creation

1. **Schema Migration:** `supabase/migrations/001_initial_schema.sql` creates:
   - `admin_users`, `categories`, `products`, `leadership_profiles`, `gallery_images`, `quotation_requests`, `content_settings`, `drive_assets`, `drive_sync_operations`
   - Row Level Security (`ENABLE ROW LEVEL SECURITY`) on all tables
   - Public `SELECT` only for `is_active = true` / `status = 'published'`
   - No `anon` read access to `quotation_requests` or `drive_sync_operations`
2. **Seed Existing Catalog (Idempotent):**
   ```powershell
   cd backend
   npm run seed
   ```
3. **Create Initial Administrator (No Public Registration Page):**
   ```powershell
   cd backend
   node src/scripts/createAdmin.js --email="your-admin@svlmachines.com" --password="YourStrongPassword123!"
   ```
   Or create the user in **Supabase Dashboard → Authentication → Users → Add User**, then insert their `id` and `email` into `public.admin_users`:
   ```sql
   insert into public.admin_users (id, email, role, is_active)
   values ('<AUTH_USER_UUID>', 'your-admin@svlmachines.com', 'super_admin', true);
   ```

---

## Google Cloud & Personal Gmail Google Drive Setup

1. Open [Google Cloud Console](https://console.cloud.google.com/) using your personal Gmail account and create a project (e.g., `SVL Machines CMS`).
2. Enable APIs under **APIs & Services → Library**:
   - **Google Drive API**
   - **Google Picker API**
   - **Gmail API** *(if using `EMAIL_PROVIDER=gmail_api`)*
3. Configure **Google Auth Platform / OAuth Consent Screen**:
   - User Type: **External** (for personal `@gmail.com` accounts).
   - Add your personal Gmail address under **Test users** while in **Testing** mode.
   - **Important Testing Mode Limit:** Refresh tokens issued while the app is in **Testing** status expire after **7 days** unless you click **Publish App** in OAuth consent screen (keeping scopes minimal so verification is not triggered unnecessarily, or using `drive.file` + `drive.readonly` / `gmail.send`).
   - Minimum recommended scopes:
     - `https://www.googleapis.com/auth/drive.file` (create/manage `SVL Machines/` folders and files uploaded by the app)
     - `https://www.googleapis.com/auth/drive.readonly` *(only if browsing/picking pre-existing images inside `SVL Machines/` that were uploaded manually to Drive)*
     - `https://www.googleapis.com/auth/gmail.send` *(only if `EMAIL_PROVIDER=gmail_api`)*
4. Create **OAuth 2.0 Client ID** (**Web application**):
   - Authorized JavaScript origins: `http://localhost:3000`, `https://svlmachines.com`, `https://www.svlmachines.com`, `https://adminsree.svlmachines.com`
   - Authorized redirect URIs: `https://developers.google.com/oauthplayground` (to generate your refresh token cleanly)
5. Generate **GOOGLE_REFRESH_TOKEN**:
   - Open [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/), click the gear icon → check **Use your own OAuth credentials** → enter `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET`.
   - Select the Drive (+ Gmail if using `gmail_api`) scopes → **Authorize APIs** with your personal Gmail → **Exchange authorization code for tokens** → copy the **Refresh token** into Render's `GOOGLE_REFRESH_TOKEN`.
6. Create an **API Key** (**Credentials → Create credentials → API key**) for **Google Picker**:
   - Restrict the API key by **HTTP referrers** (your Vercel/Netlify domains + `http://localhost:3000/*`) and restrict APIs to **Google Picker API**.
   - Set as `GOOGLE_PICKER_API_KEY` (backend) and `VITE_GOOGLE_PICKER_API_KEY` (frontend).
7. **Root Folder (`SVL Machines/`):**
   - Leave `GOOGLE_DRIVE_ROOT_FOLDER_ID` empty to let the backend automatically create `SVL Machines/` and all category/leadership/gallery subfolders on first sync, or set an existing folder ID.
   - Click **Sync Drive** in the Admin Portal sidebar to verify/create all folders without duplicates.

---

## Email Delivery Setup (`ADMIN_EMAIL`)

Set `ADMIN_EMAIL=svlmachines2226@gmail.com` **only** in Render backend environment variables. Never place it in frontend `.env` or client JS.

- **Option 1 (`EMAIL_PROVIDER=gmail_api`):** Uses `EMAIL_CLIENT_ID`, `EMAIL_CLIENT_SECRET`, and `EMAIL_REFRESH_TOKEN` with `https://www.googleapis.com/auth/gmail.send`.
- **Option 2 (`EMAIL_PROVIDER=gmail_smtp`):** Enable 2-Step Verification on Gmail, generate a 16-character **App Password**, and set `EMAIL_SMTP_USER` and `EMAIL_SMTP_APP_PASSWORD`.

---

## Deployment Instructions

### 1. Backend on Render
1. Push repository to GitHub (`git push`).
2. In Render: **New → Blueprint** (uses `render.yaml`) or **New → Web Service**:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
3. Add all variables from `backend/.env.example` in Render **Environment**.
4. Copy the Render URL (e.g. `https://svl-machines-backend.onrender.com`) to use as `VITE_API_BASE_URL` and `BACKEND_PUBLIC_URL`.

### 2. Frontend & Admin Portal on Vercel (`svlmachines.com` + `adminsree.svlmachines.com`)
1. Connect GitHub repository `Sree6301/SVL` to **one** Vercel project:
   - **Root Directory:** `./` (repo root)
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
2. Set public env vars in Vercel:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   - `VITE_API_BASE_URL` (your Render URL, e.g. `https://svl-machines-backend.onrender.com`)
   - `VITE_GOOGLE_CLIENT_ID`
   - `VITE_GOOGLE_PICKER_API_KEY`
   - `VITE_CUSTOMER_SITE_URL=https://svlmachines.com`
   - `VITE_ADMIN_SITE_URL=https://adminsree.svlmachines.com`
3. Attach your custom domains in **Vercel Project → Settings → Domains**:
   - `svlmachines.com` (Customer Portal)
   - `www.svlmachines.com` (Redirect to `svlmachines.com`)
   - `adminsree.svlmachines.com` (Admin Portal — `vercel.json` automatically rewrites `/` to `/admin.html`, and redirects `/admin` on `svlmachines.com` to `https://adminsree.svlmachines.com/`)

### 3. Hostinger DNS Setup (for `svlmachines.com` & `adminsree.svlmachines.com`)
In **Hostinger → Domains → `svlmachines.com` → DNS / Nameservers → DNS Records**:
- Add/update **A** record: Name `@`, Points to `76.76.21.21` (or the exact IP shown in Vercel Domains)
- Add/update **CNAME** record: Name `www`, Target `cname.vercel-dns.com` (or the exact CNAME shown in Vercel Domains)
- Add **CNAME** record: Name `adminsree`, Target `cname.vercel-dns.com` (or the exact CNAME shown in Vercel Domains)
- Wait for SSL certificates in Vercel to turn **Valid**, then add `https://svlmachines.com`, `https://www.svlmachines.com`, and `https://adminsree.svlmachines.com` to:
  - **Render** (`FRONTEND_URL=https://svlmachines.com,https://www.svlmachines.com` and `ADMIN_FRONTEND_URL=https://adminsree.svlmachines.com`)
  - **Supabase → Authentication → URL Configuration** (Site URL + Redirect URLs)
  - **Google Cloud Console** (Authorized JavaScript origins + Picker API key HTTP referrers)

### 4. Frontend + Admin Portal on Netlify (Optional Alternative)
1. `netlify.toml` is preconfigured (`command = "npm run build"`, `publish = "dist"`).
2. Add the same `VITE_*` environment variables in **Netlify Site Settings → Environment variables**.
3. Attach `svlmachines.com` and `adminsree.svlmachines.com`.

### Alternative: Serverless Functions (Vercel / Netlify)
If migrating the backend away from Render later, wrap `backend/src/server.js`'s `createApp()` Express instance inside a catch-all `/api/[...route].js` Vercel Serverless Function or `netlify/functions/api.js` using `serverless-http`. Note that Render is preferred here because persistent streaming/in-memory image caching for Google Drive avoids serverless cold-start/payload-size limits.

---

## Production Verification Checklist
- [ ] `GET https://<render-backend>/api/health` returns `ok: true` with `supabase: "connected"` and `googleDrive: "configured"`.
- [ ] Admin login with valid Supabase `admin_users` account succeeds; wrong password or non-admin account is rejected.
- [ ] **Sync Drive** creates `SVL Machines/` and all 11 category + 3 leadership + gallery folders without duplicates.
- [ ] Uploading a product image uploads to the selected category's Drive folder, returns `fileId`, and renders on `index.html`, `category.html`, and `product.html` in an incognito browser (no Google login).
- [ ] **Choose Existing Image from Google Drive** attaches an existing Drive asset without re-uploading.
- [ ] Replacing or deleting a product removes unreferenced Drive files and preserves shared Drive files.
- [ ] Leadership profile updates (name, designation, photo) reflect on `index.html#leadership`.
- [ ] Submitting a quotation saves to Supabase, delivers `New Quotation Request — SVL Machines` to `ADMIN_EMAIL`, and `svlmachines2226@gmail.com` does not appear in `dist/` or public API responses.
