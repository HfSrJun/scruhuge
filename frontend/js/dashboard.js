function getPref(key, fallback) {
  const value = prefGet(key);
  return value === null ? fallback : value;
}

function getJsonPref(key, fallback) {
  return parseJsonObjectPref(key, fallback);
}

function showToast(message, type = "ok") {
  const toast = document.getElementById("dashboardToast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = "settings-toast " + type;
  toast.style.display = "block";
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => { toast.style.display = "none"; }, 1800);
}

const defaultCardFields = { status: true, capacity: true, temp: true, group: false, serial: true, path: false, model: true, update: true, note: true };
const defaultTableFields = { status: true, capacity: true, temp: true, group: false, serial: true, path: false, model: true, update: false, note: true };
const ADAPTIVE_CARD_MIN_WIDTH = 240;
const CARD_GRID_GAP = 14;
const ADAPTIVE_FIT_RATIO = 0.9;
const MOBILE_HOLD_MS = 160;
const MOBILE_LONG_PRESS_MS = 420;
const MOBILE_TOUCH_SLOP = 16;

let devices = [];
let allDevices = [];
let viewMode = 'cards';
let sortMode = 'custom';
let groupByArray = true;
let editMode = false;
let cardColumnsSetting = "auto";
let cardColumns = 3;
let groupOrder = [];
let cardSlots = {};
let widgets = {};
let groupsMeta = {};
let backendsMeta = {};
let backendStatusById = {};
let showDevices = true;
let showDeviceAddress = true;
let showArrayTopology = "all";
let dragState = null;
let cardDropTarget = null;
let cardDragPreview = null;
let pendingCardDrag = null;
let cardDragRaf = 0;
let adaptiveColumnsRaf = 0;
let cardDragPointer = null;
let placeMode = null;
let tableSortKey = "";
let tableSortDir = "asc";
let cardMeasureCanvas = null;
let textMeasureCache = new Map();
let mobileTouchPending = null;
let mobileTouchActive = null;
let mobileLongPressTimer = 0;
let mobileHoldTimer = 0;

async function init() {
  await ensureI18n();
  const user = await requireUser();
  if (!user) return;
  viewMode = getPref("viewMode", "cards");
  sortMode = getPref("sortMode", "custom");
  groupByArray = getPref("groupByArray", "true") !== "false";
  showDevices = getPref("showDevices", "true") !== "false";
  showDeviceAddress = getPref("showDeviceAddress", "true") !== "false";
  showArrayTopology = getPref("showArrayTopology", "all");
  if (!["none", "data", "all"].includes(showArrayTopology)) showArrayTopology = "all";
  cardColumnsSetting = readCardColumnsSetting();
  window.addEventListener("resize", scheduleCardColumnsSync);
  await loadAccountLayout();
  tableSortKey = getPref("tableSortKey", "");
  tableSortDir = getPref("tableSortDir", "asc") === "desc" ? "desc" : "asc";
  document.getElementById("btnViewCards").addEventListener("click", () => {
    viewMode = "cards";
    prefSet("viewMode", viewMode); if (typeof queueUserUiSave === "function") queueUserUiSave();
    if (editMode && !canEditLayout()) { editMode = false; placeMode = null; }
    updateToolbar();
    renderDashboard();
  });
  document.getElementById("btnViewTable").addEventListener("click", () => {
    viewMode = "table";
    prefSet("viewMode", viewMode); if (typeof queueUserUiSave === "function") queueUserUiSave();
    if (editMode && !canEditLayout()) { editMode = false; placeMode = null; }
    updateToolbar();
    renderDashboard();
  });
  document.getElementById("btnGroupToggle").addEventListener("click", () => {
    groupByArray = !groupByArray;
    prefSet("groupByArray", groupByArray); if (typeof queueUserUiSave === "function") queueUserUiSave();
    updateToolbar();
    renderDashboard();
  });
  const deviceToggle = document.getElementById("btnDeviceToggle");
  if (deviceToggle) {
    deviceToggle.addEventListener("click", () => {
      showDevices = !showDevices;
      prefSet("showDevices", showDevices); if (typeof queueUserUiSave === "function") queueUserUiSave();
      updateToolbar();
      renderDashboard();
    });
  }
  document.querySelectorAll(".sort-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      sortMode = btn.dataset.sort;
      prefSet("sortMode", sortMode); if (typeof queueUserUiSave === "function") queueUserUiSave();
      if (editMode && !canEditLayout()) { editMode = false; placeMode = null; }
      updateToolbar();
      renderDashboard();
    });
  });
  document.getElementById("btnEditLayout").addEventListener("click", toggleEditMode);
  document.getElementById("btnAddTitle").addEventListener("click", () => startPlace("heading"));
  document.getElementById("btnAddTextCard").addEventListener("click", () => startPlace("text"));
  const widgetForm = document.getElementById("widgetDialogForm");
  if (widgetForm) {
    widgetForm.addEventListener("submit", (e) => { e.preventDefault(); saveWidgetDialog(); });
    document.getElementById("btnCancelWidget").addEventListener("click", closeWidgetDialog);
    const colorPicker = document.getElementById("widgetColorPicker");
    const colorInput = document.getElementById("widgetColor");
    if (colorPicker && colorInput) {
      const stripeToggle = document.getElementById("widgetStripeEnabled");
      if (stripeToggle) {
        stripeToggle.addEventListener("change", () => {
          if (!stripeToggle.checked) return;
          if (!colorInput.value.trim()) colorInput.value = colorPicker.value || defaultWidgetStripeColor();
        });
      }
      colorPicker.addEventListener("input", () => {
        colorInput.value = colorPicker.value;
        colorInput.classList.remove("input-invalid");
      });
      colorInput.addEventListener("input", () => {
        colorInput.classList.remove("input-invalid");
        const color = normalizeHexColor(colorInput.value, "");
        if (color) colorPicker.value = color;
      });
      document.querySelectorAll(".color-swatch").forEach((btn) => {
        btn.addEventListener("click", () => {
          const color = btn.dataset.widgetColor === "ok" ? defaultWidgetStripeColor() : normalizeHexColor(btn.dataset.widgetColor, "");
          if (!color) return;
          colorInput.value = color;
          colorPicker.value = color;
          colorInput.classList.remove("input-invalid");
        });
      });
    }
    const arraySave = document.getElementById("btnSaveArray");
    if (arraySave) {
      arraySave.addEventListener("click", saveArrayEdit);
      document.getElementById("btnCancelArray").addEventListener("click", closeArrayDialog);
    }
    const deviceSave = document.getElementById("btnSaveDevice");
    if (deviceSave) {
      deviceSave.addEventListener("click", saveDeviceEdit);
      document.getElementById("btnCancelDevice").addEventListener("click", closeDeviceDialog);
    }
  }
  await reloadDevices();
  cardColumns = resolveCardColumns(cardColumnsSetting);
  updateToolbar();
  renderDashboard();
}

function backendEnabledFor(device) {
  const key = backendKey(device);
  const status = backendStatusById[key];
  if (status && status.enabled === false) return false;
  const meta = backendsMeta[key];
  if (meta && meta.enabled === false) return false;
  return true;
}

function isDashboardVisible(device) {
  return !device.hidden && !device.archived && backendEnabledFor(device);
}

async function reloadDevices() {
  const result = await getDevices();
  groupsMeta = result.groups || {};
  backendsMeta = normalizeBackends(result.backends);
  backendStatusById = indexBackendStatus(result.backend_status);
  allDevices = result.devices || [];
  devices = allDevices.filter(isDashboardVisible);
}

function backendReachability(key) {
  const status = backendStatusById[key];
  if (!status) return "unknown";
  if (status.enabled === false) return "disabled";
  if (status.ok && status.last_success) return "ok";
  if (status.error) return "error";
  return "unknown";
}

function normalizeBackends(source) {
  // The API sends a map keyed by backend id; accept a plain list too.
  const meta = {};
  const items = Array.isArray(source) ? source : Object.values(source || {});
  items.forEach((item) => {
    if (!item || !item.key) return;
    meta[item.key] = item;
  });
  return meta;
}

function indexBackendStatus(source) {
  const map = {};
  const items = Array.isArray(source) ? source : Object.values(source || {});
  items.forEach((item) => {
    if (item && item.id) map[item.id] = item;
  });
  return map;
}

function backendKey(device) {
  return String((device && device.backend) || "local");
}

function layoutScope(groupKey, boxKey) {
  return "g:" + encodeURIComponent(String(groupKey || "none")) + (boxKey ? "@" + encodeURIComponent(String(boxKey)) : "");
}

function scopeDevices(scope) {
  if (scope === "all") return devices;
  const raw = String(scope || "");
  if (!raw.startsWith("g:")) return [];
  const body = raw.slice(2);
  const sep = body.indexOf("@");
  try {
    const groupKey = decodeURIComponent(sep < 0 ? body : body.slice(0, sep));
    const boxKey = sep < 0 ? "" : decodeURIComponent(body.slice(sep + 1));
    return devices.filter((device) => (device.group || "none") === groupKey && (!boxKey || backendKey(device) === boxKey));
  } catch (err) {
    return [];
  }
}

function backendMeta(key) {
  const meta = backendsMeta[key] || {};
  return {
    key: key,
    custom_name: meta.custom_name || "",
    system_name: meta.system_name || meta.name || (key === "local" ? t("thisDevice") : key),
    address: meta.address || "",
  };
}

function backendDisplayName(key) {
  const meta = backendMeta(key);
  return meta.custom_name || meta.system_name || (key === "local" ? t("thisDevice") : key);
}

function backendAddressText(key) {
  return backendMeta(key).address || "";
}


function startPlace(kind) {
  placeMode = placeMode === kind ? null : kind;
  updateToolbar();
  renderDashboard();
}

function canEditLayout() {
  const user = getUser();
  if (!user) return false;
  if (viewMode === "table") return true;
  return viewMode === "cards" && sortMode === "custom";
}

async function loadAccountLayout() {
  groupOrder = loadGroupOrder();
  cardSlots = loadCardSlots();
  widgets = loadWidgets();
  try {
    const result = await getUserPrefs();
    const prefs = result && result.prefs && typeof result.prefs === "object" ? result.prefs : {};
    const layout = prefs.layout && typeof prefs.layout === "object" && !Array.isArray(prefs.layout) ? prefs.layout : {};
    if (Array.isArray(layout.group_order)) {
      const savedOrder = layout.group_order.filter((item) => typeof item === "string" && item);
      if (savedOrder.length) groupOrder = savedOrder;
    }
    const savedSlots = normalizeCardSlots(layout.card_slots);
    if (Object.keys(savedSlots).length) cardSlots = savedSlots;
    const savedWidgets = normalizeWidgets(layout.widgets);
    if (Object.keys(savedWidgets).length) widgets = savedWidgets;
  } catch (err) {}
}

function queueLayoutSave() {
  window.clearTimeout(window.__layoutSaveTimer);
  window.__layoutSaveTimer = window.setTimeout(() => { persistAccountLayout(); }, 400);
}

function collectCustomOrder() {
  const ordered = [];
  const collect = (scope, list) => {
    getSlots(scope, list).forEach((id) => {
      if (id && !String(id).startsWith("w:") && !ordered.includes(id)) ordered.push(id);
    });
  };
  if (groupByArray && showDevices) deviceBoxes().forEach((box) => box.groups.forEach((group) => collect(layoutScope(group.key, box.key), group.devices)));
  else if (groupByArray) groupedDevices().forEach((group) => collect(layoutScope(group.key), group.devices));
  else collect("all", devices);
  (allDevices.length ? allDevices : devices).forEach((device) => { if (!ordered.includes(device.id)) ordered.push(device.id); });
  return ordered;
}

async function persistAccountLayout() {
  await saveUserPrefs({
    layout: { group_order: groupOrder, card_slots: cardSlots, widgets },
    custom_order: collectCustomOrder(),
    ui: typeof collectLocalUi === "function" ? collectLocalUi() : undefined
  });
}

function toggleEditMode() {
  if (!canEditLayout() && !editMode) return;
  if (editMode) {
    editMode = false;
    placeMode = null;
    Object.keys(cardSlots).forEach((key) => {
      cardSlots[key] = compactSlots(cardSlots[key] || [], true);
    });
    saveCardSlots(cardSlots);
    queueLayoutSave();
  } else {
    editMode = true;
    placeMode = null;
  }
  updateToolbar();
  renderDashboard();
}

function updateToolbar() {
  document.getElementById("btnViewCards").className = viewMode === "cards" ? "btn btn-primary" : "btn";
  document.getElementById("btnViewTable").className = viewMode === "table" ? "btn btn-primary" : "btn";
  document.getElementById("btnGroupToggle").className = groupByArray ? "btn btn-primary" : "btn";
  document.getElementById("btnGroupToggle").textContent = (groupByArray ? "\u2713 " : "") + t("groupByArray");
  const deviceToggle = document.getElementById("btnDeviceToggle");
  if (deviceToggle) {
    deviceToggle.className = showDevices ? "btn btn-primary" : "btn";
    deviceToggle.textContent = (showDevices ? "\u2713 " : "") + t("groupByDevice");
  }
  document.querySelector(".sort-group").style.display = viewMode === "cards" ? "flex" : "none";
  document.querySelectorAll(".sort-btn").forEach((btn) => {
    const map = { name: "sortByName", model: "sortByModel", serial: "sortBySerial", path: "sortByPath", custom: "custom" };
    btn.className = btn.dataset.sort === sortMode ? "btn btn-primary sort-btn" : "btn sort-btn";
    btn.textContent = t(map[btn.dataset.sort]);
  });
  const editBtn = document.getElementById("btnEditLayout");
  const user = getUser();
  const showEdit = !!(user && (canEditLayout() || editMode));
  editBtn.style.display = showEdit ? "inline-flex" : "none";
  editBtn.classList.toggle("is-visible", showEdit);
  editBtn.textContent = editMode ? t("doneEdit") : t("editLayout");
  editBtn.className = (editMode ? "btn btn-primary" : "btn") + " layout-edit-btn" + (showEdit ? " is-visible" : "");
  const extras = document.getElementById("layoutExtras");
  if (extras) extras.style.display = editMode && viewMode === "cards" && sortMode === "custom" ? "flex" : "none";
  const addTitle = document.getElementById("btnAddTitle");
  const addCard = document.getElementById("btnAddTextCard");
  if (addTitle) {
    addTitle.className = placeMode === "heading" ? "btn btn-primary" : "btn";
    addTitle.textContent = t("addTitleRow");
  }
  if (addCard) {
    addCard.className = placeMode === "text" ? "btn btn-primary" : "btn";
    addCard.textContent = t("addTextCard");
  }
  document.getElementById("btnViewCards").textContent = t("cards");
  document.getElementById("btnViewTable").textContent = t("table");
}

