import { escapeHtml } from "./shared-shell.js";
import {
  apiFetch,
  getCustomerPortalUrl,
  getSupabaseClient,
  isAdminSubdomainHost,
  openGoogleDrivePicker,
  resolveMediaUrl
} from "./svl-api.js";
import { REQUEST_STATUSES, notifyStoreChange } from "./svl-store.js";

// ============================================================================
// STATE
// ============================================================================
const uiState = {
  admin: null,
  activeTab: "dashboard",
  dashboard: null,
  syncOperations: [],
  categories: [],
  products: [],
  profiles: [],
  galleryItems: [],
  requests: [],
  driveFolderMap: null,
  selectedCategorySlug: "agricultural",
  productSearchQuery: "",
  productStatusFilter: "all",
  selectedProductIds: new Set(),
  pendingAddImages: [], // [{ fileId, url, fileName }]
  editingProduct: null, // { dbId, slug, categorySlug, gallery: [{ fileId, url }] }
  quickReplaceTarget: null, // { dbId, slug, categorySlug }
  pendingGalleryAsset: null, // { fileId, url, fileName }
  drivePickerCallback: null,
  drivePickerContext: {},
  reqSearchQuery: "",
  reqStatusFilter: "all",
  reqCategoryFilter: "all",
  reqSourceFilter: "all",
  reqSortField: "date",
  reqSortDir: "desc"
};

// ============================================================================
// DOM HELPERS
// ============================================================================
const authScreen = document.getElementById("admin-auth-screen");
const workspaceEl = document.getElementById("admin-workspace");
const loginForm = document.getElementById("admin-login-form");
const resetPwForm = document.getElementById("admin-reset-pw-form");
const loginIdInput = document.getElementById("admin-login-id");
const loginPwInput = document.getElementById("admin-login-password");
const loginErrEl = document.getElementById("admin-auth-error");
const loginInfoEl = document.getElementById("admin-auth-info");
const pwToggleBtn = document.getElementById("admin-pw-toggle");
const toastEl = document.getElementById("admin-toast");

const hostBadge = document.getElementById("admin-host-badge");
if (hostBadge && window.location.host) {
  hostBadge.textContent = window.location.host;
}

const customerPortalUrl = getCustomerPortalUrl();
document.querySelectorAll("[data-storefront-link]").forEach((lnk) => {
  lnk.setAttribute("href", customerPortalUrl);
});

let toastTimer = null;
function showToast(msg, isError = false) {
  if (!toastEl) return;
  window.clearTimeout(toastTimer);
  toastEl.hidden = false;
  toastEl.textContent = msg;
  toastEl.classList.toggle("is-error", isError);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 4200);
}

function showAuthError(msg) {
  if (loginInfoEl) loginInfoEl.hidden = true;
  if (!loginErrEl) return;
  loginErrEl.hidden = !msg;
  loginErrEl.textContent = msg || "";
}

function showAuthInfo(msg) {
  if (loginErrEl) loginErrEl.hidden = true;
  if (!loginInfoEl) return;
  loginInfoEl.hidden = !msg;
  loginInfoEl.textContent = msg || "";
}

function formatDateTime(iso) {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function bindImageFallbacks(container) {
  if (!container) return;
  container.querySelectorAll("img").forEach((img) => {
    if (img.dataset.boundErr === "1") return;
    img.dataset.boundErr = "1";
    img.addEventListener("error", () => {
      if (img.dataset.errDone === "1") return;
      img.dataset.errDone = "1";
      img.src = "assets/favicon.png";
    });
  });
}

// ============================================================================
// SUPABASE + BACKEND ADMIN AUTHENTICATION
// ============================================================================
async function verifyAndEnterWorkspace() {
  const sb = getSupabaseClient();
  if (!sb) {
    showAuthError(
      "Supabase frontend configuration is missing. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY."
    );
    return false;
  }

  const { data } = await sb.auth.getSession();
  if (!data?.session) {
    uiState.admin = null;
    if (authScreen) authScreen.hidden = false;
    if (workspaceEl) workspaceEl.hidden = true;
    return false;
  }

  try {
    const verified = await apiFetch("/api/auth/verify", { auth: true });
    uiState.admin = verified.admin;
    const emailEl = document.getElementById("admin-session-email");
    if (emailEl) {
      emailEl.textContent = `${verified.admin.email} (${verified.admin.role})`;
    }
    if (authScreen) authScreen.hidden = true;
    if (workspaceEl) workspaceEl.hidden = false;
    await loadAllAdminData();
    return true;
  } catch (err) {
    await sb.auth.signOut();
    uiState.admin = null;
    if (authScreen) authScreen.hidden = false;
    if (workspaceEl) workspaceEl.hidden = true;
    showAuthError(err.message || "Your account is not authorized for administrator access.");
    return false;
  }
}

async function logoutAdmin() {
  const sb = getSupabaseClient();
  if (sb) {
    await sb.auth.signOut();
  }
  uiState.admin = null;
  if (loginForm) loginForm.reset();
  if (authScreen) authScreen.hidden = false;
  if (workspaceEl) workspaceEl.hidden = true;
  showAuthInfo("Signed out cleanly.");
}

pwToggleBtn?.addEventListener("click", () => {
  if (!loginPwInput) return;
  const show = loginPwInput.type === "password";
  loginPwInput.type = show ? "text" : "password";
  pwToggleBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
  pwToggleBtn.innerHTML = `<i class="fas fa-${show ? "eye-slash" : "eye"}" aria-hidden="true"></i>`;
});

loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  showAuthError("");
  const sb = getSupabaseClient();
  if (!sb) {
    return showAuthError("Supabase client is not configured.");
  }

  const email = (loginIdInput?.value || "").trim().toLowerCase();
  const password = loginPwInput?.value || "";
  if (!email || !password) {
    return showAuthError("Please enter both Administrator Email and Password.");
  }

  const submitBtn = document.getElementById("admin-login-submit");
  if (submitBtn) submitBtn.disabled = true;

  try {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      showAuthError(error.message || "Invalid email or password.");
      return;
    }
    await verifyAndEnterWorkspace();
  } catch (err) {
    showAuthError(err.message || "Sign-in failed.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

document.getElementById("admin-forgot-pw-btn")?.addEventListener("click", async () => {
  const sb = getSupabaseClient();
  if (!sb) return showAuthError("Supabase client is not configured.");
  const email = (loginIdInput?.value || "").trim().toLowerCase();
  if (!email) {
    return showAuthError("Enter your administrator email address above, then click Reset password.");
  }
  try {
    const resetRedirectTo = isAdminSubdomainHost()
      ? `${window.location.origin}/`
      : `${window.location.origin}/admin.html`;
    const { error } = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: resetRedirectTo
    });
    if (error) throw error;
    showAuthInfo(`Password reset link sent to ${email} if it is registered.`);
  } catch (err) {
    showAuthError(err.message || "Could not send password reset email.");
  }
});

resetPwForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const sb = getSupabaseClient();
  const newPw = document.getElementById("admin-new-password")?.value || "";
  if (newPw.length < 10) {
    return showAuthError("Password must be at least 10 characters.");
  }
  try {
    const { error } = await sb.auth.updateUser({ password: newPw });
    if (error) throw error;
    resetPwForm.hidden = true;
    loginForm.hidden = false;
    showAuthInfo("Password updated. Entering Admin Portal...");
    await verifyAndEnterWorkspace();
  } catch (err) {
    showAuthError(err.message || "Failed to update password.");
  }
});

document.getElementById("admin-logout-btn")?.addEventListener("click", logoutAdmin);
document.getElementById("admin-topbar-logout-btn")?.addEventListener("click", logoutAdmin);

// ============================================================================
// DATA LOADING
// ============================================================================
async function loadAllAdminData() {
  const [dashRes, catRes, prodRes, profRes, galRes, reqRes, opsRes] = await Promise.allSettled([
    apiFetch("/api/admin/dashboard", { auth: true }),
    apiFetch("/api/categories?includeInactive=true", { auth: true }),
    apiFetch("/api/products?includeDrafts=true", { auth: true }),
    apiFetch("/api/leadership"),
    apiFetch("/api/admin/gallery", { auth: true }),
    apiFetch("/api/quotations", { auth: true }),
    apiFetch("/api/admin/sync-operations", { auth: true })
  ]);

  if (dashRes.status === "fulfilled") uiState.dashboard = dashRes.value;
  if (catRes.status === "fulfilled") uiState.categories = catRes.value.categories || [];
  if (prodRes.status === "fulfilled") uiState.products = prodRes.value.products || [];
  if (profRes.status === "fulfilled") uiState.profiles = profRes.value.profiles || [];
  if (galRes.status === "fulfilled") uiState.galleryItems = galRes.value.items || [];
  if (reqRes.status === "fulfilled") uiState.requests = reqRes.value.requests || [];
  if (opsRes.status === "fulfilled") uiState.syncOperations = opsRes.value.operations || [];

  if (
    uiState.categories.length &&
    !uiState.categories.some((c) => c.slug === uiState.selectedCategorySlug)
  ) {
    uiState.selectedCategorySlug = uiState.categories[0].slug;
  }

  renderAllSections();
  notifyStoreChange("remote-invalidate");
}

// ============================================================================
// NAVIGATION & TOPBAR
// ============================================================================
const TAB_TITLES = {
  dashboard: { kicker: "OVERVIEW • PLATFORM STATUS", title: "CMS Dashboard & Health" },
  catalog: { kicker: "SECTION 01 • CATALOG MANAGEMENT", title: "Categories & Products Manager" },
  profiles: { kicker: "SECTION 02 • HOMEPAGE LEADERSHIP", title: "3 Permanent Leadership Profiles" },
  gallery: { kicker: "SECTION 03 • GOOGLE DRIVE GALLERY", title: "Website Gallery Manager" },
  requests: { kicker: "SECTION 04 • CUSTOMER QUOTATIONS", title: "Quote Requests & Email Portal" }
};

