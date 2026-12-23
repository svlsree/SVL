import { escapeHtml } from "./shared-shell.js";
import { openCropQueue } from "./admin-cropper.js";
import {
  SCRATCH_TOKEN_STORAGE_KEY,
  apiFetch,
  apiUploadWithProgress,
  getCustomerPortalUrl,
  getSupabaseClient,
  isScratchAdminRoute,
  resolveMediaUrl
} from "./svl-api.js";
import {
  broadcastMaintenanceSync,
  computeMaintenanceViewState,
  fetchMaintenanceStatus,
  formatCountdownParts,
  initMaintenanceGate,
  openMaintenancePreviewModal
} from "./svl-maintenance.js";
import { REQUEST_STATUSES, broadcastSiteInfoSync, notifyStoreChange } from "./svl-store.js";
import {
  QUOTES_PAGE_SIZE,
  buildCalendarMonthCells,
  filterAndSortQuotes,
  formatReadableDateKey,
  groupQuotesByDate,
  paginateQuotes,
  pickDefaultCalendarTarget,
  toLocalDateKey
} from "./admin-quotes-utils.js";

// ============================================================================
// STATE
// ============================================================================
const uiState = {
  admin: null,
  activeTab: "catalog",
  categories: [],
  products: [],
  profiles: [],
  requests: [],
  selectedCategorySlug: "agricultural",
  productSearchQuery: "",
  showCategoryDrafts: false,
  selectedProductIds: new Set(),
  pendingAddImages: [], // [{ kind: "local", file, blob, previewUrl, fileName }]
  editingProduct: null, // { dbId, slug, categorySlug, gallery: [{ kind, fileId?, url?, file?, previewUrl? }] }
  quickReplaceTarget: null,
  pendingProfileMedia: {}, // { [slot]: { kind: "local", file, previewUrl } | { kind: "clear" } }
  reqSearchQuery: "",
  reqStatusFilter: "all",
  reqCategoryFilter: "all",
  reqSourceFilter: "all",
  reqSortField: "date",
  reqSortDir: "desc",
  reqViewMode: "list",
  reqDateScope: "3d",
  reqPage: 1,
  reqSelectMode: false,
  reqSelectedIds: new Set(),
  reqCalYear: new Date().getFullYear(),
  reqCalMonth: new Date().getMonth(),
  reqSelectedDate: toLocalDateKey(new Date()),
  siteInfo: {
    displayEmail: "info@svlmachines.com",
    displayPhone: "+91 9019727556"
  }
};

// ============================================================================
// DOM HELPERS
// ============================================================================
const authScreen = document.getElementById("admin-auth-screen");
const workspaceEl = document.getElementById("admin-workspace");
const loginForm = document.getElementById("admin-login-form");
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

/**
 * Real-time process tracker bound to a `.admin-process-box` element.
 * Shows actual stage labels and completion percentages without fake delays.
 */
function createProcessTracker(boxEl) {
  let hideTimer = null;
  const labelEl = boxEl?.querySelector(".admin-process-label");
  const pctEl = boxEl?.querySelector(".admin-process-pct");
  const fillEl = boxEl?.querySelector(".admin-process-fill");

  const applyState = (label, pct) => {
    if (!boxEl) return;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    boxEl.hidden = false;
    if (labelEl) labelEl.textContent = String(label || "");
    if (pctEl) pctEl.textContent = `${clamped}%`;
    if (fillEl) fillEl.style.width = `${clamped}%`;
  };

  return {
    start(label, pct = 0) {
      window.clearTimeout(hideTimer);
      if (!boxEl) return;
      boxEl.classList.remove("is-done", "is-error");
      applyState(label, pct);
    },
    update(label, pct) {
      if (!boxEl) return;
      boxEl.classList.remove("is-done", "is-error");
      applyState(label, pct);
    },
    done(label, { autoHideMs = 0 } = {}) {
      window.clearTimeout(hideTimer);
      if (!boxEl) return;
      boxEl.classList.remove("is-error");
      boxEl.classList.add("is-done");
      applyState(label, 100);
      if (autoHideMs > 0) {
        hideTimer = window.setTimeout(() => {
          boxEl.hidden = true;
          boxEl.classList.remove("is-done");
        }, autoHideMs);
      }
    },
    fail(label) {
      window.clearTimeout(hideTimer);
      if (!boxEl) return;
      boxEl.classList.remove("is-done");
      boxEl.classList.add("is-error");
      applyState(label || "Action failed.", 100);
    },
    hide() {
      window.clearTimeout(hideTimer);
      if (!boxEl) return;
      boxEl.hidden = true;
      boxEl.classList.remove("is-done", "is-error");
      if (fillEl) fillEl.style.width = "0%";
      if (pctEl) pctEl.textContent = "0%";
    }
  };
}

let confirmBusy = false;

/**
 * Displays a confirmation popup before executing destructive or visibility changes.
 * Transitions smoothly into an inline real-time progress bar after Okay is clicked.
 */
function openConfirmActionModal({
  kicker = "CONFIRM ACTION",
  title = "Confirm Action",
  message = "Are you sure you want to continue?",
  confirmLabel = "Okay",
  confirmDanger = false,
  task
}) {
  const modalEl = document.getElementById("admin-confirm-modal");
  const kickerEl = document.getElementById("confirm-modal-kicker");
  const titleEl = document.getElementById("confirm-modal-title");
  const msgEl = document.getElementById("confirm-modal-message");
  const progBoxEl = document.getElementById("confirm-modal-progress-box");
  const errEl = document.getElementById("confirm-modal-error");
  const cancelBtn = document.getElementById("confirm-modal-cancel-btn");
  const okayBtn = document.getElementById("confirm-modal-okay-btn");
  const closeBtn = document.getElementById("confirm-modal-close");

  if (!modalEl || !okayBtn || !cancelBtn || !closeBtn) {
    return Promise.resolve({ confirmed: false });
  }

  const tracker = createProcessTracker(progBoxEl);
  tracker.hide();
  confirmBusy = false;

  if (kickerEl) kickerEl.textContent = kicker;
  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  if (errEl) {
    errEl.hidden = true;
    errEl.textContent = "";
  }

  cancelBtn.disabled = false;
  cancelBtn.textContent = "Cancel";
  closeBtn.disabled = false;
  okayBtn.hidden = false;
  okayBtn.disabled = false;
  okayBtn.textContent = confirmLabel;
  okayBtn.className = confirmDanger ? "admin-btn-danger" : "admin-btn-primary";
  modalEl.hidden = false;
  okayBtn.focus();

  return new Promise((resolve) => {
    const cleanup = () => {
      cancelBtn.removeEventListener("click", onCancel);
      closeBtn.removeEventListener("click", onCancel);
      okayBtn.removeEventListener("click", onOkay);
      modalEl.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onEsc, true);
    };

    const finish = (payload) => {
      cleanup();
      confirmBusy = false;
      tracker.hide();
      modalEl.hidden = true;
      resolve(payload);
    };

    const onCancel = () => {
      if (confirmBusy) return;
      finish({ confirmed: false });
    };

    const onBackdrop = (e) => {
      if (e.target === modalEl && !confirmBusy) {
        onCancel();
      }
    };

    const onEsc = (e) => {
      if (e.key === "Escape" && !modalEl.hidden) {
        e.preventDefault();
        e.stopPropagation();
        if (!confirmBusy) onCancel();
      }
    };

    const onOkay = async () => {
      if (confirmBusy) return;
      confirmBusy = true;
      cancelBtn.disabled = true;
      closeBtn.disabled = true;
      okayBtn.disabled = true;
      if (errEl) {
        errEl.hidden = true;
        errEl.textContent = "";
      }

      if (typeof task !== "function") {
        finish({ confirmed: true });
        return;
      }

      try {
        const result = await task(tracker);
        finish({ confirmed: true, result });
      } catch (err) {
        confirmBusy = false;
        tracker.fail("Operation failed");
        if (errEl) {
          errEl.hidden = false;
          errEl.textContent = err.message || "Unable to complete action.";
        }
        cancelBtn.disabled = false;
        cancelBtn.textContent = "Close";
        closeBtn.disabled = false;
        okayBtn.hidden = true;
      }
    };

    cancelBtn.addEventListener("click", onCancel);
    closeBtn.addEventListener("click", onCancel);
    okayBtn.addEventListener("click", onOkay);
    modalEl.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onEsc, true);
  });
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
// AUTHENTICATION VERIFICATION
// ============================================================================
function revokeLocalItemUrl(item) {
  if (item && item.kind === "local" && item.previewUrl) {
    try {
      URL.revokeObjectURL(item.previewUrl);
    } catch {
      // Ignore cleanup errors
    }
  }
}

function revokeLocalListUrls(list) {
  if (!Array.isArray(list)) return;
  for (const item of list) revokeLocalItemUrl(item);
}

const IS_SCRATCH_ADMIN = isScratchAdminRoute();
let adminMaintController = null;
let scratchMaintBarBound = false;
let scratchMaintRaw = { enabled: false };
let scratchClockOffsetMs = 0;
let scratchMaintTickTimer = null;

function configureLoginFormForMode() {
  if (!IS_SCRATCH_ADMIN) return;
  const labelEl = document.querySelector('label[for="admin-login-id"]');
  const iconEl = loginIdInput?.parentElement?.querySelector("i");
  if (labelEl) labelEl.textContent = "Username";
  if (iconEl) iconEl.className = "fas fa-user";
  if (loginIdInput) {
    loginIdInput.type = "text";
    loginIdInput.name = "username";
    loginIdInput.placeholder = "";
  }
  if (loginPwInput) {
    loginPwInput.placeholder = "Enter password";
  }
}

configureLoginFormForMode();

