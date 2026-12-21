let device = null;
let smartData = [];
let sortColumn = 'id';
let sortDirection = 'asc';
let historyDuration = 'month';
let sparkTooltip = null;

async function init() {
  await ensureI18n();
  const user = await requireUser();
  if (!user) return;
  historyDuration = prefGet('smartHistoryDuration') || 'month';
  document.getElementById("btnBack").addEventListener("click", goBack);
  document.getElementById("btnEdit").addEventListener("click", showEditDialog);
  document.getElementById("btnCancelEdit").addEventListener("click", closeEditDialog);
  document.getElementById("btnSaveEdit").addEventListener("click", saveEdit);
  const capacityPreset = document.getElementById("editCapacityPreset");
  const capacityBase = document.getElementById("editCapacityBase");
  if (capacityPreset && capacityBase) {
    capacityPreset.addEventListener("change", () => {
      const display = displayFromPreset(capacityPreset.value);
      capacityBase.value = String(display.capacity_base);
    });
    capacityBase.addEventListener("change", () => {
      const iec = Number(capacityBase.value) === 1024;
      const huge = capacityPreset.value === "TB" || capacityPreset.value === "TiB";
      capacityPreset.value = iec ? (huge ? "TiB" : "GiB") : (huge ? "TB" : "GB");
    });
  }
  const archiveBtn = document.getElementById("btnArchive");
  if (archiveBtn) archiveBtn.addEventListener("click", requestArchive);
  const cancelArchive = document.getElementById("btnCancelArchive");
  if (cancelArchive) cancelArchive.addEventListener("click", closeArchiveDialog);
  const confirmArchive = document.getElementById("btnConfirmArchive");
  if (confirmArchive) confirmArchive.addEventListener("click", submitArchive);
  const deviceId = new URLSearchParams(window.location.search).get('id');
  if (!deviceId) {
    alert(t("missingId"));
    return;
  }
  const all = await getDevices();
  window.__groupsMeta = all.groups || {};
  window.__backendsMeta = indexBackends(all.backends);
  const result = await getDevice(deviceId, historyDuration);
  applyDevicePayload(result);
  renderDetail();
  bindHistoryTooltip();
  document.getElementById('btnCloseHistory').addEventListener('click', () => document.getElementById('historyDialog').style.display = 'none');
  document.getElementById('btnHistoryQuery').addEventListener('click', reloadHistoryPopup);
  document.getElementById('btnHistoryEarliest').addEventListener('click', () => { document.getElementById('historyStart').value = toLocalInput(0); });
  document.getElementById('btnHistoryLatest').addEventListener('click', () => { document.getElementById('historyEnd').value = toLocalInput(Date.now()); });
  document.getElementById('historyPopupLimit').addEventListener('change', () => {});
  document.getElementById('btnCancelThreshold').addEventListener('click', () => document.getElementById('thresholdDialog').style.display = 'none');
  document.getElementById('btnSaveThreshold').addEventListener('click', saveThresholdDialog);
  document.getElementById('ignoreSmartOverall').addEventListener('change', saveIgnoreSmartOverall);
  document.querySelectorAll('input[name="thresholdMode"]').forEach((el) => el.addEventListener('change', syncThresholdInputs));
  const duration = document.getElementById('historyDuration');
  if (duration) {
    duration.value = historyDuration;
    duration.addEventListener('change', async () => {
      historyDuration = duration.value;
      prefSet('smartHistoryDuration', historyDuration); if (typeof queueUserUiSave === "function") queueUserUiSave();
      const refreshed = await getDevice(deviceId, historyDuration);
      applyDevicePayload(refreshed);
      renderDetail();
    });
  }
}


function goBack() {
  const ref = document.referrer || "";
  if (ref && ref.indexOf(location.origin) === 0 && !/login\.html/i.test(ref) && window.history.length > 1) {
    history.back();
    return;
  }
  window.location.href = "dashboard.html";
}

