import {
  buildApiUrl,
  getSupabaseClient,
  isScratchAdminRoute
} from "./svl-api.js";
import { getLiveSiteInfo } from "./svl-store.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;
const POLL_INTERVAL_MS = 15 * 1000;
const SYNC_STORAGE_KEY = "svl_maintenance_sync_signal";
const CHANNEL_NAME = "svl_maintenance_channel";

function escapeText(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatMaintenanceDate(isoOrMs) {
  if (!isoOrMs) return "Scheduled Date";
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return "Scheduled Date";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short"
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

export function formatCountdownParts(ms) {
  const safe = Math.max(0, Math.floor(Number(ms) || 0));
  const totalSeconds = Math.floor(safe / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return {
    hours,
    minutes,
    seconds,
    hh: String(hours).padStart(2, "0"),
    mm: String(minutes).padStart(2, "0"),
    ss: String(seconds).padStart(2, "0")
  };
}

export function computeMaintenanceViewState(rawState, clockOffsetMs = 0, nowLocalMs = Date.now()) {
  if (!rawState || !rawState.enabled) {
    return {
      enabled: false,
      phase: "off",
      activatedAt: null,
      maintenanceStartsAt: null,
      noticeDays: 7,
      timerLastHours: 24,
      remainingMs: 0,
      daysRemainingCeil: 0,
      isClosable: true,
      showTimer: false,
      isLocked: false,
      formattedStartDate: ""
    };
  }

  const effectiveNowMs = nowLocalMs + clockOffsetMs;
  const noticeDays = Number(rawState.noticeDays) > 0 ? Number(rawState.noticeDays) : 7;
  const timerLastHours = Number(rawState.timerLastHours) > 0 ? Number(rawState.timerLastHours) : 24;
  const activatedAtMs = Date.parse(rawState.activatedAt) || effectiveNowMs;
  const startsAtMs =
    Date.parse(rawState.maintenanceStartsAt) || activatedAtMs + noticeDays * DAY_MS;
  const remainingMs = Math.max(0, startsAtMs - effectiveNowMs);
  const timerWindowMs = timerLastHours * HOUR_MS;

  let phase = "notice";
  let isClosable = true;
  let showTimer = false;
  let isLocked = false;

  if (remainingMs <= 0) {
    phase = "locked";
    isClosable = false;
    showTimer = false;
    isLocked = true;
  } else if (remainingMs <= timerWindowMs) {
    phase = "final_day";
    isClosable = true;
    showTimer = true;
    isLocked = false;
  }

  const daysRemainingCeil = remainingMs > 0 ? Math.max(1, Math.ceil(remainingMs / DAY_MS)) : 0;

  return {
    enabled: true,
    phase,
    activatedAt: new Date(activatedAtMs).toISOString(),
    maintenanceStartsAt: new Date(startsAtMs).toISOString(),
    noticeDays,
    timerLastHours,
    remainingMs,
    daysRemainingCeil,
    isClosable,
    showTimer,
    isLocked,
    formattedStartDate: formatMaintenanceDate(startsAtMs)
  };
}

export async function fetchMaintenanceStatus() {
  try {
    const res = await fetch(`${buildApiUrl("/api/maintenance/status")}?t=${Date.now()}`, {
      cache: "no-store",
      headers: { Accept: "application/json" }
    });
    if (res.ok) {
      const json = await res.json();
      if (json?.ok && json.maintenance) {
        const serverNowMs = Date.parse(json.maintenance.serverNow);
        const clockOffsetMs = Number.isFinite(serverNowMs) ? serverNowMs - Date.now() : 0;
        return { raw: json.maintenance, clockOffsetMs };
      }
    }
  } catch {
    // Fall back cleanly to direct Supabase public read below
  }

  try {
    const sb = getSupabaseClient();
    if (sb) {
      const { data, error } = await sb
        .from("content_settings")
        .select("setting_value, updated_at")
        .eq("setting_key", "site_maintenance")
        .maybeSingle();
      if (!error && data?.setting_value) {
        return {
          raw: {
            ...data.setting_value,
            updatedAt: data.setting_value.updatedAt || data.updated_at || null
          },
          clockOffsetMs: 0
        };
      }
    }
  } catch {
    // Ignore fallback failure
  }

  return { raw: { enabled: false }, clockOffsetMs: 0 };
}

export function broadcastMaintenanceSync(rawState = null) {
  const payload = { ts: Date.now(), state: rawState };
  try {
    if ("BroadcastChannel" in window) {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // Ignore channel errors
  }
  try {
    window.localStorage?.setItem(SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

function getDismissKey(viewState) {
  if (!viewState?.activatedAt || !viewState?.phase) return "";
  return `svl_maint_dismissed_${viewState.activatedAt}_${viewState.phase}`;
}

function isDismissedInTab(viewState) {
  if (!viewState || !viewState.isClosable || viewState.isLocked) return false;
  const key = getDismissKey(viewState);
  if (!key) return false;
  try {
    return window.sessionStorage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

function markDismissedInTab(viewState) {
  if (!viewState || !viewState.isClosable || viewState.isLocked) return;
  const key = getDismissKey(viewState);
  if (!key) return;
  try {
    window.sessionStorage?.setItem(key, "1");
  } catch {
    // Ignore storage failures
  }
}

function setMaintScrollLock(locked) {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("svl-maint-scroll-locked", Boolean(locked));
  document.body?.classList.toggle("svl-maint-scroll-locked", Boolean(locked));
  try {
    if (locked) {
      window.__svlLenis?.stop();
    } else if (!document.body?.classList.contains("svl-scroll-locked")) {
      window.__svlLenis?.start();
    }
  } catch {
    // Ignore Lenis absence
  }
}

function setBackgroundInert(inertActive, overlayEl) {
  if (typeof document === "undefined" || !document.body) return;
  const children = Array.from(document.body.children);
  for (const child of children) {
    if (child === overlayEl || child.tagName === "SCRIPT" || child.tagName === "STYLE") {
      continue;
    }
    if ("inert" in child) {
      child.inert = Boolean(inertActive);
    }
    if (inertActive) {
      child.setAttribute("aria-hidden", "true");
    } else if (child.dataset?.svlMaintInert === "1") {
      child.removeAttribute("aria-hidden");
    }
    if (inertActive) {
      child.dataset.svlMaintInert = "1";
    } else {
      delete child.dataset.svlMaintInert;
    }
  }
}

function buildModalMarkup(viewState, { isPreview = false } = {}) {
  const parts = formatCountdownParts(viewState.remainingMs);
  const closeDisabled = !viewState.isClosable;

  let badgeText = "SCHEDULED MAINTENANCE NOTICE";
  let badgeIcon = "fa-calendar-clock";
  let titleText = "Scheduled Site Maintenance";
  let descHtml = "";
  let bodyExtraHtml = "";
  let cardToneClass = "is-notice";

  if (viewState.phase === "notice") {
    badgeText = "SCHEDULED MAINTENANCE NOTICE";
    badgeIcon = "fa-clock";
    titleText =
      viewState.daysRemainingCeil >= 7
        ? "Site Scheduled for Maintenance After 7 Days"
        : `Scheduled Maintenance in ${viewState.daysRemainingCeil} Day${viewState.daysRemainingCeil === 1 ? "" : "s"}`;
    descHtml = `
      This website will be under scheduled system maintenance after 7 days (starting
      <strong>${escapeText(viewState.formattedStartDate)}</strong>). During this notice window,
      all storefront pages, catalog browsing, and quotation services continue to operate normally.
    `;
    bodyExtraHtml = `
      <div class="svl-maint-schedule-pill">
        <i class="fas fa-calendar-check" aria-hidden="true"></i>
        <span>Starts <strong>${escapeText(viewState.formattedStartDate)}</strong> &bull; Notice active for 7 days (${viewState.daysRemainingCeil}d left)</span>
      </div>
      <p class="svl-maint-hint">You may close this notice using the button above and continue your work normally.</p>
    `;
  } else if (viewState.phase === "final_day") {
    cardToneClass = "is-final-day";
    badgeText = "FINAL 24-HOUR MAINTENANCE TIMER";
    badgeIcon = "fa-hourglass-half";
    titleText = "Scheduled Maintenance Begins Soon";
    descHtml = `
      SVL Machines will shortly enter scheduled system maintenance starting
      <strong>${escapeText(viewState.formattedStartDate)}</strong>. You can close this notice to
      complete any pending inquiries before temporary downtime starts.
    `;
    bodyExtraHtml = `
      <div class="svl-maint-timer-box" aria-label="Time remaining until maintenance begins">
        <span class="svl-maint-timer-caption">TIME REMAINING UNTIL MAINTENANCE STARTS</span>
        <div class="svl-maint-timer-digits tabular-nums">
          <div class="svl-maint-unit">
            <strong data-maint-hh>${parts.hh}</strong>
            <span>HOURS</span>
          </div>
          <span class="svl-maint-sep" aria-hidden="true">:</span>
          <div class="svl-maint-unit">
            <strong data-maint-mm>${parts.mm}</strong>
            <span>MINUTES</span>
          </div>
          <span class="svl-maint-sep" aria-hidden="true">:</span>
          <div class="svl-maint-unit">
            <strong data-maint-ss>${parts.ss}</strong>
            <span>SECONDS</span>
          </div>
        </div>
      </div>
      <p class="svl-maint-hint">You may close this reminder during the final 24 hours and continue using the site.</p>
    `;
  } else {
    cardToneClass = "is-locked";
    badgeText = "SYSTEM UNDER MAINTENANCE";
    badgeIcon = "fa-screwdriver-wrench";
    titleText = "Site Is Currently Under Maintenance";
    descHtml = `
      SVL Machines is currently undergoing planned system upgrades and technical maintenance to deliver
      improved service and reliability. Our website and portals will return immediately once maintenance
      work is completed.
    `;
    bodyExtraHtml = `
      <div class="svl-maint-lock-banner" role="status">
        <i class="fas fa-lock" aria-hidden="true"></i>
        <span>Temporary Service Pause &bull; Operations resume once work is completed</span>
      </div>
      <div class="svl-maint-support-row">
        <span><i class="fas fa-envelope" aria-hidden="true"></i> ${escapeText(getLiveSiteInfo().displayEmail)}</span>
        <span><i class="fas fa-phone" aria-hidden="true"></i> ${escapeText(getLiveSiteInfo().displayPhone)}</span>
      </div>
    `;
  }

  return {
    cardToneClass,
    html: `
      ${
        isPreview
          ? `<div class="svl-maint-preview-ribbon">
               <span><i class="fas fa-eye" aria-hidden="true"></i> Admin Visual Preview (${escapeText(viewState.phase.replace("_", " ").toUpperCase())})</span>
               <button type="button" class="svl-maint-preview-exit" id="svl-maint-preview-exit">Exit Preview</button>
             </div>`
          : ""
      }
      <div class="svl-maint-card ${cardToneClass}" role="document">
        <div class="svl-maint-top">
          <div class="svl-maint-brand">
            <img src="SVL Logo.png" alt="SVL Machines">
            <span class="svl-maint-badge">
              <i class="fas ${badgeIcon}" aria-hidden="true"></i>
              <span>${badgeText}</span>
            </span>
          </div>
          <button
            type="button"
            class="svl-maint-close ${closeDisabled ? "is-disabled" : ""}"
            id="svl-maint-close-btn"
            aria-label="${closeDisabled ? "Maintenance active — close button disabled" : "Close maintenance popup"}"
            title="${closeDisabled ? "Disabled during maintenance" : "Close"}"
            ${closeDisabled ? 'disabled aria-disabled="true"' : ""}
          >
            <i class="fas fa-xmark" aria-hidden="true"></i>
          </button>
        </div>

        <div class="svl-maint-body">
          <h2 id="svl-maint-title">${titleText}</h2>
          <p class="svl-maint-desc">${descHtml.trim()}</p>
          ${bodyExtraHtml}
        </div>
      </div>
    `
  };
}

export function initMaintenanceGate({ mode = "storefront" } = {}) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { stop() {} };
  }

  // Never block the dedicated scratch maintenance control route
  if (isScratchAdminRoute()) {
    return { stop() {} };
  }

  let stopped = false;
  let overlayEl = null;
  let currentRaw = { enabled: false };
  let clockOffsetMs = 0;
  let lastRenderedPhase = "";
  let lastRenderedClosable = null;
  let tickTimer = null;
  let pollTimer = null;
  let channel = null;

  function ensureOverlay() {
    if (overlayEl && document.body.contains(overlayEl)) return overlayEl;
    overlayEl = document.getElementById("svl-maint-overlay");
    if (!overlayEl) {
      overlayEl = document.createElement("div");
      overlayEl.id = "svl-maint-overlay";
      overlayEl.className = "svl-maint-backdrop";
      overlayEl.setAttribute("role", "dialog");
      overlayEl.setAttribute("aria-modal", "true");
      overlayEl.setAttribute("aria-labelledby", "svl-maint-title");
      overlayEl.hidden = true;
      document.body.appendChild(overlayEl);
    }
    return overlayEl;
  }

  function hideOverlay({ unlockBackground = true } = {}) {
    if (overlayEl) {
      overlayEl.hidden = true;
      overlayEl.innerHTML = "";
    }
    lastRenderedPhase = "";
    lastRenderedClosable = null;
    if (unlockBackground) {
      setBackgroundInert(false, overlayEl);
      setMaintScrollLock(false);
    }
  }

  function renderCurrentState() {
    if (stopped) return;
    const view = computeMaintenanceViewState(currentRaw, clockOffsetMs);

    if (!view.enabled || view.phase === "off") {
      hideOverlay();
      return;
    }

    if (view.isClosable && isDismissedInTab(view)) {
      hideOverlay();
      return;
    }

    const box = ensureOverlay();
    const needsFullRender =
      box.hidden ||
      lastRenderedPhase !== view.phase ||
      lastRenderedClosable !== view.isClosable;

    if (needsFullRender) {
      const built = buildModalMarkup(view, { isPreview: false });
      box.innerHTML = built.html;
      box.hidden = false;
      lastRenderedPhase = view.phase;
      lastRenderedClosable = view.isClosable;

      const closeBtn = box.querySelector("#svl-maint-close-btn");
      closeBtn?.addEventListener("click", () => {
        const latest = computeMaintenanceViewState(currentRaw, clockOffsetMs);
        if (!latest.isClosable || latest.isLocked) return;
        markDismissedInTab(latest);
        hideOverlay();
      });

      if (!view.isClosable || view.isLocked) {
        closeBtn?.focus?.();
      }
    } else if (view.showTimer) {
      const parts = formatCountdownParts(view.remainingMs);
      const hhEl = box.querySelector("[data-maint-hh]");
      const mmEl = box.querySelector("[data-maint-mm]");
      const ssEl = box.querySelector("[data-maint-ss]");
      if (hhEl) hhEl.textContent = parts.hh;
      if (mmEl) mmEl.textContent = parts.mm;
      if (ssEl) ssEl.textContent = parts.ss;
    }

    setMaintScrollLock(true);
    setBackgroundInert(true, box);
  }

  async function refreshFromRemote() {
    if (stopped) return;
    const res = await fetchMaintenanceStatus();
    if (stopped) return;
    currentRaw = res.raw || { enabled: false };
    clockOffsetMs = res.clockOffsetMs || 0;
    renderCurrentState();
  }

  function onKeyDown(e) {
    if (!overlayEl || overlayEl.hidden) return;
    const view = computeMaintenanceViewState(currentRaw, clockOffsetMs);
    if (e.key === "Escape") {
      if (view.isClosable && !view.isLocked) {
        markDismissedInTab(view);
        hideOverlay();
      } else {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      }
    }
  }

  function onBackdropClick(e) {
    if (!overlayEl || overlayEl.hidden) return;
    const view = computeMaintenanceViewState(currentRaw, clockOffsetMs);
    if (e.target === overlayEl && view.isClosable && !view.isLocked) {
      markDismissedInTab(view);
      hideOverlay();
    }
  }

  function onVisibilityOrFocus() {
    if (document.visibilityState === "visible") {
      refreshFromRemote();
    }
  }

  function onStorageEvent(e) {
    if (e.key === SYNC_STORAGE_KEY) {
      refreshFromRemote();
    }
  }

  const box = ensureOverlay();
  box.addEventListener("click", onBackdropClick);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("visibilitychange", onVisibilityOrFocus);
  window.addEventListener("focus", onVisibilityOrFocus);
  window.addEventListener("storage", onStorageEvent);

  try {
    if ("BroadcastChannel" in window) {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.addEventListener("message", () => {
        refreshFromRemote();
      });
    }
  } catch {
    channel = null;
  }

  refreshFromRemote();
  tickTimer = window.setInterval(() => {
    renderCurrentState();
  }, 1000);
  pollTimer = window.setInterval(() => {
    refreshFromRemote();
  }, mode === "admin" ? 12000 : POLL_INTERVAL_MS);

  return {
    refresh: refreshFromRemote,
    stop() {
      stopped = true;
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
      box.removeEventListener("click", onBackdropClick);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("storage", onStorageEvent);
      try {
        channel?.close();
      } catch {
        // Ignore
      }
      hideOverlay();
    }
  };
}

export function openMaintenancePreviewModal(stage = "notice") {
  if (typeof document === "undefined") return;
  const now = Date.now();
  let mockRaw;
  if (stage === "final_day") {
    mockRaw = {
      enabled: true,
      activatedAt: new Date(now - 6 * DAY_MS - 30 * MIN_MS).toISOString(),
      maintenanceStartsAt: new Date(now + 23 * HOUR_MS + 42 * MIN_MS + 18 * 1000).toISOString(),
      noticeDays: 7,
      timerLastHours: 24
    };
  } else if (stage === "locked") {
    mockRaw = {
      enabled: true,
      activatedAt: new Date(now - 8 * DAY_MS).toISOString(),
      maintenanceStartsAt: new Date(now - 10 * MIN_MS).toISOString(),
      noticeDays: 7,
      timerLastHours: 24
    };
  } else {
    mockRaw = {
      enabled: true,
      activatedAt: new Date(now).toISOString(),
      maintenanceStartsAt: new Date(now + 7 * DAY_MS).toISOString(),
      noticeDays: 7,
      timerLastHours: 24
    };
  }

  let previewEl = document.getElementById("svl-maint-preview-overlay");
  if (!previewEl) {
    previewEl = document.createElement("div");
    previewEl.id = "svl-maint-preview-overlay";
    previewEl.className = "svl-maint-backdrop";
    previewEl.setAttribute("role", "dialog");
    previewEl.setAttribute("aria-modal", "true");
    document.body.appendChild(previewEl);
  }

  let previewTimer = null;
  const closePreview = () => {
    window.clearInterval(previewTimer);
    document.removeEventListener("keydown", onPreviewKey, true);
    previewEl.hidden = true;
    previewEl.innerHTML = "";
    setMaintScrollLock(false);
  };

  const renderPreview = () => {
    const view = computeMaintenanceViewState(mockRaw, 0);
    const built = buildModalMarkup(view, { isPreview: true });
    previewEl.innerHTML = built.html;
    previewEl.hidden = false;
    previewEl.querySelector("#svl-maint-preview-exit")?.addEventListener("click", closePreview);
    previewEl.querySelector("#svl-maint-close-btn")?.addEventListener("click", () => {
      if (view.isClosable && !view.isLocked) closePreview();
    });
  };

  const onPreviewKey = (e) => {
    if (e.key === "Escape") closePreview();
  };

  setMaintScrollLock(true);
  renderPreview();
  if (stage === "final_day") {
    previewTimer = window.setInterval(() => {
      const view = computeMaintenanceViewState(mockRaw, 0);
      const parts = formatCountdownParts(view.remainingMs);
      const hhEl = previewEl.querySelector("[data-maint-hh]");
      const mmEl = previewEl.querySelector("[data-maint-mm]");
      const ssEl = previewEl.querySelector("[data-maint-ss]");
      if (hhEl) hhEl.textContent = parts.hh;
      if (mmEl) mmEl.textContent = parts.mm;
      if (ssEl) ssEl.textContent = parts.ss;
    }, 1000);
  }
  document.addEventListener("keydown", onPreviewKey, true);
}