function updateScratchMaintBarUi() {
  const barEl = document.getElementById("admin-maintenance-bar");
  const badgeEl = document.getElementById("admin-maint-status-badge");
  const metaEl = document.getElementById("admin-maint-meta-text");
  const toggleBtn = document.getElementById("admin-maint-toggle-btn");
  if (!barEl) return;

  const view = computeMaintenanceViewState(scratchMaintRaw, scratchClockOffsetMs);
  barEl.classList.toggle("is-active-maint", view.enabled && !view.isLocked);
  barEl.classList.toggle("is-locked-maint", view.isLocked);

  if (toggleBtn) {
    toggleBtn.className = view.enabled ? "admin-btn-maint-off" : "admin-btn-maint-on";
    toggleBtn.innerHTML = view.enabled
      ? '<i class="fas fa-power-off" aria-hidden="true"></i><span>Under Maintenance: Turn Off</span>'
      : '<i class="fas fa-screwdriver-wrench" aria-hidden="true"></i><span>Under Maintenance: Turn On</span>';
  }

  if (!view.enabled || view.phase === "off") {
    if (badgeEl) {
      badgeEl.className = "admin-status-badge is-ok";
      badgeEl.textContent = "OFF • Live Site Active";
    }
    if (metaEl) {
      metaEl.textContent =
        "Storefront pages and admin portal are operating normally. Turning on Under Maintenance shows a closable 7-day notice (with live timer during the final 1 day) before locking all pages.";
    }
    return;
  }

  const parts = formatCountdownParts(view.remainingMs);
  if (view.phase === "notice") {
    if (badgeEl) {
      badgeEl.className = "admin-status-badge is-warn";
      badgeEl.textContent = `ON • 7-Day Notice (${view.daysRemainingCeil}d left)`;
    }
    if (metaEl) {
      metaEl.textContent = `Scheduled maintenance notice is visible across the site (closable). Last 1-day countdown timer starts automatically before ${view.formattedStartDate}.`;
    }
  } else if (view.phase === "final_day") {
    if (badgeEl) {
      badgeEl.className = "admin-status-badge is-warn tabular-nums";
      badgeEl.textContent = `ON • Final 1-Day Timer (${parts.hh}:${parts.mm}:${parts.ss})`;
    }
    if (metaEl) {
      metaEl.textContent = `Final 24-hour countdown is active (${parts.hh}h ${parts.mm}m ${parts.ss}s until ${view.formattedStartDate}). Visitors can still dismiss until the timer reaches 00:00:00.`;
    }
  } else {
    if (badgeEl) {
      badgeEl.className = "admin-status-badge is-err";
      badgeEl.textContent = "ON • Site Locked Permanently";
    }
    if (metaEl) {
      metaEl.textContent =
        "Maintenance timer completed. Close buttons are disabled and all pages (plus adminsree.svlmachines.com after login) remain locked until you turn Under Maintenance off here.";
    }
  }
}

async function refreshScratchMaintenanceBar() {
  if (!IS_SCRATCH_ADMIN) return;
  const res = await fetchMaintenanceStatus();
  scratchMaintRaw = res.raw || { enabled: false };
  scratchClockOffsetMs = res.clockOffsetMs || 0;
  updateScratchMaintBarUi();
}

function initScratchMaintenanceBar() {
  const barEl = document.getElementById("admin-maintenance-bar");
  if (!IS_SCRATCH_ADMIN || !barEl) return;
  barEl.hidden = false;

  if (!scratchMaintBarBound) {
    scratchMaintBarBound = true;

    barEl.querySelectorAll("[data-maint-preview]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openMaintenancePreviewModal(btn.dataset.maintPreview || "notice");
      });
    });

    document.getElementById("admin-maint-toggle-btn")?.addEventListener("click", async () => {
      const nextEnabled = !computeMaintenanceViewState(scratchMaintRaw, scratchClockOffsetMs).enabled;
      await openConfirmActionModal({
        kicker: nextEnabled ? "ENABLE UNDER MAINTENANCE" : "RESTORE LIVE SITE",
        title: nextEnabled ? "Turn On Under Maintenance?" : "Turn Off Under Maintenance?",
        message: nextEnabled
          ? "Turning on Under Maintenance displays a closable 7-day notice across all pages and adminsree.svlmachines.com after login, shows a live timer during the last 1 day, and disables closing after time expires until turned off here."
          : "Turning off Under Maintenance will immediately remove the maintenance popup and restore normal access across all pages and portals.",
        confirmLabel: nextEnabled ? "Turn On" : "Turn Off",
        confirmDanger: nextEnabled,
        task: async (tracker) => {
          tracker.start(nextEnabled ? "Enabling under maintenance..." : "Turning off under maintenance...", 35);
          const res = await apiFetch("/api/maintenance/toggle", {
            method: "POST",
            auth: true,
            body: { enabled: nextEnabled }
          });
          scratchMaintRaw = res.maintenance || { enabled: nextEnabled };
          const srvMs = Date.parse(scratchMaintRaw.serverNow);
          scratchClockOffsetMs = Number.isFinite(srvMs) ? srvMs - Date.now() : 0;
          broadcastMaintenanceSync(scratchMaintRaw);
          updateScratchMaintBarUi();
          tracker.done(nextEnabled ? "Under Maintenance Turned On" : "Under Maintenance Turned Off");
          showToast(
            nextEnabled
              ? "Under Maintenance enabled (7-day notice active)."
              : "Under Maintenance turned off. Site is live."
          );
        }
      });
    });
  }

  refreshScratchMaintenanceBar();
  window.clearInterval(scratchMaintTickTimer);
  scratchMaintTickTimer = window.setInterval(updateScratchMaintBarUi, 1000);
}

