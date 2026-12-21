let listDevices = [];
let listSummary = null;
let confirmAction = null;
let listSortKey = "name";
let listSortDir = "asc";

function pageKind() {
  return (document.body && document.body.dataset.page) || "";
}

function listResizeKey() {
  const page = pageKind();
  if (page === "hidden") return "hiddenTableWidths";
  if (page === "archived") return "archivedTableWidths";
  return "dataTableWidths";
}

function showToast(message, type) {
  const toast = document.getElementById("settingsToast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = "settings-toast " + (type || "ok");
  toast.style.display = "block";
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { toast.style.display = "none"; }, 1800);
}

function openConfirm(title, message, action) {
  document.getElementById("confirmTitle").textContent = title;
  document.getElementById("confirmMessage").textContent = message;
  confirmAction = action;
  document.getElementById("confirmDialog").style.display = "flex";
}

function closeConfirm() {
  confirmAction = null;
  document.getElementById("confirmDialog").style.display = "none";
}

async function runConfirm() {
  const action = confirmAction;
  closeConfirm();
  if (typeof action === "function") await action();
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + " B";
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = n;
  let unit = "B";
  for (const item of units) {
    value = value / 1024;
    unit = item;
    if (value < 1024) break;
  }
  const digits = value >= 10 ? 1 : 2;
  return value.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1") + " " + unit;
}

function goBack() {
  const page = pageKind();
  if (page === "hidden") {
    window.location.href = "personal.html";
    return;
  }
  window.location.href = "system.html";
}

function filteredDevices() {
  const page = pageKind();
  if (page === "hidden") return listDevices.filter((item) => item.hidden);
  if (page === "archived") return listDevices.filter((item) => item.archived);
  return listDevices;
}

function metricStats(device) {
  const map = listSummary && listSummary.device_metrics && typeof listSummary.device_metrics === "object" && !Array.isArray(listSummary.device_metrics)
    ? listSummary.device_metrics
    : {};
  return map[device.id] || { samples: 0, bytes: 0 };
}

function listValue(device, key) {
  if (key === "name") return device.name || device.model || "";
  if (key === "model") return device.model || "";
  if (key === "serial") return device.serial || "";
  if (key === "capacity") return Number(device.capacity) || 0;
  if (key === "uuid") return device.id || "";
  if (key === "samples") return Number(metricStats(device).samples) || 0;
  if (key === "dataSize") return Number(metricStats(device).bytes) || 0;
  return "";
}

function compareList(a, b) {
  const loc = typeof localeTag === "function" ? localeTag(getLang()) : "en-US";
  const av = listValue(a, listSortKey);
  const bv = listValue(b, listSortKey);
  let result;
  if (typeof av === "number" && typeof bv === "number") result = av - bv;
  else result = String(av).localeCompare(String(bv), loc, { numeric: true, sensitivity: "base" });
  return listSortDir === "asc" ? result : -result;
}

function sortedDevices() {
  return filteredDevices().slice().sort(compareList);
}

function renderDataSummary() {
  const box = document.getElementById("dataSummary");
  if (!box) return;
  const summary = listSummary || {};
  const db = summary.database && typeof summary.database === "object" && !Array.isArray(summary.database) ? summary.database : {};
  box.innerHTML =
    "<div class=\"form-row\"><label>" + t("diskCount") + "</label><div class=\"value\">" + escapeHtml(summary.devices || 0) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("onlineCount") + "</label><div class=\"value\">" + escapeHtml(summary.online || 0) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("archivedCount") + "</label><div class=\"value\">" + escapeHtml(summary.archived || 0) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("dbSize") + "</label><div class=\"value\">" + escapeHtml(formatBytes(db.bytes)) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("sampleCount") + "</label><div class=\"value\">" + escapeHtml(db.samples || 0) + "</div></div>";
}

function columnCount() {
  const page = pageKind();
  if (page === "hidden") return 6;
  if (page === "archived") return 7;
  return 9;
}

function bindListSort() {
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    const key = th.dataset.sort;
    th.classList.toggle("sorted-asc", listSortKey === key && listSortDir === "asc");
    th.classList.toggle("sorted-desc", listSortKey === key && listSortDir === "desc");
    th.onclick = (e) => {
      if (e.target.classList.contains("resizer") || !key) return;
      if (listSortKey === key) listSortDir = listSortDir === "asc" ? "desc" : "asc";
      else {
        listSortKey = key;
        listSortDir = "asc";
      }
      renderDeviceList();
    };
  });
}