function switchAdminTab(tabName) {
  uiState.activeTab = tabName;
  document.querySelectorAll(".admin-nav-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.adminTab === tabName);
  });
  document.querySelectorAll(".admin-section").forEach((sec) => {
    const active = sec.id === `sec-${tabName}`;
    sec.hidden = !active;
    sec.classList.toggle("is-active", active);
  });
  const meta = TAB_TITLES[tabName] || TAB_TITLES.dashboard;
  document.getElementById("admin-topbar-kicker").textContent = meta.kicker;
  document.getElementById("admin-topbar-title").textContent = meta.title;
  document.getElementById("admin-sidebar")?.classList.remove("is-open");
}

document.querySelectorAll(".admin-nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchAdminTab(btn.dataset.adminTab));
});
document.getElementById("admin-mobile-menu-btn")?.addEventListener("click", () => {
  document.getElementById("admin-sidebar")?.classList.toggle("is-open");
});

// ============================================================================
// DASHBOARD & HEALTH
// ============================================================================
function statusBadgeHtml(val) {
  const txt = String(val || "unknown");
  const isOk = txt.includes("connected") || txt.includes("online") || txt.includes("configured");
  const isWarn = txt.includes("not_configured");
  const cls = isOk ? "is-ok" : isWarn ? "is-warn" : "is-err";
  return `<span class="admin-status-badge ${cls}">${escapeHtml(txt)}</span>`;
}

function renderDashboardSection() {
  const dash = uiState.dashboard;
  const m = dash?.metrics || {};
  document.getElementById("nav-badge-products").textContent = String(
    m.totalProducts ?? uiState.products.length
  );
  document.getElementById("nav-badge-gallery").textContent = String(uiState.galleryItems.length);
  document.getElementById("nav-badge-requests").textContent = String(
    m.totalQuotations ?? uiState.requests.length
  );

  document.getElementById("dash-total-products").textContent = String(
    m.totalProducts ?? uiState.products.length
  );
  document.getElementById("dash-draft-products").textContent = `${m.draftProducts ?? 0} draft(s)`;
  document.getElementById("dash-total-categories").textContent = String(
    m.totalCategories ?? uiState.categories.length
  );
  document.getElementById("dash-total-images").textContent = String(m.totalDriveImages ?? 0);
  document.getElementById("dash-total-quotes").textContent = String(
    m.totalQuotations ?? uiState.requests.length
  );
  document.getElementById("dash-leadership-count").textContent = `${m.leadershipProfiles ?? 3} Leadership profiles`;
  document.getElementById("dash-pending-ops-count").textContent = String(
    m.pendingSyncOperations ?? 0
  );

  const ints = dash?.integrations || {};
  const sidebarPill = document.getElementById("sidebar-health-pill");
  if (sidebarPill) {
    sidebarPill.textContent = ints.googleDrive === "configured" ? "All Ready" : "Partial Setup";
  }

  const healthList = document.getElementById("dash-health-list");
  if (healthList) {
    healthList.innerHTML = [
      ["Render Backend API", ints.backend || "online"],
      ["Supabase PostgreSQL & Auth", ints.supabase || "connected"],
      ["Google Drive OAuth Storage", ints.googleDrive || "not_configured"],
      ["Google Picker API", ints.googlePicker || "not_configured"],
      ["Quotation Email Service", ints.email || "not_configured"]
    ]
      .map(
        ([label, val]) => `
        <div class="admin-health-row">
          <span>${escapeHtml(label)}</span>
          ${statusBadgeHtml(val)}
        </div>
      `
      )
      .join("");
  }

  const recentEl = document.getElementById("dash-recent-updates");
  if (recentEl) {
    const prods = dash?.recentUpdates?.products || [];
    const quotes = dash?.recentUpdates?.quotations || [];
    const items = [
      ...quotes.map((q) => ({
        title: `Quote ${q.request_code}: ${q.customer_name}`,
        meta: `${q.product} • Email: ${q.email_status}`,
        date: q.created_at
      })),
      ...prods.map((p) => ({
        title: `Product: ${p.title}`,
        meta: `Status: ${p.status}`,
        date: p.updated_at
      }))
    ]
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, 6);

    recentEl.innerHTML = items.length
      ? items
          .map(
            (it) => `
          <div class="admin-recent-row">
            <div>
              <strong style="display:block;color:#fff;">${escapeHtml(it.title)}</strong>
              <span style="font-size:12px;color:var(--text-muted);">${escapeHtml(it.meta)}</span>
            </div>
            <span class="tabular-nums" style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(formatDateTime(it.date))}</span>
          </div>
        `
          )
          .join("")
      : `<div class="admin-empty-box">No recent activity yet.</div>`;
  }

  const opsEl = document.getElementById("dash-sync-ops-list");
  if (opsEl) {
    const ops = uiState.syncOperations.slice(0, 10);
    opsEl.innerHTML = ops.length
      ? ops
          .map(
            (op) => `
          <div class="admin-recent-row" style="margin-bottom:8px;">
            <div>
              <strong style="color:#fff;">${escapeHtml(op.operation_type)} (${escapeHtml(op.target_id)})</strong>
              <div style="font-size:12px;color:var(--text-muted);">${escapeHtml(op.last_error || "Queued")} • Attempts: ${op.attempts}</div>
            </div>
            ${statusBadgeHtml(op.status === "completed" ? "connected" : op.status === "pending" ? "not_configured" : "error")}
          </div>
        `
          )
          .join("")
      : `<div style="font-size:13px;color:var(--text-muted);">No pending Google Drive cleanups or email retries.</div>`;
  }
}

document.getElementById("dash-refresh-btn")?.addEventListener("click", async () => {
  await loadAllAdminData();
  showToast("Dashboard status refreshed.");
});

async function handleSyncFolders() {
  try {
    const res = await apiFetch("/api/drive/folders/sync", { method: "POST", auth: true });
    uiState.driveFolderMap = res.folderMap;
    showToast("SVL Machines Google Drive folder hierarchy verified and synced.");
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleReconcile() {
  try {
    const res = await apiFetch("/api/admin/reconcile", { method: "POST", auth: true });
    showToast(
      `Reconciliation complete: ${res.summary.succeeded} succeeded, ${res.summary.failed} failed.`
    );
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
}

document.getElementById("admin-sync-folders-btn")?.addEventListener("click", handleSyncFolders);
document.getElementById("admin-reconcile-btn")?.addEventListener("click", handleReconcile);
document.getElementById("dash-run-reconcile-btn")?.addEventListener("click", handleReconcile);

// ============================================================================
// GOOGLE DRIVE UPLOAD & PICKER HELPERS
// ============================================================================
async function uploadFileToDriveEndpoint(file, { categorySlug = "", folderKey = "" } = {}) {
  const formData = new FormData();
  formData.append("image", file);
  if (categorySlug) formData.append("categorySlug", categorySlug);
  if (folderKey) formData.append("folderKey", folderKey);

  const res = await apiFetch("/api/drive/upload", {
    method: "POST",
    auth: true,
    body: formData
  });
  return {
    fileId: res.asset.fileId,
    url: resolveMediaUrl(res.asset.imageUrl),
    fileName: res.asset.fileName
  };
}

const driveBrowserModal = document.getElementById("admin-drive-browser-modal");
const driveFolderSelect = document.getElementById("drive-browser-folder-select");
const driveSearchInput = document.getElementById("drive-browser-search");
const driveBrowserGrid = document.getElementById("drive-browser-grid");
const driveBrowserStatus = document.getElementById("drive-browser-status");

async function loadDriveBrowserImages() {
  if (!driveBrowserGrid) return;
  driveBrowserStatus.textContent = "Loading images from SVL Machines Google Drive...";
  driveBrowserGrid.innerHTML = "";

  try {
    const params = new URLSearchParams();
    const selVal = driveFolderSelect?.value || "";
    if (selVal.startsWith("cat:")) {
      params.set("categorySlug", selVal.slice(4));
    } else if (selVal) {
      params.set("folderKey", selVal);
    }
    const q = (driveSearchInput?.value || "").trim();
    if (q) params.set("query", q);

    const res = await apiFetch(`/api/drive/images?${params.toString()}`, { auth: true });
    uiState.driveFolderMap = res.folderMap || uiState.driveFolderMap;
    const files = res.files || [];

    driveBrowserStatus.textContent = files.length
      ? `${files.length} image(s) found in Google Drive. Click any image to attach without re-uploading.`
      : "No images found in this Drive folder yet.";

    driveBrowserGrid.innerHTML = files
      .map(
        (f) => `
        <article class="admin-prod-card">
          <div class="admin-prod-card-top">
            <img src="${escapeHtml(resolveMediaUrl(f.imageUrl))}" alt="${escapeHtml(f.fileName)}" loading="lazy">
          </div>
          <div class="admin-prod-card-body">
            <h4 class="admin-prod-name">${escapeHtml(f.fileName)}</h4>
            <div class="admin-prod-actions">
              <button type="button" class="admin-btn-primary admin-btn-sm" style="width:100%;" data-pick-drive-id="${escapeHtml(f.fileId)}" data-pick-drive-url="${escapeHtml(resolveMediaUrl(f.imageUrl))}" data-pick-drive-name="${escapeHtml(f.fileName)}">
                Select Image
              </button>
            </div>
          </div>
        </article>
      `
      )
      .join("");

    bindImageFallbacks(driveBrowserGrid);
    driveBrowserGrid.querySelectorAll("[data-pick-drive-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const picked = {
          fileId: btn.dataset.pickDriveId,
          url: btn.dataset.pickDriveUrl,
          fileName: btn.dataset.pickDriveName
        };
        const cb = uiState.drivePickerCallback;
        closeDriveBrowserModal();
        if (typeof cb === "function") cb(picked);
      });
    });
  } catch (err) {
    driveBrowserStatus.textContent = err.message || "Failed to browse Google Drive.";
  }
}