async function verifyAndEnterWorkspace() {
  if (IS_SCRATCH_ADMIN) {
    let token = "";
    try {
      token = window.sessionStorage?.getItem(SCRATCH_TOKEN_STORAGE_KEY) || "";
    } catch {
      token = "";
    }
    if (!token) {
      uiState.admin = null;
      if (authScreen) authScreen.hidden = false;
      if (workspaceEl) workspaceEl.hidden = true;
      return false;
    }

    try {
      const verified = await apiFetch("/api/auth/verify", { auth: true });
      if (!verified?.admin?.isScratchAdmin || verified.admin.role !== "maintenance_admin") {
        throw new Error("Invalid maintenance portal credentials.");
      }
      uiState.admin = verified.admin;
      const emailEl = document.getElementById("admin-session-email");
      if (emailEl) {
        emailEl.textContent = `${verified.admin.email} (${verified.admin.role})`;
      }
      if (authScreen) authScreen.hidden = true;
      if (workspaceEl) workspaceEl.hidden = false;
      initScratchMaintenanceBar();
      await loadAllAdminData();
      return true;
    } catch (err) {
      try {
        window.sessionStorage?.removeItem(SCRATCH_TOKEN_STORAGE_KEY);
      } catch {
        // Ignore cleanup failure
      }
      uiState.admin = null;
      if (authScreen) authScreen.hidden = false;
      if (workspaceEl) workspaceEl.hidden = true;
      showAuthError(err.message || "Your session has expired. Please sign in again.");
      return false;
    }
  }

  const sb = getSupabaseClient();
  if (!sb) {
    showAuthError(
      "Authentication configuration is missing. Please contact your system administrator."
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
    if (verified?.admin?.isScratchAdmin) {
      throw new Error("Use standard administrator credentials for this portal.");
    }
    uiState.admin = verified.admin;
    const emailEl = document.getElementById("admin-session-email");
    if (emailEl) {
      emailEl.textContent = `${verified.admin.email} (${verified.admin.role})`;
    }
    if (authScreen) authScreen.hidden = true;
    if (workspaceEl) workspaceEl.hidden = false;
    const maintBar = document.getElementById("admin-maintenance-bar");
    if (maintBar) maintBar.hidden = true;
    await loadAllAdminData();
    if (!adminMaintController) {
      adminMaintController = initMaintenanceGate({ mode: "admin" });
    } else {
      adminMaintController.refresh();
    }
    return true;
  } catch (err) {
    await sb.auth.signOut();
    uiState.admin = null;
    adminMaintController?.stop();
    adminMaintController = null;
    if (authScreen) authScreen.hidden = false;
    if (workspaceEl) workspaceEl.hidden = true;
    showAuthError(err.message || "Your account is not authorized for administrator access.");
    return false;
  }
}

async function logoutAdmin() {
  window.clearInterval(scratchMaintTickTimer);
  adminMaintController?.stop();
  adminMaintController = null;
  if (IS_SCRATCH_ADMIN) {
    try {
      window.sessionStorage?.removeItem(SCRATCH_TOKEN_STORAGE_KEY);
    } catch {
      // Ignore cleanup failures
    }
  } else {
    const sb = getSupabaseClient();
    if (sb) {
      await sb.auth.signOut();
    }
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

  if (IS_SCRATCH_ADMIN) {
    const username = (loginIdInput?.value || "").trim();
    const password = loginPwInput?.value || "";
    if (!username || !password) {
      return showAuthError("Please enter both Username and Password.");
    }
    const submitBtn = document.getElementById("admin-login-submit");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const res = await apiFetch("/api/maintenance/login", {
        method: "POST",
        body: { username, password }
      });
      try {
        window.sessionStorage?.setItem(SCRATCH_TOKEN_STORAGE_KEY, res.token);
      } catch {
        throw new Error("Session storage is unavailable in this browser.");
      }
      await verifyAndEnterWorkspace();
    } catch (err) {
      showAuthError(err.message || "Invalid username or password.");
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
    return;
  }

  const sb = getSupabaseClient();
  if (!sb) {
    return showAuthError("Authentication service is not configured.");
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

document.getElementById("admin-logout-btn")?.addEventListener("click", logoutAdmin);
document.getElementById("admin-topbar-logout-btn")?.addEventListener("click", logoutAdmin);

// ============================================================================
// DATA LOADING
// ============================================================================
async function loadAllAdminData() {
  const [catRes, prodRes, profRes, reqRes, infoRes] = await Promise.allSettled([
    apiFetch("/api/categories?includeInactive=true", { auth: true }),
    apiFetch("/api/products?includeDrafts=true", { auth: true }),
    apiFetch("/api/leadership"),
    apiFetch("/api/quotations", { auth: true }),
    apiFetch("/api/site-info")
  ]);

  if (catRes.status === "fulfilled") {
    const rawCats = catRes.value.categories || [];
    uiState.categories = [...rawCats]
      .sort((a, b) => {
        if (a.slug === "other-equipments" && b.slug !== "other-equipments") return 1;
        if (b.slug === "other-equipments" && a.slug !== "other-equipments") return -1;
        return Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0);
      })
      .slice(0, 11);
  }
  if (prodRes.status === "fulfilled") uiState.products = prodRes.value.products || [];
  if (profRes.status === "fulfilled") uiState.profiles = profRes.value.profiles || [];
  if (reqRes.status === "fulfilled") uiState.requests = reqRes.value.requests || [];
  if (infoRes.status === "fulfilled" && infoRes.value?.info) {
    uiState.siteInfo = {
      displayEmail: infoRes.value.info.displayEmail || "info@svlmachines.com",
      displayPhone: infoRes.value.info.displayPhone || "+91 9019727556"
    };
  }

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
  catalog: { kicker: "SECTION 01 • CATALOG MANAGEMENT", title: "Categories & Products Manager" },
  profiles: { kicker: "SECTION 02 • HOMEPAGE LEADERSHIP", title: "3 Permanent Leadership Profiles" },
  requests: { kicker: "SECTION 03 • CUSTOMER QUOTATIONS", title: "Quote Requests & Email Portal" },
  info: { kicker: "SECTION 04 • PUBLIC CONTACT DETAILS", title: "Info — Display Email & Number" }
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
  const meta = TAB_TITLES[tabName] || TAB_TITLES.catalog;
  document.getElementById("admin-topbar-kicker").textContent = meta.kicker;
  document.getElementById("admin-topbar-title").textContent = meta.title;
  document.getElementById("admin-sidebar")?.classList.remove("is-open");
}

document.querySelectorAll(".admin-nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchAdminTab(btn.dataset.adminTab));
});
const adminSidebarEl = document.getElementById("admin-sidebar");
const adminMenuBtnEl = document.getElementById("admin-mobile-menu-btn");
adminMenuBtnEl?.addEventListener("click", (e) => {
  e.stopPropagation();
  adminSidebarEl?.classList.toggle("is-open");
});
document.addEventListener("click", (e) => {
  if (
    adminSidebarEl?.classList.contains("is-open") &&
    !adminSidebarEl.contains(e.target) &&
    !adminMenuBtnEl?.contains(e.target)
  ) {
    adminSidebarEl.classList.remove("is-open");
  }
});

// ============================================================================
// MEDIA UPLOAD & STAGED REORDER HELPERS
// ============================================================================
async function uploadImageAsset(
  file,
  { categorySlug = "", folderKey = "", productName = "", productFolderName = "", onProgress = null } = {}
) {
  const formData = new FormData();
  formData.append("image", file);
  if (categorySlug) formData.append("categorySlug", categorySlug);
  if (folderKey) formData.append("folderKey", folderKey);
  if (productName) formData.append("productName", productName);
  if (productFolderName) formData.append("productFolderName", productFolderName);

  const res = await apiUploadWithProgress("/api/drive/upload", formData, {
    auth: true,
    onProgress
  });
  return {
    fileId: res.asset.fileId,
    url: res.asset.imageUrl,
    fileName: res.asset.fileName
  };
}

async function uploadStagedGallery(list, { categorySlug, productTitle, tracker, startPct = 0, spanPct = 70 }) {
  const useSubfolder = list.length > 1;
  const resolved = [];
  let uploadCount = 0;
  const localTotal = list.filter((x) => x.kind === "local" && x.file).length;

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (item.kind === "local" && item.file) {
      uploadCount += 1;
      const currentNum = uploadCount;
      const sliceBase = startPct + ((currentNum - 1) / localTotal) * spanPct;
      const sliceSpan = spanPct / localTotal;

      tracker?.update(`Uploading image ${currentNum} of ${localTotal}...`, sliceBase);

      const asset = await uploadImageAsset(item.file, {
        categorySlug,
        productName: i === 0 ? productTitle : `${productTitle}-${i + 1}`,
        productFolderName: useSubfolder ? productTitle : "",
        onProgress: (ratio) => {
          const pct = Math.min(startPct + spanPct, sliceBase + ratio * sliceSpan);
          tracker?.update(
            `Uploading image ${currentNum} of ${localTotal} (${Math.round(ratio * 100)}%)...`,
            pct
          );
        }
      });
      resolved.push({ fileId: asset.fileId, url: asset.url });
    } else if (item.url || item.fileId) {
      resolved.push({ fileId: item.fileId || null, url: item.url });
    }
  }
  return resolved;
}

function renderStagedMediaGrid(container, list, { allowEmpty = true, onChange } = {}) {
  if (!container) return;
  if (!list.length) {
    container.innerHTML = "";
    return;
  }

  container.innerHTML = list
    .map((item, idx) => {
      const thumbSrc = item.kind === "local" ? item.previewUrl : resolveMediaUrl(item.url);
      const isPrimary = idx === 0;
      const canRemove = allowEmpty || list.length > 1;
      return `
        <div class="admin-media-tile ${isPrimary ? "is-primary" : ""}">
          <div class="admin-media-thumb-wrap">
            <img src="${escapeHtml(thumbSrc)}" alt="Product Image ${idx + 1}">
            <span class="admin-media-pos-badge">${isPrimary ? "#1 Primary" : `#${idx + 1}`}</span>
            ${item.kind === "local" ? `<span class="admin-media-local-pill">CROPPED</span>` : ""}
          </div>
          <div class="admin-media-tile-controls">
            <button type="button" class="admin-media-mini-btn" data-media-move="-1" data-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="Move Left" aria-label="Move image left">
              <i class="fas fa-arrow-left" aria-hidden="true"></i>
            </button>
            <button type="button" class="admin-media-mini-btn" data-media-move="1" data-idx="${idx}" ${idx === list.length - 1 ? "disabled" : ""} title="Move Right" aria-label="Move image right">
              <i class="fas fa-arrow-right" aria-hidden="true"></i>
            </button>
            ${
              isPrimary
                ? `<span class="admin-media-mini-btn" style="border-color:rgba(244,179,35,0.45);color:var(--gold);cursor:default;" title="Primary Cover"><i class="fas fa-star" aria-hidden="true"></i></span>`
                : `<button type="button" class="admin-media-mini-btn" data-media-primary="${idx}" title="Set as Primary Cover" aria-label="Set as primary cover"><i class="fas fa-star" aria-hidden="true"></i></button>`
            }
            <button type="button" class="admin-media-mini-btn is-remove" data-media-remove="${idx}" ${canRemove ? "" : "disabled"} title="Remove Image" aria-label="Remove image">
              <i class="fas fa-trash" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  bindImageFallbacks(container);

  container.querySelectorAll("[data-media-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.idx);
      const dir = Number(btn.dataset.mediaMove);
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= list.length) return;
      const copy = [...list];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      onChange?.(copy);
    });
  });

  container.querySelectorAll("[data-media-primary]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.mediaPrimary);
      if (idx <= 0 || idx >= list.length) return;
      const chosen = list[idx];
      onChange?.([chosen, ...list.filter((_, i) => i !== idx)]);
    });
  });

  container.querySelectorAll("[data-media-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.mediaRemove);
      if (!allowEmpty && list.length <= 1) return;
      revokeLocalItemUrl(list[idx]);
      onChange?.(list.filter((_, i) => i !== idx));
    });
  });
}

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

  const activeBtn = listEl.querySelector(".admin-cat-btn.is-active");
  if (activeBtn && listEl.scrollHeight > listEl.clientHeight) {
    const top = activeBtn.offsetTop;
    const bottom = top + activeBtn.offsetHeight;
    if (top < listEl.scrollTop) {
      listEl.scrollTop = top;
    } else if (bottom > listEl.scrollTop + listEl.clientHeight) {
      listEl.scrollTop = bottom - listEl.clientHeight;
    }
  }
}

function renderPendingAddPreviews() {
  const strip = document.getElementById("new-prod-previews");
  const resetBtn = document.getElementById("new-prod-reset-btn");
  if (resetBtn) {
    resetBtn.hidden = uiState.pendingAddImages.length === 0;
  }
  renderStagedMediaGrid(strip, uiState.pendingAddImages, {
    allowEmpty: true,
    onChange: (nextList) => {
      uiState.pendingAddImages = nextList;
      renderPendingAddPreviews();
    }
  });
}

