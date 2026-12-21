(function applyAppearanceEarly() {
  const sharp = prefGet("corners") !== "round";
  document.documentElement.classList.toggle("corners-sharp", sharp);
  const stripeOn = prefGet("cardStripeEnabled") !== "false";
  const stripe = stripeOn ? (prefGet("cardStripe") || "top") : "";
  document.documentElement.classList.toggle("stripe-off", !stripeOn);
  document.documentElement.classList.toggle("stripe-right", stripe === "right");
  document.documentElement.classList.toggle("stripe-top", stripe === "top");
  document.documentElement.classList.toggle("stripe-bottom", stripe === "bottom");
})();

function escapeHtml(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const ZFS_GROUP_TYPES = new Set(["nested", "single", "mirror", "raidz", "raidz1", "raidz2", "raidz3", "stripe", "disk"]);

function groupTypeText(meta) {
  const type = String((meta && meta.system_type) || "").trim().toLowerCase();
  if (!type || type === "none") return "";
  if (/^raid[0-9]*$/.test(type)) return type.toUpperCase();
  if (ZFS_GROUP_TYPES.has(type)) return t("zfsPool");
  return t("otherArrayType");
}

function groupNameText(key, meta) {
  const custom = meta && (meta.custom_name || meta.name);
  if (custom) return custom;
  if (key === "none") return t("unassigned");
  const system = meta && meta.system_name;
  if (system) return system;
  return key ? String(key) : t("unassigned");
}

function normalizeHexColor(value, fallback) {
  let text = String(value == null ? "" : value).trim();
  if (!text) return fallback || "";
  if (!text.startsWith("#")) text = "#" + text;
  if (/^#[0-9a-fA-F]{3}$/.test(text)) {
    text = "#" + text[1] + text[1] + text[2] + text[2] + text[3] + text[3];
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(text)) return null;
  return text.toLowerCase();
}

function setupNav(user) {
  const navUser = document.getElementById('navUser');
  const dropdown = document.getElementById('userDropdown');
  if (navUser) navUser.textContent = user.username;
  if (dropdown && dropdown.dataset.bound !== "1") {
    dropdown.dataset.bound = "1";
    const toggle = (e) => {
      e.stopPropagation();
      dropdown.classList.toggle('active');
    };
    if (navUser) navUser.addEventListener('click', toggle);
    dropdown.addEventListener('click', (e) => {
      if (e.target.closest('.dropdown-content')) return;
      toggle(e);
    });
    document.addEventListener('click', () => dropdown.classList.remove('active'));
  }
  const menu = document.getElementById('menuSystemSettings');
  if (menu) menu.style.display = user.role === 'admin' ? 'block' : 'none';
  const brand = document.querySelector('.nav-brand');
  if (brand) {
    brand.style.cursor = 'pointer';
    brand.addEventListener('click', () => {
      window.location.href = '/dashboard.html';
    });
  }
  const refreshBtn = document.getElementById('btnRefresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => window.location.reload());
  }
  if (window.ensureI18n) ensureI18n().then(() => { applyStaticI18n(); populateLangSelects(); if (typeof updateThemeButton === "function") updateThemeButton(); });
  else applyStaticI18n();
  startAutoRefresh();
}

const USER_UI_KEYS = [
  "lang", "autoRefresh", "theme", "corners", "statusMark", "cardStripeEnabled", "cardStripe",
  "viewMode", "sortMode", "groupByArray", "showDevices", "showDeviceAddress", "showArrayTopology", "cardColumns", "updateFormat",
  "cardFields", "tableFields", "smartHistoryDuration", "tableSortKey", "tableSortDir",
  "dashboardTableWidths", "dashboardTableOrder", "smartTableWidths",
  "mailHistoryWidths", "mailRuleTableWidths", "groupOrder", "cardSlots", "layoutWidgets"
];

function parsePrefValue(raw) {
  if (raw == null) return null;
  try { return JSON.parse(raw); } catch (e) { return raw; }
}

function stringifyPrefValue(value) {
  if (value == null) return null;
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function collectLocalUi() {
  const ui = {};
  USER_UI_KEYS.forEach((key) => {
    const raw = prefGet(key);
    if (raw !== null) ui[key] = parsePrefValue(raw);
  });
  return ui;
}

function applyLocalUi(ui) {
  if (!ui || typeof ui !== "object" || Array.isArray(ui)) ui = {};
  USER_UI_KEYS.forEach((key) => prefRemove(key));
  USER_UI_KEYS.forEach((key) => {
    if (!(key in ui)) return;
    const value = stringifyPrefValue(ui[key]);
    if (value == null) prefRemove(key);
    else prefSet(key, value);
  });
  if (typeof applyTheme === "function") applyTheme();
  if (typeof applyCornerTheme === "function") applyCornerTheme();
  if (typeof locales !== "undefined" && locales.length && typeof getLang === "function") {
    const englishCode = typeof englishLocaleCode === "function" ? englishLocaleCode() : "en_us";
    const loc = locales.find((item) => item.code === getLang()) || locales.find((item) => item.code === englishCode) || locales[0];
    if (loc) {
      messages = loc.messages || messages;
      if (typeof applyStaticI18n === "function") applyStaticI18n();
      if (typeof populateLangSelects === "function") populateLangSelects();
    }
  }
}

function queueUserUiSave() {
  if (typeof getToken !== "function" || !getToken()) return;
  window.__userUiSavePending = true;
  const version = (window.__userUiSaveVersion || 0) + 1;
  window.__userUiSaveVersion = version;
  window.clearTimeout(window.__userUiSaveTimer);
  window.__userUiSaveTimer = window.setTimeout(() => {
    window.__userUiSaveTimer = null;
    persistUserUi(version).catch(() => {});
  }, 400);
}

async function persistUserUi(version, keepalive) {
  if (typeof saveUserPrefs !== "function" || typeof getToken !== "function" || !getToken()) return false;
  await saveUserPrefs({ ui: collectLocalUi() }, keepalive ? { keepalive: true } : {});
  if ((window.__userUiSaveVersion || 0) === version) {
    window.__userUiSavePending = false;
  }
  return true;
}

async function flushUserUiSave(keepalive) {
  window.clearTimeout(window.__userUiSaveTimer);
  window.__userUiSaveTimer = null;
  return persistUserUi(window.__userUiSaveVersion || 0, keepalive);
}

window.addEventListener("pagehide", () => {
  if (window.__userUiSavePending) {
    flushUserUiSave(true).catch(() => {});
  }
});

async function hydrateUserUi() {
  if (typeof getUserPrefs !== "function") return;
  try {
    const result = await getUserPrefs();
    const prefs = result && typeof result === "object" && result.prefs && typeof result.prefs === "object" && !Array.isArray(result.prefs) ? result.prefs : {};
    const serverUi = prefs.ui && typeof prefs.ui === "object" && !Array.isArray(prefs.ui) ? prefs.ui : {};
    const detectedLang = typeof detectBrowserLanguage === "function"
      ? detectBrowserLanguage()
      : (typeof matchNavigatorLocale === "function" ? matchNavigatorLocale(locales) : "");
    const fallbackLang = typeof englishLocaleCode === "function" ? englishLocaleCode() : "en_us";
    const nextUi = Object.assign({}, serverUi);
    const storedLangRaw = nextUi.lang == null ? "" : String(nextUi.lang).trim();
    const normalizedServerLang = storedLangRaw && typeof normalizeLangCode === "function" ? normalizeLangCode(storedLangRaw) : storedLangRaw;
    nextUi.lang = storedLangRaw ? (normalizedServerLang || fallbackLang) : (detectedLang || fallbackLang);
    const serverLangText = serverUi.lang == null ? "" : String(serverUi.lang);
    const changedLang = String(nextUi.lang || "") !== serverLangText;
    applyLocalUi(nextUi);
    if (changedLang) {
      await saveUserPrefs({ ui: Object.assign({}, serverUi, collectLocalUi()) });
    }
  } catch (err) {}
}

async function requireUser() {
  const token = getToken();
  if (!token) {
    clearAuth();
    window.location.replace('/login.html');
    return null;
  }
  try {
    const result = await getMe();
    const user = result && result.user;
    if (!user || typeof user !== 'object') throw new Error('invalid user payload');
    setAuth(token, user);
    await hydrateUserUi();
    setupNav(user);
    applyCornerTheme();
    return user;
  } catch (err) {
    if (err && err.status === 401) {
      clearAuth();
      window.location.replace('/login.html');
      return null;
    }
    const cached = getUser();
    if (cached) {
      setupNav(cached);
      applyCornerTheme();
      return cached;
    }
    clearAuth();
    window.location.replace('/login.html');
    return null;
  }
}

function startAutoRefresh() {
  const page = document.body.dataset.page;
  if (page === 'login' || page === 'system' || page === 'personal' || page === 'mail-rule' || page === 'hidden' || page === 'archived' || page === 'data') return;
  const value = prefGet('autoRefresh') || '0';
  const ms = Number(value) * 1000;
  if (!ms) return;
  window.clearInterval(window.__scruhugeRefreshTimer);
  window.__scruhugeRefreshTimer = window.setInterval(() => {
    if (typeof refreshView === 'function') refreshView();
  }, ms);
}

function formatTimestamp(ts) {
  const date = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

function formatUpdate(ts) {
  const format = prefGet('updateFormat') || 'absolute';
  if (format === 'absolute') return formatTimestamp(ts);
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return t('minutesAgo', { n: 0 });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t('minutesAgo', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('hoursAgo', { n: hours });
  return t('daysAgo', { n: Math.floor(hours / 24) });
}

function loadColumnWidths(storageKey) {
  try {
    return JSON.parse(prefGet(storageKey) || "{}") || {};
  } catch (e) {
    return {};
  }
}

function saveColumnWidths(storageKey, widths) {
  prefSet(storageKey, JSON.stringify(widths || {}));
  if (typeof queueUserUiSave === "function") queueUserUiSave();
}

function loadColumnOrder(storageKey, fallback) {
  try {
    const stored = JSON.parse(prefGet(storageKey) || "[]");
    return Array.isArray(stored) && stored.length ? stored : fallback.slice();
  } catch (e) {
    return fallback.slice();
  }
}

function saveColumnOrder(storageKey, order) {
  prefSet(storageKey, JSON.stringify(order || []));
  if (typeof queueUserUiSave === "function") queueUserUiSave();
}

function applyColumnOrder(columns, storageKey) {
  const keys = columns.map((col) => col.key);
  const stored = loadColumnOrder(storageKey, keys);
  const seen = new Set();
  const ordered = [];
  stored.forEach((key) => {
    const col = columns.find((item) => item.key === key);
    if (col && !seen.has(key)) {
      ordered.push(col);
      seen.add(key);
    }
  });
  columns.forEach((col) => {
    if (!seen.has(col.key)) ordered.push(col);
  });
  return ordered;
}

function initColumnResize(root, storageKey) {
  const tables = root && root.querySelectorAll ? Array.from(root.querySelectorAll(".resizable-table")) : [root];
  const widths = loadColumnWidths(storageKey);
  tables.forEach((table) => applyTableColumnWidths(table, storageKey, widths));
}

function applyTableColumnWidths(table, storageKey, widths) {
  if (!table) return;
  table.style.tableLayout = "fixed";
  const headers = Array.from(table.querySelectorAll("thead th"));
  if (!headers.length) return;
  const colgroup = ensureColGroup(table, headers, widths);
  const cols = Array.from(colgroup.querySelectorAll("col"));
  syncTableWidth(table, cols);
  headers.forEach((th, index) => {
    const key = th.dataset.sort || th.dataset.key || ("col" + index);
    const resizer = th.querySelector(".resizer");
    if (!resizer) return;
    resizer.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.pageX;
      const startWidth = cols[index].getBoundingClientRect().width || parseFloat(cols[index].style.width) || 72;
      function onMove(ev) {
        const next = Math.max(72, startWidth + (ev.pageX - startX));
        widths[key] = next;
        document.querySelectorAll(".resizable-table").forEach((item) => {
          if ((item.dataset.resizeKey || storageKey) !== storageKey) return;
          const itemCols = item.querySelectorAll("col");
          const itemHeaders = item.querySelectorAll("thead th");
          itemHeaders.forEach((header, headerIndex) => {
            if ((header.dataset.sort || header.dataset.key) === key && itemCols[headerIndex]) {
              itemCols[headerIndex].style.width = next + "px";
            }
          });
          syncTableWidth(item, itemCols);
        });
      }
      function onUp() {
        saveColumnWidths(storageKey, widths);
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    };
  });
}

function ensureColGroup(table, headers, widths) {
  let colgroup = table.querySelector("colgroup");
  if (!colgroup) {
    colgroup = document.createElement("colgroup");
    table.insertBefore(colgroup, table.firstChild);
  }
  while (colgroup.children.length < headers.length) colgroup.appendChild(document.createElement("col"));
  while (colgroup.children.length > headers.length) colgroup.removeChild(colgroup.lastChild);
  Array.from(colgroup.children).forEach((col, index) => {
    const key = headers[index].dataset.sort || headers[index].dataset.key || ("col" + index);
    const width = widths[key] || Math.max(72, Math.round(headers[index].getBoundingClientRect().width) || 120);
    widths[key] = width;
    col.style.width = width + "px";
  });
  return colgroup;
}

function availableTableWidth(table) {
  const wrap = table.closest(".table-wrap") || table.parentElement;
  return (wrap && wrap.clientWidth) || table.parentElement.clientWidth || table.getBoundingClientRect().width;
}

function syncTableWidth(table, cols) {
  const list = Array.from(cols);
  if (!list.length) return;
  const wrapWidth = availableTableWidth(table);
  const assigned = list.slice(0, -1).reduce((sum, col) => sum + (parseFloat(col.style.width) || 72), 0);
  const last = list[list.length - 1];
  const lastMin = 72;
  if (assigned + lastMin < wrapWidth) {
    last.style.width = (wrapWidth - assigned) + "px";
    table.style.width = wrapWidth + "px";
    table.style.minWidth = wrapWidth + "px";
  } else {
    const lastWidth = Math.max(lastMin, parseFloat(last.style.width) || lastMin);
    last.style.width = lastWidth + "px";
    table.style.width = (assigned + lastWidth) + "px";
    table.style.minWidth = (assigned + lastWidth) + "px";
  }
}

function bindColumnReorder(root, storageKey, onChange) {
  if (!root) return;
  root.querySelectorAll(".resizable-table thead tr").forEach((tr) => {
    const headers = () => Array.from(tr.querySelectorAll("th"));
    headers().forEach((th, index) => {
      if (!th.querySelector(".col-seam")) {
        const seam = document.createElement("span");
        seam.className = "col-seam";
        th.insertBefore(seam, th.firstChild);
      }
      th.querySelector(".col-seam").dataset.index = String(index);
    });
    if (!tr.querySelector(".col-seam-end")) {
      const end = document.createElement("span");
      end.className = "col-seam col-seam-end";
      tr.appendChild(end);
    }
    tr.querySelector(".col-seam-end").dataset.index = String(headers().length);

    const markIndex = (index) => {
      tr.querySelectorAll(".col-seam").forEach((seam) => {
        seam.classList.toggle("col-seam-active", Number(seam.dataset.index) === index);
      });
    };
    const insertIndexFromEvent = (e) => {
      const list = headers();
      const seams = Array.from(tr.querySelectorAll(".col-seam"));
      if (seams.length) {
        let best = 0;
        let bestDist = Infinity;
        seams.forEach((seam) => {
          const rect = seam.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const dist = Math.abs(e.clientX - x);
          if (dist < bestDist) {
            bestDist = dist;
            best = Number(seam.dataset.index);
          }
        });
        return best;
      }
      for (let i = 0; i < list.length; i += 1) {
        const rect = list[i].getBoundingClientRect();
        if (e.clientX < rect.left + rect.width / 2) return i;
      }
      return list.length;
    };
    const applyInsert = (fromKey, to) => {
      const keys = headers().map((item) => item.dataset.sort || item.dataset.key);
      const from = keys.indexOf(fromKey);
      if (from < 0 || Number.isNaN(to)) return;
      if (to > from) to -= 1;
      if (from === to) return;
      keys.splice(to, 0, keys.splice(from, 1)[0]);
      saveColumnOrder(storageKey, keys);
      if (typeof onChange === "function") onChange(keys);
    };

    const table = tr.closest("table");
    const hit = table || tr;
    hit.addEventListener("dragover", (e) => {
      if (!window.__layoutDrag || window.__layoutDrag.kind !== "column") return;
      e.preventDefault();
      markIndex(insertIndexFromEvent(e));
    });
    hit.addEventListener("drop", (e) => {
      if (!window.__layoutDrag || window.__layoutDrag.kind !== "column") return;
      e.preventDefault();
      applyInsert(e.dataTransfer.getData("text/plain"), insertIndexFromEvent(e));
    });

    tr.querySelectorAll("th").forEach((th) => {
      th.draggable = true;
      th.addEventListener("dragstart", (e) => {
        if (e.target.classList.contains("resizer") || e.target.classList.contains("col-seam")) {
          e.preventDefault();
          return;
        }
        e.stopPropagation();
        window.__layoutDrag = { kind: "column" };
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", th.dataset.sort || th.dataset.key);
        th.classList.add("col-dragging");
      });
      th.addEventListener("dragend", () => {
        th.classList.remove("col-dragging");
        window.__layoutDrag = null;
        root.querySelectorAll(".col-seam-active").forEach((item) => item.classList.remove("col-seam-active"));
      });
      th.addEventListener("dragover", (e) => {
        if (!window.__layoutDrag || window.__layoutDrag.kind !== "column") return;
        e.preventDefault();
        e.stopPropagation();
        markIndex(insertIndexFromEvent(e));
      });
      th.addEventListener("drop", (e) => {
        if (!window.__layoutDrag || window.__layoutDrag.kind !== "column") return;
        e.preventDefault();
        e.stopPropagation();
        applyInsert(e.dataTransfer.getData("text/plain"), insertIndexFromEvent(e));
      });
    });
  });
}

function escapeAttr(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function parseJsonObjectPref(key, fallback) {
  const raw = prefGet(key);
  if (!raw) return fallback;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
  } catch (e) {
    return fallback;
  }
}

function normalizeStatus(status) {
  return status === "warning" || status === "failed" ? status : "ok";
}

function normalizeRecipients(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") return value.split(/[;,]/).map((item) => item.trim()).filter(Boolean);
  return [];
}

function parseEmail(value) {
  const text = String(value || "").trim();
  const angled = text.match(/<([^>]+)>/);
  return (angled ? angled[1] : text).trim();
}

function isValidEmail(value) {
  const text = parseEmail(value);
  if (!text) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
}

function collectRecipientInputs(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(".recipient-row.is-saved .recipient-input, .recipient-row.is-editing .recipient-input")).map((input) => input.value.trim());
}

function collectRecipientList(container) {
  return collectRecipientInputs(container).filter(Boolean);
}

function recipientErrors(container) {
  const values = collectRecipientInputs(container);
  const errors = [];
  const seen = new Set();
  values.forEach((value, index) => {
    if (!value) return;
    if (!isValidEmail(value)) errors.push({ index, message: t("invalidEmail") });
    else if (seen.has(value.toLowerCase())) errors.push({ index, message: t("duplicateEmail") });
    seen.add(value.toLowerCase());
  });
  return errors;
}

function markRecipientValidity(container) {
  if (!container) return [];
  const errors = recipientErrors(container);
  const bad = new Map(errors.map((item) => [item.index, item.message]));
  Array.from(container.querySelectorAll(".recipient-input")).forEach((input, index) => {
    const message = bad.get(index);
    input.classList.toggle("input-invalid", !!message);
    input.title = message || "";
  });
  return errors;
}

function bindRecipientList(container) {
  if (!container || container.dataset.bound === "1") return;
  container.dataset.bound = "1";
  container.addEventListener("click", (e) => {
    const saveBtn = e.target.closest("[data-save-recipient]");
    if (saveBtn) {
      e.preventDefault();
      e.stopPropagation();
      const row = saveBtn.closest(".recipient-row");
      const input = row && row.querySelector(".recipient-input");
      if (!input) return;
      const value = input.value.trim();
      if (!value) return;
      if (!isValidEmail(value)) {
        input.classList.add("input-invalid");
        input.title = t("invalidEmail");
        return;
      }
      const others = collectRecipientList(container).map((item) => item.toLowerCase());
      const currentIndex = Array.from(container.querySelectorAll(".recipient-row")).indexOf(row);
      const duplicate = others.some((item, index) => item === value.toLowerCase() && index !== currentIndex);
      if (duplicate) {
        input.classList.add("input-invalid");
        input.title = t("duplicateEmail");
        return;
      }
      if (row.classList.contains("is-draft")) {
        const saved = collectRecipientList(container);
        if (!saved.includes(value)) saved.push(value);
        renderRecipientList(container, saved, true);
      } else {
        row.classList.remove("is-editing");
        input.readOnly = true;
        input.classList.remove("input-invalid");
        input.title = "";
        saveBtn.textContent = t("edit");
        saveBtn.removeAttribute("data-save-recipient");
        saveBtn.setAttribute("data-edit-recipient", "1");
        container.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    const editBtn = e.target.closest("[data-edit-recipient]");
    if (editBtn) {
      e.preventDefault();
      e.stopPropagation();
      const row = editBtn.closest(".recipient-row");
      const input = row && row.querySelector(".recipient-input");
      if (!input) return;
      row.classList.add("is-editing");
      input.readOnly = false;
      input.focus();
      input.select();
      editBtn.textContent = t("save");
      editBtn.removeAttribute("data-edit-recipient");
      editBtn.setAttribute("data-save-recipient", "1");
      return;
    }
    const remove = e.target.closest("[data-remove-recipient]");
    if (remove) {
      e.preventDefault();
      e.stopPropagation();
      const row = remove.closest(".recipient-row");
      if (row) row.remove();
      const saved = collectRecipientList(container);
      renderRecipientList(container, saved, false);
    }
  });
  container.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const input = e.target.closest(".recipient-input");
    if (!input) return;
    e.preventDefault();
    const row = input.closest(".recipient-row");
    const btn = row && row.querySelector("[data-save-recipient]");
    if (btn) btn.click();
  });
  container.addEventListener("input", () => markRecipientValidity(container));
}

function renderRecipientList(container, values, keepFocus) {
  if (!container) return;
  bindRecipientList(container);
  const saved = (Array.isArray(values) ? values : normalizeRecipients(values)).map((item) => String(item).trim()).filter(Boolean);
  const rows = saved.map((item) => (
    "<div class=\"recipient-row is-saved\">" +
      "<input type=\"text\" class=\"form-input recipient-input\" inputmode=\"email\" value=\"" + escapeAttr(item) + "\" placeholder=\"user@example.com\" autocomplete=\"off\" readonly>" +
      "<button type=\"button\" class=\"btn btn-sm\" data-edit-recipient>" + t("edit") + "</button>" +
      "<button type=\"button\" class=\"btn btn-sm recipient-remove\" data-remove-recipient>" + t("delete") + "</button>" +
    "</div>"
  ));
  rows.push(
    "<div class=\"recipient-row is-draft\">" +
      "<input type=\"text\" class=\"form-input recipient-input\" inputmode=\"email\" value=\"\" placeholder=\"user@example.com\" autocomplete=\"off\">" +
      "<button type=\"button\" class=\"btn btn-sm btn-primary\" data-save-recipient>" + t("save") + "</button>" +
    "</div>"
  );
  container.innerHTML = rows.join("");
  markRecipientValidity(container);
  if (keepFocus) {
    const draft = container.querySelector(".is-draft .recipient-input");
    if (draft) draft.focus();
  }
  container.dispatchEvent(new Event("input", { bubbles: true }));
}



function capacityPreset(prefs) {
  prefs = prefs || {};
  if (["GB", "GiB", "TB", "TiB"].includes(prefs.capacity_preset)) return prefs.capacity_preset;
  const iec = Number(prefs.capacity_base) === 1024 || prefs.capacity_label === "iec";
  if (prefs.capacity_unit === "TB") return iec ? "TiB" : "TB";
  if (prefs.capacity_unit === "GB") return iec ? "GiB" : "GB";
  return "";
}

function capacityPresetForBytes(prefs, bytes) {
  const explicit = capacityPreset(prefs);
  if (explicit) return explicit;
  const base = Number(prefs && prefs.capacity_base) === 1024 ? 1024 : 1000;
  const value = Number(bytes) || 0;
  const useTb = value >= base * base * base * base;
  if (base === 1024) return useTb ? "TiB" : "GiB";
  return useTb ? "TB" : "GB";
}

function displayFromPreset(preset) {
  if (preset === "TiB") return { capacity_preset: "TiB", capacity_unit: "TB", capacity_base: 1024, capacity_label: "iec" };
  if (preset === "TB") return { capacity_preset: "TB", capacity_unit: "TB", capacity_base: 1000, capacity_label: "short" };
  if (preset === "GiB") return { capacity_preset: "GiB", capacity_unit: "GB", capacity_base: 1024, capacity_label: "iec" };
  return { capacity_preset: "GB", capacity_unit: "GB", capacity_base: 1000, capacity_label: "short" };
}

function deviceDisplay(device) {
  const display = device && device.display && typeof device.display === "object" && !Array.isArray(device.display) ? device.display : {};
  return Object.assign({ capacity_base: 1000, capacity_label: "short" }, display);
}

function formatCapacity(bytes, device) {
  const prefs = deviceDisplay(device);
  const preset = capacityPresetForBytes(prefs, bytes);
  const iec = preset === "GiB" || preset === "TiB";
  const base = iec ? 1024 : 1000;
  const value = Number(bytes) || 0;
  const wantTb = preset === "TB" || preset === "TiB";
  const unit = preset;
  const divisor = wantTb ? base * base * base * base : base * base * base;
  const n = value / divisor;
  const digits = n >= 10 ? 1 : 2;
  return n.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1") + " " + unit;
}

function formatTemperature(value) {
  if (value == null || value === "") return "-";
  const n = Number(value);
  if (!Number.isFinite(n)) return "-";
  return n + " °C";
}

function applyCornerTheme() {
  const sharp = prefGet("corners") !== "round";
  document.documentElement.classList.toggle("corners-sharp", sharp);
  if (document.body) document.body.classList.toggle("corners-sharp", sharp);
  const stripeOn = prefGet("cardStripeEnabled") !== "false";
  const stripe = stripeOn ? (prefGet("cardStripe") || "top") : "";
  document.documentElement.classList.toggle("stripe-off", !stripeOn);
  document.documentElement.classList.toggle("stripe-right", stripe === "right");
  document.documentElement.classList.toggle("stripe-top", stripe === "top");
  document.documentElement.classList.toggle("stripe-bottom", stripe === "bottom");
  if (document.body) {
    document.body.classList.toggle("stripe-off", !stripeOn);
    document.body.classList.toggle("stripe-right", stripe === "right");
    document.body.classList.toggle("stripe-top", stripe === "top");
    document.body.classList.toggle("stripe-bottom", stripe === "bottom");
  }
}
applyCornerTheme();

function clampInt(value, min, max, fallback) {
  const raw = String(value == null ? "" : value).trim();
  if (!/^[0-9]+$/.test(raw)) return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function readIntField(id, min, max, fallback) {
  const el = document.getElementById(id);
  const next = clampInt(el && el.value, min, max, fallback);
  if (el) el.value = next;
  return next;
}
