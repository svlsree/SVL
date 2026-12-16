import { createClient } from "./supabase-client.bundle.js";

export function getRuntimeConfig() {
  const cfg = (typeof window !== "undefined" && window.__SVL_CONFIG__) || {};
  const rawApiBase = String(cfg.apiBaseUrl || "").trim().replace(/\/+$/, "");
  const isBrowserProd =
    typeof window !== "undefined" &&
    !/^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname || "");
  const apiBaseUrl = isBrowserProd && /onrender\.com/i.test(rawApiBase) ? "" : rawApiBase;
  return {
    supabaseUrl: String(cfg.supabaseUrl || "").trim().replace(/\/+$/, ""),
    supabaseAnonKey: String(cfg.supabaseAnonKey || "").trim(),
    apiBaseUrl,
    googleClientId: String(cfg.googleClientId || "").trim(),
    googlePickerApiKey: String(cfg.googlePickerApiKey || "").trim(),
    customerSiteUrl: String(cfg.customerSiteUrl || "").trim().replace(/\/+$/, ""),
    adminSiteUrl: String(cfg.adminSiteUrl || "").trim().replace(/\/+$/, "")
  };
}

export const SCRATCH_TOKEN_STORAGE_KEY = "svl_scratch_session_token";

export function isAdminSubdomainHost(hostname = typeof window !== "undefined" ? window.location.hostname : "") {
  const h = String(hostname || "").toLowerCase();
  return h.startsWith("adminsree.") || h.startsWith("admin.");
}

export function isScratchAdminRoute() {
  if (typeof window === "undefined") return false;
  if (isAdminSubdomainHost()) return false;
  const pathname = String(window.location.pathname || "").toLowerCase().replace(/\/+$/, "");
  if (pathname !== "/product" && pathname !== "/product.html") return false;
  const params = new URLSearchParams(window.location.search || "");
  return params.get("cat") === "power-scratch-starter-motors";
}

export function getCustomerPortalUrl() {
  const { customerSiteUrl } = getRuntimeConfig();
  if (customerSiteUrl) return `${customerSiteUrl}/`;
  if (typeof window !== "undefined") {
    const h = String(window.location.hostname || "").toLowerCase();
    if (h === "adminsree.svlmachines.com" || h === "admin.svlmachines.com") {
      return "https://www.svlmachines.com/";
    }
  }
  return "/";
}

export function buildAbsoluteProductUrl(catSlug, prodId) {
  const { customerSiteUrl } = getRuntimeConfig();
  let base = customerSiteUrl;
  if (!base && typeof window !== "undefined") {
    base = isAdminSubdomainHost() ? "https://www.svlmachines.com" : window.location.origin;
  }
  base = String(base || "https://www.svlmachines.com").replace(/\/+$/, "");
  return `${base}/product?cat=${encodeURIComponent(catSlug)}&id=${encodeURIComponent(prodId)}`;
}

export function resolveMediaUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  const { apiBaseUrl } = getRuntimeConfig();
  const renderMatch = raw.match(/^https?:\/\/[^/]*onrender\.com(\/api\/.*)$/i);
  if (renderMatch) {
    return apiBaseUrl ? `${apiBaseUrl}${renderMatch[1]}` : renderMatch[1];
  }
  if (raw.startsWith("/api/")) {
    return apiBaseUrl ? `${apiBaseUrl}${raw}` : raw;
  }
  return raw;
}

export function buildApiUrl(path) {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const { apiBaseUrl } = getRuntimeConfig();
  return apiBaseUrl ? `${apiBaseUrl}${cleanPath}` : cleanPath;
}

let supabaseClient = null;
export function getSupabaseClient() {
  if (supabaseClient) return supabaseClient;
  const { supabaseUrl, supabaseAnonKey } = getRuntimeConfig();
  if (!supabaseUrl || !supabaseAnonKey) return null;
  supabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  });
  return supabaseClient;
}

export async function getAdminAccessToken() {
  if (isScratchAdminRoute()) {
    try {
      return window.sessionStorage?.getItem(SCRATCH_TOKEN_STORAGE_KEY) || "";
    } catch {
      return "";
    }
  }
  const sb = getSupabaseClient();
  if (!sb) return "";
  const { data } = await sb.auth.getSession();
  return data?.session?.access_token || "";
}