function updateSelectionUi(visibleModels) {
  const selectedProds = uiState.products.filter((p) => uiState.selectedProductIds.has(p.slug));
  const count = selectedProds.length;
  const liveSelectedCount = selectedProds.filter((p) => p.status === "published" && p.isActive).length;
  const draftSelectedCount = selectedProds.filter((p) => p.status === "draft" || !p.isActive).length;

  document.getElementById("admin-sel-count").textContent = String(count);
  document.getElementById("admin-sel-count-inline").textContent = String(count);
  const hideCountEl = document.getElementById("admin-sel-hide-count");
  const unhideCountEl = document.getElementById("admin-sel-unhide-count");
  if (hideCountEl) hideCountEl.textContent = String(liveSelectedCount || count);
  if (unhideCountEl) unhideCountEl.textContent = String(draftSelectedCount || count);

  document.getElementById("admin-bulk-delete-btn").disabled = count === 0;
  document.getElementById("admin-bulk-hide-btn").disabled = count === 0;
  document.getElementById("admin-bulk-unhide-btn").disabled = count === 0;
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

function getCategoryVisibleSlices(activeCat) {
  const q = uiState.productSearchQuery.trim().toLowerCase();
  const catProducts = uiState.products.filter((p) => p.categoryId === activeCat.id);
  const matches = (p) => !q || `${p.title} ${p.description}`.toLowerCase().includes(q);

  const allDrafts = catProducts.filter((p) => p.status === "draft" || !p.isActive);
  const liveVisible = catProducts.filter((p) => p.status === "published" && p.isActive && matches(p));
  const draftVisible = allDrafts.filter(matches);
  return { catProducts, allDrafts, liveVisible, draftVisible };
}

function renderProductCardsInto(grid, list, activeCat, { isDraftGrid = false, emptyMsg = "" } = {}) {
  if (!grid) return;
  if (!list.length) {
    grid.innerHTML = `<div class="admin-empty-box" style="grid-column:1/-1;">${escapeHtml(emptyMsg)}</div>`;
    return;
  }

  grid.innerHTML = list
    .map((m) => {
      const checked = uiState.selectedProductIds.has(m.slug);
      const isHidden = m.status === "draft" || !m.isActive;
      const badge = isHidden ? "DRAFT" : "LIVE";
      const thumb = resolveMediaUrl(m.mainImage || activeCat.fallbackHeroImage || "assets/favicon.png");
      const toggleLabel = isHidden ? "Publish" : "Hide";
      const toggleIcon = isHidden ? "globe" : "eye-slash";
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
              <button type="button" class="admin-icon-action" data-action="toggle-pub" data-prod-slug="${escapeHtml(m.slug)}" title="${isHidden ? "Publish to Live Storefront" : "Hide into Saved Drafts"}">
                <i class="fas fa-${toggleIcon}" aria-hidden="true"></i>
                <span>${toggleLabel}</span>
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
      const currentCat = getSelectedCategory();
      if (currentCat) {
        const { liveVisible, draftVisible } = getCategoryVisibleSlices(currentCat);
        updateSelectionUi(uiState.showCategoryDrafts ? [...liveVisible, ...draftVisible] : liveVisible);
      }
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
        const nextStatus = prod.status === "published" && prod.isActive ? "draft" : "published";
        const isHiding = nextStatus === "draft";
        await openConfirmActionModal({
          kicker: isHiding ? "HIDE PRODUCT" : "PUBLISH PRODUCT",
          title: isHiding ? "Hide Product from Storefront?" : "Publish Product to Live Storefront?",
          message: isHiding
            ? `Hide "${prod.title}" from the live website and move it into Saved Drafts?`
            : `Publish "${prod.title}" to make it live on the website catalog?`,
          confirmLabel: "Okay",
          confirmDanger: false,
          task: async (tracker) => {
            tracker.start(isHiding ? "Hiding product..." : "Publishing product...", 30);
            await apiFetch(`/api/products/${encodeURIComponent(prod.slug)}`, {
              method: "PATCH",
              auth: true,
              body: { status: nextStatus, isActive: true }
            });
            tracker.update(
              isHiding ? "Moving to Saved Drafts..." : "Updating live catalog...",
              78
            );
            await loadAllAdminData();
            tracker.done(isHiding ? "Hidden in Drafts" : "Published");
            showToast(
              isHiding
                ? `Moved "${prod.title}" to Saved Drafts.`
                : `Published "${prod.title}" to live storefront.`
            );
          }
        });
      } else if (action === "delete") {
        await openConfirmActionModal({
          kicker: "DELETE PRODUCT",
          title: "Delete Product Permanently?",
          message: `Permanently delete "${prod.title}" and its stored product images? This cannot be undone.`,
          confirmLabel: "Okay",
          confirmDanger: true,
          task: async (tracker) => {
            tracker.start("Deleting product and removing images...", 30);
            await apiFetch(`/api/products/${encodeURIComponent(prod.slug)}`, {
              method: "DELETE",
              auth: true
            });
            uiState.selectedProductIds.delete(prod.slug);
            tracker.update("Refreshing catalog...", 78);
            await loadAllAdminData();
            tracker.done("Deleted");
            showToast(`Deleted "${prod.title}".`);
          }
        });
      }
    });
  });
}

function renderCatalogSection() {
  const navProductsBadge = document.getElementById("nav-badge-products");
  if (navProductsBadge) navProductsBadge.textContent = String(uiState.products.length);

  populateCategoryDropdowns();
  renderCategoryRail();

  const activeCat = getSelectedCategory();
  if (!activeCat) return;

  const targetCatEl = document.getElementById("add-prod-target-cat");
  if (targetCatEl) targetCatEl.textContent = activeCat.name;

  const { allDrafts, liveVisible, draftVisible } = getCategoryVisibleSlices(activeCat);

  const draftsToggleBtn = document.getElementById("admin-toggle-drafts-btn");
  const draftsLabelEl = document.getElementById("admin-drafts-toggle-label");
  const draftsDrawer = document.getElementById("admin-drafts-drawer");
  const draftsChevron = document.getElementById("admin-drafts-chevron");
  if (draftsLabelEl) {
    draftsLabelEl.textContent = `${uiState.showCategoryDrafts ? "Hide" : "Show"} Saved Drafts (${allDrafts.length})`;
  }
  if (draftsToggleBtn) {
    draftsToggleBtn.setAttribute("aria-expanded", String(uiState.showCategoryDrafts));
  }
  if (draftsDrawer) {
    draftsDrawer.hidden = !uiState.showCategoryDrafts;
  }
  if (draftsChevron) {
    draftsChevron.className = `fas fa-chevron-${uiState.showCategoryDrafts ? "up" : "down"}`;
  }

  document.getElementById("admin-prod-count-label").textContent =
    `Showing ${liveVisible.length} live product(s) in ${activeCat.name} • ${allDrafts.length} saved draft(s)`;

  const draftsGrid = document.getElementById("admin-drafts-grid");
  renderProductCardsInto(draftsGrid, draftVisible, activeCat, {
    isDraftGrid: true,
    emptyMsg: `No saved drafts in ${activeCat.name}.`
  });

  const grid = document.getElementById("admin-product-grid");
  renderProductCardsInto(grid, liveVisible, activeCat, {
    isDraftGrid: false,
    emptyMsg: `No live products matched in ${activeCat.name}.`
  });

  updateSelectionUi(uiState.showCategoryDrafts ? [...liveVisible, ...draftVisible] : liveVisible);
}

// Add Product Image Selection & Cropper Staging (uploads only when Save Product / Save as Draft is clicked)
const newProdTracker = createProcessTracker(document.getElementById("new-prod-progress-box"));

document.getElementById("new-prod-category")?.addEventListener("change", (e) => {
  const chosen = uiState.categories.find((c) => c.slug === e.target.value);
  const targetCatEl = document.getElementById("add-prod-target-cat");
  if (chosen && targetCatEl) {
    targetCatEl.textContent = chosen.name;
  }
});

document.getElementById("new-prod-images")?.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length) return;

  try {
    const cropped = await openCropQueue(files, {
      aspectRatio: 1,
      fitMode: "contain",
      backgroundColor: "#FFFFFF",
      outputWidth: 960,
      outputHeight: 960,
      labelPrefix: "Add Product Image"
    });
    if (!cropped.length) return;
    uiState.pendingAddImages = [...uiState.pendingAddImages, ...cropped];
    renderPendingAddPreviews();
    showToast(`Staged ${cropped.length} cropped image(s). Arrange order and click Save Product to upload.`);
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("new-prod-reset-btn")?.addEventListener("click", () => {
  revokeLocalListUrls(uiState.pendingAddImages);
  uiState.pendingAddImages = [];
  newProdTracker.hide();
  document.getElementById("admin-add-product-form")?.reset();
  const catSel = document.getElementById("new-prod-category");
  if (catSel && uiState.selectedCategorySlug) catSel.value = uiState.selectedCategorySlug;
  renderPendingAddPreviews();
  showToast("Cleared staged product form and images.");
});

document.getElementById("new-prod-preview-btn")?.addEventListener("click", () => {
  if (!uiState.pendingAddImages.length) {
    return showToast("Please select and crop a product image first to preview.", true);
  }
  const catSlug = document.getElementById("new-prod-category")?.value || uiState.selectedCategorySlug;
  const cat = uiState.categories.find((c) => c.slug === catSlug);
  openPreviewModal({
    title: document.getElementById("new-prod-name")?.value.trim() || "Untitled Product",
    categoryTitle: cat?.name || catSlug,
    priceLabel: document.getElementById("new-prod-price")?.value.trim() || "Price on Request",
    description: document.getElementById("new-prod-desc")?.value.trim() || "",
    status: document.getElementById("new-prod-status")?.value || "published",
    gallery: uiState.pendingAddImages
  });
});

async function submitNewProduct(forcedStatus = null) {
  const form = document.getElementById("admin-add-product-form");
  const catSlug = document.getElementById("new-prod-category")?.value || uiState.selectedCategorySlug;
  const title = document.getElementById("new-prod-name")?.value.trim();
  const priceLabel = document.getElementById("new-prod-price")?.value.trim() || "Price on Request";
  const status = forcedStatus || document.getElementById("new-prod-status")?.value || "published";
  const orderVal = Number(document.getElementById("new-prod-order")?.value || 0);
  const description = document.getElementById("new-prod-desc")?.value.trim() || "";

  if (!title) {
    return showToast("Product title is required.", true);
  }
  if (!uiState.pendingAddImages.length) {
    return showToast("Please select and crop at least one product image first.", true);
  }

  const submitBtn = document.getElementById("new-prod-submit-btn");
  const draftBtn = document.getElementById("new-prod-save-draft-btn");
  if (submitBtn) submitBtn.disabled = true;
  if (draftBtn) draftBtn.disabled = true;

  const isDraft = status === "draft";
  const localCount = uiState.pendingAddImages.filter((x) => x.kind === "local" && x.file).length;

  try {
    let uploadedGallery;
    if (localCount > 0) {
      newProdTracker.start("Uploading product images...", 4);
      uploadedGallery = await uploadStagedGallery(uiState.pendingAddImages, {
        categorySlug: catSlug,
        productTitle: title,
        tracker: newProdTracker,
        startPct: 4,
        spanPct: 68
      });
    } else {
      uploadedGallery = await uploadStagedGallery(uiState.pendingAddImages, {
        categorySlug: catSlug,
        productTitle: title
      });
    }

    newProdTracker.update(isDraft ? "Saving product as draft..." : "Saving product details...", 78);

    await apiFetch("/api/products/create", {
      method: "POST",
      auth: true,
      body: {
        categorySlug: catSlug,
        title,
        priceLabel,
        description,
        status,
        ...(orderVal >= 1 ? { displayOrder: orderVal } : {}),
        googleDriveFileId: uploadedGallery[0].fileId || null,
        imageUrl: uploadedGallery[0].url,
        galleryImages: uploadedGallery,
        cleanupOnFail: true
      }
    });

    newProdTracker.update(isDraft ? "Updating Saved Drafts..." : "Publishing to live storefront...", 92);

    revokeLocalListUrls(uiState.pendingAddImages);
    form?.reset();
    uiState.pendingAddImages = [];
    renderPendingAddPreviews();
    uiState.selectedCategorySlug = catSlug;
    if (isDraft) uiState.showCategoryDrafts = true;

    await loadAllAdminData();
    newProdTracker.done(isDraft ? "Saved as Draft" : "Published", { autoHideMs: 2600 });

    showToast(
      isDraft
        ? `Saved "${title}" to Saved Drafts.`
        : `Published "${title}" to live storefront.`
    );
  } catch (err) {
    newProdTracker.fail(err.message || "Failed to save product.");
    showToast(err.message, true);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
    if (draftBtn) draftBtn.disabled = false;
  }
}

document.getElementById("admin-add-product-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  submitNewProduct();
});