function displayName(device) {
  return device.name || device.model;
}

function statusText(status) {
  return { ok: t("ok"), warning: t("warning"), failed: t("failed") }[status] || status;
}

function groupMeta(key) {
  const fallbackType = (key === "none") ? "none" : "unknown";
  const meta = Object.assign({
    key: key,
    system_name: key === "none" ? t("unassigned") : key,
    system_type: fallbackType,
    system_layout: "",
    system_topology: null,
    custom_name: "",
    note: ""
  }, groupsMeta[key] || {});
  if (key === "none" && (!meta.system_name || meta.system_name === "Unassigned" || meta.system_name === "No array")) meta.system_name = t("unassigned");
  return meta;
}

function vdevKindLabel(kind) {
  const key = String(kind || "").trim().toLowerCase();
  if (!key) return "";
  const labels = {
    mirror: t("mirror"),
    stripe: t("stripe"),
    single: t("singleDisk"),
    raidz1: "RAIDZ1",
    raidz2: "RAIDZ2",
    raidz3: "RAIDZ3",
    disk: t("singleDisk"),
    log: t("vdevLog"),
    cache: t("vdevCache"),
    special: t("vdevSpecial"),
    spare: t("vdevSpare"),
    dedup: t("vdevDedup"),
    replacing: t("vdevReplacing")
  };
  return labels[key] || String(kind);
}

function groupDisplayName(key) {
  return groupNameText(key, groupMeta(key));
}

function groupLabel(key, withType) {
  const meta = groupMeta(key);
  const name = groupDisplayName(key);
  if (!withType) return name;
  const typeLabel = groupTypeText(meta);
  return typeLabel ? name + " \u00b7 " + typeLabel : name;
}

function compareDevices(a, b, key, dir) {
  const loc = getLang() === "en" ? "en" : "zh-CN";
  const value = (device) => {
    if (key === "name") return displayName(device);
    if (key === "model") return device.model || "";
    if (key === "serial") return device.serial || "";
    if (key === "path") return device.path || "";
    if (key === "status") return statusText(device.status);
    if (key === "capacity") return Number(device.capacity) || 0;
    if (key === "temp") return Number(device.temperature) || 0;
    if (key === "group") return groupLabel(device.group || "none");
    if (key === "update") return Number(device.last_seen) || 0;
    if (key === "note") return device.note || "";
    return device.order || 0;
  };
  const left = value(a);
  const right = value(b);
  let result = 0;
  if (typeof left === "number" || typeof right === "number") result = Number(left) - Number(right);
  else result = String(left).localeCompare(String(right), loc, { numeric: true });
  if (!result && key !== "name") result = displayName(a).localeCompare(displayName(b), loc);
  return dir === "desc" ? -result : result;
}

function getSortedDevices(list) {
  const sorted = [...list];
  if (viewMode === "table") {
    const key = tableSortKey || "name";
    return sorted.sort((a, b) => compareDevices(a, b, key, tableSortDir));
  }
  switch (sortMode) {
    case "name": return sorted.sort((a, b) => compareDevices(a, b, "name", "asc"));
    case "model": return sorted.sort((a, b) => compareDevices(a, b, "model", "asc"));
    case "serial": return sorted.sort((a, b) => compareDevices(a, b, "serial", "asc"));
    case "path": return sorted.sort((a, b) => compareDevices(a, b, "path", "asc"));
    default: return sorted.sort((a, b) => (a.order || 0) - (b.order || 0));
  }
}

function groupedDevices() {
  const groups = {};
  devices.forEach((d) => {
    const key = d.group || "none";
    if (!groups[key]) groups[key] = [];
    groups[key].push(d);
  });
  const visible = Object.keys(groups);
  const explicit = [...new Set(groupOrder.filter((key) => visible.includes(key)))];
  const useExplicit = !(explicit.length === 1 && explicit[0] === "none");
  const keys = useExplicit ? explicit.slice() : [];
  visible.forEach((key) => {
    if (key !== "none" && !keys.includes(key)) keys.push(key);
  });
  if (visible.includes("none") && !keys.includes("none")) keys.push("none");
  return keys.map((key) => ({ key, devices: getSortedDevices(groups[key]) }));
}

function deviceBoxes() {
  const boxes = {};
  groupedDevices().forEach((group) => {
    const byBackend = {};
    group.devices.forEach((device) => {
      const key = backendKey(device);
      if (!byBackend[key]) {
        byBackend[key] = [];
        if (!boxes[key]) boxes[key] = { key, groups: {}, order: [] };
        boxes[key].order.push(group.key);
      }
      byBackend[key].push(device);
    });
    Object.keys(byBackend).forEach((key) => {
      boxes[key].groups[group.key] = { key: group.key, devices: byBackend[key] };
    });
  });
  const preferred = [...new Set([...Object.keys(backendsMeta), ...Object.keys(boxes)])];
  return preferred.filter((key) => boxes[key]).map((key) => ({ key, groups: boxes[key].order.map((groupKey) => boxes[key].groups[groupKey]) }));
}

function readCardColumnsSetting() {
  const raw = getPref("cardColumns", "auto");
  if (raw === "auto") return "auto";
  const value = parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 2 || value > 5) return "auto";
  return String(value);
}

function measureTextWidth(text, weight, size) {
  const value = String(text == null ? "" : text);
  if (!value) return 0;
  const cacheKey = (weight || 400) + "|" + size + "|" + value;
  if (textMeasureCache.has(cacheKey)) return textMeasureCache.get(cacheKey);
  if (!cardMeasureCanvas) cardMeasureCanvas = document.createElement("canvas");
  const ctx = cardMeasureCanvas.getContext ? cardMeasureCanvas.getContext("2d") : null;
  let measured = value.length * size * 0.6;
  if (ctx) {
    const family = window.getComputedStyle(document.body).fontFamily || "sans-serif";
    ctx.font = (weight ? weight + " " : "") + size + "px " + family;
    measured = ctx.measureText(value).width;
  }
  textMeasureCache.set(cacheKey, measured);
  return measured;
}

function cardHorizontalPadding() {
  const root = document.documentElement;
  const verticalStripe = root.classList.contains("stripe-off") || root.classList.contains("stripe-bottom");
  return verticalStripe ? 34 : 54;
}

function deviceModelParts(device, fields) {
  const parts = [];
  if (fields.model !== false && device.model) parts.push(String(device.model));
  if (fields.serial && device.serial) parts.push(String(device.serial));
  return parts;
}

function renderModelParts(parts) {
  if (!parts.length) return "";
  return parts.map((part) => "<span class=\"device-model-part\">" + escapeHtml(part) + "</span>")
    .join("<span class=\"device-model-sep\"> · </span>");
}

function deviceCardRequiredWidth(device, fields) {
  fields = fields || getJsonPref("cardFields", defaultCardFields);
  const padding = cardHorizontalPadding();
  let content = measureTextWidth(displayName(device), 700, 16) + 14;
  deviceModelParts(device, fields).forEach((part) => {
    content = Math.max(content, measureTextWidth(part, 400, 13));
  });
  const statItems = [];
  if (fields.status) statItems.push([t("status"), statusText(normalizeStatus(device.status))]);
  if (fields.capacity) statItems.push([t("capacity"), formatCapacity(device.capacity, device)]);
  if (fields.temp) statItems.push([t("temperature"), formatTemperature(device.temperature)]);
  if (fields.group) statItems.push([t("array"), groupLabel(device.group || "none")]);
  if (fields.path) statItems.push([t("hardwarePath"), device.path || "-"]);
  if (statItems.length) {
    statItems.forEach((item) => {
      const itemWidth = Math.max(measureTextWidth(String(item[0]).toUpperCase(), 400, 11), measureTextWidth(item[1], 600, 18));
      content = Math.max(content, itemWidth);
    });
  }
  if (fields.update) {
    content = Math.max(content, measureTextWidth(t("updated") + formatUpdate(device.last_seen), 400, 11));
  }
  return Math.ceil(content + padding);
}

function widgetCardRequiredWidth(widget) {
  if (!widget || widget.kind !== "text") return 0;
  const hasStripe = widget.stripe_enabled !== false && !!normalizeHexColor(widget.stripe_color, "");
  const padding = hasStripe ? cardHorizontalPadding() : 34;
  let content = measureTextWidth(widget.title || t("defaultTextTitle"), 700, 16);
  return Math.ceil(content + padding + 8);
}

function adaptiveRequiredWidths() {
  const widths = [];
  const fields = getJsonPref("cardFields", defaultCardFields);
  devices.forEach((device) => {
    if (device && device.id) widths.push(Math.max(ADAPTIVE_CARD_MIN_WIDTH, deviceCardRequiredWidth(device, fields)));
  });
  if (sortMode === "custom") {
    Object.keys(widgets || {}).forEach((key) => {
      const widget = widgets[key];
      if (!widget) return;
      const required = widgetCardRequiredWidth(widget);
      if (required > 0) widths.push(Math.max(ADAPTIVE_CARD_MIN_WIDTH, required));
    });
  }
  if (!widths.length) widths.push(ADAPTIVE_CARD_MIN_WIDTH);
  return widths;
}

function adaptiveRequiredWidth() {
  const widths = adaptiveRequiredWidths().sort((a, b) => a - b);
  const index = Math.min(widths.length - 1, Math.max(0, Math.ceil(widths.length * ADAPTIVE_FIT_RATIO) - 1));
  return Math.ceil(widths[index]);
}