function applyDevicePayload(result) {
  const payload = result && typeof result === "object" ? result : {};
  device = payload.device && typeof payload.device === "object" && !Array.isArray(payload.device) ? payload.device : {};
  if (payload.groups && typeof payload.groups === "object" && !Array.isArray(payload.groups)) window.__groupsMeta = payload.groups;
  else window.__groupsMeta = window.__groupsMeta || {};
  if (payload.backends != null) window.__backendsMeta = indexBackends(payload.backends);
  else window.__backendsMeta = window.__backendsMeta || {};
  smartData = (Array.isArray(device.smart) ? device.smart : []).filter((item) => item && typeof item === "object").map((item) => ({
    id: item.id == null ? "" : String(item.id),
    name: item.name || ("SMART " + item.id),
    raw: item.raw == null ? "" : String(item.raw),
    transformed: item.transformed == null ? String(item.raw || "") : String(item.transformed),
    threshold: item.thresh == null ? (item.threshold || "") : String(item.thresh),
    status: normalizeStatus(item.status),
    critical: !!item.critical,
    history: Array.isArray(item.history) ? item.history : [],
    recommended_spec: item.recommended_spec && typeof item.recommended_spec === "object" ? item.recommended_spec : (item.default_spec && typeof item.default_spec === "object" ? item.default_spec : null),
    default_spec: item.recommended_spec && typeof item.recommended_spec === "object" ? item.recommended_spec : (item.default_spec && typeof item.default_spec === "object" ? item.default_spec : null),
    custom_spec: item.custom_spec && typeof item.custom_spec === "object" ? item.custom_spec : null,
    threshold_source: item.threshold_source === "custom" ? "custom" : "disabled",
    fail_reasons: Array.isArray(item.fail_reasons) ? item.fail_reasons : []
  }));
}

function indexBackends(source) {
  const map = {};
  const items = Array.isArray(source) ? source : Object.values(source || {});
  items.forEach((item) => { if (item && item.key) map[item.key] = item; });
  return map;
}

function deviceSourceLabel(item) {
  const key = String(item.backend || "local");
  const meta = (window.__backendsMeta || {})[key] || {};
  const name = meta.custom_name || meta.system_name || meta.name;
  if (name) return meta.address ? (name + " (" + meta.address + ")") : name;
  if (item.backend_name) return item.backend_address ? (item.backend_name + " (" + item.backend_address + ")") : item.backend_name;
  return key === "local" ? t("thisDevice") : key;
}

function renderDetail() {
  document.getElementById("deviceName").textContent = device.name || device.model;
  const status = normalizeStatus(device.status);
  const statusLabel = { ok: t("ok"), warning: t("warning"), failed: t("failed") }[status];
  const statusTitle = failReasonText(device.fail_reasons);
  const powerHours = Number.isFinite(Number(device.power_on_hrs)) ? Number(device.power_on_hrs) : 0;
  const key = device.group || "none";
  const meta = Object.assign({
    system_type: device.group_type || "",
    system_layout: device.group_layout || ""
  }, (window.__groupsMeta || {})[key] || {});
  if (key !== "none" && (!meta.system_type || meta.system_type === "none")) meta.system_type = device.group_type || "";
  const typeLabel = groupTypeText(meta);
  const groupName = groupNameText(key, meta);
  const groupText = groupName + (typeLabel ? " \u00b7 " + typeLabel : "");
  document.getElementById("deviceMeta").innerHTML =
    "<div><div class=\"label\">" + t("model") + "</div><div class=\"value\">" + escapeHtml(device.model || "-") + "</div></div>" +
    "<div><div class=\"label\">" + t("serial") + "</div><div class=\"value\">" + escapeHtml(device.serial || "-") + "</div></div>" +
    "<div><div class=\"label\">UUID</div><div class=\"value\">" + escapeHtml(device.id || "-") + "</div></div>" +
    "<div><div class=\"label\">" + t("capacity") + "</div><div class=\"value\">" + escapeHtml(formatCapacity(device.capacity, device)) + "</div></div>" +
    "<div><div class=\"label\">" + t("status") + "</div><div class=\"value status-" + status + "\" title=\"" + escapeAttr(statusTitle) + "\">" + escapeHtml(statusLabel) + "</div></div>" +
    "<div><div class=\"label\">" + t("temperature") + "</div><div class=\"value\">" + escapeHtml(formatTemperature(device.temperature)) + "</div></div>" +
    "<div><div class=\"label\">" + t("powerOn") + "</div><div class=\"value\">" + escapeHtml(t("yearsHours", { years: Math.round(powerHours / 8760 * 10) / 10, hours: powerHours })) + "</div></div>" +
    "<div><div class=\"label\">" + t("deviceSource") + "</div><div class=\"value\">" + escapeHtml(deviceSourceLabel(device)) + "</div></div>" +
    "<div><div class=\"label\">" + t("array") + "</div><div class=\"value\">" + escapeHtml(groupText) + "</div></div>" +
    "<div><div class=\"label\">" + t("lastUpdate") + "</div><div class=\"value\">" + escapeHtml(formatUpdate(device.last_seen)) + "</div></div>" +
    "<div><div class=\"label\">" + t("hardwarePath") + "</div><div class=\"value\">" + escapeHtml(device.path || "-") + "</div></div>" +
    (device.note ? ("<div style=\"grid-column:1/-1;\"><div class=\"label\">" + t("note") + "</div><div class=\"value\">" + escapeHtml(device.note) + "</div></div>") : "") +
    (meta.note ? ("<div style=\"grid-column:1/-1;\"><div class=\"label\">" + t("arrayNote") + "</div><div class=\"value\">" + escapeHtml(meta.note) + "</div></div>") : "");
  renderSmartOverall();
  renderSmartTable();
}