document.getElementById("new-prod-save-draft-btn")?.addEventListener("click", () => {
  const statusSel = document.getElementById("new-prod-status");
  if (statusSel) statusSel.value = "draft";
  submitNewProduct("draft");
});

// Product Filter / Search / Saved Drafts Toggle / Bulk Actions
document.getElementById("admin-toggle-drafts-btn")?.addEventListener("click", () => {
  uiState.showCategoryDrafts = !uiState.showCategoryDrafts;
  renderCatalogSection();
});
document.getElementById("admin-prod-search")?.addEventListener("input", (e) => {
  uiState.productSearchQuery = e.target.value;
  renderCatalogSection();
});
document.getElementById("admin-select-all-btn")?.addEventListener("click", () => {
  const activeCat = getSelectedCategory();
  if (!activeCat) return;
  const { liveVisible, draftVisible } = getCategoryVisibleSlices(activeCat);
  const visible = uiState.showCategoryDrafts ? [...liveVisible, ...draftVisible] : liveVisible;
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

async function handleBulkVisibility(targetStatus) {
  const ids = Array.from(uiState.selectedProductIds);
  if (!ids.length) return;
  const isHiding = targetStatus === "draft";

  await openConfirmActionModal({
    kicker: isHiding ? "HIDE SELECTED" : "PUBLISH SELECTED",
    title: isHiding ? `Hide ${ids.length} Selected Product(s)?` : `Unhide & Publish ${ids.length} Product(s)?`,
    message: isHiding
      ? `Hide ${ids.length} selected product(s) from the live storefront and move them into Saved Drafts?`
      : `Publish ${ids.length} selected product(s) to make them visible on the live storefront?`,
    confirmLabel: "Okay",
    confirmDanger: false,
    task: async (tracker) => {
      tracker.start(
        isHiding ? `Hiding ${ids.length} product(s)...` : `Publishing ${ids.length} product(s)...`,
        30
      );
      const res = await apiFetch("/api/products/bulk-status", {
        method: "POST",
        auth: true,
        body: { ids, status: targetStatus }
      });
      uiState.selectedProductIds.clear();
      if (isHiding) uiState.showCategoryDrafts = true;
      tracker.update(isHiding ? "Updating Saved Drafts..." : "Updating live storefront...", 78);
      await loadAllAdminData();
      tracker.done(isHiding ? "Hidden in Drafts" : "Published");
      showToast(
        isHiding
          ? `Moved ${res.updatedCount} selected product(s) to Saved Drafts.`
          : `Published ${res.updatedCount} selected product(s) to live storefront.`
      );
    }
  });
}

document.getElementById("admin-bulk-hide-btn")?.addEventListener("click", () => handleBulkVisibility("draft"));
document.getElementById("admin-bulk-unhide-btn")?.addEventListener("click", () => handleBulkVisibility("published"));

document.getElementById("admin-bulk-delete-btn")?.addEventListener("click", async () => {
  const ids = Array.from(uiState.selectedProductIds);
  if (!ids.length) return;

  await openConfirmActionModal({
    kicker: "BULK DELETE",
    title: `Delete ${ids.length} Selected Product(s)?`,
    message: `Permanently delete ${ids.length} selected product(s) and their unused product images? This cannot be undone.`,
    confirmLabel: "Okay",
    confirmDanger: true,
    task: async (tracker) => {
      tracker.start(`Deleting ${ids.length} product(s)...`, 30);
      const res = await apiFetch("/api/products/bulk-delete", {
        method: "POST",
        auth: true,
        body: { ids }
      });
      uiState.selectedProductIds.clear();
      tracker.update("Refreshing catalog...", 78);
      await loadAllAdminData();
      tracker.done("Deleted");
      showToast(`Deleted ${res.deletedCount} product(s).`);
    }
  });
});

// Quick Replace Image from Product Card -> Crop first, then stage into Edit Modal for Save / Cancel
document.getElementById("quick-replace-image-input")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  const target = uiState.quickReplaceTarget;
  uiState.quickReplaceTarget = null;
  e.target.value = "";
  if (!file || !target) return;

  try {
    const cropped = await openCropQueue([file], {
      aspectRatio: 1,
      fitMode: "contain",
      backgroundColor: "#FFFFFF",
      outputWidth: 960,
      outputHeight: 960,
      labelPrefix: `Replace Primary • ${target.title}`
    });
    if (!cropped.length) return;
    openEditProductModal(target, { stagedPrimary: cropped[0] });
    showToast("Cropped photo staged as Primary. Click Save Changes to apply.");
  } catch (err) {
    showToast(err.message, true);
  }
});

const editProdTracker = createProcessTracker(document.getElementById("edit-prod-progress-box"));
const editProdModal = document.getElementById("admin-edit-product-modal");
const previewModal = document.getElementById("admin-preview-modal");

function getMediaPreviewUrl(item) {
  if (!item) return "assets/favicon.png";
  return item.kind === "local" ? item.previewUrl : resolveMediaUrl(item.url || "assets/favicon.png");
}

function openPreviewModal({ title, categoryTitle, priceLabel, description, status, gallery = [], imageUrl = "" }) {
  const body = document.getElementById("preview-modal-body");
  if (!body || !previewModal) return;
  const primarySrc = gallery.length ? getMediaPreviewUrl(gallery[0]) : resolveMediaUrl(imageUrl || "assets/favicon.png");
  const extraThumbs =
    gallery.length > 1
      ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">${gallery
          .map(
            (g, i) =>
              `<img src="${escapeHtml(getMediaPreviewUrl(g))}" alt="Thumb ${i + 1}" style="width:44px;height:44px;object-fit:contain;background:#fff;border-radius:6px;padding:2px;border:1px solid ${i === 0 ? "var(--gold)" : "var(--line-strong)"};">`
          )
          .join("")}</div>`
      : "";

  body.innerHTML = `
    <div style="display:grid;grid-template-columns:minmax(180px,240px) 1fr;gap:18px;align-items:start;">
      <div>
        <div style="border-radius:12px;overflow:hidden;border:1px solid var(--line-strong);background:#fff;padding:8px;">
          <img src="${escapeHtml(primarySrc)}" alt="${escapeHtml(title)}" style="width:100%;aspect-ratio:1/1;object-fit:contain;display:block;">
        </div>
        ${extraThumbs}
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
  renderStagedMediaGrid(grid, uiState.editingProduct.gallery, {
    allowEmpty: false,
    onChange: (nextGallery) => {
      if (!uiState.editingProduct) return;
      uiState.editingProduct.gallery = nextGallery;
      renderEditProductGallery();
    }
  });
}

function openEditProductModal(prod, { stagedPrimary = null } = {}) {
  if (uiState.editingProduct) {
    revokeLocalListUrls(uiState.editingProduct.gallery);
  }
  const cat = uiState.categories.find((c) => c.id === prod.categoryId);
  const remoteGallery = Array.isArray(prod.galleryEntries) && prod.galleryEntries.length
    ? prod.galleryEntries.map((g) => ({ kind: "remote", fileId: g.fileId || null, url: g.url }))
    : [{ kind: "remote", fileId: prod.googleDriveFileId || null, url: prod.mainImage || cat?.fallbackHeroImage || "" }];

  const gallery = stagedPrimary ? [stagedPrimary, ...remoteGallery.slice(1)] : remoteGallery;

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
  editProdTracker.hide();
  renderEditProductGallery();
  if (editProdModal) editProdModal.hidden = false;
}

function closeEditProductModal({ cleanupLocal = true } = {}) {
  if (cleanupLocal && uiState.editingProduct) {
    revokeLocalListUrls(uiState.editingProduct.gallery);
  }
  editProdTracker.hide();
  if (editProdModal) editProdModal.hidden = true;
  uiState.editingProduct = null;
}

document.getElementById("edit-prod-modal-close")?.addEventListener("click", () => closeEditProductModal());
document.getElementById("edit-prod-cancel-btn")?.addEventListener("click", () => closeEditProductModal());
editProdModal?.addEventListener("click", (e) => {
  if (e.target === editProdModal) closeEditProductModal();
});

document.getElementById("edit-prod-replace-primary")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file || !uiState.editingProduct) return;
  try {
    const cropped = await openCropQueue([file], {
      aspectRatio: 1,
      fitMode: "contain",
      backgroundColor: "#FFFFFF",
      outputWidth: 960,
      outputHeight: 960,
      labelPrefix: "Replace Primary Image"
    });
    if (!cropped.length || !uiState.editingProduct) return;
    revokeLocalItemUrl(uiState.editingProduct.gallery[0]);
    uiState.editingProduct.gallery = [cropped[0], ...uiState.editingProduct.gallery.slice(1)];
    renderEditProductGallery();
    showToast("Cropped primary image staged. Click Save Changes to apply.");
  } catch (err) {
    showToast(err.message, true);
  }
});

document.getElementById("edit-prod-add-gallery")?.addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = "";
  if (!files.length || !uiState.editingProduct) return;
  try {
    const cropped = await openCropQueue(files, {
      aspectRatio: 1,
      fitMode: "contain",
      backgroundColor: "#FFFFFF",
      outputWidth: 960,
      outputHeight: 960,
      labelPrefix: "Add Product Image"
    });
    if (!cropped.length || !uiState.editingProduct) return;
    uiState.editingProduct.gallery = [...uiState.editingProduct.gallery, ...cropped];
    renderEditProductGallery();
    showToast(`Staged ${cropped.length} new image(s). Reorder and click Save Changes to apply.`);
  } catch (err) {
    showToast(err.message, true);
  }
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
    gallery: uiState.editingProduct.gallery
  });
});