function populateDriveFolderSelect(defaultCategorySlug = "") {
  if (!driveFolderSelect) return;
  const catOpts = uiState.categories
    .map(
      (c) =>
        `<option value="cat:${escapeHtml(c.slug)}" ${c.slug === defaultCategorySlug ? "selected" : ""}>${escapeHtml(c.driveFolderName || c.name)}</option>`
    )
    .join("");

  driveFolderSelect.innerHTML = `
    <option value="">All SVL Machines Folders</option>
    ${catOpts}
    <option value="leadership_director">Leadership Profiles / Director</option>
    <option value="leadership_managing_director">Leadership Profiles / Managing Director</option>
    <option value="leadership_third_profile">Leadership Profiles / Third Leadership Profile</option>
    <option value="website_gallery">Website Gallery</option>
    <option value="other_images">Other Images</option>
  `;
}

function openDriveBrowserModal(context = {}, onSelect) {
  uiState.drivePickerCallback = onSelect;
  uiState.drivePickerContext = context;
  populateDriveFolderSelect(context.categorySlug || "");
  if (context.folderKey && driveFolderSelect) {
    driveFolderSelect.value = context.folderKey;
  }
  if (driveSearchInput) driveSearchInput.value = "";
  if (driveBrowserModal) driveBrowserModal.hidden = false;
  loadDriveBrowserImages();
}

function closeDriveBrowserModal() {
  if (driveBrowserModal) driveBrowserModal.hidden = true;
  uiState.drivePickerCallback = null;
}

document.getElementById("drive-browser-close")?.addEventListener("click", closeDriveBrowserModal);
driveBrowserModal?.addEventListener("click", (e) => {
  if (e.target === driveBrowserModal) closeDriveBrowserModal();
});
driveFolderSelect?.addEventListener("change", loadDriveBrowserImages);
driveSearchInput?.addEventListener("input", loadDriveBrowserImages);

document.getElementById("drive-open-google-picker-btn")?.addEventListener("click", async () => {
  try {
    const tokenInfo = await apiFetch("/api/drive/picker-token", { auth: true });
    const ctx = uiState.drivePickerContext || {};
    const targetFolderId =
      (ctx.categorySlug && tokenInfo.folderMap?.categories?.[ctx.categorySlug]) ||
      (ctx.folderKey && tokenInfo.folderMap?.leadership?.[ctx.folderKey]) ||
      tokenInfo.rootFolderId;

    await openGoogleDrivePicker({
      accessToken: tokenInfo.accessToken,
      pickerApiKey: tokenInfo.pickerApiKey,
      rootFolderId: tokenInfo.rootFolderId,
      folderId: targetFolderId,
      onPicked: async (doc) => {
        try {
          const registered = await apiFetch("/api/drive/picker/select", {
            method: "POST",
            auth: true,
            body: {
              fileId: doc.id,
              folderKey: ctx.categorySlug ? `category:${ctx.categorySlug}` : ctx.folderKey || "picker_selected"
            }
          });
          const picked = {
            fileId: registered.asset.fileId,
            url: resolveMediaUrl(registered.asset.imageUrl),
            fileName: registered.asset.fileName
          };
          const cb = uiState.drivePickerCallback;
          closeDriveBrowserModal();
          if (typeof cb === "function") cb(picked);
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });
  } catch (err) {
    showToast(err.message || "Google Picker could not be opened. You can still select images directly in this Drive Browser.", true);
  }
});

// ============================================================================
// CATEGORIES & PRODUCTS MANAGEMENT
// ============================================================================
function getSelectedCategory() {
  return (
    uiState.categories.find((c) => c.slug === uiState.selectedCategorySlug) ||
    uiState.categories[0] ||
    null
  );
}

function populateCategoryDropdowns() {
  const opts = uiState.categories
    .map(
      (c) =>
        `<option value="${escapeHtml(c.slug)}">${escapeHtml(c.code)}. ${escapeHtml(c.name)}${c.isActive ? "" : " (Hidden)"}</option>`
    )
    .join("");

  const addSel = document.getElementById("new-prod-category");
  if (addSel) {
    addSel.innerHTML = opts;
    if (uiState.selectedCategorySlug) addSel.value = uiState.selectedCategorySlug;
  }

  const editSel = document.getElementById("edit-prod-category");
  if (editSel) editSel.innerHTML = opts;

  const galSel = document.getElementById("gal-category");
  if (galSel) {
    galSel.innerHTML = `<option value="">General Website Gallery</option>` +
      uiState.categories
        .map((c) => `<option value="${escapeHtml(String(c.id))}">${escapeHtml(c.name)}</option>`)
        .join("");
  }
}

function renderCategoryRail() {
  const listEl = document.getElementById("admin-cat-list");
  if (!listEl) return;

  listEl.innerHTML = uiState.categories
    .map((c) => {
      const count = uiState.products.filter((p) => p.categoryId === c.id).length;
      return `
        <button type="button" class="admin-cat-btn ${c.slug === uiState.selectedCategorySlug ? "is-active" : ""}" data-cat-slug="${escapeHtml(c.slug)}">
          <div>
            <span class="admin-cat-btn-code">CAT ${escapeHtml(c.code)}${c.isActive ? "" : " • INACTIVE"}</span>
            <span class="admin-cat-btn-title">${escapeHtml(c.name)}</span>
          </div>
          <span class="admin-cat-btn-count">${count}</span>
        </button>
      `;
    })
    .join("");

  listEl.querySelectorAll(".admin-cat-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.selectedCategorySlug = btn.dataset.catSlug;
      uiState.productSearchQuery = "";
      uiState.selectedProductIds.clear();
      const searchEl = document.getElementById("admin-prod-search");
      if (searchEl) searchEl.value = "";
      renderCatalogSection();
    });
  });
}

function renderPendingAddPreviews() {
  const strip = document.getElementById("new-prod-previews");
  if (!strip) return;
  if (!uiState.pendingAddImages.length) {
    strip.innerHTML = "";
    return;
  }
  strip.innerHTML = uiState.pendingAddImages
    .map(
      (img, idx) => `
      <div class="admin-thumb-chip ${idx === 0 ? "is-primary" : ""}" title="${idx === 0 ? "Primary Image" : "Gallery Image"}">
        <img src="${escapeHtml(resolveMediaUrl(img.url))}" alt="Preview ${idx + 1}">
        <button type="button" class="admin-thumb-remove" data-remove-idx="${idx}" aria-label="Remove image">&times;</button>
      </div>
    `
    )
    .join("");

  bindImageFallbacks(strip);
  strip.querySelectorAll(".admin-thumb-remove").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.removeIdx);
      uiState.pendingAddImages = uiState.pendingAddImages.filter((_, i) => i !== idx);
      renderPendingAddPreviews();
    });
  });
}

function updateSelectionUi(visibleModels) {
  const count = uiState.selectedProductIds.size;
  document.getElementById("admin-sel-count").textContent = String(count);
  document.getElementById("admin-sel-count-inline").textContent = String(count);
  document.getElementById("admin-bulk-delete-btn").disabled = count === 0;
  document.getElementById("admin-clear-sel-btn").hidden = count === 0;

  const selectAllBtn = document.getElementById("admin-select-all-btn");
  if (selectAllBtn && visibleModels) {
    const allSelected =
      visibleModels.length > 0 && visibleModels.every((m) => uiState.selectedProductIds.has(m.slug));
    selectAllBtn.querySelector("span").textContent = allSelected
      ? "Unselect All Visible"
      : "Select All Visible";
  }
}