function resolveCardColumns(setting) {
  const mode = setting || cardColumnsSetting;
  if (mode !== "auto") {
    const fixed = parseInt(mode, 10) || 3;
    if (window.matchMedia("(max-width: 600px)").matches) return 1;
    if (window.matchMedia("(max-width: 1024px)").matches) return Math.min(fixed, 2);
    return fixed;
  }
  const content = document.getElementById("dashboardContent");
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
  let width = Math.min(content ? content.clientWidth : viewportWidth, viewportWidth);
  if (content) {
    const style = window.getComputedStyle(content);
    width -= (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  }
  if (groupByArray) {
    const compact = window.matchMedia("(max-width: 720px)").matches;
    const padding = compact ? 12 : 16;
    if (showDevices) width -= padding * 2 + 5;
    width -= padding * 2 + 2;
  }
  width = Math.max(width, ADAPTIVE_CARD_MIN_WIDTH);
  if (window.matchMedia("(max-width: 600px)").matches) return 1;
  const required = Math.max(ADAPTIVE_CARD_MIN_WIDTH, adaptiveRequiredWidth());
  const columns = Math.floor((width + CARD_GRID_GAP) / (required + CARD_GRID_GAP));
  return Math.max(1, Math.min(5, columns));
}

function syncAdaptiveCardColumns() {
  if (cardColumnsSetting !== "auto") return;
  if (!document.getElementById("dashboardContent")) return;
  const next = resolveCardColumns("auto");
  if (next === cardColumns) return;
  if (pendingCardDrag || (dragState && dragState.kind !== "row")) resetLayoutDragState(false);
  reflowColumnLayouts(cardColumns, next);
  cardColumns = next;
}

function scheduleCardColumnsSync() {
  if (adaptiveColumnsRaf) return;
  adaptiveColumnsRaf = window.requestAnimationFrame(() => {
    adaptiveColumnsRaf = 0;
    const previous = cardColumns;
    const next = resolveCardColumns();
    if (next === cardColumns) return;
    if (pendingCardDrag || (dragState && dragState.kind !== "row")) resetLayoutDragState(false);
    reflowColumnLayouts(previous, next);
    cardColumns = next;
    if (viewMode === "cards") renderDashboard();
  });
}

function slotKey(scope) {
  return scope + ":" + (cardColumnsSetting === "auto" ? "auto" : cardColumnsSetting);
}

function isHeadingId(id) {
  return String(id || "").startsWith("w:") && widgets[id.slice(2)] && widgets[id.slice(2)].kind === "heading";
}

function compactSlots(slots, dropEmptyRows, columns) {
  const targetColumns = Number.isInteger(columns) && columns > 0 ? columns : cardColumns;
  const knownDevices = new Set(devices.map((d) => d.id));
  const seen = new Set();
  const items = [];
  (slots || []).forEach((id) => {
    if (!id) { items.push(""); return; }
    if (seen.has(id)) return;
    if (String(id).startsWith("w:")) {
      if (!widgets[id.slice(2)]) return;
      seen.add(id);
      items.push(id);
      return;
    }
    if (!knownDevices.has(id)) return;
    seen.add(id);
    items.push(id);
  });
  const rows = [];
  let current = [];
  const flush = () => {
    if (!current.length) return;
    while (current.length < targetColumns) current.push("");
    rows.push(current);
    current = [];
  };
  items.forEach((id) => {
    if (isHeadingId(id)) {
      flush();
      rows.push([id]);
      return;
    }
    current.push(id);
    if (current.length === targetColumns) flush();
  });
  flush();
  if (dropEmptyRows) return rows.filter((row) => row.some((id) => id)).flat();
  return rows.flat();
}

function layoutRows(slots, columns) {
  const targetColumns = Number.isInteger(columns) && columns > 0 ? columns : cardColumns;
  const rows = [];
  let i = 0;
  while (i < slots.length) {
    if (isHeadingId(slots[i])) {
      rows.push({ type: "heading", items: [slots[i]] });
      i += 1;
    } else {
      const items = slots.slice(i, i + targetColumns);
      while (items.length < targetColumns) items.push("");
      rows.push({ type: "cards", items: items });
      i += targetColumns;
    }
  }
  return rows;
}

function reflowColumnLayouts(oldColumns, newColumns) {
  if (oldColumns === newColumns) return;
  const suffix = ":" + (cardColumnsSetting === "auto" ? "auto" : cardColumnsSetting);
  let changed = false;
  Object.keys(cardSlots).forEach((key) => {
    if (!key.endsWith(suffix)) return;
    const slots = cardSlots[key];
    if (!Array.isArray(slots) || !slots.length) return;
    const rows = layoutRows(slots, oldColumns);
    const stream = [];
    let trailingEmpty = false;
    rows.forEach((row, index) => {
      if (row.type === "heading") {
        stream.push(row.items[0]);
        return;
      }
      let end = row.items.length;
      while (end > 0 && !row.items[end - 1]) end -= 1;
      if (end === 0) {
        if (index === rows.length - 1) trailingEmpty = true;
        return;
      }
      stream.push(...row.items.slice(0, end));
    });
    if (editMode && trailingEmpty) stream.push(...Array(newColumns).fill(""));
    cardSlots[key] = compactSlots(stream, false, newColumns);
    changed = true;
  });
  if (changed) saveCardSlots(cardSlots);
}

function getSlots(scope, list) {
  const key = slotKey(scope);
  let slots = cardSlots[key];
  if (!Array.isArray(slots) || !slots.length) slots = list.map((device) => device.id);
  const known = new Set(list.map((device) => device.id));
  slots = slots.map((id) => {
    if (!id) return "";
    if (String(id).startsWith("w:")) return widgets[id.slice(2)] ? id : "";
    return known.has(id) ? id : "";
  });
  list.forEach((device) => { if (!slots.includes(device.id)) slots.push(device.id); });
  slots = compactSlots(slots, !editMode);
  cardSlots[key] = slots;
  saveCardSlots(cardSlots);
  return slots;
}

function setSlots(scope, slots) {
  cardSlots[slotKey(scope)] = compactSlots(slots, false);
  saveCardSlots(cardSlots);
  queueLayoutSave();
}

function renderDashboard() {
  syncAdaptiveCardColumns();
  const container = document.getElementById("dashboardContent");
  container.classList.toggle("edit-mode", editMode);
  container.classList.toggle("placing", !!placeMode);
  container.classList.toggle("placing-heading", placeMode === "heading");
  container.classList.toggle("placing-text", placeMode === "text");
  if (!devices.length) {
    container.innerHTML = "<div class=\"empty-state\"><h3>" + t("noDisks") + "</h3><p class=\"muted\">" + t("noDisksHint") + "</p></div>";
    return;
  }
  container.innerHTML = groupByArray
    ? (viewMode === "cards" ? renderCardsGrouped() : renderTableGrouped())
    : (viewMode === "cards" ? renderCardsFlat() : renderTableFlat());
  bindTopologyHover();
  if (viewMode === "cards" && sortMode === "custom") bindCardDrag();
  if (viewMode === "table" && editMode) bindTableDrag();
  if (viewMode === "table") {
    initTableSort(container);
    initColumnResize(container, "dashboardTableWidths");
    if (editMode) bindColumnReorder(container, "dashboardTableOrder", function(){ renderDashboard(); });
  }
}

async function refreshView() {
  await reloadDevices();
  renderDashboard();
}

function renderCardsFlat() {
  const items = getSortedDevices(devices);
  if (sortMode === "custom") return renderCardGrid("all", items);
  return "<div class=\"device-grid\" style=\"grid-template-columns: repeat(" + cardColumns + ", 1fr);\">" + items.map((device) => renderDeviceCard(device)).join("") + "</div>";
}


function shortDiskName(name) {
  let text = String(name || "").replace(/^\/dev\//, "");
  text = text.replace(/-part\d+$/i, "");
  text = text.replace(/(nvme\d+n\d+)p\d+$/i, "$1");
  text = text.replace(/(mmcblk\d+)p\d+$/i, "$1");
  text = text.replace(/((?:ada|da|nvd|vtbd|cd)\d+)p\d+$/i, "$1");
  text = text.replace(/((?:ada|da|nvd|vtbd)\d+)s\d+$/i, "$1");
  text = text.replace(/([shv]d[a-z]+)\d+$/i, "$1");
  text = text.replace(/(xvd[a-z]+)\d+$/i, "$1");
  return text;
}

function topologyKeySet(value) {
  const keys = new Set();
  const text = String(value || "").trim();
  if (!text) return keys;
  const add = (item) => {
    const clean = String(item || "").trim();
    if (!clean) return;
    keys.add(clean);
    keys.add(clean.toLowerCase());
  };
  const normalized = text.replace(/\\/g, "/");
  add(normalized);
  const base = normalized.split("/").pop() || "";
  add(base);
  add(shortDiskName(normalized));
  const shortenedBase = shortDiskName(normalized).split("/").pop() || "";
  const nvmeController = shortenedBase.match(/^(nvme\d+)n\d+$/i);
  if (nvmeController) {
    add(nvmeController[1]);
    add("/dev/" + nvmeController[1]);
  }
  const withoutPart = base.replace(/-part\d+$/i, "");
  add(withoutPart);
  if (withoutPart.includes("_")) add(withoutPart.split("_").pop());
  const lower = withoutPart.toLowerCase();
  if (lower.startsWith("wwn-")) {
    const rest = withoutPart.slice(4);
    add(rest);
    add("0x" + rest.replace(/^0x/i, ""));
  }
  if (lower.startsWith("nvme-eui.")) add(withoutPart.slice(9));
  return keys;
}

function findTopologyDevice(name) {
  const wanted = topologyKeySet(name);
  if (!wanted.size) return null;
  const leafText = String(name || "").toLowerCase();
  const pool = allDevices.length ? allDevices : devices;
  for (const device of pool) {
    if (!device || typeof device !== "object") continue;
    const keys = topologyKeySet(device.path);
    topologyKeySet(device.member).forEach((item) => keys.add(item));
    const serial = String(device.serial || "").trim();
    if (serial) topologyKeySet(serial).forEach((item) => keys.add(item));
    const wwn = String(device.wwn || "").trim();
    if (wwn) {
      topologyKeySet(wwn).forEach((item) => keys.add(item));
      topologyKeySet("wwn-" + wwn).forEach((item) => keys.add(item));
    }
    for (const item of wanted) {
      if (keys.has(item)) return device;
    }
    if (serial.length >= 4 && leafText.includes(serial.toLowerCase())) return device;
    const wwnClean = wwn.toLowerCase().replace(/^0x/, "");
    if (wwnClean.length >= 8 && leafText.includes(wwnClean)) return device;
  }
  return null;
}

function topologyNodeEnabled(node) {
  const target = findTopologyDevice(node && node.name);
  return !target || backendEnabledFor(target);
}

const AUX_TOPO_KINDS = new Set(["log", "cache", "special", "spare", "dedup", "replacing"]);

function isAuxTopologyKind(kind) {
  return AUX_TOPO_KINDS.has(String(kind || "").trim().toLowerCase());
}

function topologyNodeChildren(node) {
  return Array.isArray(node && node.children) ? node.children.filter((child) => child && typeof child === "object") : [];
}

function isTopologyDiskNode(node) {
  if (!node || typeof node !== "object") return false;
  const kind = String(node.type || "").trim().toLowerCase();
  if (kind === "disk") return true;
  return !topologyNodeChildren(node).length && !!(typeof node.name === "string" && node.name);
}

function collectTopologyRows(tree) {
  if (!tree || typeof tree !== "object") return [];
  const rows = [];
  const visit = (node, role, outerKind) => {
    if (!node || typeof node !== "object" || isTopologyDiskNode(node)) return;
    const kind = typeof node.type === "string" ? node.type : "";
    const kindKey = kind.toLowerCase();
    const isAux = isAuxTopologyKind(kindKey);
    const nextRole = isAux ? "aux" : role;
    const kids = topologyNodeChildren(node);
    const directDisks = kids.filter(isTopologyDiskNode);
    const nested = kids.filter((child) => !isTopologyDiskNode(child));
    if (directDisks.length) {
      rows.push({
        name: (typeof node.name === "string" && node.name) || vdevKindLabel(kind) || kind,
        kind,
        role: nextRole,
        outerKind,
        disks: directDisks
      });
    }
    nested.forEach((child) => visit(child, nextRole, isAux ? kind : outerKind));
  };
  const children = topologyNodeChildren(tree);
  const rootDisks = children.filter(isTopologyDiskNode);
  if (rootDisks.length) {
    rows.push({
      name: (typeof tree.name === "string" && tree.name) || vdevKindLabel(tree.type) || t("array"),
      kind: typeof tree.type === "string" ? tree.type : "",
      role: "data",
      outerKind: "",
      disks: rootDisks
    });
  }
  children.filter((child) => !isTopologyDiskNode(child)).forEach((child) => visit(child, "data", ""));
  return rows;
}

function topologyAuxKind(row) {
  const outerKind = String(row && row.outerKind || "").trim().toLowerCase();
  if (isAuxTopologyKind(outerKind)) return outerKind;
  const kind = String(row && row.kind || "").trim().toLowerCase();
  if (isAuxTopologyKind(kind)) return kind;
  return outerKind || kind || "";
}

function renderTopologyDisk(node, role) {
  const label = shortDiskName(node.name);
  const target = findTopologyDevice(node.name);
  const locked = !!editMode;
  const cls = "topo-disk" + (target ? " topo-disk-link" : "") + (target && locked ? " topo-disk-locked" : "") + (role === "aux" ? " topo-aux-disk" : "");
  const title = node.name && node.name !== label ? " title=\"" + escapeAttr(node.name) + "\"" : "";
  const targetAttr = target ? " data-target-id=\"" + escapeAttr(target.id) + "\"" : "";
  const body = target
    ? (locked
      ? "<span class=\"" + cls + "\"" + targetAttr + title + ">" + escapeHtml(label) + "</span>"
      : "<a class=\"" + cls + "\" href=\"detail.html?id=" + encodeURIComponent(target.id) + "\"" + targetAttr + title + ">" + escapeHtml(label) + "</a>")
    : "<span class=\"" + cls + "\"" + targetAttr + title + ">" + escapeHtml(label) + "</span>";
  return body;
}

function topologyGroupKey(row) {
  if (row.role === "aux") return "aux|" + topologyAuxKind(row);
  return "data";
}

function topologyGroupLabel(rows) {
  const first = rows[0] || {};
  if (first.role === "aux") {
    const type = topologyAuxKind(first);
    return t("topoAuxVdevs") + (type ? " (" + (vdevKindLabel(type) || type) + ")" : "");
  }
  return t("topoDataVdevs");
}

function renderTopologyVdev(row) {
  const disks = row.disks.map((disk) => renderTopologyDisk(disk, row.role)).join("");
  return "<div class=\"topo-vdev-box" + (row.role === "aux" ? " topo-aux" : "") + "\">"
    + "<div class=\"topo-vdev-name\">" + escapeHtml(shortDiskName(row.name)) + "</div>"
    + "<div class=\"topo-disks\">" + disks + "</div></div>";
}

function renderTopologyRow(rows) {
  const role = rows[0] && rows[0].role;
  return "<div class=\"topo-vdev-row " + (role === "aux" ? "topo-aux" : "topo-data") + "\">"
    + "<div class=\"topo-vdev-title\"><span class=\"topo-kind\">" + escapeHtml(topologyGroupLabel(rows)) + "</span></div>"
    + "<div class=\"topo-vdev-list\">" + rows.map(renderTopologyVdev).join("") + "</div></div>";
}

function renderTopologySection(role, rows) {
  if (!rows.length) return "";
  const groups = [];
  const byKey = new Map();
  rows.forEach((row) => {
    const key = topologyGroupKey(row);
    if (!byKey.has(key)) {
      const group = [];
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).push(row);
  });
  return "<div class=\"topo-role-section topo-role-" + role + "\">"
    + groups.map(renderTopologyRow).join("") + "</div>";
}

function renderTopology(group) {
  if (showArrayTopology === "none") return "";
  const meta = groupMeta(group.key);
  const tree = meta.system_topology;
  if (!tree || typeof tree !== "object" || !Array.isArray(tree.children) || !tree.children.length) return "";
  let rows = collectTopologyRows(tree);
  rows.forEach((row) => {
    row.disks = row.disks.filter(topologyNodeEnabled);
  });
  rows = rows.filter((row) => row.disks.length);
  if (showArrayTopology === "data") rows = rows.filter((row) => row.role !== "aux");
  if (!rows.length) return "";
  const dataRows = rows.filter((row) => row.role !== "aux");
  const auxRows = rows.filter((row) => row.role === "aux");
  let body = "";
  if (dataRows.length) body += renderTopologySection("data", dataRows);
  if (auxRows.length) body += renderTopologySection("aux", auxRows);
  return "<div class=\"array-topology\">" + body + "</div>";
}

function clearTopologyHover() {
  document.querySelectorAll(".topo-card-highlight, .topo-row-highlight").forEach((el) => {
    el.classList.remove("topo-card-highlight", "topo-row-highlight");
  });
}

function bindTopologyHover() {
  const content = document.getElementById("dashboardContent");
  if (!content) return;
  content.onmouseover = (event) => {
    const target = event.target.closest ? event.target.closest(".topo-disk[data-target-id]") : null;
    if (!target) return;
    const id = target.dataset.targetId;
    clearTopologyHover();
    const card = Array.from(content.querySelectorAll(".device-card[data-id]")).find((el) => el.dataset.id === id);
    if (card) card.classList.add("topo-card-highlight");
    else {
      const row = Array.from(content.querySelectorAll("tr[data-id]")).find((el) => el.dataset.id === id);
      if (row) row.classList.add("topo-row-highlight");
    }
  };
  content.onmouseout = (event) => {
    const from = event.target.closest ? event.target.closest(".topo-disk[data-target-id]") : null;
    const to = event.relatedTarget && event.relatedTarget.closest ? event.relatedTarget.closest(".topo-disk[data-target-id]") : null;
    if (from && (!to || to.dataset.targetId !== from.dataset.targetId)) clearTopologyHover();
  };
  content.onmouseleave = clearTopologyHover;
}

function arrayHeader(group, index, withMove) {
  const note = groupMeta(group.key).note;
  const user = getUser();
  const canEditArray = user && user.role === "admin";
  let moveActions = "";
  if (withMove && editMode) {
    moveActions += "<button class=\"btn btn-sm\" type=\"button\" data-group-key=\"" + escapeAttr(group.key) + "\" onclick=\"moveGroup(this.dataset.groupKey, -1)\">" + t("moveUp") + "</button>";
    moveActions += "<button class=\"btn btn-sm\" type=\"button\" data-group-key=\"" + escapeAttr(group.key) + "\" onclick=\"moveGroup(this.dataset.groupKey, 1)\">" + t("moveDown") + "</button>";
  }
  const editAction = canEditArray && editMode
    ? "<button class=\"btn btn-sm\" type=\"button\" data-group-key=\"" + escapeAttr(group.key) + "\" onclick=\"openArrayEditor(this.dataset.groupKey)\">" + t("editArray") + "</button>"
    : "";
  const actions = (moveActions || editAction) ? "<span class=\"array-actions\">" + moveActions + editAction + "</span>" : "";
  return "<div class=\"array-header\"><div><h3>" + escapeHtml(groupLabel(group.key, true)) + "</h3>" + (note ? ("<div class=\"array-note\">" + escapeHtml(note) + "</div>") : "") + renderTopology(group) + "</div><span class=\"array-meta\"><span class=\"array-count\">" + t("disksCount", { n: group.devices.length }) + "</span>" + actions + "</span></div>";
}
function deviceHeader(key) {
  const reach = backendReachability(key);
  const address = showDeviceAddress ? backendAddressText(key) : "";
  const user = getUser();
  const canEdit = user && user.role === "admin";
  const badge = "<span class=\"device-reach " + reach + "\"></span>";
  const title = escapeHtml(backendDisplayName(key)) + (address ? (" <span class=\"device-address\">" + escapeHtml(address) + "</span>") : "");
  const editButton = canEdit && editMode ? (" <button class=\"btn btn-sm\" type=\"button\" data-backend-key=\"" + escapeAttr(key) + "\" onclick=\"openDeviceEditor(this.dataset.backendKey)\">" + t("editBackendDevice") + "</button>") : "";
  return "<div class=\"device-header\"><div><h3>" + badge + title + "</h3></div><span class=\"device-meta\">" + editButton + "</span></div>";
}

function wrapInDeviceBoxes(renderGroup) {
  const boxes = deviceBoxes();
  if (!showDevices) return groupedDevices().map((group) => renderGroup(group)).join("");
  return boxes.map((box) => "<section class=\"device-group\" data-backend-key=\"" + escapeAttr(box.key) + "\">" + deviceHeader(box.key) + box.groups.map((group) => renderGroup(group, box)).join("") + "</section>").join("");
}

function renderCardsGrouped() {
  let index = 0;
  return wrapInDeviceBoxes((group, box) => {
    const scope = layoutScope(group.key, box ? box.key : "");
    const grid = sortMode === "custom" ? renderCardGrid(scope, group.devices) : ("<div class=\"device-grid\" style=\"grid-template-columns: repeat(" + cardColumns + ", 1fr);\">" + group.devices.map((device) => renderDeviceCard(device)).join("") + "</div>");
    return "<div class=\"array-group\" data-group-key=\"" + escapeAttr(group.key) + "\">" + arrayHeader(group, index++, true) + grid + "</div>";
  });
}

function rowStartIndex(slots, rowIndex) {
  const rows = layoutRows(slots);
  let pos = 0;
  for (let i = 0; i < rowIndex; i += 1) pos += rows[i].type === "heading" ? 1 : cardColumns;
  return pos;
}

function renderCardRows(scope, slots, htmlCache) {
  const rows = layoutRows(slots);
  let html = "";
  rows.forEach((row, rowIndex) => {
    html += "<div class=\"row-seam\" data-scope=\"" + escapeAttr(scope) + "\" data-row=\"" + rowIndex + "\"></div>";
    if (row.type === "heading") {
      html += renderSlot(scope, row.items[0], rowStartIndex(slots, rowIndex), htmlCache);
    } else {
      const cells = row.items.map((id, offset) => renderSlot(scope, id, rowStartIndex(slots, rowIndex) + offset, htmlCache)).join("");
      html += "<div class=\"device-grid\" data-scope=\"" + escapeAttr(scope) + "\" style=\"grid-template-columns: repeat(" + cardColumns + ", 1fr);\">" + cells + "</div>";
    }
  });
  return { rows: rows, html: html };
}

function renderCardGrid(scope, list) {
  const slots = getSlots(scope, list);
  const rendered = renderCardRows(scope, slots);
  const rows = rendered.rows;
  let html = "<div class=\"layout-stack\" data-scope=\"" + escapeAttr(scope) + "\">" + rendered.html;
  html += "<div class=\"row-seam\" data-scope=\"" + escapeAttr(scope) + "\" data-row=\"" + rows.length + "\"></div>";
  if (editMode && placeMode !== "heading") {
    const last = rows[rows.length - 1];
    const emptyLast = !!(last && last.type === "cards" && !last.items.some((id) => id));
    const disabled = emptyLast ? " is-disabled" : "";
    const aria = emptyLast ? " aria-disabled=\"true\"" : "";
    html += "<div class=\"new-row-drop" + disabled + "\" data-scope=\"" + escapeAttr(scope) + "\" data-row=\"" + rows.length + "\"" + aria + ">" + t("dropNewRow") + "</div>";
  }
  html += "</div>";
  return html;
}

function renderSlot(scope, id, index, htmlCache) {
  if (!id) return "<div class=\"device-card-empty\" data-scope=\"" + escapeAttr(scope) + "\" data-slot=\"" + index + "\"></div>";
  if (htmlCache && htmlCache.has(id)) {
    return htmlCache.get(id).replace("data-slot=\"0\"", "data-slot=\"" + index + "\"");
  }
  if (String(id).startsWith("w:")) {
    const widget = widgets[id.slice(2)];
    if (!widget) return "<div class=\"device-card-empty\" data-scope=\"" + escapeAttr(scope) + "\" data-slot=\"" + index + "\"></div>";
    return renderWidget(widget, scope, index);
  }
  const device = devices.find((item) => item.id === id);
  return device ? renderDeviceCard(device, scope, index) : "<div class=\"device-card-empty\" data-scope=\"" + escapeAttr(scope) + "\" data-slot=\"" + index + "\"></div>";
}

function dragHandleMarkup() {
  return "<span class=\"drag-handle\" aria-hidden=\"true\"><svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" focusable=\"false\" aria-hidden=\"true\"><path fill=\"currentColor\" d=\"M10 9h4V6h3l-5-5-5 5h3v3zm-1 1H6V7l-5 5 5 5v-3h3v-4zm14 2l-5-5v3h-3v4h3v3l5-5zm-9 3h-4v3H7l5 5 5-5h-3v-3z\"/></svg></span>";
}

function layoutDragAttrs(scope, slotIndex) {
  const common = "data-scope=\"" + escapeAttr(scope) + "\" data-slot=\"" + slotIndex + "\"";
  return window.isMobileProfile ? ("data-mobile-drag=\"true\" " + common) : ("draggable=\"true\" " + common);
}

function renderWidget(widget, scope, slotIndex) {
  const idAttr = "data-id=\"w:" + escapeAttr(widget.id) + "\"";
  const attrs = editMode ? layoutDragAttrs(scope, slotIndex) : "";
  const actions = editMode ? (dragHandleMarkup() + "<div class=\"widget-actions\"><button class=\"btn btn-sm\" type=\"button\" data-widget-id=\"" + escapeAttr(widget.id) + "\" onclick=\"editWidget(this.dataset.widgetId)\">" + t("edit") + "</button><button class=\"btn btn-sm\" type=\"button\" data-widget-id=\"" + escapeAttr(widget.id) + "\" onclick=\"deleteWidget(this.dataset.widgetId)\">" + t("delete") + "</button></div>") : "";
  if (widget.kind === "heading") {
    return "<div class=\"layout-heading\" " + idAttr + " " + attrs + ">" + actions + "<div class=\"layout-heading-text\">" + escapeHtml(widget.title || t("defaultTitle")) + "</div></div>";
  }
  const stripeColor = normalizeHexColor(widget.stripe_color, "");
  const stripeEnabled = widget.stripe_enabled !== false && !!stripeColor;
  const stripeClass = stripeEnabled ? " has-stripe" : "";
  const stripeAttr = stripeEnabled ? (" style=\"--widget-stripe:" + escapeAttr(stripeColor) + "\"") : "";
  return "<div class=\"device-card text-card" + stripeClass + "\" " + idAttr + " " + attrs + stripeAttr + ">" + actions + "<div class=\"device-name\">" + escapeHtml(widget.title || t("defaultTextTitle")) + "</div><div class=\"device-note\">" + escapeHtml(widget.body || "") + "</div></div>";
}

function renderDeviceCard(device, scope, slotIndex) {
  const fields = getJsonPref("cardFields", defaultCardFields);
  const status = normalizeStatus(device.status);
  const capacityText = formatCapacity(device.capacity, device);
  let stats = "<div class=\"device-stats\">";
  if (fields.status) stats += "<div><div class=\"label\">" + t("status") + "</div><div class=\"value\">" + escapeHtml(statusText(status)) + "</div></div>";
  if (fields.capacity) stats += "<div><div class=\"label\">" + t("capacity") + "</div><div class=\"value\">" + escapeHtml(capacityText) + "</div></div>";
  if (fields.temp) stats += "<div><div class=\"label\">" + t("temperature") + "</div><div class=\"value\">" + escapeHtml(formatTemperature(device.temperature)) + "</div></div>";
  if (fields.group) stats += "<div><div class=\"label\">" + t("array") + "</div><div class=\"value\">" + escapeHtml(groupLabel(device.group || "none")) + "</div></div>";
  if (fields.path) stats += "<div><div class=\"label\">" + t("hardwarePath") + "</div><div class=\"value\">" + escapeHtml(device.path || "-") + "</div></div>";
  stats += "</div>";
  const modelLine = renderModelParts(deviceModelParts(device, fields));
  const detailHref = "detail.html?id=" + encodeURIComponent(device.id);
  const attrs = (editMode && sortMode === "custom")
    ? layoutDragAttrs(scope, slotIndex)
    : ("data-href=\"" + escapeAttr(detailHref) + "\" onclick=\"location.href=this.dataset.href\"");
  const handle = (editMode && sortMode === "custom") ? dragHandleMarkup() : "";
  return "<div class=\"device-card " + status + " has-stripe\" data-id=\"" + escapeAttr(device.id) + "\" " + attrs + ">" + handle + "<div class=\"device-name\"><span class=\"online-indicator " + (device.online ? "online" : "offline") + "\"></span>" + escapeHtml(displayName(device)) + "</div><div class=\"device-model\">" + modelLine + "</div>" + stats + ((fields.note && device.note) ? ("<div class=\"device-note\">" + escapeHtml(device.note) + "</div>") : "") + (fields.update ? ("<div class=\"last-update\">" + t("updated") + escapeHtml(formatUpdate(device.last_seen)) + "</div>") : "") + statusMark(device) + "</div>";
}

function statusMark(device) {
  if (prefGet("statusMark") === "false") return "";
  const map = { ok: "ok", warning: "warn", failed: "bad" };
  const kind = map[device.status] || "ok";
  const icons = {
    ok: "<svg viewBox=\"0 0 64 64\" fill=\"none\"><circle cx=\"32\" cy=\"32\" r=\"24\" stroke=\"currentColor\" stroke-width=\"6\"/><path d=\"M18 33.5 L28 43 L46 22\" stroke=\"currentColor\" stroke-width=\"6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>",
    warn: "<svg viewBox=\"0 0 64 64\" fill=\"none\"><circle cx=\"32\" cy=\"32\" r=\"24\" stroke=\"currentColor\" stroke-width=\"6\"/><path d=\"M32 18 v20\" stroke=\"currentColor\" stroke-width=\"6\" stroke-linecap=\"round\"/><circle cx=\"32\" cy=\"46\" r=\"3.4\" fill=\"currentColor\"/></svg>",
    bad: "<svg viewBox=\"0 0 64 64\" fill=\"none\"><circle cx=\"32\" cy=\"32\" r=\"24\" stroke=\"currentColor\" stroke-width=\"6\"/><path d=\"M22 22 L42 42 M42 22 L22 42\" stroke=\"currentColor\" stroke-width=\"6\" stroke-linecap=\"round\"/></svg>"
  };
  return "<span class=\"status-mark status-mark-" + kind + "\" aria-hidden=\"true\">" + (icons[kind] || icons.ok) + "</span>";
}

function visibleTableColumns() {
  const saved = getJsonPref("tableFields", defaultTableFields);
  const cols = [{ key: "name", label: t("name") }];
  if (saved.status) cols.push({ key: "status", label: t("status") });
  if (saved.serial) cols.push({ key: "serial", label: t("serial") });
  if (saved.path) cols.push({ key: "path", label: t("hardwarePath") });
  if (saved.model) cols.push({ key: "model", label: t("model") });
  if (saved.capacity) cols.push({ key: "capacity", label: t("capacity") });
  if (saved.temp) cols.push({ key: "temp", label: t("temperature") });
  if (saved.group) cols.push({ key: "group", label: t("array") });
  if (saved.update) cols.push({ key: "update", label: t("lastUpdate") });
  if (saved.note) cols.push({ key: "note", label: t("note") });
  return applyColumnOrder(cols, "dashboardTableOrder");
}

function cellValue(device, key) {
  if (key === "name") return displayName(device);
  if (key === "status") return statusText(normalizeStatus(device.status));
  if (key === "serial") return device.serial || "-";
  if (key === "path") return device.path || "-";
  if (key === "model") return device.model || "-";
  if (key === "capacity") return formatCapacity(device.capacity, device);
  if (key === "temp") return formatTemperature(device.temperature);
  if (key === "group") return groupLabel(device.group || "none");
  if (key === "update") return formatUpdate(device.last_seen);
  if (key === "note") return device.note || "-";
  return "-";
}

function renderTable(list, includeGroupMove, groupIndex) {
  const cols = visibleTableColumns();
  const head = cols.map((col) => {
    const active = tableSortKey === col.key;
    const cls = active ? (" class=\"" + (tableSortDir === "desc" ? "sorted-desc" : "sorted-asc") + "\"") : "";
    const order = active ? (" data-order=\"" + tableSortDir + "\"") : "";
    return "<th data-sort=\"" + escapeAttr(col.key) + "\" data-key=\"" + escapeAttr(col.key) + "\"" + cls + order + "><span class=\"th-label\">" + escapeHtml(col.label) + "</span><span class=\"resizer\"></span></th>";
  }).join("");
  const seam = editMode ? "<tr class=\"table-row-seam\"><td colspan=\"" + cols.length + "\"></td></tr>" : "";
  const rows = list.map((device) => {
    const status = normalizeStatus(device.status);
    const tds = cols.map((col) => {
      if (col.key === "status") return "<td><span class=\"online-indicator " + (device.online ? "online" : "offline") + "\"></span> <span class=\"status-" + status + "\">" + escapeHtml(cellValue(device, col.key)) + "</span></td>";
      return "<td>" + escapeHtml(cellValue(device, col.key)) + "</td>";
    }).join("");
    const detailHref = "detail.html?id=" + encodeURIComponent(device.id);
    const rowAttr = editMode ? "draggable=\"true\"" : ("data-href=\"" + escapeAttr(detailHref) + "\" onclick=\"location.href=this.dataset.href\"");
    return seam + "<tr data-id=\"" + escapeAttr(device.id) + "\" " + rowAttr + ">" + tds + "</tr>";
  }).join("");
  return "<div class=\"table-wrap\"><table class=\"device-table resizable-table\"><thead><tr>" + head + "</tr></thead><tbody>" + rows + seam + "</tbody></table></div>";
}

function renderTableFlat() {
  return renderTable(getSortedDevices(devices), false);
}

function renderTableGrouped() {
  let index = 0;
  return wrapInDeviceBoxes((group) => "<div class=\"array-group\" data-group-key=\"" + escapeAttr(group.key) + "\">" + arrayHeader(group, index++, true) + renderTable(group.devices, false, index) + "</div>");
}

function clearDropHints() {
  clearDropTargets();
}

function clearDropTargets() {
  document.querySelectorAll(".drop-target, .seam-active").forEach((el) => el.classList.remove("drop-target", "seam-active"));
}

function rowsToSlots(rows) {
  const slots = [];
  (rows || []).forEach((row) => {
    if (row.type === "heading") slots.push(row.items[0]);
    else slots.push(...row.items.slice(0, cardColumns));
  });
  return slots;
}

function insertRowAt(slots, rowIndex, rowType, id) {
  const rows = layoutRows(compactSlots(slots, false));
  const target = Number.isFinite(Number(rowIndex)) ? Math.max(0, Math.min(Number(rowIndex), rows.length)) : rows.length;
  if (rowType === "heading") {
    rows.splice(target, 0, { type: "heading", items: [id] });
  } else {
    const items = [id];
    while (items.length < cardColumns) items.push("");
    rows.splice(target, 0, { type: "cards", items: items });
  }
  return rowsToSlots(rows);
}

function layoutStackForScope(scope) {
  return Array.from(document.querySelectorAll(".layout-stack")).find((el) => el.dataset.scope === String(scope)) || null;
}

function cardLayoutSections(slots) {
  const sections = [];
  let current = { heading: "", rows: [] };
  layoutRows(slots).forEach((row) => {
    if (row.type === "heading") {
      if (current.heading || current.rows.length) sections.push(current);
      current = { heading: row.items[0], rows: [] };
      return;
    }
    current.rows.push(row.items.slice());
  });
  if (current.heading || current.rows.length) sections.push(current);
  return sections;
}

function cloneCardSections(sections) {
  return (sections || []).map((section) => ({
    heading: section.heading,
    rows: (section.rows || []).map((items) => items.slice())
  }));
}

function sectionsToSlots(sections) {
  const slots = [];
  sections.forEach((section) => {
    if (section.heading) slots.push(section.heading);
    section.rows.forEach((items) => slots.push(...items.slice(0, cardColumns)));
  });
  return slots;
}

function locateCardInSections(sections, cardId) {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const rows = sections[sectionIndex].rows || [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const colIndex = rows[rowIndex].indexOf(cardId);
      if (colIndex >= 0) return { sectionIndex: sectionIndex, rowIndex: rowIndex, colIndex: colIndex };
    }
  }
  return null;
}

function locateSectionSlot(sections, slotIndex) {
  if (!Number.isInteger(slotIndex) || slotIndex < 0) return null;
  let offset = 0;
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const section = sections[sectionIndex];
    if (section.heading) {
      if (slotIndex === offset) return null;
      offset += 1;
    }
    const rows = section.rows || [];
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      for (let colIndex = 0; colIndex < cardColumns; colIndex += 1) {
        if (slotIndex === offset + rowIndex * cardColumns + colIndex) {
          return { sectionIndex: sectionIndex, rowIndex: rowIndex, colIndex: colIndex };
        }
      }
    }
    offset += rows.length * cardColumns;
  }
  return null;
}