document.getElementById("admin-edit-product-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!uiState.editingProduct) return;

  const { slug, gallery } = uiState.editingProduct;
  const nextTitle = document.getElementById("edit-prod-name")?.value.trim();
  const nextCategorySlug = document.getElementById("edit-prod-category")?.value;
  const saveBtn = document.getElementById("edit-prod-save-btn");
  const cancelBtn = document.getElementById("edit-prod-cancel-btn");
  const nextStatus = document.getElementById("edit-prod-status")?.value || "published";
  const isDraft = nextStatus === "draft";

  if (!nextTitle) {
    return showToast("Product title is required.", true);
  }
  if (!gallery.length) {
    return showToast("At least one product image is required.", true);
  }

  if (saveBtn) saveBtn.disabled = true;
  if (cancelBtn) cancelBtn.disabled = true;

  const localCount = gallery.filter((x) => x.kind === "local" && x.file).length;

  try {
    let resolvedGallery;
    if (localCount > 0) {
      editProdTracker.start("Uploading new product images...", 4);
      resolvedGallery = await uploadStagedGallery(gallery, {
        categorySlug: nextCategorySlug,
        productTitle: nextTitle,
        tracker: editProdTracker,
        startPct: 4,
        spanPct: 62
      });
      editProdTracker.update("Saving product changes...", 74);
    } else {
      editProdTracker.start("Saving product changes...", 35);
      resolvedGallery = await uploadStagedGallery(gallery, {
        categorySlug: nextCategorySlug,
        productTitle: nextTitle
      });
    }

    const primary = resolvedGallery[0] || {};
    await apiFetch(`/api/products/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      auth: true,
      body: {
        title: nextTitle,
        categorySlug: nextCategorySlug,
        priceLabel: document.getElementById("edit-prod-price")?.value.trim() || "Price on Request",
        status: nextStatus,
        displayOrder: Number(document.getElementById("edit-prod-order")?.value || 0),
        description: document.getElementById("edit-prod-desc")?.value.trim() || "",
        googleDriveFileId: primary.fileId || null,
        imageUrl: primary.url || "",
        galleryImages: resolvedGallery
      }
    });

    editProdTracker.update(isDraft ? "Updating Saved Drafts..." : "Publishing updates...", 90);
    await loadAllAdminData();
    editProdTracker.done(isDraft ? "Saved as Draft" : "Published");

    closeEditProductModal({ cleanupLocal: true });
    showToast(`Saved changes to "${nextTitle}".`);
  } catch (err) {
    editProdTracker.fail(err.message || "Unable to save changes.");
    showToast(err.message, true);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
    if (cancelBtn) cancelBtn.disabled = false;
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
      const pending = uiState.pendingProfileMedia[slot] || null;
      const savedImgUrl = resolveMediaUrl(p.image || p.imageUrl || "");
      const imgUrl =
        pending?.kind === "clear"
          ? ""
          : pending?.kind === "local"
            ? pending.previewUrl
            : savedImgUrl;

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
            ${
              pending
                ? `<span class="admin-profile-pending-tag">${pending.kind === "clear" ? "REMOVED (UNSAVED)" : "CROPPED (UNSAVED)"}</span>`
                : ""
            }
          </div>

          <div class="admin-profile-photo-actions">
            <label class="admin-btn-ghost admin-btn-sm admin-file-btn">
              <i class="fas fa-crop-simple" aria-hidden="true"></i>
              <span>Select &amp; Crop Photo</span>
              <input type="file" accept="image/png,image/jpeg,image/webp" data-prof-photo-input="${slot}" hidden>
            </label>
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

          <div class="admin-profile-footer-btns">
            <button type="button" class="admin-btn-ghost" data-prof-cancel="${slot}">Cancel</button>
            <button type="submit" class="admin-btn-primary">
              <i class="fas fa-floppy-disk" aria-hidden="true"></i>
              <span>Save Profile ${slot}</span>
            </button>
          </div>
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
        const cropped = await openCropQueue([file], {
          aspectRatio: 4 / 3.4,
          fitMode: "cover",
          backgroundColor: "#0B1A2E",
          outputWidth: 960,
          outputHeight: 816,
          labelPrefix: `Leadership Portrait ${slot}`
        });
        if (!cropped.length) return;
        revokeLocalItemUrl(uiState.pendingProfileMedia[slot]);
        uiState.pendingProfileMedia[slot] = cropped[0];
        renderProfilesSection();
        showToast(`Cropped photo staged for Profile ${slot}. Click Save Profile to apply.`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  grid.querySelectorAll("[data-prof-clear-photo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = Number(btn.dataset.profClearPhoto);
      revokeLocalItemUrl(uiState.pendingProfileMedia[slot]);
      uiState.pendingProfileMedia[slot] = { kind: "clear" };
      renderProfilesSection();
      showToast(`Photo marked for removal on Profile ${slot}. Click Save Profile to apply.`);
    });
  });

  grid.querySelectorAll("[data-prof-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const slot = Number(btn.dataset.profCancel);
      revokeLocalItemUrl(uiState.pendingProfileMedia[slot]);
      delete uiState.pendingProfileMedia[slot];
      renderProfilesSection();
      showToast(`Discarded unsaved edits on Profile ${slot}.`);
    });
  });

  grid.querySelectorAll("[data-profile-slot]").forEach((form) => {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const slot = Number(form.dataset.profileSlot);
      const pending = uiState.pendingProfileMedia[slot];
      const fields = readProfileFields(slot);
      const saveBtn = form.querySelector('button[type="submit"]');
      if (saveBtn) saveBtn.disabled = true;

      try {
        let mediaPatch = {};
        if (pending?.kind === "local" && pending.file) {
          const asset = await uploadImageAsset(pending.file, {
            folderKey: FOLDER_KEY_BY_SLOT[slot],
            productName: fields.name || `leadership-slot-${slot}`
          });
          mediaPatch = {
            googleDriveFileId: asset.fileId,
            imageUrl: asset.url
          };
        } else if (pending?.kind === "clear") {
          mediaPatch = {
            googleDriveFileId: null,
            imageUrl: ""
          };
        }

        await apiFetch(`/api/leadership/${slot}`, {
          method: "PATCH",
          auth: true,
          body: {
            ...fields,
            ...mediaPatch
          }
        });

        revokeLocalItemUrl(pending);
        delete uiState.pendingProfileMedia[slot];
        showToast(`Saved Leadership Profile ${slot}.`);
        await loadAllAdminData();
      } catch (err) {
        showToast(err.message, true);
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  });
}

// ============================================================================
// SECTION 3: QUOTE REQUESTS PORTAL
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

function pruneStaleQuoteSelections() {
  const validIds = new Set(uiState.requests.map((r) => r.id));
  for (const id of Array.from(uiState.reqSelectedIds)) {
    if (!validIds.has(id)) uiState.reqSelectedIds.delete(id);
  }
}

function syncQuoteSelectionUi(pageItems = []) {
  pruneStaleQuoteSelections();
  const modeBtn = document.getElementById("req-select-mode-btn");
  const bulkBar = document.getElementById("req-bulk-bar");
  const selectAllBtn = document.getElementById("req-select-all-btn");
  const delBtn = document.getElementById("req-bulk-delete-btn");
  const delCountEl = document.getElementById("req-bulk-del-count");

  const active = Boolean(uiState.reqSelectMode);
  if (modeBtn) {
    modeBtn.hidden = active;
    modeBtn.setAttribute("aria-pressed", String(active));
  }
  if (bulkBar) bulkBar.hidden = !active;

  const selectedCount = uiState.reqSelectedIds.size;
  if (delCountEl) delCountEl.textContent = String(selectedCount);
  if (delBtn) delBtn.hidden = !active || selectedCount === 0;

  if (selectAllBtn) {
    const allPageSelected =
      pageItems.length > 0 && pageItems.every((r) => uiState.reqSelectedIds.has(r.id));
    const labelSpan = selectAllBtn.querySelector("span");
    if (labelSpan) {
      labelSpan.textContent = allPageSelected
        ? `Unselect All (${pageItems.length})`
        : `Select All (${pageItems.length})`;
    }
    selectAllBtn.disabled = pageItems.length === 0;
  }
}

function syncQuoteViewControlsUi() {
  const inCalendar = uiState.reqViewMode === "calendar";
  const btn3d = document.getElementById("req-scope-3d-btn");
  const btnAll = document.getElementById("req-scope-all-btn");
  const calBtn = document.getElementById("req-calendar-toggle-btn");
  const calPanel = document.getElementById("req-calendar-panel");

  if (btn3d) {
    const is3d = !inCalendar && uiState.reqDateScope === "3d";
    btn3d.classList.toggle("is-active", is3d);
    btn3d.setAttribute("aria-pressed", String(is3d));
  }
  if (btnAll) {
    const isAll = !inCalendar && uiState.reqDateScope === "all";
    btnAll.classList.toggle("is-active", isAll);
    btnAll.setAttribute("aria-pressed", String(isAll));
  }
  if (calBtn) {
    calBtn.classList.toggle("is-active", inCalendar);
    calBtn.setAttribute("aria-pressed", String(inCalendar));
  }
  if (calPanel) calPanel.hidden = !inCalendar;
}

function renderCalendarPanel(baseMatched) {
  const monthLabel = document.getElementById("req-cal-month-label");
  const selectedBadge = document.getElementById("req-cal-selected-label");
  const gridEl = document.getElementById("req-cal-grid");
  if (!gridEl) return;

  const grouped = groupQuotesByDate(baseMatched);
  if (!uiState.reqSelectedDate) {
    const picked = pickDefaultCalendarTarget(grouped);
    uiState.reqCalYear = picked.year;
    uiState.reqCalMonth = picked.month;
    uiState.reqSelectedDate = picked.dateKey;
  }

  const monthDate = new Date(uiState.reqCalYear, uiState.reqCalMonth, 1);
  if (monthLabel) {
    monthLabel.textContent = monthDate.toLocaleDateString("en-IN", {
      month: "long",
      year: "numeric"
    });
  }
  if (selectedBadge) {
    const selList = grouped.get(uiState.reqSelectedDate) || [];
    selectedBadge.textContent = `${formatReadableDateKey(uiState.reqSelectedDate)} (${selList.length})`;
  }

  const cells = buildCalendarMonthCells(uiState.reqCalYear, uiState.reqCalMonth);
  gridEl.innerHTML = cells
    .map((cell) => {
      const dayQuotes = grouped.get(cell.dateKey) || [];
      const count = dayQuotes.length;
      const hasNew = dayQuotes.some((q) => q.status === "New");
      const isSelected = cell.dateKey === uiState.reqSelectedDate;
      const classes = [
        "admin-cal-day",
        cell.inCurrentMonth ? "" : "is-other-month",
        cell.isToday ? "is-today" : "",
        count > 0 ? "has-quotes" : "",
        hasNew ? "has-new" : "",
        isSelected ? "is-selected" : ""
      ]
        .filter(Boolean)
        .join(" ");

      return `
        <button
          type="button"
          class="${classes}"
          data-cal-date="${escapeHtml(cell.dateKey)}"
          aria-pressed="${String(isSelected)}"
          aria-label="${escapeHtml(formatReadableDateKey(cell.dateKey))}, ${count} quotation request(s)"
        >
          <span class="admin-cal-day-num">${cell.dayNumber}</span>
          ${count > 0 ? `<span class="admin-cal-day-badge">${count}</span>` : ""}
        </button>
      `;
    })
    .join("");

  gridEl.querySelectorAll("[data-cal-date]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const clickedKey = btn.dataset.calDate;
      if (!clickedKey) return;
      const [y, m] = clickedKey.split("-").map(Number);
      if (Number.isFinite(y) && Number.isFinite(m)) {
        uiState.reqCalYear = y;
        uiState.reqCalMonth = m - 1;
      }
      uiState.reqSelectedDate = clickedKey;
      uiState.reqPage = 1;
      renderRequestsSection();
    });
  });
}

function buildPageNumberSequence(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = new Set([1, total, current - 1, current, current + 1]);
  const sorted = Array.from(pages).filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const seq = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i > 0 && sorted[i] - sorted[i - 1] > 1) seq.push("ellipsis");
    seq.push(sorted[i]);
  }
  return seq;
}

function renderRequestsPagination(paged) {
  const bar = document.getElementById("req-pagination-bar");
  if (!bar) return;

  if (paged.totalItems === 0 || paged.totalPages <= 1) {
    bar.hidden = paged.totalPages <= 1;
    bar.innerHTML = "";
    return;
  }

  const seq = buildPageNumberSequence(paged.page, paged.totalPages);
  bar.hidden = false;
  bar.innerHTML = `
    <span class="admin-pagination-info">
      Showing ${paged.startDisplay}–${paged.endDisplay} of ${paged.totalItems} Quote(s) &bull; Page ${paged.page} of ${paged.totalPages}
    </span>
    <div class="admin-pagination-buttons">
      <button type="button" class="admin-page-btn" data-req-page="${paged.page - 1}" ${paged.page <= 1 ? "disabled" : ""}>
        <i class="fas fa-chevron-left" aria-hidden="true"></i>
        <span>Prev</span>
      </button>
      ${seq
        .map((item) =>
          item === "ellipsis"
            ? `<span class="admin-pagination-info" style="padding:0 4px;">…</span>`
            : `<button type="button" class="admin-page-btn ${item === paged.page ? "is-active" : ""}" data-req-page="${item}" ${item === paged.page ? 'aria-current="page"' : ""}>${item}</button>`
        )
        .join("")}
      <button type="button" class="admin-page-btn" data-req-page="${paged.page + 1}" ${paged.page >= paged.totalPages ? "disabled" : ""}>
        <span>Next</span>
        <i class="fas fa-chevron-right" aria-hidden="true"></i>
      </button>
    </div>
  `;

  bar.querySelectorAll("[data-req-page]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = Number(btn.dataset.reqPage);
      if (!Number.isFinite(target) || target === uiState.reqPage) return;
      uiState.reqPage = target;
      renderRequestsSection();
      document.getElementById("sec-requests")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

function renderRequestsSection() {
  const reqBadge = document.getElementById("nav-badge-requests");
  if (reqBadge) reqBadge.textContent = String(uiState.requests.length);
  renderRequestFilters();
  syncSortDropdownUi();
  syncQuoteViewControlsUi();

  const all = uiState.requests;
  const { baseMatched, items: sorted } = filterAndSortQuotes(all, {
    status: uiState.reqStatusFilter,
    category: uiState.reqCategoryFilter,
    source: uiState.reqSourceFilter,
    search: uiState.reqSearchQuery,
    sortField: uiState.reqSortField,
    sortDir: uiState.reqSortDir,
    viewMode: uiState.reqViewMode,
    dateScope: uiState.reqDateScope,
    selectedDate: uiState.reqSelectedDate
  });

  if (uiState.reqViewMode === "calendar") {
    renderCalendarPanel(baseMatched);
  }

  const paged = paginateQuotes(sorted, uiState.reqPage, QUOTES_PAGE_SIZE);
  uiState.reqPage = paged.page;
  syncQuoteSelectionUi(paged.items);

  const statsStrip = document.getElementById("requests-stats-strip");
  if (statsStrip) {
    const newCount = all.filter((r) => r.status === "New").length;
    const failedEmailCount = all.filter((r) => r.emailStatus === "failed").length;
    const quotedCount = all.filter((r) => r.status === "Quoted" || r.status === "Closed").length;
    const { items: last3DaysAll } = filterAndSortQuotes(all, { viewMode: "list", dateScope: "3d" });

    statsStrip.innerHTML = `
      <article class="admin-stat-card">
        <span class="admin-stat-label">Last 3 Days (Default)</span>
        <strong class="admin-stat-value tabular-nums">${last3DaysAll.length}</strong>
        <span class="admin-stat-sub">Recent 3-day inquiries (Total: ${all.length})</span>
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

  const olderBanner = document.getElementById("req-older-search-hint");
  const olderBannerText = document.getElementById("req-older-search-text");
  if (olderBanner) {
    const hasSearch = Boolean(uiState.reqSearchQuery.trim());
    const hiddenOlderCount =
      uiState.reqViewMode === "list" && uiState.reqDateScope === "3d" && hasSearch
        ? Math.max(0, baseMatched.length - sorted.length)
        : 0;
    olderBanner.hidden = hiddenOlderCount === 0;
    if (olderBannerText && hiddenOlderCount > 0) {
      olderBannerText.textContent = `Found ${hiddenOlderCount} older match(es) outside the Last 3 Days default window.`;
    }
  }

  const scopeLabel =
    uiState.reqViewMode === "calendar"
      ? `Date: ${formatReadableDateKey(uiState.reqSelectedDate)}`
      : uiState.reqDateScope === "3d"
        ? "Last 3 Days"
        : "All Quotes";

  const visibleCountEl = document.getElementById("req-visible-count");
  if (visibleCountEl) {
    visibleCountEl.textContent = paged.totalItems
      ? `Showing ${paged.startDisplay}–${paged.endDisplay} of ${paged.totalItems} Quote(s) • ${scopeLabel}`
      : `Showing 0 Quote(s) • ${scopeLabel}`;
  }

  const listEl = document.getElementById("admin-requests-list");
  if (!listEl) return;

  if (!paged.items.length) {
    const emptyHtml =
      uiState.reqViewMode === "list" && uiState.reqDateScope === "3d" && !uiState.reqSearchQuery.trim() && baseMatched.length > 0
        ? `No quotation requests received in the last 3 days. <button type="button" class="admin-btn-ghost admin-btn-sm" id="req-empty-show-all-btn" style="margin-left:8px;">View All Quotes (${baseMatched.length})</button>`
        : uiState.reqViewMode === "calendar"
          ? `No quotation requests found on ${escapeHtml(formatReadableDateKey(uiState.reqSelectedDate))}.`
          : `No customer quote requests matched your active filters.`;
    listEl.innerHTML = `<div class="admin-empty-box">${emptyHtml}</div>`;
    listEl.querySelector("#req-empty-show-all-btn")?.addEventListener("click", () => {
      uiState.reqDateScope = "all";
      uiState.reqPage = 1;
      renderRequestsSection();
    });
    renderRequestsPagination(paged);
    return;
  }

  const showCheckboxes = Boolean(uiState.reqSelectMode);
  listEl.innerHTML = paged.items
    .map((req) => {
      const statusCls = `status-${String(req.status || "New").toLowerCase().replace(/\s+/g, "-")}`;
      const msgCount = (req.messages || []).length || 1;
      const thumbSrc = resolveMediaUrl(req.productImage || "assets/favicon.png");
      const isSelected = showCheckboxes && uiState.reqSelectedIds.has(req.id);
      const emailBadge =
        req.emailStatus === "sent"
          ? `<span class="admin-status-badge is-ok">Email Sent</span>`
          : req.emailStatus === "failed"
            ? `<span class="admin-status-badge is-err">Email Failed</span>`
            : `<span class="admin-status-badge is-warn">Email Pending</span>`;
      const rowClasses = [
        "admin-request-row",
        showCheckboxes ? "has-checkbox" : "",
        isSelected ? "is-selected" : ""
      ]
        .filter(Boolean)
        .join(" ");

      return `
        <article class="${rowClasses}" data-req-id="${escapeHtml(req.id)}">
          ${
            showCheckboxes
              ? `<label class="admin-req-checkbox-label" title="Select quotation ${escapeHtml(req.id)}">
                   <input type="checkbox" data-req-check="${escapeHtml(req.id)}" ${isSelected ? "checked" : ""} aria-label="Select quotation ${escapeHtml(req.id)}">
                 </label>`
              : ""
          }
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
  listEl.querySelectorAll("[data-req-check]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = cb.dataset.reqCheck;
      if (!id) return;
      if (cb.checked) uiState.reqSelectedIds.add(id);
      else uiState.reqSelectedIds.delete(id);
      cb.closest(".admin-request-row")?.classList.toggle("is-selected", cb.checked);
      syncQuoteSelectionUi(paged.items);
    });
  });
  listEl.querySelectorAll("[data-open-req]").forEach((btn) => {
    btn.addEventListener("click", () => openRequestDetailModal(btn.dataset.openReq));
  });
  renderRequestsPagination(paged);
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
    uiState.reqPage = 1;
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
  uiState.reqPage = 1;
  renderRequestsSection();
});
document.getElementById("req-filter-status")?.addEventListener("change", (e) => {
  uiState.reqStatusFilter = e.target.value;
  uiState.reqPage = 1;
  renderRequestsSection();
});
document.getElementById("req-filter-category")?.addEventListener("change", (e) => {
  uiState.reqCategoryFilter = e.target.value;
  uiState.reqPage = 1;
  renderRequestsSection();
});
document.getElementById("req-filter-source")?.addEventListener("change", (e) => {
  uiState.reqSourceFilter = e.target.value;
  uiState.reqPage = 1;
  renderRequestsSection();
});

document.getElementById("req-scope-3d-btn")?.addEventListener("click", () => {
  uiState.reqViewMode = "list";
  uiState.reqDateScope = "3d";
  uiState.reqPage = 1;
  renderRequestsSection();
});

document.getElementById("req-scope-all-btn")?.addEventListener("click", () => {
  uiState.reqViewMode = "list";
  uiState.reqDateScope = "all";
  uiState.reqPage = 1;
  renderRequestsSection();
});

document.getElementById("req-switch-all-for-search-btn")?.addEventListener("click", () => {
  uiState.reqViewMode = "list";
  uiState.reqDateScope = "all";
  uiState.reqPage = 1;
  renderRequestsSection();
});

document.getElementById("req-calendar-toggle-btn")?.addEventListener("click", () => {
  if (uiState.reqViewMode === "calendar") {
    uiState.reqViewMode = "list";
  } else {
    uiState.reqViewMode = "calendar";
    const { baseMatched } = filterAndSortQuotes(uiState.requests, {
      status: uiState.reqStatusFilter,
      category: uiState.reqCategoryFilter,
      source: uiState.reqSourceFilter,
      search: uiState.reqSearchQuery
    });
    const grouped = groupQuotesByDate(baseMatched);
    const picked = pickDefaultCalendarTarget(grouped);
    uiState.reqCalYear = picked.year;
    uiState.reqCalMonth = picked.month;
    uiState.reqSelectedDate = picked.dateKey;
  }
  uiState.reqPage = 1;
  renderRequestsSection();
});

document.getElementById("req-cal-prev-btn")?.addEventListener("click", () => {
  if (uiState.reqCalMonth === 0) {
    uiState.reqCalMonth = 11;
    uiState.reqCalYear -= 1;
  } else {
    uiState.reqCalMonth -= 1;
  }
  renderRequestsSection();
});

document.getElementById("req-cal-next-btn")?.addEventListener("click", () => {
  if (uiState.reqCalMonth === 11) {
    uiState.reqCalMonth = 0;
    uiState.reqCalYear += 1;
  } else {
    uiState.reqCalMonth += 1;
  }
  renderRequestsSection();
});

document.getElementById("req-cal-today-btn")?.addEventListener("click", () => {
  const now = new Date();
  uiState.reqCalYear = now.getFullYear();
  uiState.reqCalMonth = now.getMonth();
  uiState.reqSelectedDate = toLocalDateKey(now);
  uiState.reqPage = 1;
  renderRequestsSection();
});

document.getElementById("req-cal-latest-btn")?.addEventListener("click", () => {
  const { baseMatched } = filterAndSortQuotes(uiState.requests, {
    status: uiState.reqStatusFilter,
    category: uiState.reqCategoryFilter,
    source: uiState.reqSourceFilter,
    search: uiState.reqSearchQuery
  });
  const grouped = groupQuotesByDate(baseMatched);
  const sortedKeys = Array.from(grouped.keys()).sort((a, b) => b.localeCompare(a));
  if (sortedKeys.length) {
    const latestKey = sortedKeys[0];
    const [y, m] = latestKey.split("-").map(Number);
    if (Number.isFinite(y) && Number.isFinite(m)) {
      uiState.reqCalYear = y;
      uiState.reqCalMonth = m - 1;
    }
    uiState.reqSelectedDate = latestKey;
    uiState.reqPage = 1;
    renderRequestsSection();
  }
});

document.getElementById("req-select-mode-btn")?.addEventListener("click", () => {
  uiState.reqSelectMode = true;
  uiState.reqSelectedIds.clear();
  renderRequestsSection();
});

document.getElementById("req-select-cancel-btn")?.addEventListener("click", () => {
  uiState.reqSelectMode = false;
  uiState.reqSelectedIds.clear();
  renderRequestsSection();
});

document.getElementById("req-select-all-btn")?.addEventListener("click", () => {
  const { items: sorted } = filterAndSortQuotes(uiState.requests, {
    status: uiState.reqStatusFilter,
    category: uiState.reqCategoryFilter,
    source: uiState.reqSourceFilter,
    search: uiState.reqSearchQuery,
    sortField: uiState.reqSortField,
    sortDir: uiState.reqSortDir,
    viewMode: uiState.reqViewMode,
    dateScope: uiState.reqDateScope,
    selectedDate: uiState.reqSelectedDate
  });
  const paged = paginateQuotes(sorted, uiState.reqPage, QUOTES_PAGE_SIZE);
  const pageIds = paged.items.map((r) => r.id);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => uiState.reqSelectedIds.has(id));
  if (allSelected) {
    for (const id of pageIds) uiState.reqSelectedIds.delete(id);
  } else {
    for (const id of pageIds) uiState.reqSelectedIds.add(id);
  }
  renderRequestsSection();
});

document.getElementById("req-bulk-delete-btn")?.addEventListener("click", async () => {
  const ids = Array.from(uiState.reqSelectedIds);
  if (!ids.length) return;

  await openConfirmActionModal({
    kicker: "DELETE SELECTED QUOTATIONS",
    title: `Delete ${ids.length} Selected Quote(s)?`,
    message: `Permanently delete ${ids.length} selected customer quotation request(s)? This cannot be undone.`,
    confirmLabel: "Delete",
    confirmDanger: true,
    task: async (tracker) => {
      tracker.start(`Deleting ${ids.length} quotation request(s)...`, 35);
      const res = await apiFetch("/api/quotations/bulk-delete", {
        method: "POST",
        auth: true,
        body: { ids }
      });
      uiState.reqSelectedIds.clear();
      uiState.reqSelectMode = false;
      tracker.update("Refreshing quotation requests...", 80);
      await loadAllAdminData();
      tracker.done("Deleted");
      showToast(`Deleted ${res.deletedCount || ids.length} quotation request(s).`);
    }
  });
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
    await openConfirmActionModal({
      kicker: "DELETE REQUEST",
      title: "Delete Quotation Request?",
      message: `Permanently delete quotation request ${req.id}? This cannot be undone.`,
      confirmLabel: "Okay",
      confirmDanger: true,
      task: async (tracker) => {
        tracker.start("Deleting quotation request...", 35);
        await apiFetch(`/api/quotations/${encodeURIComponent(req.id)}`, {
          method: "DELETE",
          auth: true
        });
        uiState.reqSelectedIds.delete(req.id);
        reqDetailModal.hidden = true;
        tracker.update("Refreshing quotation requests...", 80);
        await loadAllAdminData();
        tracker.done("Deleted");
        showToast(`Deleted request ${req.id}.`);
      }
    });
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
    const confirmModal = document.getElementById("admin-confirm-modal");
    if (confirmModal && !confirmModal.hidden) return;
    const cropModal = document.getElementById("admin-crop-modal");
    if (cropModal && !cropModal.hidden) return;
    if (previewModal && !previewModal.hidden) {
      previewModal.hidden = true;
      return;
    }
    closeEditProductModal();
    if (reqDetailModal) reqDetailModal.hidden = true;
  }
});

// ============================================================================
// SECTION 4: SITE INFO (DISPLAY EMAIL & DISPLAY NUMBER)
// ============================================================================
const infoForm = document.getElementById("admin-site-info-form");
const infoEmailInput = document.getElementById("info-display-email");
const infoPhoneInput = document.getElementById("info-display-phone");
const infoPreviewEmail = document.getElementById("info-preview-email");
const infoPreviewPhone = document.getElementById("info-preview-phone");
const infoSaveBtn = document.getElementById("admin-info-save-btn");
const infoProgressTracker = createProcessTracker(document.getElementById("admin-info-progress-box"));

function updateInfoPreview(emailVal, phoneVal) {
  if (infoPreviewEmail) infoPreviewEmail.textContent = (emailVal || "").trim() || "info@svlmachines.com";
  if (infoPreviewPhone) infoPreviewPhone.textContent = (phoneVal || "").trim() || "+91 9019727556";
}

function renderInfoSection() {
  const email = uiState.siteInfo?.displayEmail || "info@svlmachines.com";
  const phone = uiState.siteInfo?.displayPhone || "+91 9019727556";
  if (infoEmailInput) infoEmailInput.value = email;
  if (infoPhoneInput) infoPhoneInput.value = phone;
  updateInfoPreview(email, phone);
}

infoEmailInput?.addEventListener("input", () => {
  updateInfoPreview(infoEmailInput.value, infoPhoneInput?.value);
});
infoPhoneInput?.addEventListener("input", () => {
  updateInfoPreview(infoEmailInput?.value, infoPhoneInput.value);
});

infoForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const displayEmail = (infoEmailInput?.value || "").trim();
  const displayPhone = (infoPhoneInput?.value || "").trim();
  if (!displayEmail || !displayPhone) {
    showToast("Both Display Email and Display Number are required.", true);
    return;
  }

  if (infoSaveBtn) infoSaveBtn.disabled = true;
  infoProgressTracker.start("Saving display email & number...", 40);

  try {
    const res = await apiFetch("/api/site-info", {
      method: "PUT",
      auth: true,
      body: { displayEmail, displayPhone }
    });
    if (res.info) {
      uiState.siteInfo = {
        displayEmail: res.info.displayEmail,
        displayPhone: res.info.displayPhone
      };
    }
    renderInfoSection();
    broadcastSiteInfoSync();
    infoProgressTracker.done("Updated & synced across homepage!", { autoHideMs: 2600 });
    showToast("Display Email & Number updated on storefront.");
  } catch (err) {
    infoProgressTracker.fail(err.message || "Failed to save contact info.");
    showToast(err.message || "Could not save contact info.", true);
  } finally {
    if (infoSaveBtn) infoSaveBtn.disabled = false;
  }
});

// ============================================================================
// INIT
// ============================================================================
function renderAllSections() {
  renderCatalogSection();
  renderProfilesSection();
  renderRequestsSection();
  renderInfoSection();
}

verifyAndEnterWorkspace();