function renderSmartOverall() {
  const overall = normalizeStatus(device.smart_overall_status || "ok");
  const statusEl = document.getElementById("smartOverallStatus");
  statusEl.className = "value status-" + overall;
  statusEl.textContent = statusText(overall);
  const box = document.getElementById("smartOverallBox");
  box.classList.toggle("is-failed", overall === "failed");
  box.classList.toggle("is-ignored", !!device.smart_overall_ignored);
  const checkbox = document.getElementById("ignoreSmartOverall");
  const user = getUser();
  const canChange = !!(user && user.role === "admin");
  checkbox.checked = !!device.smart_overall_ignored;
  checkbox.disabled = !canChange;
  checkbox.closest("label").classList.toggle("is-locked", !canChange);
}

async function saveIgnoreSmartOverall() {
  if (!device) return;
  const user = getUser();
  if (!user || user.role !== "admin") return;
  const checkbox = document.getElementById("ignoreSmartOverall");
  await saveThreshold({
    device_id: device.id,
    ignore_smart_overall: checkbox.checked
  });
  const refreshed = await getDevice(device.id, historyDuration);
  applyDevicePayload(refreshed);
  renderDetail();
}

function showEditDialog() {
  const admin = !!(getUser() && getUser().role === "admin");
  document.getElementById("editHidden").checked = !!device.hidden;
  document.getElementById('editName').value = device.name || '';
  document.getElementById('editNote').value = device.note || '';
  document.getElementById('editName').disabled = !admin;
  document.getElementById('editNote').disabled = !admin;
  document.getElementById('editNameRow').classList.toggle('is-locked', !admin);
  document.getElementById('editNoteRow').classList.toggle('is-locked', !admin);
  const prefs = deviceDisplay(device);
  const preset = capacityPresetForBytes(prefs, device.capacity);
  document.getElementById('editCapacityPreset').value = preset;
  document.getElementById('editCapacityBase').value = String(displayFromPreset(preset).capacity_base);
  document.getElementById('editCapacityApplyModel').checked = false;
  const archiveBtn = document.getElementById("btnArchive");
  if (archiveBtn) {
    archiveBtn.style.display = admin ? "inline-flex" : "none";
    archiveBtn.disabled = !!device.online || !!device.archived;
    archiveBtn.title = device.online ? t("cannotArchiveOnline") : "";
  }
  document.getElementById('editDialog').style.display = 'flex';
}


function closeArchiveDialog() {
  const dialog = document.getElementById("archiveDialog");
  if (dialog) dialog.style.display = "none";
}