function sourceRemovedSections(baseSlots, sourceId) {
  const sections = cardLayoutSections(baseSlots);
  const sourceLocation = locateCardInSections(sections, sourceId);
  if (!sourceLocation) return null;
  const restSections = cloneCardSections(sections);
  restSections[sourceLocation.sectionIndex].rows[sourceLocation.rowIndex][sourceLocation.colIndex] = "";
  return { sections: restSections, sourceLocation: sourceLocation };
}

function insertCardCascade(rows, startRow, startCol, cardId) {
  let carry = cardId;
  for (let rowIndex = startRow; rowIndex < rows.length && carry; rowIndex += 1) {
    const firstCol = rowIndex === startRow ? startCol : 0;
    for (let colIndex = firstCol; colIndex < cardColumns && carry; colIndex += 1) {
      if (rows[rowIndex][colIndex] === "") {
        rows[rowIndex][colIndex] = carry;
        carry = "";
        break;
      }
      const occupant = rows[rowIndex][colIndex];
      rows[rowIndex][colIndex] = carry;
      carry = occupant;
    }
  }
  if (carry) {
    const row = Array(cardColumns).fill("");
    row[0] = carry;
    rows.push(row);
  }
}

function openDropGapCascade(rows, startRow, startCol) {
  if (startRow >= rows.length) {
    rows.push(Array(cardColumns).fill(""));
    return;
  }
  let carry = rows[startRow][startCol];
  rows[startRow][startCol] = "";
  if (!carry) return;
  let rowIndex = startRow;
  let colIndex = startCol + 1;
  if (colIndex >= cardColumns) {
    rowIndex += 1;
    colIndex = 0;
  }
  for (; rowIndex < rows.length && carry; rowIndex += 1, colIndex = 0) {
    for (; colIndex < cardColumns && carry; colIndex += 1) {
      if (rows[rowIndex][colIndex] === "") {
        rows[rowIndex][colIndex] = carry;
        carry = "";
        break;
      }
      const occupant = rows[rowIndex][colIndex];
      rows[rowIndex][colIndex] = carry;
      carry = occupant;
    }
  }
  if (carry) {
    const row = Array(cardColumns).fill("");
    row[0] = carry;
    rows.push(row);
  }
}

