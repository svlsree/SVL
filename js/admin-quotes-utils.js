export const QUOTES_PAGE_SIZE = 20;

export function toLocalDateKey(isoOrDate) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatReadableDateKey(dateKey) {
  if (!dateKey) return "Selected Date";
  const parts = String(dateKey).split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateKey;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(d.getTime())) return dateKey;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
}

export function isWithinLastNDays(isoOrDate, days = 3, nowInput = new Date()) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return false;
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Math.max(0, days - 1), 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  return d.getTime() >= start.getTime() && d.getTime() <= end.getTime();
}

export function matchesQuoteSearch(req, rawQuery) {
  const q = String(rawQuery || "").trim().toLowerCase();
  if (!q) return true;

  const noteTexts = Array.isArray(req.messages)
    ? req.messages.map((m) => m?.text || "").join(" ")
    : "";
  const hay = `${req.id || ""} ${req.requestCode || ""} ${req.customerName || ""} ${req.email || ""} ${req.phone || ""} ${req.companyName || ""} ${req.location || ""} ${req.productName || ""} ${req.productCategory || ""} ${req.source || ""} ${req.status || ""} ${req.message || ""} ${noteTexts}`.toLowerCase();
  if (hay.includes(q)) return true;

  const qDigits = q.replace(/\D+/g, "");
  if (qDigits.length >= 3) {
    const phoneDigits = String(req.phone || "").replace(/\D+/g, "");
    if (phoneDigits.includes(qDigits)) return true;
  }

  return false;
}

export function sortQuotesList(list, sortField = "date", sortDir = "desc") {
  const factor = sortDir === "asc" ? 1 : -1;
  return [...(list || [])].sort((a, b) => {
    let cmp = 0;
    if (sortField === "date") {
      cmp = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    } else if (sortField === "customerName") {
      cmp = (a.customerName || "").localeCompare(b.customerName || "");
    } else if (sortField === "productName") {
      cmp = (a.productName || "").localeCompare(b.productName || "");
    } else if (sortField === "productCategory") {
      cmp = (a.productCategory || "").localeCompare(b.productCategory || "");
    } else if (sortField === "status") {
      cmp = (a.status || "").localeCompare(b.status || "");
    }
    return cmp * factor;
  });
}

export function filterBaseQuotes(requests, { status = "all", category = "all", source = "all", search = "" } = {}) {
  return (requests || []).filter((req) => {
    if (status !== "all" && req.status !== status) return false;
    if (category !== "all" && req.productCategorySlug !== category) return false;
    if (source !== "all" && req.source !== source) return false;
    if (search && !matchesQuoteSearch(req, search)) return false;
    return true;
  });
}

export function groupQuotesByDate(requests) {
  const map = new Map();
  for (const req of requests || []) {
    const key = toLocalDateKey(req.createdAt);
    if (!key) continue;
    const arr = map.get(key) || [];
    arr.push(req);
    map.set(key, arr);
  }
  return map;
}

export function filterAndSortQuotes(requests, {
  status = "all",
  category = "all",
  source = "all",
  search = "",
  sortField = "date",
  sortDir = "desc",
  viewMode = "list",
  dateScope = "3d",
  selectedDate = "",
  now = new Date()
} = {}) {
  const baseMatched = filterBaseQuotes(requests, { status, category, source, search });

  let scoped = baseMatched;
  if (viewMode === "calendar") {
    scoped = selectedDate
      ? baseMatched.filter((r) => toLocalDateKey(r.createdAt) === selectedDate)
      : [];
  } else if (dateScope === "3d") {
    scoped = baseMatched.filter((r) => isWithinLastNDays(r.createdAt, 3, now));
  }

  return {
    baseMatched,
    items: sortQuotesList(scoped, sortField, sortDir)
  };
}

export function paginateQuotes(items, requestedPage = 1, pageSize = QUOTES_PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number(requestedPage) || 1));
  const startIndex = totalItems === 0 ? 0 : (page - 1) * pageSize;
  const endIndex = Math.min(totalItems, startIndex + pageSize);
  return {
    items: list.slice(startIndex, endIndex),
    page,
    pageSize,
    totalPages,
    totalItems,
    startDisplay: totalItems === 0 ? 0 : startIndex + 1,
    endDisplay: endIndex
  };
}

export function buildCalendarMonthCells(year, monthIndex, nowInput = new Date()) {
  const firstDay = new Date(year, monthIndex, 1);
  const startWeekday = firstDay.getDay(); // 0=Sun .. 6=Sat
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const prevMonthDays = new Date(year, monthIndex, 0).getDate();
  const totalSlots = startWeekday + daysInMonth > 35 ? 42 : 35;
  const todayKey = toLocalDateKey(nowInput);

  const cells = [];
  for (let i = 0; i < totalSlots; i += 1) {
    let cellDate;
    let inCurrentMonth = true;
    if (i < startWeekday) {
      cellDate = new Date(year, monthIndex - 1, prevMonthDays - (startWeekday - 1 - i));
      inCurrentMonth = false;
    } else if (i >= startWeekday + daysInMonth) {
      cellDate = new Date(year, monthIndex + 1, i - (startWeekday + daysInMonth) + 1);
      inCurrentMonth = false;
    } else {
      cellDate = new Date(year, monthIndex, i - startWeekday + 1);
    }
    const dateKey = toLocalDateKey(cellDate);
    cells.push({
      dateKey,
      dayNumber: cellDate.getDate(),
      inCurrentMonth,
      isToday: dateKey === todayKey
    });
  }
  return cells;
}

export function pickDefaultCalendarTarget(groupedMap, nowInput = new Date()) {
  const todayKey = toLocalDateKey(nowInput);
  if (groupedMap instanceof Map && groupedMap.has(todayKey)) {
    return {
      year: nowInput.getFullYear(),
      month: nowInput.getMonth(),
      dateKey: todayKey
    };
  }
  if (groupedMap instanceof Map && groupedMap.size > 0) {
    const sortedKeys = Array.from(groupedMap.keys()).sort((a, b) => b.localeCompare(a));
    const latestKey = sortedKeys[0];
    const [y, m] = latestKey.split("-").map(Number);
    if (Number.isFinite(y) && Number.isFinite(m)) {
      return { year: y, month: m - 1, dateKey: latestKey };
    }
  }
  return {
    year: nowInput.getFullYear(),
    month: nowInput.getMonth(),
    dateKey: todayKey
  };
}