function renderDeviceList() {
  const body = document.getElementById("deviceListBody");
  if (!body) return;
  const page = pageKind();
  const hint = document.getElementById("listHint");
  if (hint) {
    if (page === "hidden") hint.textContent = t("hiddenHint");
    else if (page === "archived") hint.textContent = t("archivedHint");
    else hint.textContent = t("dataHint");
  }
  const rows = sortedDevices();
  if (!rows.length) {
    body.innerHTML = "<tr><td colspan=\"" + columnCount() + "\" class=\"muted\">" + t("emptyList") + "</td></tr>";
    bindListSort();
    const table = document.querySelector(".table-wrap");
    if (table) initColumnResize(table, listResizeKey());
    return;
  }
  body.innerHTML = rows.map((device) => {
    const name = device.name || device.model || "-";
    const stats = metricStats(device);
    const extra = page === "hidden" ? "" : (
      page === "archived"
        ? ("<td><button class=\"btn btn-sm btn-danger\" type=\"button\" data-purge=\"" + escapeAttr(device.id) + "\">" + t("deleteData") + "</button></td>")
        : (
          "<td>" + escapeHtml(stats.samples || 0) + "</td>" +
          "<td>" + escapeHtml(formatBytes(stats.bytes)) + "</td>" +
          "<td><button class=\"btn btn-sm btn-danger\" type=\"button\" data-clear=\"" + escapeAttr(device.id) + "\">" + t("clearHistory") + "</button></td>"
        )
    );
    const capacity = formatCapacity(device.capacity, device);
    return "<tr>" +
      "<td title=\"" + escapeHtml(name) + "\">" + escapeHtml(name) + "</td>" +
      "<td title=\"" + escapeHtml(device.model || "-") + "\">" + escapeHtml(device.model || "-") + "</td>" +
      "<td title=\"" + escapeHtml(device.serial || "-") + "\">" + escapeHtml(device.serial || "-") + "</td>" +
      "<td title=\"" + escapeHtml(capacity) + "\">" + escapeHtml(capacity) + "</td>" +
      "<td class=\"mono\" title=\"" + escapeHtml(device.id || "-") + "\">" + escapeHtml(device.id || "-") + "</td>" +
      extra +
      "<td><a class=\"btn btn-sm\" href=\"detail.html?id=" + encodeURIComponent(device.id) + "\">" + t("openDetail") + "</a></td>" +
      "</tr>";
  }).join("");
  body.querySelectorAll("[data-purge]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-purge");
      const device = listDevices.find((item) => item.id === id) || {};
      openConfirm(t("deleteData"), t("deleteDataHint", { name: device.name || device.model || id }), async () => {
        await deleteDeviceData(id);
        showToast(t("dataDeleted"));
        await reloadList();
      });
    });
  });
  body.querySelectorAll("[data-clear]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-clear");
      const device = listDevices.find((item) => item.id === id) || {};
      openConfirm(t("clearHistory"), t("clearHistoryHint", { name: device.name || device.model || id }), async () => {
        await clearDeviceHistory(id);
        showToast(t("historyCleared"));
        await reloadList();
      });
    });
  });
  bindListSort();
  const table = document.querySelector(".table-wrap");
  if (table) initColumnResize(table, listResizeKey());
}

async function reloadList() {
  const result = await getDevices();
  listDevices = (result && Array.isArray(result.devices) ? result.devices : []).filter((device) => device && typeof device === "object");
  if (pageKind() !== "hidden") {
    try { listSummary = await getDataSummary(); }
    catch (err) { listSummary = null; }
  }
  renderDataSummary();
  renderDeviceList();
}

async function initListPage() {
  await ensureI18n();
  const user = await requireUser();
  if (!user) return;
  if (typeof setupNav === "function") setupNav(user);
  const page = pageKind();
  if ((page === "archived" || page === "data") && user.role !== "admin") {
    window.location.replace("personal.html");
    return;
  }
  document.getElementById("btnBack").addEventListener("click", goBack);
  document.getElementById("btnConfirmCancel").addEventListener("click", closeConfirm);
  document.getElementById("btnConfirmOk").addEventListener("click", runConfirm);
  await reloadList();
}

if (["hidden", "archived", "data"].includes(pageKind())) initListPage();