function placementLayoutKey(placement) {
  if (!placement || placement.mode === "slot") return "rest";
  return placement.mode + ":" + String(placement.targetId || "");
}

function placementSame(a, b) {
  if (!a && !b) return true;
  if (!a || !b || a.mode !== b.mode) return false;
  if (a.mode === "slot") return Number(a.targetSlot) === Number(b.targetSlot);
  return String(a.targetId || "") === String(b.targetId || "");
}

function computeCardDropSections(placement, commitSlot) {
  if (!dragState || dragState.kind !== "card" || !placement) return null;
  const restSections = dragState.restSections;
  if (placement.mode === "slot") {
    const targetLocation = locateSectionSlot(restSections, Number(placement.targetSlot));
    if (!targetLocation) return null;
    const row = restSections[targetLocation.sectionIndex].rows[targetLocation.rowIndex];
    if (row[targetLocation.colIndex] !== "") return null;
    if (!commitSlot) return restSections;
    const sections = cloneCardSections(restSections);
    sections[targetLocation.sectionIndex].rows[targetLocation.rowIndex][targetLocation.colIndex] = dragState.id;
    return sections;
  }
  if (placement.mode !== "before" && placement.mode !== "after") return null;
  const targetLocation = locateCardInSections(restSections, placement.targetId);
  if (!targetLocation) return null;
  const sections = cloneCardSections(restSections);
  const rows = sections[targetLocation.sectionIndex].rows;
  let startRow = targetLocation.rowIndex;
  let startCol = targetLocation.colIndex + (placement.mode === "after" ? 1 : 0);
  if (startCol >= cardColumns) {
    startRow += 1;
    startCol = 0;
  }
  if (commitSlot) insertCardCascade(rows, startRow, startCol, dragState.id);
  else openDropGapCascade(rows, startRow, startCol);
  return sections;
}

function visualRectInfo(el) {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
}

function addDocumentCoords(rect) {
  const left = rect.left + window.scrollX;
  const top = rect.top + window.scrollY;
  return { left: left, right: rect.right + window.scrollX, top: top, bottom: rect.bottom + window.scrollY, width: rect.width, height: rect.height };
}

function measureDocRect(el) {
  return addDocumentCoords(visualRectInfo(el));
}

function snapshotLayoutRects(root) {
  const rects = new Map();
  if (!root) return rects;
  root.querySelectorAll(".device-card, .layout-heading").forEach((el) => {
    if (!el.dataset.id) return;
    rects.set(el.dataset.id, visualRectInfo(el));
  });
  return rects;
}

function cardRectDistance(rect, x, y) {
  if (!rect) return Infinity;
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return dx * dx + dy * dy;
}

function pointInRect(rect, x, y) {
  return !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function baseGridElements(stack) {
  const elements = [];
  if (!stack) return elements;
  Array.from(stack.children).forEach((child) => {
    if (!child.classList.contains("device-grid")) return;
    elements.push(...Array.from(child.children));
  });
  return elements;
}

function collectCardDragGeometry(stack, sourceId, sourceSlot) {
  const rects = new Map();
  const cards = [];
  const empties = [];
  const headings = [];
  baseGridElements(stack).forEach((el) => {
    const clientRect = visualRectInfo(el);
    if (el.classList.contains("device-card") && el.dataset.id) {
      rects.set(el.dataset.id, clientRect);
      if (el.dataset.id === sourceId) {
        empties.push({ slot: sourceSlot, rect: addDocumentCoords(clientRect) });
      } else {
        cards.push({ id: el.dataset.id, rect: addDocumentCoords(clientRect) });
      }
    } else if (el.classList.contains("device-card-empty")) {
      const slot = Number(el.dataset.slot);
      if (Number.isInteger(slot) && slot >= 0) empties.push({ slot: slot, rect: addDocumentCoords(clientRect) });
    }
  });
  stack.querySelectorAll(".layout-heading[data-id]").forEach((el) => {
    const clientRect = visualRectInfo(el);
    rects.set(el.dataset.id, clientRect);
    headings.push(addDocumentCoords(clientRect));
  });
  const drop = stack.querySelector(".new-row-drop");
  return { rects: rects, cards: cards, empties: empties, headings: headings, newRowRect: drop ? measureDocRect(drop) : null };
}

function buildCardHtmlCache(scope, slots) {
  const cache = new Map();
  slots.forEach((id) => {
    if (!id || cache.has(id)) return;
    if (String(id).startsWith("w:")) {
      const widget = widgets[id.slice(2)];
      if (widget) cache.set(id, renderWidget(widget, scope, 0));
      return;
    }
    const device = devices.find((item) => item.id === id);
    if (device) cache.set(id, renderDeviceCard(device, scope, 0));
  });
  return cache;
}

function createDragGhost(el, rect) {
  const ghost = el.cloneNode(true);
  ["data-id", "data-scope", "data-slot", "draggable"].forEach((name) => ghost.removeAttribute(name));
  ghost.classList.remove("is-dragging", "drag-origin-hidden");
  ghost.classList.add("drag-ghost");
  ghost.setAttribute("aria-hidden", "true");
  ghost.style.width = rect.width + "px";
  ghost.style.height = rect.height + "px";
  document.body.appendChild(ghost);
  return ghost;
}

function moveDragGhost(clientX, clientY) {
  const ghost = dragState && dragState.ghostEl;
  if (!ghost) return;
  const x = clientX - dragState.grabOffsetX;
  const y = clientY - dragState.grabOffsetY;
  ghost.style.transform = "translate3d(" + x + "px, " + y + "px, 0)";
}

function startCardDrag(el, pointerDownX, pointerDownY, clientX, clientY, pointerId) {
  const scope = el.dataset.scope;
  const id = el.dataset.id;
  const stack = layoutStackForScope(scope);
  if (!stack || !id || dragState) return false;
  cancelDragAnimations(stack);
  clearCardDragPreview(false);
  clearDropHints();
  const baseSlots = getSlots(scope, scopeDevices(scope)).slice();
  const removed = sourceRemovedSections(baseSlots, id);
  if (!removed) return false;
  const rect = visualRectInfo(el);
  const sourceSlot = Number(el.dataset.slot);
  const geometry = collectCardDragGeometry(stack, id, sourceSlot);
  const ghost = createDragGhost(el, rect);
  dragState = {
    kind: "card",
    id: id,
    scope: scope,
    slot: sourceSlot,
    heading: false,
    sourceEl: el,
    pointerId: pointerId,
    baseSlots: baseSlots,
    restSections: removed.sections,
    sourceLocation: removed.sourceLocation,
    sourceHeight: rect.height,
    cardHtmlCache: buildCardHtmlCache(scope, baseSlots),
    targets: { cards: geometry.cards, empties: geometry.empties, headings: geometry.headings, newRowRect: geometry.newRowRect },
    geometryRects: geometry.rects,
    ghostEl: ghost,
    grabOffsetX: pointerDownX - rect.left,
    grabOffsetY: pointerDownY - rect.top
  };
  window.__layoutDrag = { kind: "card", scope: scope };
  el.classList.add("drag-origin-hidden");
  document.body.classList.add("layout-card-dragging");
  moveDragGhost(clientX, clientY);
  ensureCardDragPreview(scope);
  setCardDropPlacement(null);
  return true;
}

function cancelDragAnimations(root) {
  if (!root) return;
  root.querySelectorAll(".device-card, .layout-heading").forEach((el) => {
    if (el.__dragAnimation && el.__dragAnimation.cancel) el.__dragAnimation.cancel();
    el.__dragAnimation = null;
  });
}

function animateLayoutShift(root, oldRects, newRects, skipId) {
  if (!root || !oldRects || !oldRects.size || !newRects || !newRects.size) return;
  const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion) return;
  root.querySelectorAll(".device-card, .layout-heading").forEach((el) => {
    const id = el.dataset.id;
    if (!id || id === skipId || typeof el.animate !== "function") return;
    const before = oldRects.get(id);
    const after = newRects.get(id);
    if (!before || !after) return;
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    const animation = el.animate(
      [
        { transform: "translate3d(" + dx + "px, " + dy + "px, 0)" },
        { transform: "translate3d(0, 0, 0)" }
      ],
      { duration: 190, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
    );
    el.__dragAnimation = animation;
    animation.onfinish = animation.oncancel = () => {
      if (el.__dragAnimation === animation) el.__dragAnimation = null;
    };
  });
}

function currentVisualLayoutRects(preview) {
  const rects = new Map(preview.rects || []);
  if (preview.scrollX !== window.scrollX || preview.scrollY !== window.scrollY) return snapshotLayoutRects(preview.overlay);
  preview.overlay.querySelectorAll(".device-card, .layout-heading").forEach((el) => {
    if (el.__dragAnimation && el.dataset.id) rects.set(el.dataset.id, visualRectInfo(el));
  });
  return rects;
}

function clearCardDragPreview(animate) {
  const preview = cardDragPreview;
  if (!preview) return;
  const oldRects = animate ? currentVisualLayoutRects(preview) : null;
  cardDragPreview = null;
  if (preview.overlay && preview.overlay.parentNode) preview.overlay.parentNode.removeChild(preview.overlay);
  preview.stack.classList.remove("drag-preview-active");
  preview.stack.style.minHeight = "";
  if (animate && oldRects && oldRects.size) {
    cancelDragAnimations(preview.stack);
    const newRects = snapshotLayoutRects(preview.stack);
    animateLayoutShift(preview.stack, oldRects, newRects, dragState && dragState.id);
  }
}

function ensureCardDragPreview(scope) {
  if (cardDragPreview && cardDragPreview.scope === scope) return cardDragPreview;
  if (cardDragPreview) clearCardDragPreview(false);
  const stack = layoutStackForScope(scope);
  if (!stack || !dragState || dragState.heading) return null;
  const baseRects = dragState.geometryRects ? new Map(dragState.geometryRects) : snapshotLayoutRects(stack);
  const baseHeight = stack.offsetHeight;
  const overlay = document.createElement("div");
  overlay.className = "drag-preview-overlay";
  overlay.dataset.scope = scope;
  stack.appendChild(overlay);
  stack.classList.add("drag-preview-active");
  const cardEls = new Map();
  dragState.cardHtmlCache.forEach((html, id) => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    const el = holder.firstElementChild;
    if (el) {
      el.remove();
      cardEls.set(id, el);
    }
  });
  cardDragPreview = {
    scope: scope,
    stack: stack,
    overlay: overlay,
    key: "",
    baseHeight: baseHeight,
    rects: baseRects,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    minHeight: 0,
    cardEls: cardEls,
    dropHighlight: null
  };
  return cardDragPreview;
}