function renderCatalogSection() {
  populateCategoryDropdowns();
  renderCategoryRail();

  const activeCat = getSelectedCategory();
  if (!activeCat) return;

  document.getElementById("active-cat-code").textContent = `PRODUCT CATEGORY ${activeCat.code}`;
  document.getElementById("active-cat-drive-badge").textContent = activeCat.googleDriveFolderId
    ? `Drive ID: ${activeCat.googleDriveFolderId.slice(0, 12)}…`
    : "Drive folder not yet synced";
  document.getElementById("cat-edit-title").value = activeCat.name;
  document.getElementById("cat-edit-tagline").value = activeCat.tagline || "";
  document.getElementById("cat-edit-description").value = activeCat.description || "";
  document.getElementById("cat-edit-order").value = String(activeCat.displayOrder ?? 0);
  document.getElementById("cat-edit-active").checked = Boolean(activeCat.isActive);
  document.getElementById("add-prod-target-cat").textContent = activeCat.name;

  const q = uiState.productSearchQuery.trim().toLowerCase();
  const statusF = uiState.productStatusFilter;

  const catProducts = uiState.products.filter((p) => p.categoryId === activeCat.id);
  const visible = catProducts.filter((p) => {
    if (statusF !== "all" && p.status !== statusF) return false;
    if (q && !`${p.title} ${p.description}`.toLowerCase().includes(q)) return false;
    return true;
  });

  document.getElementById("admin-prod-count-label").textContent =
    `Showing ${visible.length} of ${catProducts.length} products in ${activeCat.name}`;

  const grid = document.getElementById("admin-product-grid");
  if (!grid) return;

  if (!visible.length) {
    grid.innerHTML = `<div class="admin-empty-box" style="grid-column:1/-1;">No products matched in ${escapeHtml(activeCat.name)}.</div>`;
    updateSelectionUi(visible);
    return;
  }

  grid.innerHTML = visible
    .map((m) => {
      const checked = uiState.selectedProductIds.has(m.slug);
      const badge = m.status === "draft" ? "DRAFT" : m.googleDriveFileId ? "DRIVE" : "CATALOG";
      const thumb = resolveMediaUrl(m.mainImage || activeCat.fallbackHeroImage || "assets/favicon.png");
      return `
        <article class="admin-prod-card ${checked ? "is-selected" : ""}" data-prod-slug="${escapeHtml(m.slug)}">
          <div class="admin-prod-card-top">
            <label class="admin-prod-checkbox-label" title="Select product">
              <input type="checkbox" class="admin-prod-check" data-prod-slug="${escapeHtml(m.slug)}" ${checked ? "checked" : ""}>
            </label>
            <span class="admin-prod-flag">${escapeHtml(badge)}</span>
            <img src="${escapeHtml(thumb)}" alt="${escapeHtml(m.title)}" loading="lazy">
          </div>
          <div class="admin-prod-card-body">
            <h4 class="admin-prod-name">${escapeHtml(m.title)}</h4>
            <div class="admin-prod-sub">${escapeHtml(m.priceLabel || "Price on Request")} &bull; Order #${m.displayOrder ?? 0}</div>
            <div class="admin-prod-actions">
              <button type="button" class="admin-icon-action" data-action="quick-img" data-prod-slug="${escapeHtml(m.slug)}" title="Replace Primary Image">
                <i class="fas fa-image" aria-hidden="true"></i>
                <span>Replace Img</span>
              </button>
              <button type="button" class="admin-icon-action" data-action="toggle-pub" data-prod-slug="${escapeHtml(m.slug)}" title="${m.status === "published" ? "Unpublish to Draft" : "Publish"}">
                <i class="fas fa-${m.status === "published" ? "eye-slash" : "globe"}" aria-hidden="true"></i>
              </button>
              <button type="button" class="admin-icon-action" data-action="edit" data-prod-slug="${escapeHtml(m.slug)}" title="Edit Product">
                <i class="fas fa-pen" aria-hidden="true"></i>
                <span>Edit</span>
              </button>
              <button type="button" class="admin-icon-action is-delete" data-action="delete" data-prod-slug="${escapeHtml(m.slug)}" title="Delete Product">
                <i class="fas fa-trash" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </article>
      `;
    })
    .join("");

  bindImageFallbacks(grid);

  grid.querySelectorAll(".admin-prod-check").forEach((cb) => {
    cb.addEventListener("change", () => {
      const slug = cb.dataset.prodSlug;
      if (cb.checked) uiState.selectedProductIds.add(slug);
      else uiState.selectedProductIds.delete(slug);
      cb.closest(".admin-prod-card")?.classList.toggle("is-selected", cb.checked);
      updateSelectionUi(visible);
    });
  });

  grid.querySelectorAll("[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action;
      const slug = btn.dataset.prodSlug;
      const prod = uiState.products.find((p) => p.slug === slug);
      if (!prod) return;

      if (action === "edit") {
        openEditProductModal(prod);
      } else if (action === "quick-img") {
        uiState.quickReplaceTarget = prod;
        const quickInput = document.getElementById("quick-replace-image-input");
        if (quickInput) {
          quickInput.value = "";
          quickInput.click();
        }
      } else if (action === "toggle-pub") {
        const nextStatus = prod.status === "published" ? "draft" : "published";
        try {
          await apiFetch(`/api/products/${encodeURIComponent(prod.slug)}`, {
            method: "PATCH",
            auth: true,
            body: { status: nextStatus }
          });
          showToast(`Product "${prod.title}" marked as ${nextStatus}.`);
          await loadAllAdminData();
        } catch (err) {
          showToast(err.message, true);
        }
      } else if (action === "delete") {
        const ok = window.confirm(
          `Delete "${prod.title}"? Its Google Drive image will also be removed if no other product or profile uses it.`
        );
        if (!ok) return;
        try {
          await apiFetch(`/api/products/${encodeURIComponent(prod.slug)}`, {
            method: "DELETE",
            auth: true
          });
          uiState.selectedProductIds.delete(prod.slug);
          showToast(`Deleted "${prod.title}".`);
          await loadAllAdminData();
        } catch (err) {
          showToast(err.message, true);
        }
      }
    });
  });

  updateSelectionUi(visible);
}