function requestArchive() {
  if (!device) return;
  if (device.online) return;
  closeEditDialog();
  const dialog = document.getElementById("archiveDialog");
  if (dialog) dialog.style.display = "flex";
}

async function submitArchive() {
  if (!device || device.online) return;
  await updateDevice(device.id, { archived: true });
  closeArchiveDialog();
  const refreshed = await getDevice(device.id, historyDuration);
  applyDevicePayload(refreshed);
  renderDetail();
}

function closeEditDialog() {
  document.getElementById('editDialog').style.display = 'none';
}

async function saveEdit() {
  const admin = !!(getUser() && getUser().role === "admin");
  const display = displayFromPreset(document.getElementById("editCapacityPreset").value);
  const payload = {
    hidden: document.getElementById("editHidden").checked,
    display,
    apply_display_model: document.getElementById("editCapacityApplyModel").checked
  };
  if (admin) {
    payload.name = document.getElementById('editName').value;
    payload.note = document.getElementById('editNote').value;
  }
  const result = await updateDevice(device.id, payload);
  if (result && result.device && typeof result.device === "object" && !Array.isArray(result.device)) device = result.device;
  renderDetail();
  closeEditDialog();
}

function sortBy(column) {
  if (sortColumn === column) sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
  else {
    sortColumn = column;
    sortDirection = 'asc';
  }
  renderSmartTable();
}

function statusText(status) {
  return { ok: t("ok"), warning: t("warning"), failed: t("failed") }[status] || status;
}

function renderSmartTable() {
  let filtered = smartData.slice();
  filtered.sort((a, b) => {
    const aVal = a[sortColumn];
    const bVal = b[sortColumn];
    const result = String(aVal == null ? "" : aVal).localeCompare(String(bVal == null ? "" : bVal), undefined, { numeric: true, sensitivity: "base" });
    return sortDirection === "asc" ? result : -result;
  });
  document.querySelectorAll('.smart-table th').forEach((th) => {
    const key = th.dataset.sort;
    if (!th.dataset.key) th.dataset.key = th.dataset.sort;
    th.classList.remove('sorted-asc', 'sorted-desc');
    if (key === sortColumn) th.classList.add(sortDirection === 'asc' ? 'sorted-asc' : 'sorted-desc');
    th.onclick = (e) => {
      if (e.target.classList.contains('resizer') || !key) return;
      sortBy(key);
    };
  });
  document.getElementById('smartTableBody').innerHTML = filtered.map((d) => {
    const status = normalizeStatus(d.status);
    return `
    <tr>
      <td><code>${escapeHtml(d.id)}</code></td>
      <td>${escapeHtml(d.name)}</td>
      <td>${escapeHtml(d.transformed)}</td>
      <td>${escapeHtml(d.raw)}</td>
      <td class="threshold-cell ${thresholdCellClass(d)}"><span>${escapeHtml(formatThresholdCell(d))}</span><button class="btn icon-btn" type="button" data-threshold="${escapeAttr(d.id)}" title="${escapeAttr(t("customThreshold"))}">✎</button></td>
      <td class="status-${status}" title="${escapeAttr(failReasonText(d.fail_reasons))}">${escapeHtml(statusText(status))}</td>
      <td class="history-cell"><div class="history-actions">${sparklineSvg(d.history, historyDuration, d)}<button class="btn icon-btn" type="button" data-history="${escapeAttr(d.id)}" title="${escapeAttr(t("historyView"))}">◷</button></div></td>
    </tr>
  `;
  }).join('');
  document.querySelectorAll("[data-history]").forEach((btn) => btn.addEventListener("click", () => openHistory(btn.dataset.history)));
  document.querySelectorAll("[data-threshold]").forEach((btn) => btn.addEventListener("click", () => openThreshold(btn.dataset.threshold)));
  const table = document.querySelector('.smart-table');
  if (table) table.dataset.resizeKey = 'smartTableWidths';
  initColumnResize(table, 'smartTableWidths');
}



init();