function buildPreviewLayout(preview, sections) {
  const scope = dragState.scope;
  const fragment = document.createDocumentFragment();
  let slotIndex = 0;
  let rowIndex = 0;
  const addSeam = () => {
    const seam = document.createElement("div");
    seam.className = "row-seam";
    seam.dataset.scope = scope;
    seam.dataset.row = String(rowIndex);
    rowIndex += 1;
    fragment.appendChild(seam);
  };
  sections.forEach((section) => {
    if (section.heading) {
      addSeam();
      const heading = preview.cardEls.get(section.heading);
      if (heading) {
        heading.dataset.slot = String(slotIndex);
        fragment.appendChild(heading);
      }
      slotIndex += 1;
    }
    section.rows.forEach((items) => {
      addSeam();
      const grid = document.createElement("div");
      grid.className = "device-grid";
      grid.dataset.scope = scope;
      grid.style.gridTemplateColumns = "repeat(" + cardColumns + ", 1fr)";
      for (let col = 0; col < cardColumns; col += 1) {
        const id = items[col] || "";
        const index = slotIndex;
        slotIndex += 1;
        if (!id) {
          const empty = document.createElement("div");
          empty.className = "device-card-empty";
          empty.dataset.scope = scope;
          empty.dataset.slot = String(index);
          if (index === dragState.slot && dragState.sourceHeight) {
            empty.style.minHeight = Math.round(dragState.sourceHeight) + "px";
          }
          grid.appendChild(empty);
        } else {
          const cardEl = preview.cardEls.get(id);
          if (cardEl) {
            cardEl.dataset.slot = String(index);
            grid.appendChild(cardEl);
          }
        }
      }
      fragment.appendChild(grid);
    });
  });
  addSeam();
  return fragment;
}

function applyDropTargetHighlight(preview, placement) {
  if (!preview) return;
  if (preview.dropHighlight) preview.dropHighlight.classList.remove("drop-target");
  preview.dropHighlight = null;
  if (!placement || placement.mode !== "slot") return;
  const target = preview.overlay.querySelector(".device-card-empty[data-slot=\"" + Number(placement.targetSlot) + "\"]");
  if (target) {
    target.classList.add("drop-target");
    preview.dropHighlight = target;
  }
}

function renderCardDragPreview(sections, key, placement) {
  const preview = ensureCardDragPreview(dragState.scope);
  if (!preview) return false;
  if (preview.key === key) {
    applyDropTargetHighlight(preview, placement);
    return true;
  }
  const oldRects = currentVisualLayoutRects(preview);
  const fragment = buildPreviewLayout(preview, sections);
  preview.overlay.replaceChildren(fragment);
  preview.dropHighlight = null;
  cancelDragAnimations(preview.overlay);
  const newRects = snapshotLayoutRects(preview.overlay);
  preview.rects = newRects;
  preview.scrollX = window.scrollX;
  preview.scrollY = window.scrollY;
  preview.key = key;
  applyDropTargetHighlight(preview, placement);
  animateLayoutShift(preview.overlay, oldRects, newRects, dragState.id);
  const nextHeight = Math.max(preview.baseHeight, preview.overlay.scrollHeight);
  if (preview.minHeight !== nextHeight) {
    preview.minHeight = nextHeight;
    preview.stack.style.minHeight = nextHeight + "px";
  }
  return true;
}

function setCardDropPlacement(placement) {
  if (!dragState || dragState.kind !== "card") return null;
  let normalized = placement || null;
  if (!normalized) {
    if (cardDropTarget === null && cardDragPreview && cardDragPreview.key === "rest" && !cardDragPreview.dropHighlight) return null;
    if (!ensureCardDragPreview(dragState.scope)) return null;
    renderCardDragPreview(dragState.restSections, "rest", null);
    cardDropTarget = null;
    return null;
  }
  if (normalized.mode === "slot") {
    const targetLocation = locateSectionSlot(dragState.restSections, Number(normalized.targetSlot));
    if (!targetLocation) return setCardDropPlacement(null);
    const row = dragState.restSections[targetLocation.sectionIndex].rows[targetLocation.rowIndex];
    if (row[targetLocation.colIndex] !== "") return setCardDropPlacement(null);
  }
  const key = placementLayoutKey(normalized);
  const sections = computeCardDropSections(normalized, false);
  if (!sections) return setCardDropPlacement(null);
  if (placementSame(cardDropTarget, normalized) && cardDragPreview && cardDragPreview.key === key) return cardDropTarget;
  if (!renderCardDragPreview(sections, key, normalized)) return null;
  cardDropTarget = normalized;
  return cardDropTarget;
}

function placementForCardRect(scope, id, rect, docX) {
  const after = docX >= rect.left + rect.width / 2;
  return { scope: scope, mode: after ? "after" : "before", targetId: id };
}

function targetAtPoint(docX, docY) {
  const geo = dragState.targets;
  if (geo.newRowRect && pointInRect(geo.newRowRect, docX, docY)) return null;
  for (let i = 0; i < geo.headings.length; i += 1) {
    if (pointInRect(geo.headings[i], docX, docY)) return null;
  }
  for (let i = 0; i < geo.cards.length; i += 1) {
    const item = geo.cards[i];
    if (pointInRect(item.rect, docX, docY)) return { kind: "card", id: item.id, rect: item.rect };
  }
  for (let i = 0; i < geo.empties.length; i += 1) {
    const item = geo.empties[i];
    if (pointInRect(item.rect, docX, docY)) return { kind: "empty", slot: item.slot, rect: item.rect };
  }
  const limit = 32 * 32;
  let nearest = null;
  for (let i = 0; i < geo.cards.length; i += 1) {
    const item = geo.cards[i];
    const distance = cardRectDistance(item.rect, docX, docY);
    if (distance <= limit && (!nearest || distance < nearest.distance)) {
      nearest = { distance: distance, target: { kind: "card", id: item.id, rect: item.rect } };
    }
  }
  for (let i = 0; i < geo.empties.length; i += 1) {
    const item = geo.empties[i];
    const distance = cardRectDistance(item.rect, docX, docY);
    if (distance <= limit && (!nearest || distance < nearest.distance)) {
      nearest = { distance: distance, target: { kind: "empty", slot: item.slot, rect: item.rect } };
    }
  }
  return nearest ? nearest.target : null;
}

function resolveDropPlacement(clientX, clientY) {
  if (!dragState || dragState.kind !== "card") return null;
  const docX = clientX + window.scrollX;
  const docY = clientY + window.scrollY;
  const target = targetAtPoint(docX, docY);
  if (!target) return null;
  if (target.kind === "card") return placementForCardRect(dragState.scope, target.id, target.rect, docX);
  return { scope: dragState.scope, mode: "slot", targetSlot: target.slot };
}

function clearCardTargetState() {
  if (!dragState || dragState.kind !== "card") {
    cardDropTarget = null;
    return null;
  }
  if (cardDropTarget === null && cardDragPreview && cardDragPreview.key === "rest" && !cardDragPreview.dropHighlight) return null;
  return setCardDropPlacement(null);
}

function updateCardDropTargetAt(clientX, clientY) {
  if (!dragState || dragState.kind !== "card") return null;
  const placement = resolveDropPlacement(clientX, clientY);
  if (!placement) return clearCardTargetState();
  return setCardDropPlacement(placement);
}

function autoScrollForCardDrag(clientY) {
  const edge = 56;
  const viewport = window.innerHeight;
  let delta = 0;
  if (clientY < edge) {
    delta = -Math.max(4, Math.round(20 * Math.min(1, (edge - clientY) / edge)));
  } else if (clientY > viewport - edge) {
    delta = Math.max(4, Math.round(20 * Math.min(1, (clientY - (viewport - edge)) / edge)));
  }
  if (!delta) return false;
  const scrollHeight = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
  if (scrollHeight <= window.innerHeight + 1) return false;
  const before = window.scrollY;
  window.scrollBy(0, delta);
  return window.scrollY !== before;
}

function scheduleCardDragFrame() {
  if (cardDragRaf) return;
  cardDragRaf = window.requestAnimationFrame(runCardDragFrame);
}

function runCardDragFrame() {
  cardDragRaf = 0;
  if (!dragState || !cardDragPointer) return;
  if (dragState.kind !== "card" && dragState.kind !== "heading") return;
  const x = cardDragPointer.clientX;
  const y = cardDragPointer.clientY;
  moveDragGhost(x, y);
  const scrolled = autoScrollForCardDrag(y);
  if (dragState.kind === "card") updateCardDropTargetAt(x, y);
  else updateHeadingPointerTarget(y);
  if (scrolled) scheduleCardDragFrame();
}

function finishCardDrag(clientX, clientY) {
  if (cardDragRaf) {
    window.cancelAnimationFrame(cardDragRaf);
    cardDragRaf = 0;
  }
  cardDragPointer = null;
  if (!dragState || dragState.kind !== "card") return;
  const placement = resolveDropPlacement(clientX, clientY);
  if (!placement) {
    cancelCardDrag();
    return;
  }
  applyCardDrop(placement);
}

function startPointerHeadingDrag(el, pointerDownX, pointerDownY, clientX, clientY, pointerId) {
  const scope = el.dataset.scope;
  const id = el.dataset.id;
  const stack = layoutStackForScope(scope);
  if (!stack || !id || dragState) return false;
  cancelDragAnimations(stack);
  clearCardDragPreview(false);
  clearDropHints();
  const rect = visualRectInfo(el);
  const ghost = createDragGhost(el, rect);
  dragState = {
    kind: "heading",
    id: id,
    scope: scope,
    slot: Number(el.dataset.slot),
    heading: true,
    sourceEl: el,
    pointerId: pointerId,
    stack: stack,
    ghostEl: ghost,
    activeSeam: null,
    grabOffsetX: pointerDownX - rect.left,
    grabOffsetY: pointerDownY - rect.top
  };
  window.__layoutDrag = { kind: "heading", scope: scope };
  el.classList.add("is-dragging");
  const dashboard = document.getElementById("dashboardContent");
  if (dashboard) dashboard.classList.add("heading-dragging");
  document.body.classList.add("layout-card-dragging");
  moveDragGhost(clientX, clientY);
  return true;
}

function updateHeadingPointerTarget(clientY) {
  if (!dragState || dragState.kind !== "heading" || dragState.pointerId == null) return;
  const seam = nearestHeadingSeam(dragState.scope, clientY, dragState.stack);
  if (seam === dragState.activeSeam) return;
  if (dragState.activeSeam) dragState.activeSeam.classList.remove("seam-active");
  dragState.activeSeam = seam;
  if (seam) seam.classList.add("seam-active");
}

function finishPointerHeadingDrag(clientY) {
  if (cardDragRaf) {
    window.cancelAnimationFrame(cardDragRaf);
    cardDragRaf = 0;
  }
  cardDragPointer = null;
  if (!dragState || dragState.kind !== "heading" || dragState.pointerId == null) return;
  const seam = nearestHeadingSeam(dragState.scope, clientY, dragState.stack);
  if (!seam) {
    resetLayoutDragState(true);
    return;
  }
  insertHeadingAt(dragState.scope, Number(seam.dataset.row));
}