export async function apiFetch(path, options = {}) {
  const { auth = false, headers = {}, body, method = "GET" } = options;
  const finalHeaders = { ...headers };

  if (auth) {
    const token = await getAdminAccessToken();
    if (!token) {
      throw new Error("Admin session expired. Please sign in again.");
    }
    finalHeaders.Authorization = `Bearer ${token}`;
  }

  let finalBody = body;
  if (body && !(body instanceof FormData) && typeof body === "object") {
    finalHeaders["Content-Type"] = finalHeaders["Content-Type"] || "application/json";
    finalBody = JSON.stringify(body);
  }

  const res = await fetch(buildApiUrl(path), {
    method,
    headers: finalHeaders,
    body: finalBody
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { ok: false, error: text || `HTTP ${res.status}` };
  }

  if (!res.ok || json?.ok === false) {
    const err = new Error(json?.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.payload = json;
    throw err;
  }

  return json;
}

export async function apiUploadWithProgress(path, formData, { auth = false, onProgress } = {}) {
  let token = "";
  if (auth) {
    token = await getAdminAccessToken();
    if (!token) {
      throw new Error("Admin session expired. Please sign in again.");
    }
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", buildApiUrl(path));
    if (token) {
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    }

    if (xhr.upload && typeof onProgress === "function") {
      xhr.upload.addEventListener("progress", (evt) => {
        if (evt.lengthComputable && evt.total > 0) {
          onProgress(Math.min(1, evt.loaded / evt.total));
        }
      });
    }

    xhr.addEventListener("load", () => {
      const text = xhr.responseText || "";
      let json = null;
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { ok: false, error: text || `HTTP ${xhr.status}` };
      }

      if (xhr.status < 200 || xhr.status >= 300 || json?.ok === false) {
        const err = new Error(json?.error || `Request failed (${xhr.status})`);
        err.status = xhr.status;
        err.payload = json;
        reject(err);
        return;
      }

      if (typeof onProgress === "function") onProgress(1);
      resolve(json);
    });

    xhr.addEventListener("error", () => {
      reject(new Error("Network error while uploading image."));
    });
    xhr.addEventListener("abort", () => {
      reject(new Error("Image upload cancelled."));
    });

    xhr.send(formData);
  });
}

let gapiPromise = null;
function loadGoogleGapi() {
  if (gapiPromise) return gapiPromise;
  gapiPromise = new Promise((resolve, reject) => {
    if (window.gapi && window.google?.picker) {
      return resolve(window.gapi);
    }
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = () => {
      window.gapi.load("picker", {
        callback: () => resolve(window.gapi),
        onerror: () => reject(new Error("Failed to load Google Picker library."))
      });
    };
    script.onerror = () => reject(new Error("Could not load Google API script."));
    document.head.appendChild(script);
  });
  return gapiPromise;
}

export async function openGoogleDrivePicker({
  accessToken,
  pickerApiKey,
  rootFolderId,
  folderId,
  onPicked
}) {
  if (!pickerApiKey) {
    throw new Error("Google Picker API Key is not configured.");
  }
  await loadGoogleGapi();
  const google = window.google;
  if (!google?.picker) {
    throw new Error("Google Picker is unavailable.");
  }

  const docsView = new google.picker.DocsView(google.picker.ViewId.DOCS_IMAGES)
    .setIncludeFolders(true)
    .setSelectFolderEnabled(false)
    .setMimeTypes("image/png,image/jpeg,image/jpg,image/webp");

  if (folderId || rootFolderId) {
    docsView.setParent(folderId || rootFolderId);
  }

  const picker = new google.picker.PickerBuilder()
    .addView(docsView)
    .setOAuthToken(accessToken)
    .setDeveloperKey(pickerApiKey)
    .setTitle("Choose Image from SVL Machines Google Drive")
    .setCallback((data) => {
      if (data.action === google.picker.Action.PICKED && data.docs?.[0]) {
        onPicked(data.docs[0]);
      }
    })
    .build();

  picker.setVisible(true);
}