// Create Category
document.getElementById("admin-new-cat-toggle")?.addEventListener("click", () => {
  const form = document.getElementById("admin-create-cat-form");
  if (form) form.hidden = !form.hidden;
});
document.getElementById("admin-new-cat-cancel")?.addEventListener("click", () => {
  const form = document.getElementById("admin-create-cat-form");
  if (form) form.hidden = true;
});
document.getElementById("admin-create-cat-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("new-cat-name")?.value.trim();
  const tagline = document.getElementById("new-cat-tagline")?.value.trim();
  try {
    const res = await apiFetch("/api/categories", {
      method: "POST",
      auth: true,
      body: { name, tagline, isActive: true }
    });
    e.target.reset();
    e.target.hidden = true;
    uiState.selectedCategorySlug = res.category.slug;
    showToast(`Created category "${res.category.name}" and linked Google Drive folder.`);
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

// Edit Category
document.getElementById("admin-cat-rename-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const activeCat = getSelectedCategory();
  if (!activeCat) return;
  try {
    await apiFetch(`/api/categories/${encodeURIComponent(activeCat.slug)}`, {
      method: "PATCH",
      auth: true,
      body: {
        name: document.getElementById("cat-edit-title")?.value.trim(),
        tagline: document.getElementById("cat-edit-tagline")?.value.trim(),
        description: document.getElementById("cat-edit-description")?.value.trim(),
        displayOrder: Number(document.getElementById("cat-edit-order")?.value || 0),
        isActive: Boolean(document.getElementById("cat-edit-active")?.checked)
      }
    });
    showToast("Category saved.");
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("cat-sync-drive-btn")?.addEventListener("click", async () => {
  const activeCat = getSelectedCategory();
  if (!activeCat) return;
  try {
    await apiFetch(`/api/categories/${encodeURIComponent(activeCat.slug)}`, {
      method: "PATCH",
      auth: true,
      body: { syncDriveFolder: true }
    });
    showToast(`Verified Google Drive folder for ${activeCat.name}.`);
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

// Add Product Image Upload (uploads directly to target category's Drive folder)
document.getElementById("new-prod-category")?.addEventListener("change", (e) => {
  const chosen = uiState.categories.find((c) => c.slug === e.target.value);
  if (chosen) {
    document.getElementById("add-prod-target-cat").textContent = chosen.name;
  }
});

document.getElementById("new-prod-images")?.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  const catSlug = document.getElementById("new-prod-category")?.value || uiState.selectedCategorySlug;
  const progEl = document.getElementById("new-prod-upload-progress");

  try {
    for (let i = 0; i < files.length; i++) {
      if (progEl) {
        progEl.hidden = false;
        progEl.textContent = `Uploading image ${i + 1} of ${files.length} to SVL Machines/${catSlug}...`;
      }
      const asset = await uploadFileToDriveEndpoint(files[i], { categorySlug: catSlug });
      uiState.pendingAddImages.push(asset);
      renderPendingAddPreviews();
    }
    showToast(`Uploaded ${files.length} image(s) to Google Drive.`);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    if (progEl) progEl.hidden = true;
    e.target.value = "";
  }
});

document.getElementById("new-prod-pick-drive-btn")?.addEventListener("click", () => {
  const catSlug = document.getElementById("new-prod-category")?.value || uiState.selectedCategorySlug;
  openDriveBrowserModal({ categorySlug: catSlug }, (picked) => {
    uiState.pendingAddImages.push(picked);
    renderPendingAddPreviews();
    showToast(`Attached "${picked.fileName}" from Google Drive.`);
  });
});

document.getElementById("new-prod-preview-btn")?.addEventListener("click", () => {
  const catSlug = document.getElementById("new-prod-category")?.value || uiState.selectedCategorySlug;
  const cat = uiState.categories.find((c) => c.slug === catSlug);
  openPreviewModal({
    title: document.getElementById("new-prod-name")?.value.trim() || "Untitled Product",
    categoryTitle: cat?.name || catSlug,
    priceLabel: document.getElementById("new-prod-price")?.value.trim() || "Price on Request",
    description: document.getElementById("new-prod-desc")?.value.trim() || "",
    status: document.getElementById("new-prod-status")?.value || "published",
    imageUrl: uiState.pendingAddImages[0]?.url || cat?.fallbackHeroImage || "assets/favicon.png"
  });
});

document.getElementById("admin-add-product-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const catSlug = document.getElementById("new-prod-category")?.value || uiState.selectedCategorySlug;
  const title = document.getElementById("new-prod-name")?.value.trim();
  const priceLabel = document.getElementById("new-prod-price")?.value.trim() || "Price on Request";
  const status = document.getElementById("new-prod-status")?.value || "published";
  const description = document.getElementById("new-prod-desc")?.value.trim() || "";

  if (!uiState.pendingAddImages.length) {
    return showToast("Please upload a product image or choose an existing one from Google Drive.", true);
  }

  const submitBtn = document.getElementById("new-prod-submit-btn");
  if (submitBtn) submitBtn.disabled = true;

  try {
    await apiFetch("/api/products/create", {
      method: "POST",
      auth: true,
      body: {
        categorySlug: catSlug,
        title,
        priceLabel,
        description,
        status,
        googleDriveFileId: uiState.pendingAddImages[0].fileId || null,
        imageUrl: uiState.pendingAddImages[0].url,
        galleryImages: uiState.pendingAddImages.map((img) => ({
          fileId: img.fileId || null,
          url: img.url
        })),
        cleanupOnFail: true
      }
    });
    e.target.reset();
    uiState.pendingAddImages = [];
    renderPendingAddPreviews();
    uiState.selectedCategorySlug = catSlug;
    showToast(`Saved "${title}" (${status}) in Supabase & Google Drive.`);
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

// Product Filter / Search / Bulk Delete
document.getElementById("admin-prod-search")?.addEventListener("input", (e) => {
  uiState.productSearchQuery = e.target.value;
  renderCatalogSection();
});
document.getElementById("admin-prod-status-filter")?.addEventListener("change", (e) => {
  uiState.productStatusFilter = e.target.value;
  renderCatalogSection();
});
document.getElementById("admin-select-all-btn")?.addEventListener("click", () => {
  const activeCat = getSelectedCategory();
  if (!activeCat) return;
  const q = uiState.productSearchQuery.trim().toLowerCase();
  const visible = uiState.products.filter(
    (p) =>
      p.categoryId === activeCat.id &&
      (uiState.productStatusFilter === "all" || p.status === uiState.productStatusFilter) &&
      (!q || `${p.title} ${p.description}`.toLowerCase().includes(q))
  );
  const allSelected =
    visible.length > 0 && visible.every((m) => uiState.selectedProductIds.has(m.slug));
  if (allSelected) visible.forEach((m) => uiState.selectedProductIds.delete(m.slug));
  else visible.forEach((m) => uiState.selectedProductIds.add(m.slug));
  renderCatalogSection();
});
document.getElementById("admin-clear-sel-btn")?.addEventListener("click", () => {
  uiState.selectedProductIds.clear();
  renderCatalogSection();
});
document.getElementById("admin-bulk-delete-btn")?.addEventListener("click", async () => {
  const ids = Array.from(uiState.selectedProductIds);
  if (!ids.length) return;
  if (!window.confirm(`Delete ${ids.length} selected product(s)?`)) return;
  try {
    const res = await apiFetch("/api/products/bulk-delete", {
      method: "POST",
      auth: true,
      body: { ids }
    });
    uiState.selectedProductIds.clear();
    showToast(`Deleted ${res.deletedCount} product(s).`);
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

// Quick Replace Primary Image
document.getElementById("quick-replace-image-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  const target = uiState.quickReplaceTarget;
  uiState.quickReplaceTarget = null;
  e.target.value = "";
  if (!file || !target) return;

  try {
    const cat = uiState.categories.find((c) => c.id === target.categoryId);
    const asset = await uploadFileToDriveEndpoint(file, {
      categorySlug: cat?.slug || uiState.selectedCategorySlug
    });
    await apiFetch(`/api/products/${encodeURIComponent(target.slug)}`, {
      method: "PATCH",
      auth: true,
      body: {
        googleDriveFileId: asset.fileId,
        imageUrl: asset.url
      }
    });
    showToast(`Replaced primary image for "${target.title}".`);
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

// ============================================================================
// EDIT PRODUCT MODAL & PREVIEW
// ============================================================================
const editProdModal = document.getElementById("admin-edit-product-modal");
const previewModal = document.getElementById("admin-preview-modal");

function openPreviewModal({ title, categoryTitle, priceLabel, description, status, imageUrl }) {
  const body = document.getElementById("preview-modal-body");
  if (!body || !previewModal) return;
  body.innerHTML = `
    <div style="display:grid;grid-template-columns:minmax(180px,240px) 1fr;gap:18px;align-items:start;">
      <div style="border-radius:12px;overflow:hidden;border:1px solid var(--line-strong);background:#08162a;">
        <img src="${escapeHtml(resolveMediaUrl(imageUrl))}" alt="${escapeHtml(title)}" style="width:100%;aspect-ratio:1/1;object-fit:cover;display:block;">
      </div>
      <div>
        <span class="admin-kicker">${escapeHtml(categoryTitle)} &bull; ${escapeHtml(String(status).toUpperCase())}</span>
        <h3 style="margin:6px 0;color:#fff;">${escapeHtml(title)}</h3>
        <div style="color:var(--cyan);font-weight:700;margin-bottom:10px;">${escapeHtml(priceLabel || "Price on Request")}</div>
        <p style="font-size:13.5px;line-height:1.55;color:var(--text-body);">${escapeHtml(description || "No description provided.")}</p>
      </div>
    </div>
  `;
  bindImageFallbacks(body);
  previewModal.hidden = false;
}

document.getElementById("preview-modal-close")?.addEventListener("click", () => {
  if (previewModal) previewModal.hidden = true;
});

function renderEditProductGallery() {
  const grid = document.getElementById("edit-prod-gallery-grid");
  if (!grid || !uiState.editingProduct) return;
  const gallery = uiState.editingProduct.gallery;
  grid.innerHTML = gallery
    .map(
      (item, idx) => `
      <div class="admin-edit-gal-item ${idx === 0 ? "is-primary" : ""}">
        <img src="${escapeHtml(resolveMediaUrl(item.url))}" alt="Gallery ${idx + 1}" title="${idx === 0 ? "Primary image" : "Click to set primary"}" data-set-primary="${idx}">
        ${
          gallery.length > 1
            ? `<button type="button" class="admin-thumb-remove" data-remove-gal="${idx}" aria-label="Remove image">&times;</button>`
            : ""
        }
      </div>
    `
    )
    .join("");

  bindImageFallbacks(grid);
  grid.querySelectorAll("[data-set-primary]").forEach((img) => {
    img.addEventListener("click", () => {
      const idx = Number(img.dataset.setPrimary);
      if (idx <= 0) return;
      const g = uiState.editingProduct.gallery;
      const chosen = g[idx];
      uiState.editingProduct.gallery = [chosen, ...g.filter((_, i) => i !== idx)];
      renderEditProductGallery();
    });
  });

  grid.querySelectorAll("[data-remove-gal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.removeGal);
      if (uiState.editingProduct.gallery.length <= 1) return;
      uiState.editingProduct.gallery = uiState.editingProduct.gallery.filter((_, i) => i !== idx);
      renderEditProductGallery();
    });
  });
}

function openEditProductModal(prod) {
  const cat = uiState.categories.find((c) => c.id === prod.categoryId);
  const gallery = Array.isArray(prod.galleryEntries) && prod.galleryEntries.length
    ? prod.galleryEntries.map((g) => ({ fileId: g.fileId || null, url: g.url }))
    : [{ fileId: prod.googleDriveFileId || null, url: prod.mainImage || cat?.fallbackHeroImage || "" }];

  uiState.editingProduct = {
    dbId: prod.dbId,
    slug: prod.slug,
    categorySlug: cat?.slug || uiState.selectedCategorySlug,
    gallery
  };

  document.getElementById("edit-prod-modal-kicker").textContent = `EDIT PRODUCT • ${cat?.name || ""}`;
  document.getElementById("edit-prod-name").value = prod.title;
  document.getElementById("edit-prod-category").value = cat?.slug || "";
  document.getElementById("edit-prod-price").value = prod.priceLabel || "Price on Request";
  document.getElementById("edit-prod-status").value = prod.status || "published";
  document.getElementById("edit-prod-order").value = String(prod.displayOrder ?? 0);
  document.getElementById("edit-prod-desc").value = prod.description || "";
  renderEditProductGallery();
  if (editProdModal) editProdModal.hidden = false;
}

function closeEditProductModal() {
  if (editProdModal) editProdModal.hidden = true;
  uiState.editingProduct = null;
}

document.getElementById("edit-prod-modal-close")?.addEventListener("click", closeEditProductModal);
document.getElementById("edit-prod-cancel-btn")?.addEventListener("click", closeEditProductModal);
editProdModal?.addEventListener("click", (e) => {
  if (e.target === editProdModal) closeEditProductModal();
});

document.getElementById("edit-prod-replace-primary")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file || !uiState.editingProduct) return;
  const catSlug = document.getElementById("edit-prod-category")?.value || uiState.editingProduct.categorySlug;
  try {
    const asset = await uploadFileToDriveEndpoint(file, { categorySlug: catSlug });
    const rest = uiState.editingProduct.gallery.slice(1);
    uiState.editingProduct.gallery = [asset, ...rest];
    renderEditProductGallery();
    showToast("Replacement image uploaded to Google Drive.");
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("edit-prod-add-gallery")?.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length || !uiState.editingProduct) return;
  const catSlug = document.getElementById("edit-prod-category")?.value || uiState.editingProduct.categorySlug;
  try {
    for (const file of files) {
      const asset = await uploadFileToDriveEndpoint(file, { categorySlug: catSlug });
      uiState.editingProduct.gallery.push(asset);
    }
    renderEditProductGallery();
    showToast(`Added ${files.length} gallery image(s) to Google Drive.`);
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("edit-prod-pick-drive-btn")?.addEventListener("click", () => {
  if (!uiState.editingProduct) return;
  const catSlug = document.getElementById("edit-prod-category")?.value || uiState.editingProduct.categorySlug;
  openDriveBrowserModal({ categorySlug: catSlug }, (picked) => {
    uiState.editingProduct.gallery.unshift(picked);
    renderEditProductGallery();
    showToast(`Set "${picked.fileName}" as primary product image.`);
  });
});

document.getElementById("edit-prod-preview-btn")?.addEventListener("click", () => {
  if (!uiState.editingProduct) return;
  const catSlug = document.getElementById("edit-prod-category")?.value;
  const cat = uiState.categories.find((c) => c.slug === catSlug);
  openPreviewModal({
    title: document.getElementById("edit-prod-name")?.value.trim() || "Product",
    categoryTitle: cat?.name || catSlug,
    priceLabel: document.getElementById("edit-prod-price")?.value.trim() || "Price on Request",
    description: document.getElementById("edit-prod-desc")?.value.trim() || "",
    status: document.getElementById("edit-prod-status")?.value || "published",
    imageUrl: uiState.editingProduct.gallery[0]?.url || "assets/favicon.png"
  });
});

document.getElementById("admin-edit-product-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!uiState.editingProduct) return;

  const { slug, gallery } = uiState.editingProduct;
  const primary = gallery[0] || {};
  const nextCategorySlug = document.getElementById("edit-prod-category")?.value;

  try {
    await apiFetch(`/api/products/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      auth: true,
      body: {
        title: document.getElementById("edit-prod-name")?.value.trim(),
        categorySlug: nextCategorySlug,
        priceLabel: document.getElementById("edit-prod-price")?.value.trim() || "Price on Request",
        status: document.getElementById("edit-prod-status")?.value || "published",
        displayOrder: Number(document.getElementById("edit-prod-order")?.value || 0),
        description: document.getElementById("edit-prod-desc")?.value.trim() || "",
        googleDriveFileId: primary.fileId || null,
        imageUrl: primary.url || "",
        galleryImages: gallery.map((g) => ({ fileId: g.fileId || null, url: g.url }))
      }
    });
    closeEditProductModal();
    showToast("Product updated in Supabase & Google Drive.");
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

// ============================================================================
// SECTION 2: 3 PERMANENT LEADERSHIP PROFILES
// ============================================================================
const FOLDER_KEY_BY_SLOT = {
  1: "leadership_director",
  2: "leadership_managing_director",
  3: "leadership_third_profile"
};

function renderProfilesSection() {
  const grid = document.getElementById("admin-profiles-grid");
  if (!grid) return;

  grid.innerHTML = uiState.profiles
    .map((p) => {
      const slot = p.slot;
      const imgUrl = resolveMediaUrl(p.image || p.imageUrl || "");
      return `
        <form class="admin-profile-editor" data-profile-slot="${slot}">
          <div class="admin-card-head" style="margin-bottom:4px;">
            <div>
              <span class="admin-kicker">PERMANENT CARD 0${slot} (${escapeHtml(p.profileType)})</span>
              <h3>Profile Card ${slot}</h3>
            </div>
            <span class="admin-permanent-note">Permanent</span>
          </div>

          <div class="admin-profile-photo-preview">
            ${
              imgUrl
                ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(p.name)}">`
                : `<div class="admin-profile-empty-photo"><i class="fas fa-user-tie" aria-hidden="true"></i><span>No photo set</span></div>`
            }
            <span class="admin-profile-pill-preview">${escapeHtml(p.pill)}</span>
          </div>

          <div class="admin-profile-photo-actions" style="flex-wrap:wrap;">
            <label class="admin-btn-ghost admin-btn-sm admin-file-btn">
              <i class="fas fa-camera" aria-hidden="true"></i>
              <span>Upload Photo</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" data-prof-photo-input="${slot}" hidden>
            </label>
            <button type="button" class="admin-btn-ghost admin-btn-sm" data-prof-pick-drive="${slot}">
              <i class="fab fa-google-drive" aria-hidden="true"></i>
              <span>From Drive</span>
            </button>
            <button type="button" class="admin-btn-danger admin-btn-sm" data-prof-clear-photo="${slot}" ${imgUrl ? "" : "disabled"}>
              <i class="fas fa-ban" aria-hidden="true"></i>
              <span>Remove</span>
            </button>
          </div>

          <label class="admin-toggle-line">
            <input type="checkbox" data-prof-director="${slot}" ${p.isDirector ? "checked" : ""}>
            <span>Highlight card with Gold Director border</span>
          </label>

          <div class="admin-form-grid-2">
            <div class="admin-field">
              <label for="prof-pill-${slot}">Role Pill</label>
              <input type="text" id="prof-pill-${slot}" value="${escapeHtml(p.pill)}" required>
            </div>
            <div class="admin-field">
              <label for="prof-order-${slot}">Display Order</label>
              <input type="number" id="prof-order-${slot}" min="1" max="10" value="${escapeHtml(String(p.displayOrder ?? slot))}">
            </div>
          </div>

          <div class="admin-field">
            <label for="prof-name-${slot}">Full Name</label>
            <input type="text" id="prof-name-${slot}" value="${escapeHtml(p.name)}" required>
          </div>

          <div class="admin-field">
            <label for="prof-desig-${slot}">Designation</label>
            <input type="text" id="prof-desig-${slot}" value="${escapeHtml(p.designation)}">
          </div>

          <div class="admin-field">
            <label for="prof-desc-${slot}">Description</label>
            <textarea id="prof-desc-${slot}" rows="2">${escapeHtml(p.description)}</textarea>
          </div>

          <div class="admin-field">
            <label for="prof-tags-${slot}">Tags (comma-separated)</label>
            <input type="text" id="prof-tags-${slot}" value="${escapeHtml((p.tags || []).join(", "))}">
          </div>

          <button type="submit" class="admin-btn-primary admin-btn-full">
            <i class="fas fa-floppy-disk" aria-hidden="true"></i>
            <span>Save Profile ${slot}</span>
          </button>
        </form>
      `;
    })
    .join("");

  bindImageFallbacks(grid);

  const readProfileFields = (slot) => ({
    slot,
    pill: document.getElementById(`prof-pill-${slot}`)?.value.trim(),
    displayOrder: Number(document.getElementById(`prof-order-${slot}`)?.value || slot),
    name: document.getElementById(`prof-name-${slot}`)?.value.trim(),
    designation: document.getElementById(`prof-desig-${slot}`)?.value.trim(),
    description: document.getElementById(`prof-desc-${slot}`)?.value.trim(),
    isDirector: Boolean(grid.querySelector(`[data-prof-director="${slot}"]`)?.checked),
    tags: (document.getElementById(`prof-tags-${slot}`)?.value || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  });

  grid.querySelectorAll("[data-prof-photo-input]").forEach((inp) => {
    inp.addEventListener("change", async () => {
      const slot = Number(inp.dataset.profPhotoInput);
      const file = inp.files?.[0];
      inp.value = "";
      if (!file) return;
      try {
        const asset = await uploadFileToDriveEndpoint(file, {
          folderKey: FOLDER_KEY_BY_SLOT[slot]
        });
        await apiFetch(`/api/leadership/${slot}`, {
          method: "PATCH",
          auth: true,
          body: {
            ...readProfileFields(slot),
            googleDriveFileId: asset.fileId,
            imageUrl: asset.url
          }
        });
        showToast(`Uploaded photo for Leadership Profile ${slot} to Google Drive.`);
        await loadAllAdminData();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  grid.querySelectorAll("[data-prof-pick-drive]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = Number(btn.dataset.profPickDrive);
      openDriveBrowserModal({ folderKey: FOLDER_KEY_BY_SLOT[slot] }, async (picked) => {
        try {
          await apiFetch(`/api/leadership/${slot}`, {
            method: "PATCH",
            auth: true,
            body: {
              ...readProfileFields(slot),
              googleDriveFileId: picked.fileId,
              imageUrl: picked.url
            }
          });
          showToast(`Updated Leadership Profile ${slot} photo from Google Drive.`);
          await loadAllAdminData();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  });

  grid.querySelectorAll("[data-prof-clear-photo]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const slot = Number(btn.dataset.profClearPhoto);
      if (!window.confirm(`Remove photo from Profile Card ${slot}?`)) return;
      try {
        await apiFetch(`/api/leadership/${slot}`, {
          method: "PATCH",
          auth: true,
          body: {
            ...readProfileFields(slot),
            googleDriveFileId: null,
            imageUrl: ""
          }
        });
        showToast(`Removed photo from Profile Card ${slot}.`);
        await loadAllAdminData();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  grid.querySelectorAll("[data-profile-slot]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const slot = Number(form.dataset.profileSlot);
      try {
        await apiFetch(`/api/leadership/${slot}`, {
          method: "PATCH",
          auth: true,
          body: readProfileFields(slot)
        });
        showToast(`Saved Leadership Profile ${slot}.`);
        await loadAllAdminData();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

// ============================================================================
// SECTION 3: WEBSITE GALLERY
// ============================================================================
function renderGallerySection() {
  const grid = document.getElementById("admin-gallery-grid");
  if (!grid) return;
  if (!uiState.galleryItems.length) {
    grid.innerHTML = `<div class="admin-empty-box" style="grid-column:1/-1;">No Website Gallery items added yet.</div>`;
    return;
  }

  grid.innerHTML = uiState.galleryItems
    .map(
      (item) => `
      <article class="admin-prod-card">
        <div class="admin-prod-card-top">
          <span class="admin-prod-flag">GALLERY</span>
          <img src="${escapeHtml(resolveMediaUrl(item.image_url))}" alt="${escapeHtml(item.title)}" loading="lazy">
        </div>
        <div class="admin-prod-card-body">
          <h4 class="admin-prod-name">${escapeHtml(item.title)}</h4>
          <div class="admin-prod-sub">${escapeHtml(item.description || "Website Gallery")}</div>
          <div class="admin-prod-actions">
            <button type="button" class="admin-icon-action is-delete" data-del-gal="${item.id}" style="width:100%;">
              <i class="fas fa-trash" aria-hidden="true"></i>
              <span>Delete</span>
            </button>
          </div>
        </div>
      </article>
    `
    )
    .join("");

  bindImageFallbacks(grid);
  grid.querySelectorAll("[data-del-gal]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!window.confirm("Remove this Website Gallery item?")) return;
      try {
        await apiFetch(`/api/admin/gallery/${btn.dataset.delGal}`, {
          method: "DELETE",
          auth: true
        });
        showToast("Gallery item removed.");
        await loadAllAdminData();
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

document.getElementById("gal-file-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const asset = await uploadFileToDriveEndpoint(file, { folderKey: "website_gallery" });
    uiState.pendingGalleryAsset = asset;
    document.getElementById("gal-selected-label").textContent = `Uploaded: ${asset.fileName}`;
    showToast("Image uploaded to Website Gallery Drive folder.");
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("gal-pick-drive-btn")?.addEventListener("click", () => {
  openDriveBrowserModal({ folderKey: "website_gallery" }, (picked) => {
    uiState.pendingGalleryAsset = picked;
    document.getElementById("gal-selected-label").textContent = `Selected: ${picked.fileName}`;
  });
});

document.getElementById("admin-add-gallery-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!uiState.pendingGalleryAsset?.fileId) {
    return showToast("Please upload or choose an image from Google Drive first.", true);
  }
  const catVal = document.getElementById("gal-category")?.value;
  try {
    await apiFetch("/api/admin/gallery", {
      method: "POST",
      auth: true,
      body: {
        title: document.getElementById("gal-title")?.value.trim(),
        description: document.getElementById("gal-desc")?.value.trim() || "",
        categoryId: catVal ? Number(catVal) : null,
        googleDriveFileId: uiState.pendingGalleryAsset.fileId
      }
    });
    e.target.reset();
    uiState.pendingGalleryAsset = null;
    document.getElementById("gal-selected-label").textContent = "No image selected";
    showToast("Website Gallery item saved.");
    await loadAllAdminData();
  } catch (err) {
    showToast(err.message, true);
  }
});

// ============================================================================
// SECTION 4: QUOTE REQUESTS PORTAL
// ============================================================================
const SORT_LABELS = {
  date: "Date Requested",
  customerName: "Customer Name",
  productName: "Product Name",
  productCategory: "Product Category",
  status: "Status"
};

function renderRequestFilters() {
  const catSel = document.getElementById("req-filter-category");
  if (!catSel) return;
  const prev = uiState.reqCategoryFilter;
  catSel.innerHTML =
    `<option value="all">All Categories</option>` +
    uiState.categories
      .map((c) => `<option value="${escapeHtml(c.slug)}">${escapeHtml(c.code)}. ${escapeHtml(c.name)}</option>`)
      .join("");
  catSel.value = prev;
}

function syncSortDropdownUi() {
  const fieldLabel = SORT_LABELS[uiState.reqSortField] || "Date Requested";
  const dirWord = uiState.reqSortDir === "asc" ? "Asc" : "Desc";
  const arrow = uiState.reqSortDir === "asc" ? "↑" : "↓";
  document.getElementById("req-sort-label").textContent = `Sort: ${fieldLabel} (${arrow} ${dirWord})`;
  document.getElementById("req-sort-summary").textContent = `Sorted by ${fieldLabel} (${uiState.reqSortDir === "asc" ? "Ascending" : "Descending"})`;
  document.getElementById("req-sort-icon").className =
    `fas ${uiState.reqSortDir === "asc" ? "fa-arrow-down-short-wide" : "fa-arrow-up-wide-short"}`;

  document.querySelectorAll(".admin-sort-option").forEach((opt) => {
    const isActive = opt.dataset.sortField === uiState.reqSortField;
    opt.classList.toggle("is-active", isActive);
    const badge = opt.querySelector("[data-dir-badge]");
    if (badge) badge.textContent = isActive ? `${arrow} ${dirWord}` : "Asc / Desc";
  });
}

function getFilteredSortedRequests() {
  const q = uiState.reqSearchQuery.trim().toLowerCase();
  const filtered = uiState.requests.filter((req) => {
    if (uiState.reqStatusFilter !== "all" && req.status !== uiState.reqStatusFilter) return false;
    if (uiState.reqCategoryFilter !== "all" && req.productCategorySlug !== uiState.reqCategoryFilter) return false;
    if (uiState.reqSourceFilter !== "all" && req.source !== uiState.reqSourceFilter) return false;
    if (q) {
      const hay = `${req.id} ${req.customerName} ${req.email} ${req.phone} ${req.companyName} ${req.productName} ${req.productCategory} ${req.message}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const factor = uiState.reqSortDir === "asc" ? 1 : -1;
  return [...filtered].sort((a, b) => {
    let cmp = 0;
    if (uiState.reqSortField === "date") {
      cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    } else if (uiState.reqSortField === "customerName") {
      cmp = (a.customerName || "").localeCompare(b.customerName || "");
    } else if (uiState.reqSortField === "productName") {
      cmp = (a.productName || "").localeCompare(b.productName || "");
    } else if (uiState.reqSortField === "productCategory") {
      cmp = (a.productCategory || "").localeCompare(b.productCategory || "");
    } else if (uiState.reqSortField === "status") {
      cmp = (a.status || "").localeCompare(b.status || "");
    }
    return cmp * factor;
  });
}

function renderRequestsSection() {
  renderRequestFilters();
  syncSortDropdownUi();

  const all = uiState.requests;
  const statsStrip = document.getElementById("requests-stats-strip");
  if (statsStrip) {
    const newCount = all.filter((r) => r.status === "New").length;
    const failedEmailCount = all.filter((r) => r.emailStatus === "failed").length;
    const quotedCount = all.filter((r) => r.status === "Quoted" || r.status === "Closed").length;

    statsStrip.innerHTML = `
      <article class="admin-stat-card">
        <span class="admin-stat-label">Total Quotations</span>
        <strong class="admin-stat-value tabular-nums">${all.length}</strong>
        <span class="admin-stat-sub">Stored in Supabase</span>
      </article>
      <article class="admin-stat-card">
        <span class="admin-stat-label">New Inquiries</span>
        <strong class="admin-stat-value tabular-nums" style="color:var(--gold);">${newCount}</strong>
        <span class="admin-stat-sub">Awaiting review</span>
      </article>
      <article class="admin-stat-card">
        <span class="admin-stat-label">Email Delivery Failures</span>
        <strong class="admin-stat-value tabular-nums" style="color:${failedEmailCount ? "#FCA5A5" : "#4ADE80"};">${failedEmailCount}</strong>
        <span class="admin-stat-sub">Retryable from details view</span>
      </article>
      <article class="admin-stat-card">
        <span class="admin-stat-label">Quoted / Closed</span>
        <strong class="admin-stat-value tabular-nums" style="color:#4ADE80;">${quotedCount}</strong>
        <span class="admin-stat-sub">Completed inquiries</span>
      </article>
    `;
  }

  const sorted = getFilteredSortedRequests();
  document.getElementById("req-visible-count").textContent =
    `Showing ${sorted.length} of ${all.length} Quote Request(s)`;

  const listEl = document.getElementById("admin-requests-list");
  if (!listEl) return;

  if (!sorted.length) {
    listEl.innerHTML = `<div class="admin-empty-box">No customer quote requests matched your active filters.</div>`;
    return;
  }

  listEl.innerHTML = sorted
    .map((req) => {
      const statusCls = `status-${String(req.status || "New").toLowerCase().replace(/\s+/g, "-")}`;
      const msgCount = (req.messages || []).length || 1;
      const thumbSrc = resolveMediaUrl(req.productImage || "assets/favicon.png");
      const emailBadge =
        req.emailStatus === "sent"
          ? `<span class="admin-status-badge is-ok">Email Sent</span>`
          : req.emailStatus === "failed"
            ? `<span class="admin-status-badge is-err">Email Failed</span>`
            : `<span class="admin-status-badge is-warn">Email Pending</span>`;
      return `
        <article class="admin-request-row" data-req-id="${escapeHtml(req.id)}">
          <div class="admin-req-customer-col">
            <div class="admin-req-top-meta">
              <span class="admin-req-id">${escapeHtml(req.id)}</span>
              <span class="admin-req-status-pill ${statusCls}">${escapeHtml(req.status)}</span>
              ${emailBadge}
              <span class="admin-req-date">${escapeHtml(req.source || "Website Quote Form")}</span>
            </div>
            <h4>${escapeHtml(req.customerName)} ${req.companyName ? `— ${escapeHtml(req.companyName)}` : ""}</h4>
            <div class="admin-req-contact-line">
              <span><i class="fas fa-envelope" aria-hidden="true"></i> ${escapeHtml(req.email || "—")}</span>
              <span><i class="fas fa-phone" aria-hidden="true"></i> ${escapeHtml(req.phone || "—")}</span>
            </div>
            <p class="admin-req-msg-preview">${escapeHtml(req.message || "No description provided.")}</p>
          </div>

          <div class="admin-req-product-col">
            <div class="admin-req-product-box">
              <img src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(req.productName || "Requested Product")}">
              <div style="min-width:0;">
                <div class="admin-req-prod-name">${escapeHtml(req.productName || "General Equipment Inquiry")}</div>
                <div class="admin-req-prod-cat">${escapeHtml(req.productCategory || "Machinery")}</div>
              </div>
            </div>
          </div>

          <div class="admin-req-actions-col">
            <span class="admin-req-date tabular-nums">${escapeHtml(formatDateTime(req.createdAt))}</span>
            <button type="button" class="admin-btn-primary admin-btn-sm" data-open-req="${escapeHtml(req.id)}">
              <i class="fas fa-user-check" aria-hidden="true"></i>
              <span>View Details (${msgCount})</span>
            </button>
          </div>
        </article>
      `;
    })
    .join("");

  bindImageFallbacks(listEl);
  listEl.querySelectorAll("[data-open-req]").forEach((btn) => {
    btn.addEventListener("click", () => openRequestDetailModal(btn.dataset.openReq));
  });
}

const sortDropdownEl = document.getElementById("req-sort-dropdown");
const sortTriggerBtn = document.getElementById("req-sort-trigger");
const sortMenuEl = document.getElementById("req-sort-menu");

sortTriggerBtn?.addEventListener("click", (e) => {
  e.stopPropagation();
  const nextOpen = sortMenuEl.hidden;
  sortMenuEl.hidden = !nextOpen;
  sortTriggerBtn.setAttribute("aria-expanded", String(nextOpen));
});
document.querySelectorAll(".admin-sort-option").forEach((opt) => {
  opt.addEventListener("click", () => {
    const field = opt.dataset.sortField;
    if (uiState.reqSortField === field) {
      uiState.reqSortDir = uiState.reqSortDir === "asc" ? "desc" : "asc";
    } else {
      uiState.reqSortField = field;
      uiState.reqSortDir = "asc";
    }
    if (sortMenuEl) sortMenuEl.hidden = true;
    sortTriggerBtn?.setAttribute("aria-expanded", "false");
    renderRequestsSection();
  });
});
document.addEventListener("click", (e) => {
  if (sortDropdownEl && !sortDropdownEl.contains(e.target) && sortMenuEl && !sortMenuEl.hidden) {
    sortMenuEl.hidden = true;
    sortTriggerBtn?.setAttribute("aria-expanded", "false");
  }
});

document.getElementById("req-search-input")?.addEventListener("input", (e) => {
  uiState.reqSearchQuery = e.target.value;
  renderRequestsSection();
});
document.getElementById("req-filter-status")?.addEventListener("change", (e) => {
  uiState.reqStatusFilter = e.target.value;
  renderRequestsSection();
});
document.getElementById("req-filter-category")?.addEventListener("change", (e) => {
  uiState.reqCategoryFilter = e.target.value;
  renderRequestsSection();
});
document.getElementById("req-filter-source")?.addEventListener("change", (e) => {
  uiState.reqSourceFilter = e.target.value;
  renderRequestsSection();
});

// Request Detail Modal
const reqDetailModal = document.getElementById("admin-request-detail-modal");

function openRequestDetailModal(reqId) {
  const req = uiState.requests.find((r) => r.id === reqId);
  if (!req || !reqDetailModal) return;

  document.getElementById("req-detail-kicker").textContent = `${req.id} • ${req.source || "Website"}`;
  document.getElementById("req-detail-title").textContent = `${req.customerName} — Quote Details`;

  const body = document.getElementById("req-detail-body");
  const msgs = Array.isArray(req.messages) ? req.messages : [];

  body.innerHTML = `
    <div class="admin-detail-grid-2">
      <div class="admin-detail-box">
        <h4>Customer &amp; Email Status</h4>
        <dl class="admin-detail-dl">
          <div><dt>Full Name</dt><dd>${escapeHtml(req.customerName)}</dd></div>
          <div><dt>Company</dt><dd>${escapeHtml(req.companyName || "Not specified")}</dd></div>
          <div><dt>Email</dt><dd><a href="mailto:${escapeHtml(req.email)}" style="color:var(--cyan);">${escapeHtml(req.email)}</a></dd></div>
          <div><dt>Phone</dt><dd><a href="tel:${escapeHtml(req.phone)}" style="color:var(--cyan);">${escapeHtml(req.phone)}</a></dd></div>
          <div><dt>Received</dt><dd class="tabular-nums">${escapeHtml(formatDateTime(req.createdAt))}</dd></div>
          <div><dt>Email Status</dt><dd>${escapeHtml(req.emailStatus)} ${req.emailError ? `(${escapeHtml(req.emailError)})` : ""}</dd></div>
          <div>
            <dt>Status</dt>
            <dd>
              <select id="detail-status-select" class="admin-select" style="min-height:36px;">
                ${REQUEST_STATUSES.map((st) => `<option value="${st}" ${req.status === st ? "selected" : ""}>${st}</option>`).join("")}
              </select>
            </dd>
          </div>
        </dl>
        ${
          req.emailStatus !== "sent"
            ? `<button type="button" class="admin-btn-primary admin-btn-sm" id="detail-retry-email-btn" style="margin-top:10px;">
                <i class="fas fa-envelope-circle-check" aria-hidden="true"></i>
                <span>Retry Admin Email Notification</span>
              </button>`
            : ""
        }
      </div>

      <div class="admin-detail-box">
        <h4>Requested Equipment</h4>
        <div class="admin-req-product-box" style="margin-bottom:12px;">
          <img src="${escapeHtml(resolveMediaUrl(req.productImage || "assets/favicon.png"))}" alt="${escapeHtml(req.productName)}" style="width:76px;height:76px;">
          <div>
            <div class="admin-req-prod-name" style="font-size:15px;">${escapeHtml(req.productName)}</div>
            <div class="admin-req-prod-cat" style="margin-top:3px;">${escapeHtml(req.productCategory || "Machinery")}</div>
          </div>
        </div>
        <p style="font-size:13.5px;color:var(--white);line-height:1.5;">${escapeHtml(req.message || "No additional notes.")}</p>
      </div>
    </div>

    <div class="admin-detail-box">
      <h4>Notes &amp; History (${msgs.length})</h4>
      <div class="admin-msg-thread">
        ${msgs
          .map(
            (m) => `
            <div class="admin-msg-bubble ${m.sender === "admin" ? "is-admin" : ""}">
              <div class="admin-msg-meta">
                <span>${escapeHtml(m.author || "Admin")}</span>
                <span class="tabular-nums">${escapeHtml(formatDateTime(m.timestamp))}</span>
              </div>
              <div style="font-size:13.5px;color:var(--text-body);">${escapeHtml(m.text)}</div>
            </div>
          `
          )
          .join("")}
      </div>

      <form id="detail-add-msg-form" style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap;">
        <input type="text" id="detail-msg-input" placeholder="Add internal follow-up note..." style="flex:1 1 260px;background:rgba(8,22,42,0.92);border:1px solid var(--line-strong);border-radius:10px;padding:10px 12px;color:#fff;font-size:13.5px;" required>
        <button type="submit" class="admin-btn-primary admin-btn-sm">Add Note</button>
      </form>
    </div>

    <div class="admin-modal-footer">
      <button type="button" class="admin-btn-danger admin-btn-sm" id="detail-delete-req-btn">Delete Request</button>
      <button type="button" class="admin-btn-primary admin-btn-sm" id="detail-done-btn">Done</button>
    </div>
  `;

  bindImageFallbacks(body);

  body.querySelector("#detail-status-select")?.addEventListener("change", async (e) => {
    try {
      await apiFetch(`/api/quotations/${encodeURIComponent(req.id)}`, {
        method: "PATCH",
        auth: true,
        body: { status: e.target.value }
      });
      showToast(`Status updated to "${e.target.value}".`);
      await loadAllAdminData();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  body.querySelector("#detail-retry-email-btn")?.addEventListener("click", async () => {
    try {
      await apiFetch(`/api/quotations/${encodeURIComponent(req.id)}/retry-email`, {
        method: "POST",
        auth: true
      });
      showToast("Notification email sent to configured administrator.");
      await loadAllAdminData();
      openRequestDetailModal(req.id);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  body.querySelector("#detail-add-msg-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const note = body.querySelector("#detail-msg-input")?.value.trim();
    if (!note) return;
    try {
      await apiFetch(`/api/quotations/${encodeURIComponent(req.id)}`, {
        method: "PATCH",
        auth: true,
        body: { adminNote: note }
      });
      await loadAllAdminData();
      openRequestDetailModal(req.id);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  body.querySelector("#detail-delete-req-btn")?.addEventListener("click", async () => {
    if (!window.confirm(`Delete quote request ${req.id}?`)) return;
    try {
      await apiFetch(`/api/quotations/${encodeURIComponent(req.id)}`, {
        method: "DELETE",
        auth: true
      });
      reqDetailModal.hidden = true;
      showToast(`Deleted request ${req.id}.`);
      await loadAllAdminData();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  body.querySelector("#detail-done-btn")?.addEventListener("click", () => {
    reqDetailModal.hidden = true;
  });

  reqDetailModal.hidden = false;
}

document.getElementById("req-detail-close")?.addEventListener("click", () => {
  if (reqDetailModal) reqDetailModal.hidden = true;
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeEditProductModal();
    closeDriveBrowserModal();
    if (previewModal) previewModal.hidden = true;
    if (reqDetailModal) reqDetailModal.hidden = true;
  }
});

// ============================================================================
// INIT
// ============================================================================
function renderAllSections() {
  renderDashboardSection();
  renderCatalogSection();
  renderProfilesSection();
  renderGallerySection();
  renderRequestsSection();
}

const sb = getSupabaseClient();
if (sb) {
  sb.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") {
      if (authScreen) authScreen.hidden = false;
      if (workspaceEl) workspaceEl.hidden = true;
      if (loginForm) loginForm.hidden = true;
      if (resetPwForm) resetPwForm.hidden = false;
      showAuthInfo("Set your new administrator password below.");
    }
  });
}

verifyAndEnterWorkspace();