function cancelCardDrag() {
  resetLayoutDragState(true);
}

function nearestHeadingSeam(scope, clientY, stackEl) {
  const stack = stackEl || Array.from(document.querySelectorAll(".layout-stack")).find((el) => el.dataset.scope === String(scope));
  if (!stack) return null;
  const seams = Array.from(stack.querySelectorAll(".row-seam"));
  if (!seams.length) return null;
  const rows = Array.from(stack.children).filter((el) => !el.classList.contains("row-seam") && !el.classList.contains("new-row-drop"));
  for (let i = 0; i < rows.length; i += 1) {
    const rect = rows[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return seams[i] || seams[0];
  }
  return seams[seams.length - 1];
}

function tableInsertIndex(tbody, clientY) {
  const rows = Array.from(tbody.querySelectorAll("tr[data-id]"));
  const seams = Array.from(tbody.querySelectorAll("tr.table-row-seam"));
  if (rows.length && seams.length) {
    for (let i = 0; i < rows.length; i += 1) {
      const nextTop = rows[i].getBoundingClientRect().top + rows[i].getBoundingClientRect().height / 2;
      if (clientY < nextTop) return i;
    }
    return rows.length;
  }
  for (let i = 0; i < rows.length; i += 1) {
    const rect = rows[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) return i;
  }
  return rows.length;
}

function markTableSeam(tbody, index) {
  Array.from(tbody.querySelectorAll("tr.table-row-seam")).forEach((seam, seamIndex) => {
    seam.classList.toggle("seam-active", seamIndex === index);
  });
}

function resetLayoutDragState(animateRestore) {
  if (cardDragRaf) {
    window.cancelAnimationFrame(cardDragRaf);
    cardDragRaf = 0;
  }
  cardDragPointer = null;
  pendingCardDrag = null;
  cancelMobileTouchDrag();
  const active = dragState;
  const wasCardDrag = !!(active && active.kind === "card");
  const wasPointerDrag = !!(active && active.pointerId != null);
  if (wasCardDrag && active.sourceEl) active.sourceEl.classList.remove("drag-origin-hidden");
  clearCardDragPreview(!!animateRestore);
  if (active) {
    if (active.ghostEl && active.ghostEl.parentNode) active.ghostEl.parentNode.removeChild(active.ghostEl);
  }
  if (wasCardDrag || wasPointerDrag) {
    document.body.classList.remove("layout-card-dragging");
    const sourceEl = active.sourceEl;
    const pointerId = active.pointerId;
    if (sourceEl && pointerId != null && sourceEl.hasPointerCapture && sourceEl.hasPointerCapture(pointerId)) {
      try { sourceEl.releasePointerCapture(pointerId); } catch (err) {}
    }
  }
  document.querySelectorAll(".is-dragging, .drag-origin-hidden").forEach((el) => {
    el.classList.remove("is-dragging", "drag-origin-hidden");
  });
  const dashboard = document.getElementById("dashboardContent");
  if (dashboard) dashboard.classList.remove("heading-dragging");
  clearDropHints();
  dragState = null;
  cardDropTarget = null;
  window.__layoutDrag = null;
}

function appendEmptyRow(scope) {
  const slots = getSlots(scope, scopeDevices(scope)).slice();
  const rows = layoutRows(slots);
  const last = rows[rows.length - 1];
  if (last && last.type === "cards" && !last.items.some((id) => id)) return;
  for (let i = 0; i < cardColumns; i += 1) slots.push("");
  setSlots(scope, slots);
  renderDashboard();
}

function findTouchById(list, id) {
  for (let i = 0; list && i < list.length; i += 1) {
    if (list[i].identifier === id) return list[i];
  }
  return null;
}

function cancelMobileTouchPending() {
  if (mobileLongPressTimer) {
    window.clearTimeout(mobileLongPressTimer);
    mobileLongPressTimer = 0;
  }
  if (mobileHoldTimer) {
    window.clearTimeout(mobileHoldTimer);
    mobileHoldTimer = 0;
  }
  if (mobileTouchPending && mobileTouchPending.el) mobileTouchPending.el.classList.remove("is-holding");
  mobileTouchPending = null;
}

function cancelMobileTouchDrag() {
  cancelMobileTouchPending();
  mobileTouchActive = null;
}

function mobileTouchTarget(target) {
  if (!target || !target.closest) return null;
  return target.closest("[data-mobile-drag=\"true\"]");
}

function canStartMobileCardDrag(el) {
  if (!editMode || placeMode) return false;
  if (!el || !el.dataset || !el.dataset.id) return false;
  if (el.classList.contains("layout-heading")) return true;
  return viewMode === "cards" && sortMode === "custom";
}

function beginMobileTouchDrag(pending) {
  if (mobileTouchPending !== pending) return;
  if (Math.abs(window.scrollY - pending.startScrollY) > 4) {
    cancelMobileTouchPending();
    return;
  }
  const el = pending.el;
  if (!canStartMobileCardDrag(el)) {
    cancelMobileTouchPending();
    return;
  }
  mobileTouchPending = null;
  if (mobileLongPressTimer) {
    window.clearTimeout(mobileLongPressTimer);
    mobileLongPressTimer = 0;
  }
  if (mobileHoldTimer) {
    window.clearTimeout(mobileHoldTimer);
    mobileHoldTimer = 0;
  }
  el.classList.remove("is-holding");
  const pointerId = "mobile-touch:" + pending.touchId;
  const started = pending.kind === "heading"
    ? startPointerHeadingDrag(el, pending.startX, pending.startY, pending.lastX, pending.lastY, pointerId)
    : startCardDrag(el, pending.startX, pending.startY, pending.lastX, pending.lastY, pointerId);
  if (!started) return;
  mobileTouchActive = { touchId: pending.touchId, kind: pending.kind };
  cardDragPointer = { clientX: pending.lastX, clientY: pending.lastY };
  try { if (navigator.vibrate) navigator.vibrate(8); } catch (err) {}
  scheduleCardDragFrame();
}

function bindMobileTouchDrag() {
  if (!window.isMobileProfile || window.__mobileTouchDragBound) return;
  window.__mobileTouchDragBound = true;
  document.addEventListener("touchstart", (e) => {
    if (!editMode || placeMode) return;
    if (mobileTouchActive) {
      if (e.touches.length > 1) cancelCardDrag();
      return;
    }
    if (mobileTouchPending) return;
    if (e.touches.length !== 1) return;
    const target = mobileTouchTarget(e.target);
    if (!target || (e.target.closest && e.target.closest("button, a, input, select, textarea"))) return;
    if (!canStartMobileCardDrag(target)) return;
    const touch = e.touches[0];
    const pending = {
      kind: target.classList.contains("layout-heading") ? "heading" : "card",
      el: target,
      startScrollY: window.scrollY,
      touchId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY
    };
    mobileTouchPending = pending;
    mobileHoldTimer = window.setTimeout(() => {
      mobileHoldTimer = 0;
      if (mobileTouchPending === pending) pending.el.classList.add("is-holding");
    }, MOBILE_HOLD_MS);
    mobileLongPressTimer = window.setTimeout(() => {
      mobileLongPressTimer = 0;
      beginMobileTouchDrag(pending);
    }, MOBILE_LONG_PRESS_MS);
  }, { passive: true, capture: true });
  document.addEventListener("touchmove", (e) => {
    if (mobileTouchPending) {
      const pending = mobileTouchPending;
      const touch = findTouchById(e.touches, pending.touchId);
      if (touch) {
        pending.lastX = touch.clientX;
        pending.lastY = touch.clientY;
        const dx = touch.clientX - pending.startX;
        const dy = touch.clientY - pending.startY;
        if (dx * dx + dy * dy >= MOBILE_TOUCH_SLOP * MOBILE_TOUCH_SLOP) cancelMobileTouchPending();
      }
      return;
    }
    if (!mobileTouchActive || !dragState) return;
    const touch = findTouchById(e.touches, mobileTouchActive.touchId);
    if (!touch) return;
    if (e.cancelable) e.preventDefault();
    cardDragPointer = { clientX: touch.clientX, clientY: touch.clientY };
    scheduleCardDragFrame();
  }, { passive: false, capture: true });
  document.addEventListener("touchend", (e) => {
    if (mobileTouchPending) {
      const pending = mobileTouchPending;
      if (findTouchById(e.changedTouches, pending.touchId)) cancelMobileTouchPending();
      return;
    }
    if (!mobileTouchActive || !dragState) return;
    const active = mobileTouchActive;
    const touch = findTouchById(e.changedTouches, active.touchId) || findTouchById(e.touches, active.touchId);
    if (!touch) return;
    mobileTouchActive = null;
    if (e.cancelable) e.preventDefault();
    if (dragState.kind === "card") finishCardDrag(touch.clientX, touch.clientY);
    else if (dragState.kind === "heading") finishPointerHeadingDrag(touch.clientY);
  }, { passive: false, capture: true });
  document.addEventListener("touchcancel", (e) => {
    if (mobileTouchPending && findTouchById(e.changedTouches, mobileTouchPending.touchId)) cancelMobileTouchPending();
    if (mobileTouchActive && findTouchById(e.changedTouches, mobileTouchActive.touchId)) {
      mobileTouchActive = null;
      if (dragState) cancelCardDrag();
    }
  }, { passive: true, capture: true });
  document.addEventListener("contextmenu", (e) => {
    if (!editMode || !window.isMobileProfile) return;
    const target = e.target && e.target.closest
      ? e.target.closest("#dashboardContent, .drag-ghost, .drag-preview-overlay")
      : null;
    if (!target) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    try {
      if (window.getSelection) window.getSelection().removeAllRanges();
    } catch (err) {}
  }, { capture: true, passive: false });
  document.addEventListener("dragstart", (e) => {
    if (!editMode || !window.isMobileProfile) return;
    if (mobileTouchTarget(e.target) || (e.target.closest && e.target.closest("#dashboardContent"))) e.preventDefault();
  }, true);
  document.addEventListener("selectstart", (e) => {
    if (!editMode || !window.isMobileProfile) return;
    if (mobileTouchTarget(e.target) || (e.target.closest && e.target.closest("#dashboardContent"))) e.preventDefault();
  }, true);
  window.addEventListener("blur", cancelMobileTouchDrag);
  window.addEventListener("scroll", () => {
    if (mobileTouchPending) cancelMobileTouchPending();
  }, true);
}

function bindCardPointerGlobal() {
  if (window.__cardPointerDragBound) return;
  window.__cardPointerDragBound = true;
  window.addEventListener("pointermove", (e) => {
    if (pendingCardDrag) {
      if (pendingCardDrag.pointerId !== e.pointerId) return;
      const dx = e.clientX - pendingCardDrag.startX;
      const dy = e.clientY - pendingCardDrag.startY;
      if (dx * dx + dy * dy >= 16) {
        const pending = pendingCardDrag;
        pendingCardDrag = null;
        const started = pending.kind === "heading"
          ? startPointerHeadingDrag(pending.el, pending.startX, pending.startY, e.clientX, e.clientY, pending.pointerId)
          : startCardDrag(pending.el, pending.startX, pending.startY, e.clientX, e.clientY, pending.pointerId);
        if (!started) return;
        cardDragPointer = { clientX: e.clientX, clientY: e.clientY };
        scheduleCardDragFrame();
      }
    }
    if (!dragState || dragState.pointerId == null || dragState.pointerId !== e.pointerId) return;
    if (dragState.kind !== "card" && dragState.kind !== "heading") return;
    cardDragPointer = { clientX: e.clientX, clientY: e.clientY };
    scheduleCardDragFrame();
  });
  window.addEventListener("pointerup", (e) => {
    if (pendingCardDrag && pendingCardDrag.pointerId === e.pointerId) pendingCardDrag = null;
    if (!dragState || dragState.pointerId == null || dragState.pointerId !== e.pointerId) return;
    if (dragState.kind === "card") finishCardDrag(e.clientX, e.clientY);
    else if (dragState.kind === "heading") finishPointerHeadingDrag(e.clientY);
  });
  window.addEventListener("pointercancel", (e) => {
    if (pendingCardDrag && pendingCardDrag.pointerId === e.pointerId) pendingCardDrag = null;
    if (dragState && dragState.pointerId != null && dragState.pointerId === e.pointerId && (dragState.kind === "card" || dragState.kind === "heading")) cancelCardDrag();
  });
  window.addEventListener("blur", () => {
    pendingCardDrag = null;
    if (dragState && (dragState.kind === "card" || (dragState.kind === "heading" && dragState.pointerId != null))) cancelCardDrag();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && dragState && (dragState.kind === "card" || (dragState.kind === "heading" && dragState.pointerId != null))) {
      e.preventDefault();
      cancelCardDrag();
    }
  });
}