function historyPointCount(duration) {
  if (duration === "week") return 7;
  if (duration === "year") return 12;
  return 30;
}

function historyThresholdSpec(attr) {
  if (!attr) return null;
  if (attr.threshold_source === "custom" && attr.custom_spec) return attr.custom_spec;
  return attr.recommended_spec || attr.default_spec || null;
}

function historyDotClass(value, spec) {
  const number = Number(value);
  if (!Number.isFinite(number) || !spec) return "ok";
  const op = String(spec.op || "gte").toLowerCase() === "lte" ? "lte" : "gte";
  const threshold = (raw) => {
    if (raw === null || raw === undefined || raw === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const fail = threshold(spec.fail);
  const warn = threshold(spec.warn);
  const hit = (limit) => {
    if (limit === null) return false;
    return op === "lte" ? number <= limit : number >= limit;
  };
  if (hit(fail)) return "bad";
  if (hit(warn)) return "warn";
  return "ok";
}

function sparklineSvg(points, duration, attr) {
  const width = 108;
  const height = 28;
  const axis = '<line x1="2" y1="' + (height - 3) + '" x2="' + (width - 2) + '" y2="' + (height - 3) + '" stroke="currentColor" stroke-opacity="0.2" />';
  const expected = historyPointCount(duration || "month");
  const usable = (Array.isArray(points) ? points.slice() : [])
    .filter((item) => item && Number.isFinite(Number(item.t)) && Number.isFinite(new Date(Number(item.t)).getTime()))
    .sort((a, b) => Number(a.t) - Number(b.t))
    .slice(-expected);
  if (!usable.length) {
    return '<svg class="sparkline" viewBox="0 0 ' + width + ' ' + height + '">' + axis + '</svg>';
  }
  const valued = usable.filter((item) => item.v !== null && item.v !== undefined && item.v !== "" && Number.isFinite(Number(item.v)));
  const values = valued.map((item) => Number(item.v));
  const hasValues = values.length > 0;
  const min = hasValues ? Math.min(...values) : 0;
  const max = hasValues ? Math.max(...values) : 1;
  const span = max - min || 1;
  const spec = historyThresholdSpec(attr);
  const step = Math.max(1, usable.length - 1);
  const pointX = (index) => 3 + (index / step) * (width - 6);
  const pointY = (item) => {
    if (!item || item.v === null || item.v === undefined || item.v === "" || !Number.isFinite(Number(item.v))) return height - 3;
    return 22 - ((Number(item.v) - min) / span) * 17;
  };
  const coords = valued.map((item, index) => {
    const x = pointX(usable.indexOf(item));
    const y = pointY(item);
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  const dots = usable.map((item, index) => {
    const x = pointX(index);
    const y = pointY(item);
    const valuedPoint = item.v !== null && item.v !== undefined && item.v !== "" && Number.isFinite(Number(item.v));
    const cls = !valuedPoint ? "nodata" : item.interpolated ? "interpolated" : historyDotClass(item.v, spec);
    const tipDate = escapeAttr(historyPointDateText(item, duration));
    const tipValue = escapeAttr(historyPointValueText(item));
    const cx = x.toFixed(1);
    const cy = y.toFixed(1);
    return '<g class="spark-point" data-tip-date="' + tipDate + '" data-tip-value="' + tipValue + '">'
      + '<circle class="spark-dot ' + cls + '" cx="' + cx + '" cy="' + cy + '" r="2.3"></circle></g>';
  }).join("");
  return '<svg class="sparkline" viewBox="0 0 ' + width + ' ' + height + '">' + axis + (coords ? '<polyline points="' + coords + '" />' : '') + dots + '</svg>';
}

function historyPointDateText(point, duration) {
  if (!point || !Number.isFinite(Number(point.t))) return "";
  const date = new Date(Number(point.t));
  if (!Number.isFinite(date.getTime())) return "";
  const tag = typeof localeTag === "function"
    ? localeTag(typeof getLang === "function" ? getLang() : "en_us")
    : "en-US";
  if (duration === "year") {
    return new Intl.DateTimeFormat(tag, { year: "numeric", month: "long" }).format(date);
  }
  return date.toLocaleDateString(tag);
}

function historyPointValueText(point) {
  if (!point || point.interpolated || point.v === null || point.v === undefined || point.v === "") return t("noData");
  const number = Number(point.v);
  return Number.isFinite(number) ? String(number) : t("noData");
}

function ensureSparkTooltip() {
  if (sparkTooltip) return sparkTooltip;
  sparkTooltip = document.createElement("div");
  sparkTooltip.className = "spark-tooltip";
  sparkTooltip.style.display = "none";
  document.body.appendChild(sparkTooltip);
  return sparkTooltip;
}

function hideSparkTooltip() {
  if (sparkTooltip) sparkTooltip.style.display = "none";
}

function showSparkTooltip(pointEl, clientX, clientY) {
  if (!pointEl) return;
  const tooltip = ensureSparkTooltip();
  tooltip.replaceChildren();
  const dateLine = document.createElement("div");
  dateLine.className = "spark-tooltip-date";
  dateLine.textContent = pointEl.dataset.tipDate || "";
  const valueLine = document.createElement("div");
  valueLine.className = "spark-tooltip-value";
  valueLine.textContent = pointEl.dataset.tipValue || t("noData");
  tooltip.appendChild(dateLine);
  tooltip.appendChild(valueLine);
  tooltip.style.display = "block";
  const rect = tooltip.getBoundingClientRect();
  let left = clientX + 12;
  if (left + rect.width > window.innerWidth - 8) left = clientX - rect.width - 12;
  left = Math.max(8, left);
  let top = clientY - rect.height - 10;
  if (top < 8) top = clientY + 14;
  top = Math.min(top, window.innerHeight - rect.height - 8);
  tooltip.style.left = left + "px";
  tooltip.style.top = top + "px";
}

function nearestSparkPoint(svg, clientX, clientY) {
  if (!svg) return null;
  let nearest = null;
  svg.querySelectorAll(".spark-point").forEach((point) => {
    const dot = point.querySelector(".spark-dot");
    if (!dot) return;
    const rect = dot.getBoundingClientRect();
    const dx = clientX - (rect.left + rect.width / 2);
    const dy = clientY - (rect.top + rect.height / 2);
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (!nearest || distance < nearest.distance) nearest = { point, distance };
  });
  return nearest && nearest.distance <= 8 ? nearest.point : null;
}

function sparkPointFromEvent(event) {
  const svg = event.target && event.target.closest ? event.target.closest(".sparkline") : null;
  return nearestSparkPoint(svg, event.clientX, event.clientY);
}

function bindHistoryTooltip() {
  const body = document.getElementById("smartTableBody");
  if (!body || body.dataset.tooltipBound === "1") return;
  body.dataset.tooltipBound = "1";
  body.addEventListener("mouseover", (e) => {
    const point = sparkPointFromEvent(e);
    if (point) showSparkTooltip(point, e.clientX, e.clientY);
  });
  body.addEventListener("mousemove", (e) => {
    const point = sparkPointFromEvent(e);
    if (point) showSparkTooltip(point, e.clientX, e.clientY);
    else hideSparkTooltip();
  });
  body.addEventListener("mouseout", (e) => {
    const from = e.target && e.target.closest ? e.target.closest(".sparkline") : null;
    const to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest(".sparkline") : null;
    if (from && (!to || to !== from)) hideSparkTooltip();
  });
  window.addEventListener("scroll", hideSparkTooltip, true);
}

let historyAttrId = "";
let thresholdAttr = null;

function toLocalInput(ms) {
  const date = new Date(Number(ms) || 0);
  const pad = (n) => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

function fromLocalInput(value, fallback) {
  if (!value) return fallback;
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? fallback : ts;
}

function refreshHistoryLocale() {
  const dialog = document.getElementById("historyDialog");
  if (!dialog || dialog.style.display === "none" || !historyAttrId) return;
  const attr = smartData.find((item) => item.id === historyAttrId);
  document.getElementById("historyTitle").textContent = t("historyView") + " · " + (attr ? attr.name : historyAttrId);
}

function openHistory(attrId) {
  historyAttrId = attrId;
  const attr = smartData.find((item) => item.id === attrId);
  document.getElementById("historyTitle").textContent = t("historyView") + " · " + (attr ? attr.name : attrId);
  document.getElementById("historyStart").value = toLocalInput(0);
  document.getElementById("historyEnd").value = toLocalInput(Date.now());
  document.getElementById("historyDialog").style.display = "flex";
  reloadHistoryPopup();
}

async function reloadHistoryPopup() {
  if (!historyAttrId || !device) return;
  const limit = document.getElementById("historyPopupLimit").value;
  const options = {
    limit,
    start: fromLocalInput(document.getElementById("historyStart").value, 0),
    end: fromLocalInput(document.getElementById("historyEnd").value, Date.now())
  };
  const result = await getMetricHistory(device.id, historyAttrId, options);
  const payload = result && typeof result === "object" ? result : {};
  const rows = Array.isArray(payload.points) ? payload.points : [];
  const returned = Number.isFinite(Number(payload.returned)) ? Number(payload.returned) : rows.length;
  const total = Number.isFinite(Number(payload.total)) ? Number(payload.total) : rows.length;
  document.getElementById("historyCount").textContent = t("historyReturned", { n: returned, total: total }) + " · " + t("historyQueried");
  const body = document.getElementById("historyTableBody");
  const wrap = body.closest(".table-wrap");
  body.innerHTML = rows.length ? rows.map((item) => {
    const date = new Date(Number(item && item.t));
    const stamp = Number.isFinite(date.getTime()) ? date.toLocaleString() : "-";
    return "<tr><td>" + escapeHtml(stamp) + "</td><td>" + escapeHtml(item && item.v) + "</td></tr>";
  }).join("") : "<tr><td colspan=\"2\">" + t("noHistory") + "</td></tr>";
  [body, wrap].forEach((el) => {
    if (!el) return;
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  });
  const count = document.getElementById("historyCount");
  count.classList.remove("flash");
  void count.offsetWidth;
  count.classList.add("flash");
}

function openThreshold(attrId) {
  const user = getUser();
  thresholdAttr = smartData.find((item) => item.id === attrId);
  if (!thresholdAttr) return;
  document.getElementById("thresholdAttrName").textContent = thresholdAttr.name + " (" + thresholdAttr.id + ")";
  document.getElementById("thresholdDefaultText").textContent = recommendedText(thresholdAttr.recommended_spec);
  const source = thresholdAttr.threshold_source === "custom" ? "custom" : "disabled";
  const radio = document.querySelector('input[name="thresholdMode"][value="' + source + '"]');
  if (radio) radio.checked = true;
  const spec = source === "custom" && thresholdAttr.custom_spec ? thresholdAttr.custom_spec : (thresholdAttr.recommended_spec || {});
  document.getElementById("thresholdOp").value = spec.op === "lte" ? "lte" : "gte";
  document.getElementById("thresholdWarn").value = spec.warn == null ? "" : spec.warn;
  document.getElementById("thresholdFail").value = spec.fail == null ? "" : spec.fail;
  const canChange = !!(user && user.role === "admin");
  document.getElementById("applyModelRow").style.display = canChange ? "block" : "none";
  document.getElementById("btnSaveThreshold").style.display = canChange ? "inline-block" : "none";
  document.querySelectorAll('input[name="thresholdMode"]').forEach((el) => { el.disabled = !canChange; });
  const customBox = document.getElementById("thresholdCustomFields");
  if (customBox) customBox.classList.toggle("is-disabled", !canChange || document.querySelector('input[name="thresholdMode"]:checked').value !== "custom");
  showThresholdError("");
  syncThresholdInputs();
  document.getElementById("thresholdDialog").style.display = "flex";
}

function syncThresholdInputs() {
  const user = getUser();
  const canChange = !!(user && user.role === "admin");
  const custom = document.querySelector('input[name="thresholdMode"]:checked').value === "custom";
  const editable = canChange && custom;
  document.getElementById("thresholdOp").disabled = !editable;
  document.getElementById("thresholdWarn").disabled = !editable;
  document.getElementById("thresholdFail").disabled = !editable;
  const box = document.getElementById("thresholdCustomFields");
  if (box) box.classList.toggle("is-disabled", !editable);
}

function parseThresholdNumber(value) {
  if (value === "" || value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function validateThresholdInputs(mode, op, warn, fail) {
  if (mode !== "custom") return "";
  if (warn == null && fail == null) return t("thresholdBothEmpty");
  if (warn != null && fail != null) {
    if (op === "lte" && !(warn > fail)) return t("thresholdOrderLte");
    if (op !== "lte" && !(warn < fail)) return t("thresholdOrderGte");
  }
  return "";
}

function showThresholdError(message) {
  const el = document.getElementById("thresholdError");
  if (!el) return;
  el.textContent = message || "";
  el.style.display = message ? "block" : "none";
}

async function saveThresholdDialog() {
  if (!thresholdAttr || !device) return;
  const user = getUser();
  if (!user || user.role !== "admin") return;
  const mode = document.querySelector('input[name="thresholdMode"]:checked').value;
  const op = document.getElementById("thresholdOp").value;
  const warn = parseThresholdNumber(document.getElementById("thresholdWarn").value);
  const fail = parseThresholdNumber(document.getElementById("thresholdFail").value);
  const error = validateThresholdInputs(mode, op, warn, fail);
  if (error) {
    showThresholdError(error);
    return;
  }
  showThresholdError("");
  await saveThreshold({
    device_id: device.id,
    attr_id: thresholdAttr.id,
    model: device.model == null ? "" : String(device.model),
    mode,
    op,
    warn,
    fail,
    critical: !!(thresholdAttr.recommended_spec && thresholdAttr.recommended_spec.critical),
    apply_model: document.getElementById("thresholdApplyModel").checked
  });
  document.getElementById("thresholdDialog").style.display = "none";
  const refreshed = await getDevice(device.id, historyDuration);
  applyDevicePayload(refreshed);
  renderDetail();
}

function opLabel(op) {
  return op === "lte" ? t("opLte") : t("opGte");
}

function formatSpec(spec) {
  spec = spec || {};
  const fail = spec.fail == null || spec.fail === "" ? "-" : spec.fail;
  const warn = spec.warn == null || spec.warn === "" ? "-" : spec.warn;
  return opLabel(spec.op) + " / " + t("warnAt") + " " + warn + " / " + t("failAt") + " " + fail;
}

function recommendedText(spec) {
  if (!spec || (spec.fail == null || spec.fail === "") && (spec.warn == null || spec.warn === "")) {
    return t("recommendedNone");
  }
  return t("recommendedValue") + ": " + formatSpec(spec) + " (" + sourceLabel(spec.source) + ")";
}

function sourceLabel(source) {
  if (source === "backblaze") return t("sourceBackblaze");
  if (source === "smart") return t("sourceSmart");
  return t("sourceNone");
}

function thresholdCellClass(item) {
  if (item.recommended_spec && item.threshold_source !== "custom") return "threshold-recommended";
  return "";
}

function failReasonText(reasons) {
  const labels = {
    smart_overall: t("failReasonSmartOverall"),
    smart_firmware: t("failReasonSmart"),
    custom_threshold: t("failReasonCustom"),
    smart_past: t("failReasonSmartPast")
  };
  return (Array.isArray(reasons) ? reasons : []).map((item) => labels[item] || item).join(" / ");
}

function formatThresholdCell(item) {
  if (item.threshold_source !== "custom") return t("useDisabled");
  const spec = item.custom_spec || {};
  if ((spec.fail == null || spec.fail === "") && (spec.warn == null || spec.warn === "")) return t("useDisabled");
  const fail = spec.fail == null || spec.fail === "" ? "-" : spec.fail;
  const warn = spec.warn == null || spec.warn === "" ? "-" : spec.warn;
  return opLabel(spec.op) + " " + warn + "/" + fail;
}