function bindCardDrag() {
  bindCardPointerGlobal();
  bindMobileTouchDrag();
  document.querySelectorAll(".layout-heading[draggable=\"true\"]").forEach((el) => {
    el.addEventListener("click", (e) => { if (!e.target.closest("button")) e.preventDefault(); });
    el.addEventListener("pointerdown", (e) => {
      if (!editMode || placeMode || e.pointerType === "mouse") return;
      if (window.isMobileProfile) return;
      if (e.target && e.target.closest && e.target.closest("button, a, input, select, textarea")) return;
      if (dragState || pendingCardDrag) return;
      e.preventDefault();
      pendingCardDrag = { kind: "heading", el: el, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
      try { if (el.setPointerCapture) el.setPointerCapture(e.pointerId); } catch (err) {}
    });
    el.addEventListener("dragstart", (e) => {
      if (e.target && e.target.closest && e.target.closest("button, a, input, select, textarea")) {
        e.preventDefault();
        return;
      }
      if (dragState) return;
      clearCardDragPreview(false);
      clearDropHints();
      dragState = { kind: "heading", id: el.dataset.id, scope: el.dataset.scope, slot: Number(el.dataset.slot), heading: true, sourceEl: el };
      window.__layoutDrag = { kind: "heading", scope: el.dataset.scope };
      el.classList.add("is-dragging");
      const dashboard = document.getElementById("dashboardContent");
      if (dashboard) dashboard.classList.add("heading-dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", el.dataset.id);
    });
    el.addEventListener("dragend", () => {
      resetLayoutDragState(false);
    });
  });
  document.querySelectorAll(".device-card[draggable=\"true\"]").forEach((el) => {
    el.addEventListener("click", (e) => { if (!e.target.closest("button")) e.preventDefault(); });
    el.addEventListener("dragstart", (e) => e.preventDefault());
    el.addEventListener("pointerdown", (e) => {
      if (!editMode || sortMode !== "custom" || viewMode !== "cards" || placeMode) return;
      if (e.button !== 0 || (e.pointerType === "mouse" && e.buttons !== 1)) return;
      if (e.target && e.target.closest && e.target.closest("button, a, input, select, textarea")) return;
      const fromHandle = !!(e.target && e.target.closest && e.target.closest(".drag-handle"));
      if (e.pointerType !== "mouse" && !fromHandle) return;
      if (window.isMobileProfile && e.pointerType !== "mouse") return;
      if (dragState || pendingCardDrag) return;
      e.preventDefault();
      pendingCardDrag = { kind: "card", el: el, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
      try { if (el.setPointerCapture) el.setPointerCapture(e.pointerId); } catch (err) {}
    });
  });
  document.querySelectorAll(".device-card-empty").forEach((el) => {
    el.addEventListener("click", () => {
      if (placeMode === "text") placeWidget(el.dataset.scope, Number(el.dataset.slot), "slot");
    });
  });
  document.querySelectorAll(".layout-stack").forEach((stack) => {
    stack.addEventListener("dragover", (e) => {
      if (placeMode === "heading" || (dragState && dragState.heading && dragState.scope === stack.dataset.scope)) {
        if (e.target.closest(".new-row-drop")) return;
        e.preventDefault();
        clearDropTargets();
        const seam = nearestHeadingSeam(stack.dataset.scope, e.clientY, stack);
        if (seam) seam.classList.add("seam-active");
      }
    });
    stack.addEventListener("drop", (e) => {
      if (placeMode === "heading" || (dragState && dragState.heading && dragState.scope === stack.dataset.scope)) {
        if (e.target.closest(".new-row-drop")) return;
        e.preventDefault();
        const seam = nearestHeadingSeam(stack.dataset.scope, e.clientY, stack);
        if (!seam) return;
        if (placeMode === "heading") placeWidget(stack.dataset.scope, Number(seam.dataset.row), "row");
        else insertHeadingAt(stack.dataset.scope, Number(seam.dataset.row));
      }
    });
    stack.addEventListener("click", (e) => {
      if (placeMode !== "heading") return;
      if (e.target.closest(".new-row-drop") || e.target.closest(".device-card-empty") || e.target.closest("[data-id]") || e.target.closest("button")) return;
      const seam = nearestHeadingSeam(stack.dataset.scope, e.clientY, stack);
      if (seam) placeWidget(stack.dataset.scope, Number(seam.dataset.row), "row");
    });
  });
  document.querySelectorAll(".new-row-drop").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (!editMode || placeMode === "heading") return;
      e.preventDefault();
      e.stopPropagation();
      if (el.classList.contains("is-disabled") || el.getAttribute("aria-disabled") === "true") return;
      appendEmptyRow(el.dataset.scope);
    });
  });
}

function defaultWidgetStripeColor() {
  const raw = window.getComputedStyle(document.body).getPropertyValue("--ok").trim();
  return normalizeHexColor(raw, "") || (document.body.classList.contains("theme-light") ? "#10b981" : "#34d399");
}

function placeWidget(scope, target, mode) {
  if (!placeMode) return;
  if (placeMode === "heading" && mode !== "row") return;
  const id = "w" + Date.now();
  widgets[id] = placeMode === "heading"
    ? { id: id, kind: "heading", title: t("defaultTitle") }
    : { id: id, kind: "text", title: t("defaultTextTitle"), body: t("defaultTextBody"), stripe_enabled: false, stripe_color: defaultWidgetStripeColor() };
  saveWidgets(widgets); queueLayoutSave();
  const list = scopeDevices(scope);
  const slots = getSlots(scope, list);
  if (placeMode === "heading" || mode === "row") {
    const rowType = placeMode === "heading" ? "heading" : "cards";
    setSlots(scope, insertRowAt(slots, target, rowType, "w:" + id));
  } else {
    while (slots.length <= target) slots.push("");
    slots[target] = "w:" + id;
    setSlots(scope, slots);
  }
  placeMode = null;
  updateToolbar();
  renderDashboard();
}

function insertHeadingAt(scope, rowIndex) {
  if (!dragState) return;
  const list = scopeDevices(scope);
  const rows = layoutRows(getSlots(scope, list)).slice();
  const source = rows.findIndex((row) => row.items.includes(dragState.id));
  if (source < 0) return;
  rows.splice(source, 1);
  let target = Number.isFinite(Number(rowIndex)) ? Number(rowIndex) : rows.length;
  if (source < target) target -= 1;
  target = Math.max(0, Math.min(target, rows.length));
  rows.splice(target, 0, { type: "heading", items: [dragState.id] });
  setSlots(scope, rowsToSlots(rows));
  resetLayoutDragState(false);
  persistCustomOrder();
  renderDashboard();
}

function openArrayEditor(key) {
  const meta = groupMeta(key);
  const typeLabel = groupTypeText(meta);
  document.getElementById("arrayKey").value = key;
  document.getElementById("arraySystemName").textContent = meta.system_name + (typeLabel ? (" \u00b7 " + typeLabel) : "");
  document.getElementById("editArrayName").value = meta.custom_name || "";
  document.getElementById("editArrayNote").value = meta.note || "";
  document.getElementById("arrayDialog").style.display = "flex";
}

function closeArrayDialog() {
  document.getElementById("arrayDialog").style.display = "none";
}

async function saveArrayEdit() {
  const key = document.getElementById("arrayKey").value;
  const result = await updateGroup(key, {
    custom_name: document.getElementById("editArrayName").value,
    note: document.getElementById("editArrayNote").value
  });
  groupsMeta = result.groups || groupsMeta;
  closeArrayDialog();
  renderDashboard();
}

function openDeviceEditor(key) {
  const meta = backendMeta(key);
  document.getElementById("deviceKey").value = key;
  document.getElementById("deviceAddress").textContent = meta.address || t("localCollector");
  document.getElementById("editDeviceName").value = meta.custom_name || "";
  document.getElementById("deviceDialog").style.display = "flex";
}

function closeDeviceDialog() {
  document.getElementById("deviceDialog").style.display = "none";
}

async function saveDeviceEdit() {
  const key = document.getElementById("deviceKey").value;
  const result = await updateBackend(key, { custom_name: document.getElementById("editDeviceName").value });
  backendsMeta = normalizeBackends(result.backends || backendsMeta);
  backendStatusById = indexBackendStatus(result.backend_status || []);
  closeDeviceDialog();
  renderDashboard();
}

function applyCardDrop(placement) {
  if (!dragState || dragState.kind !== "card" || !placement) return;
  const sections = computeCardDropSections(placement, true);
  if (!sections) {
    resetLayoutDragState(true);
    return;
  }
  const next = sectionsToSlots(sections);
  resetLayoutDragState(false);
  setSlots(placement.scope, next);
  persistCustomOrder();
  renderDashboard();
}

function editWidget(id) {
  const widget = widgets[id];
  if (!widget) return;
  openWidgetDialog(widget);
}

function deleteWidget(id) {
  delete widgets[id];
  Object.keys(cardSlots).forEach((key) => {
    cardSlots[key] = (cardSlots[key] || []).filter((item) => item !== ("w:" + id)).map((item) => item === ("w:" + id) ? "" : item);
  });
  saveWidgets(widgets); queueLayoutSave();
  saveCardSlots(cardSlots);
  renderDashboard();
}

function openWidgetDialog(widget) {
  document.getElementById("widgetId").value = widget.id;
  document.getElementById("widgetKind").value = widget.kind;
  document.getElementById("widgetTitle").value = widget.title || "";
  document.getElementById("widgetBody").value = widget.body || "";
  document.getElementById("widgetBodyRow").style.display = widget.kind === "text" ? "flex" : "none";
  const stripeRow = document.getElementById("widgetStripeRow");
  if (stripeRow) stripeRow.style.display = widget.kind === "text" ? "flex" : "none";
  const colorRow = document.getElementById("widgetColorRow");
  if (colorRow) colorRow.style.display = widget.kind === "text" ? "flex" : "none";
  const colorInput = document.getElementById("widgetColor");
  const colorPicker = document.getElementById("widgetColorPicker");
  const color = normalizeHexColor(widget.stripe_color, "");
  const defaultColor = defaultWidgetStripeColor();
  const stripeToggle = document.getElementById("widgetStripeEnabled");
  if (stripeToggle) stripeToggle.checked = widget.stripe_enabled !== false && !!color;
  if (colorInput) {
    colorInput.value = color || "";
    colorInput.placeholder = defaultColor;
    colorInput.classList.remove("input-invalid");
  }
  if (colorPicker) colorPicker.value = color || defaultColor;
  const okSwatch = document.querySelector('[data-widget-color="ok"]');
  if (okSwatch) {
    okSwatch.title = defaultColor;
    okSwatch.setAttribute("aria-label", defaultColor);
  }
  document.getElementById("widgetDialogTitle").textContent = widget.kind === "heading" ? t("editTitle") : t("editTextCard");
  document.getElementById("widgetDialog").style.display = "flex";
}

function closeWidgetDialog() {
  document.getElementById("widgetDialog").style.display = "none";
}

function saveWidgetDialog() {
  const id = document.getElementById("widgetId").value;
  const widget = widgets[id];
  if (!widget) return;
  widget.title = document.getElementById("widgetTitle").value;
  if (widget.kind === "text") {
    widget.body = document.getElementById("widgetBody").value;
    const colorInput = document.getElementById("widgetColor");
    const colorPicker = document.getElementById("widgetColorPicker");
    const stripeToggle = document.getElementById("widgetStripeEnabled");
    const stripeEnabled = !!(stripeToggle && stripeToggle.checked);
    const rawColor = colorInput ? colorInput.value.trim() : "";
    let color = normalizeHexColor(rawColor, "");
    if (rawColor && color === null) {
      if (colorInput) colorInput.classList.add("input-invalid");
      showToast(t("invalidColor"), "bad");
      return;
    }
    if (stripeEnabled && !color) color = normalizeHexColor(colorPicker && colorPicker.value, defaultWidgetStripeColor());
    if (color) widget.stripe_color = color;
    else delete widget.stripe_color;
    widget.stripe_enabled = stripeEnabled;
  }
  saveWidgets(widgets); queueLayoutSave();
  closeWidgetDialog();
  renderDashboard();
}

async function persistCustomOrder() {
  await persistAccountLayout();
  await reloadDevices();
}

function bindTableDrag() {
  document.querySelectorAll(".device-table tbody").forEach((tbody) => {
    const rows = () => Array.from(tbody.querySelectorAll("tr[data-id]"));
    rows().forEach((el) => {
      el.addEventListener("dragstart", (e) => {
        dragState = { kind: "row", id: el.dataset.id, tbody };
        window.__layoutDrag = { kind: "row" };
        el.classList.add("is-dragging");
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", el.dataset.id);
      });
      el.addEventListener("dragend", () => {
        el.classList.remove("is-dragging");
        clearDropHints();
        dragState = null;
        window.__layoutDrag = null;
      });
    });
    const table = tbody.closest("table");
    const hitTarget = table || tbody;
    const onRowOver = (e) => {
      if (!dragState || dragState.kind !== "row") return;
      if (window.__layoutDrag && window.__layoutDrag.kind !== "row") return;
      if (!hitTarget.contains(e.target)) return;
      e.preventDefault();
      const index = tableInsertIndex(tbody, e.clientY);
      markTableSeam(tbody, index);
    };
    const onRowDrop = async (e) => {
      if (!dragState || dragState.kind !== "row") return;
      if (window.__layoutDrag && window.__layoutDrag.kind !== "row") return;
      if (!hitTarget.contains(e.target)) return;
      e.preventDefault();
      const ids = rows().map((row) => row.dataset.id);
      const from = ids.indexOf(dragState.id);
      let to = tableInsertIndex(tbody, e.clientY);
      if (from < 0) return;
      if (to > from) to -= 1;
      if (from === to) return;
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      const allIds = [];
      document.querySelectorAll(".device-table tbody").forEach((body) => {
        if (body === tbody) allIds.push(...ids);
        else Array.from(body.querySelectorAll("tr[data-id]")).forEach((row) => allIds.push(row.dataset.id));
      });
      devices.forEach((device) => { if (!allIds.includes(device.id)) allIds.push(device.id); });
      await saveUserPrefs({ custom_order: allIds, layout: { group_order: groupOrder, card_slots: cardSlots, widgets } });
      await reloadDevices();
      renderDashboard();
    };
    hitTarget.addEventListener("dragover", onRowOver);
    hitTarget.addEventListener("drop", onRowDrop);
  });
}

async function moveGroup(groupKey, delta) {
  const keys = groupedDevices().map((g) => g.key);
  const index = keys.indexOf(String(groupKey || ""));
  const step = delta === -1 ? -1 : (delta === 1 ? 1 : 0);
  const next = index + step;
  if (index < 0 || !step || next < 0 || next >= keys.length) return;
  const tmp = keys[index];
  keys[index] = keys[next];
  keys[next] = tmp;
  groupOrder = keys;
  saveGroupOrder(groupOrder); queueLayoutSave();
  renderDashboard();
}

function initTableSort(root) {
  root.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", (e) => {
      if (e.target.classList.contains("resizer") || e.target.classList.contains("col-seam")) return;
      const key = th.dataset.sort;
      if (tableSortKey === key) tableSortDir = tableSortDir === "asc" ? "desc" : "asc";
      else {
        tableSortKey = key;
        tableSortDir = "asc";
      }
      prefSet("tableSortKey", tableSortKey); if (typeof queueUserUiSave === "function") queueUserUiSave();
      prefSet("tableSortDir", tableSortDir); if (typeof queueUserUiSave === "function") queueUserUiSave();
      renderDashboard();
    });
  });
}

init();
