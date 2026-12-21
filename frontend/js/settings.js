async function getUserOrRedirect() {
  return requireUser();
}

function setupChrome(user) {
  setupNav(user);
}

function showToast(message, type = 'ok') {
  const toast = document.getElementById('settingsToast');
  toast.textContent = message;
  toast.className = `settings-toast ${type}`;
  toast.style.display = 'block';
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.style.display = 'none';
  }, 1800);
}

async function initPersonalPage() {
  await ensureI18n();
  const user = await getUserOrRedirect();
  if (!user) return;
  setupChrome(user);
  loadPersonalSettings();
  const stripeToggle = document.getElementById('chkCardStripe');
  if (stripeToggle) stripeToggle.addEventListener('change', syncStripeControls);
  document.getElementById('btnSavePersonal').addEventListener('click', savePersonalSettings);
}

function syncStripeControls() {
  const enabled = document.getElementById('chkCardStripe');
  const row = document.getElementById('cardStripeRow');
  const select = document.getElementById('selectCardStripe');
  if (!enabled || !row || !select) return;
  const on = enabled.checked;
  row.classList.toggle('is-locked', !on);
  select.disabled = !on;
}

function loadPersonalSettings() {
  ensureI18n().then(() => { document.getElementById('selectLang').value = getLang(); populateLangSelects(); });
  document.getElementById('selectAutoRefresh').value = prefGet('autoRefresh') || '0';
  document.getElementById('selectTheme').value = prefGet('theme') || 'system';
  document.getElementById('selectCorners').value = prefGet('corners') || 'sharp';
  document.getElementById('chkStatusMark').checked = prefGet('statusMark') !== 'false';
  document.getElementById('chkCardStripe').checked = prefGet('cardStripeEnabled') !== 'false';
  document.getElementById('selectCardStripe').value = prefGet('cardStripe') || 'top';
  syncStripeControls();
  document.getElementById('selectView').value = prefGet('viewMode') || 'cards';
  document.getElementById('selectSort').value = prefGet('sortMode') || 'custom';
  document.getElementById('chkGroupByArray').checked = prefGet('groupByArray') !== 'false';
  document.getElementById('chkGroupByDevice').checked = prefGet('showDevices') !== 'false';
  document.getElementById('chkShowDeviceAddress').checked = prefGet('showDeviceAddress') !== 'false';
  const topologyMode = prefGet('showArrayTopology') || 'all';
  document.getElementById('selectArrayTopology').value = ['none', 'data', 'all'].includes(topologyMode) ? topologyMode : 'all';
  const cardColumnsPref = prefGet('cardColumns');
  document.getElementById('selectColumns').value = ['auto', '2', '3', '4', '5'].includes(cardColumnsPref) ? cardColumnsPref : 'auto';
  document.getElementById('selectUpdateFormat').value = prefGet('updateFormat') || 'absolute';

  const cardFields = parseJsonObjectPref('cardFields', {"status":true,"capacity":true,"temp":true,"group":false,"serial":true,"path":false,"model":true,"update":true,"note":true});
  document.getElementById('cardShowStatus').checked = !!cardFields.status;
  document.getElementById('cardShowCapacity').checked = !!cardFields.capacity;
  document.getElementById('cardShowTemp').checked = !!cardFields.temp;
  document.getElementById('cardShowGroup').checked = !!cardFields.group;
  document.getElementById('cardShowModel').checked = cardFields.model !== false;
  document.getElementById('cardShowSerial').checked = !!cardFields.serial;
  document.getElementById('cardShowPath').checked = !!cardFields.path;
  document.getElementById('cardShowUpdate').checked = !!cardFields.update;
  document.getElementById('cardShowNote').checked = !!cardFields.note;

  const tableFields = parseJsonObjectPref('tableFields', {"status":true,"capacity":true,"temp":true,"group":false,"serial":true,"path":false,"model":true,"update":false,"note":true});
  document.getElementById('tableShowStatus').checked = !!tableFields.status;
  document.getElementById('tableShowCapacity').checked = !!tableFields.capacity;
  document.getElementById('tableShowTemp').checked = !!tableFields.temp;
  document.getElementById('tableShowGroup').checked = !!tableFields.group;
  document.getElementById('tableShowModel').checked = !!tableFields.model;
  document.getElementById('tableShowSerial').checked = !!tableFields.serial;
  document.getElementById('tableShowPath').checked = !!tableFields.path;
  document.getElementById('tableShowUpdate').checked = !!tableFields.update;
  document.getElementById('tableShowNote').checked = !!tableFields.note;
}

async function savePersonalSettings() {
  setLang(document.getElementById('selectLang').value);
  prefSet('autoRefresh', document.getElementById('selectAutoRefresh').value);
  prefSet('theme', document.getElementById('selectTheme').value);
  prefSet('corners', document.getElementById('selectCorners').value);
  prefSet('statusMark', document.getElementById('chkStatusMark').checked ? 'true' : 'false');
  prefSet('cardStripeEnabled', document.getElementById('chkCardStripe').checked ? 'true' : 'false');
  prefSet('cardStripe', document.getElementById('selectCardStripe').value);
  applyCornerTheme();
  prefSet('viewMode', document.getElementById('selectView').value);
  prefSet('sortMode', document.getElementById('selectSort').value);
  prefSet('groupByArray', document.getElementById('chkGroupByArray').checked);
  prefSet('showDevices', document.getElementById('chkGroupByDevice').checked);
  prefSet('showDeviceAddress', document.getElementById('chkShowDeviceAddress').checked);
  prefSet('showArrayTopology', document.getElementById('selectArrayTopology').value || 'all');
  prefSet('cardColumns', document.getElementById('selectColumns').value);
  prefSet('updateFormat', document.getElementById('selectUpdateFormat').value);
  prefSet('cardFields', JSON.stringify({
    status: document.getElementById('cardShowStatus').checked,
    capacity: document.getElementById('cardShowCapacity').checked,
    temp: document.getElementById('cardShowTemp').checked,
    group: document.getElementById('cardShowGroup').checked,
    serial: document.getElementById('cardShowSerial').checked,
    path: document.getElementById('cardShowPath').checked,
    model: document.getElementById('cardShowModel').checked,
    update: document.getElementById('cardShowUpdate').checked,
    note: document.getElementById('cardShowNote').checked
  }));
  prefSet('tableFields', JSON.stringify({
    status: document.getElementById('tableShowStatus').checked,
    capacity: document.getElementById('tableShowCapacity').checked,
    temp: document.getElementById('tableShowTemp').checked,
    group: document.getElementById('tableShowGroup').checked,
    serial: document.getElementById('tableShowSerial').checked,
    path: document.getElementById('tableShowPath').checked,
    model: document.getElementById('tableShowModel').checked,
    update: document.getElementById('tableShowUpdate').checked,
    note: document.getElementById('tableShowNote').checked
  }));
  setTheme(document.getElementById('selectTheme').value);
  const loc = (typeof locales !== "undefined" ? locales : []).find((item) => item.code === getLang());
  if (loc) messages = loc.messages || messages;
  if (typeof applyLocale === "function") applyLocale();
  else applyStaticI18n();
  applyCornerTheme();
  if (typeof flushUserUiSave === "function") {
    await flushUserUiSave();
  } else if (typeof saveUserPrefs === "function") {
    await saveUserPrefs({ ui: collectLocalUi() });
  }
  showToast(t('personalSaved'));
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

async function fillDataSummary() {
  const box = document.getElementById("dataSummaryBox");
  if (!box) return;
  try {
    const summary = (await getDataSummary()) || {};
    const db = summary.database || {};
    box.innerHTML =
      "<div class=\"form-row\"><label>" + t("diskCount") + "</label><div class=\"value\">" + escapeHtml(summary.devices || 0) + "</div></div>" +
      "<div class=\"form-row\"><label>" + t("onlineCount") + "</label><div class=\"value\">" + escapeHtml(summary.online || 0) + "</div></div>" +
      "<div class=\"form-row\"><label>" + t("archivedCount") + "</label><div class=\"value\">" + escapeHtml(summary.archived || 0) + "</div></div>" +
      "<div class=\"form-row\"><label>" + t("dbSize") + "</label><div class=\"value\">" + escapeHtml(formatBytes(db.bytes)) + "</div></div>" +
      "<div class=\"form-row\"><label>" + t("sampleCount") + "</label><div class=\"value\">" + escapeHtml(db.samples || 0) + "</div></div>";
  } catch (err) {
    box.textContent = t("loadFailed");
  }
}

let systemConfig = null;
let userDialogMode = 'create';
let editingUsername = '';

async function initSystemPage() {
  await ensureI18n();
  const user = await getUserOrRedirect();
  if (!user) return;
  if (user.role !== 'admin') {
    window.location.replace('personal.html');
    return;
  }
  setupChrome(user);
  systemConfig = await getSystemConfig();
  renderUsers();
  fillAuth();
  renderBackends();
  fillCollector();
  startCollectorWatch();
  fillSmtp();
  await fillDataSummary();
  fillRetention();
  renderRules();
  await renderMails();
  document.getElementById('btnAddUser').addEventListener('click', () => openUserDialog('create'));
  document.getElementById('btnAddRule').addEventListener('click', () => { window.location.href = 'mail-rule.html'; });
  document.getElementById('btnSendTestMail').addEventListener('click', sendTestMail);
  document.getElementById('btnSaveCollector').addEventListener('click', saveCollector);
  document.getElementById('collectorScheduleMode').addEventListener('change', syncCollectorScheduleFields);
  const collectorIntervalInput = document.getElementById('collectorInterval');
  if (collectorIntervalInput) {
    collectorIntervalInput.addEventListener('input', syncCollectorIntervalHint);
    collectorIntervalInput.addEventListener('change', syncCollectorIntervalHint);
  }
  document.getElementById('btnManualNextRun').addEventListener('click', toggleManualNextRun);
  document.getElementById('btnCancelManualTime').addEventListener('click', closeManualTimeDialog);
  document.getElementById('btnSaveManualTime').addEventListener('click', saveManualNextTime);
  const btnAddBackend = document.getElementById('btnAddBackend');
  if (btnAddBackend) btnAddBackend.addEventListener('click', addBackendRow);
  const btnSaveBackends = document.getElementById('btnSaveBackends');
  if (btnSaveBackends) btnSaveBackends.addEventListener('click', saveBackends);
  const btnSaveRetention = document.getElementById('btnSaveRetention');
  if (btnSaveRetention) btnSaveRetention.addEventListener('click', saveRetention);
  document.getElementById('btnCollectNow').addEventListener('click', runCollectNow);
  const btnStopCollect = document.getElementById('btnStopCollect');
  if (btnStopCollect) btnStopCollect.addEventListener('click', runStopCollect);
  const btnSaveAuth = document.getElementById('btnSaveAuth');
  if (btnSaveAuth) btnSaveAuth.addEventListener('click', saveAuth);
  document.getElementById('btnSaveSmtp').addEventListener('click', saveSmtp);
  document.getElementById('userDialogForm').addEventListener('submit', submitUserDialog);
  document.getElementById('btnCancelUser').addEventListener('click', closeUserDialog);
  document.getElementById('btnRefreshMails').addEventListener('click', renderMails);
  document.getElementById('btnDeleteMails').addEventListener('click', confirmDeleteMails);
  document.getElementById('mailSelectAll').addEventListener('change', toggleMailSelectAll);
  const togglePwd = document.getElementById('btnToggleSmtpPassword');
  const smtpPassword = document.getElementById('smtpPassword');
  if (togglePwd && smtpPassword) {
    const icons = {
      hide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
      show: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 10.6A3 3 0 0 0 13.4 13.4"/><path d="M9.9 5.1A10.8 10.8 0 0 1 12 5c6 0 10 7 10 7a17.5 17.5 0 0 1-3.2 3.9"/><path d="M6.1 6.1C3.8 7.8 2 12 2 12s4 7 10 7c1.4 0 2.7-.3 3.9-.8"/></svg>'
    };
    const syncPwdToggle = () => {
      const hidden = togglePwd.dataset.hidden !== '0';
      smtpPassword.classList.toggle('is-masked', hidden);
      togglePwd.innerHTML = hidden ? icons.hide : icons.show;
    };
    smtpPassword.setAttribute('autocomplete', 'off');
    smtpPassword.setAttribute('data-lpignore', 'true');
    smtpPassword.setAttribute('data-1p-ignore', 'true');
    syncPwdToggle();
    togglePwd.addEventListener('click', () => {
      togglePwd.dataset.hidden = togglePwd.dataset.hidden === '0' ? '1' : '0';
      syncPwdToggle();
    });
  }
  [
    ["tokenTtl", 60, 31536000, 604800],
    ["collectorTimeout", 1, 600, 30],
    ["collectorRetryCount", 0, 10, 3],
    ["collectorRetryInterval", 1, 86400, 5],
    ["smtpMinInterval", 1, 86400, 60],
    ["smtpRetryCount", 0, 10, 3],
    ["smtpRetryInterval", 1, 86400, 5],
    ["retentionDurationDays", 1, 36500, 400],
    ["retentionMaxSamplesDevice", 1, 10000000, 100000],
    ["retentionMaxSamplesTotal", 1, 100000000, 1000000],
    ["retentionMaxMbDevice", 1, 1000000, 256],
    ["retentionMaxMbTotal", 1, 1000000, 1024]
  ].forEach((item) => {
    const el = document.getElementById(item[0]);
    if (!el) return;
    el.addEventListener("change", () => readIntField(item[0], item[1], item[2], item[3]));
  });
  document.getElementById('btnCloseMailDetail').addEventListener('click', closeMailDetail);
  document.getElementById('btnConfirmCancel').addEventListener('click', closeConfirmDialog);
  document.getElementById('btnConfirmOk').addEventListener('click', runConfirmDialog);
}

function renderUsers() {
  const rows = [];
  const admin = systemConfig.admin;
  rows.push(`
    <tr>
      <td>${escapeHtml(admin.username)}</td>
      <td>${t("admin")}</td>
      <td><button class="btn btn-sm" type="button" data-edit-admin>${t("edit")}</button></td>
    </tr>
  `);
  (systemConfig.readonly_users || []).forEach((item) => {
    rows.push(`
      <tr>
        <td>${escapeHtml(item.username)}</td>
        <td>${t("readonly")}</td>
        <td>
          <button class="btn btn-sm" type="button" data-edit-user="${escapeAttr(item.username)}">${t("edit")}</button>
          <button class="btn btn-sm" type="button" data-delete-user="${escapeAttr(item.username)}">${t("delete")}</button>
        </td>
      </tr>
    `);
  });
  document.getElementById('userTableBody').innerHTML = rows.join('');
  document.querySelector('[data-edit-admin]').addEventListener('click', () => openUserDialog('admin'));
  document.querySelectorAll('[data-edit-user]').forEach((btn) => {
    btn.addEventListener('click', () => openUserDialog('edit', btn.dataset.editUser));
  });
  document.querySelectorAll('[data-delete-user]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDeleteUser(btn.dataset.deleteUser));
  });
}

function fillAuth() {
  const auth = (systemConfig && systemConfig.auth) || {};
  const el = document.getElementById("tokenTtl");
  if (el) el.value = auth.token_ttl_seconds || 604800;
}

async function saveAuth() {
  systemConfig.auth = {
    token_ttl_seconds: readIntField("tokenTtl", 60, 31536000, 604800)
  };
  systemConfig = await saveSystemConfig(systemConfig);
  fillAuth();
  showToast(t("authSaved"));
}


function syncRetentionControls() {
  const pairs = [
    ["retentionEnableDuration", "retentionDurationDays"],
    ["retentionEnableSamplesDevice", "retentionMaxSamplesDevice"],
    ["retentionEnableSamplesTotal", "retentionMaxSamplesTotal"],
    ["retentionEnableSizeDevice", "retentionMaxMbDevice"],
    ["retentionEnableSizeTotal", "retentionMaxMbTotal"]
  ];
  pairs.forEach((item) => {
    const chk = document.getElementById(item[0]);
    const input = document.getElementById(item[1]);
    if (!chk || !input) return;
    const on = chk.checked;
    input.disabled = !on;
    input.classList.toggle("is-locked", !on);
  });
}

function fillRetention() {
  const retention = (systemConfig && systemConfig.retention) || {};
  const duration = document.getElementById("retentionEnableDuration");
  if (!duration) return;
  duration.checked = !!retention.enable_duration;
  document.getElementById("retentionEnableSamplesDevice").checked = !!retention.enable_samples_device;
  document.getElementById("retentionEnableSamplesTotal").checked = !!retention.enable_samples_total;
  document.getElementById("retentionEnableSizeDevice").checked = !!retention.enable_size_device;
  document.getElementById("retentionEnableSizeTotal").checked = !!retention.enable_size_total;
  document.getElementById("retentionDurationDays").value = retention.duration_days || 400;
  document.getElementById("retentionMaxSamplesDevice").value = retention.max_samples_device || 100000;
  document.getElementById("retentionMaxSamplesTotal").value = retention.max_samples_total || 1000000;
  document.getElementById("retentionMaxMbDevice").value = retention.max_mb_device || 256;
  document.getElementById("retentionMaxMbTotal").value = retention.max_mb_total || 1024;
  [
    "retentionEnableDuration",
    "retentionEnableSamplesDevice",
    "retentionEnableSamplesTotal",
    "retentionEnableSizeDevice",
    "retentionEnableSizeTotal"
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el && el.dataset.bound !== "1") {
      el.dataset.bound = "1";
      el.addEventListener("change", syncRetentionControls);
    }
  });
  syncRetentionControls();
}

async function saveRetention() {
  systemConfig.retention = {
    enable_duration: document.getElementById("retentionEnableDuration").checked,
    duration_days: readIntField("retentionDurationDays", 1, 36500, 400),
    enable_samples_device: document.getElementById("retentionEnableSamplesDevice").checked,
    max_samples_device: readIntField("retentionMaxSamplesDevice", 1, 10000000, 100000),
    enable_samples_total: document.getElementById("retentionEnableSamplesTotal").checked,
    max_samples_total: readIntField("retentionMaxSamplesTotal", 1, 100000000, 1000000),
    enable_size_device: document.getElementById("retentionEnableSizeDevice").checked,
    max_mb_device: readIntField("retentionMaxMbDevice", 1, 1000000, 256),
    enable_size_total: document.getElementById("retentionEnableSizeTotal").checked,
    max_mb_total: readIntField("retentionMaxMbTotal", 1, 1000000, 1024)
  };
  systemConfig = await saveSystemConfig(systemConfig);
  fillRetention();
  await fillDataSummary();
  showToast(t("retentionSaved"));
}

function backendStatusLine(entry) {
  if (!entry) return '<span class="backend-reach unknown">-</span>';
  if (entry.enabled === false) return '<span class="backend-reach disabled">' + escapeHtml(t("backendDisabled")) + '</span>';
  if (entry.ok && entry.last_success) {
    return '<span class="backend-reach ok">' + escapeHtml(t("backendOkCount", { n: entry.device_count || 0 })) + '</span>'
      + '<div class="muted">' + escapeHtml(formatTimestamp(entry.last_success)) + '</div>';
  }
  if (entry.error) return '<span class="backend-reach error">' + escapeHtml(backendErrorLabel(entry.error)) + '</span>';
  return '<span class="backend-reach unknown">' + escapeHtml(t("backendNever")) + '</span>';
}

function backendErrorLabel(error) {
  const text = String(error || "");
  if (text.startsWith("unauthorized") || text.startsWith("http 401") || text.startsWith("http 403")) return t("backendErrAuth");
  if (text.startsWith("no address")) return t("backendErrNoAddress");
  if (text.startsWith("invalid address") || text.startsWith("invalid request")) return t("backendErrInvalidAddress");
  if (text.startsWith("collector not ready") || text.startsWith("http 503")) return t("backendErrNotReady");
  if (text.startsWith("unreachable")) return t("backendErrUnreachable");
  if (text.startsWith("timeout")) return t("backendErrTimeout");
  if (text.startsWith("bad json") || text.startsWith("no devices")) return t("backendErrBadReport");
  if (text.startsWith("local collector failed")) return t("backendErrLocal");
  return text || t("backendErrUnknown");
}

function backendRows() {
  return (systemConfig && Array.isArray(systemConfig.backends)) ? systemConfig.backends : [];
}

function renderBackends() {
  const body = document.getElementById('backendTableBody');
  if (!body) return;
  const statusById = {};
  const statuses = systemConfig && Array.isArray(systemConfig.backend_status) ? systemConfig.backend_status : [];
  statuses.forEach((item) => { if (item && item.id) statusById[item.id] = item; });
  const rows = backendRows();
  if (!rows.length) {
    body.innerHTML = '<tr class="empty-row"><td colspan="6" class="muted">' + escapeHtml(t("backendEmpty")) + '</td></tr>';
    return;
  }
  body.innerHTML = rows.map((item, index) => {
    const enabled = item.enabled !== false;
    const status = statusById[item.id] || {};
    const builtin = item.builtin === true || item.id === "local";
    const enabledCell = '<td><input type="checkbox" class="backend-enabled"' + (enabled ? ' checked' : '') + '></td>';
    const statusCell = '<td class="backend-status-cell">' + backendStatusLine(status) + '</td>';
    if (builtin) {
      return '<tr data-index="' + index + '" class="backend-row-local" data-builtin="true">'
        + enabledCell
        + '<td><span class="backend-builtin-name">' + escapeHtml(t("backendLocal")) + '</span></td>'
        + '<td><span class="muted">' + escapeHtml(t("backendBuiltIn")) + '</span></td>'
        + '<td><span class="muted">-</span></td>'
        + statusCell
        + '<td><span class="muted">-</span></td>'
        + '</tr>';
    }
    return '<tr data-index="' + index + '">'
      + enabledCell
      + '<td><input type="text" class="form-input backend-name" value="' + escapeAttr(item.name || '') + '"></td>'
      + '<td><input type="text" class="form-input backend-address" value="' + escapeAttr(item.address || '') + '" placeholder="192.168.1.20:3100"></td>'
      + '<td><input type="password" class="form-input backend-token" value="" placeholder="' + escapeAttr(status.auth_configured ? t("backendTokenSet") : t("backendTokenNone")) + '" autocomplete="new-password"></td>'
      + statusCell
      + '<td><button class="btn btn-sm btn-danger" type="button" onclick="removeBackendRow(' + index + ')">' + escapeHtml(t("delete")) + '</button></td>'
      + '</tr>';
  }).join('');
}

function addBackendRow() {
  if (!Array.isArray(systemConfig.backends)) systemConfig.backends = [];
  systemConfig.backends.push({ id: '', name: '', address: '', auth_token: '', enabled: true });
  renderBackends();
}

function updateBackendStatusCells(statuses) {
  const body = document.getElementById('backendTableBody');
  if (!body) return;
  const statusById = {};
  (Array.isArray(statuses) ? statuses : []).forEach((item) => {
    if (item && item.id) statusById[item.id] = item;
  });
  backendRows().forEach((item, index) => {
    const cell = body.querySelector('tr[data-index="' + index + '"] .backend-status-cell');
    if (!cell) return;
    cell.innerHTML = backendStatusLine(statusById[item.id] || {});
  });
}

function removeBackendRow(index) {
  const rows = backendRows();
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return;
  const row = rows[index] || {};
  if (row.builtin === true || row.id === "local") return;
  rows.splice(index, 1);
  renderBackends();
}

async function saveBackends() {
  const body = document.getElementById('backendTableBody');
  if (!body) return;
  const existing = backendRows();
  const next = [];
  Array.from(body.querySelectorAll('tr[data-index]')).forEach((row) => {
    const index = Number(row.dataset.index);
    const source = existing[index] || {};
    if (source.builtin === true || source.id === "local") {
      next.push({
        id: "local",
        name: "",
        address: "",
        auth_token: "",
        enabled: row.querySelector('.backend-enabled').checked,
        builtin: true,
      });
      return;
    }
    const entry = {
      id: source.id || '',
      name: row.querySelector('.backend-name').value.trim(),
      address: row.querySelector('.backend-address').value.trim(),
      auth_token: row.querySelector('.backend-token').value,
      enabled: row.querySelector('.backend-enabled').checked,
    };
    // An untouched password field means "keep the stored key".
    if (!entry.auth_token) entry.auth_token = source.auth_token || '';
    next.push(entry);
  });
  systemConfig.backends = next;
  systemConfig = await saveSystemConfig(systemConfig);
  // Pull once so the status column reflects the saved list without a manual refresh.
  try {
    await collectNow();
    systemConfig = await getSystemConfig();
  } catch (err) {}
  renderBackends();
  fillCollector();
  if (systemConfig && systemConfig.collector_status && systemConfig.collector_status.busy) pollCollectorUntilIdle();
  showToast(t('backendsSaved'));
}

function fillCollector() {
  const collector = systemConfig.collector || {};
  const modeEl = document.getElementById('collectorScheduleMode');
  if (modeEl) modeEl.value = collector.schedule_mode === 'cron' ? 'cron' : 'interval';
  const intervalEl = document.getElementById('collectorInterval');
  if (intervalEl) {
    intervalEl.value = collector.interval_seconds || 3600;
    intervalEl.classList.remove('input-invalid');
  }
  const cronEl = document.getElementById('collectorCronExpression');
  if (cronEl) {
    cronEl.value = collector.cron_expression || '';
    cronEl.classList.remove('input-invalid');
  }
  const timeoutEl = document.getElementById('collectorTimeout');
  if (timeoutEl) timeoutEl.value = collector.timeout_seconds || 30;
  const retryCountEl = document.getElementById('collectorRetryCount');
  if (retryCountEl) retryCountEl.value = collector.retry_count ?? 3;
  const retryIntervalEl = document.getElementById('collectorRetryInterval');
  if (retryIntervalEl) retryIntervalEl.value = collector.retry_interval_seconds ?? 5;
  syncCollectorScheduleFields();
  syncCollectorIntervalHint();
  fillCollectorTimes(systemConfig.collector_status);
}

function collectorIntervalNumber() {
  const el = document.getElementById('collectorInterval');
  const raw = el ? String(el.value || '').trim() : '';
  if (!/^[0-9]+$/.test(raw)) return null;
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number < 1 || number > 2592000) return null;
  return number;
}

function syncCollectorIntervalHint() {
  const el = document.getElementById('collectorInterval');
  if (!el) return;
  const raw = String(el.value || '').trim();
  const number = collectorIntervalNumber();
  el.classList.toggle('input-invalid', raw !== '' && number === null);
  const hint = document.getElementById('collectorIntervalLongHint');
  if (hint) hint.style.display = number !== null && number > 86400 ? 'block' : 'none';
}

function syncCollectorScheduleFields() {
  const modeEl = document.getElementById('collectorScheduleMode');
  const intervalRow = document.getElementById('collectorIntervalRow');
  const cronBlock = document.getElementById('collectorCronBlock');
  if (!modeEl || !intervalRow || !cronBlock) return;
  const cron = modeEl.value === 'cron';
  intervalRow.style.display = cron ? 'none' : 'flex';
  cronBlock.style.display = cron ? 'block' : 'none';
  const manualBtn = document.getElementById('btnManualNextRun');
  const status = (systemConfig && systemConfig.collector_status) || {};
  if (manualBtn) manualBtn.style.display = (!cron || status.next_run_manual) ? '' : 'none';
}

function fillCollectorTimes(status) {
  status = status || (systemConfig && systemConfig.collector_status) || {};
  const lastEl = document.getElementById("collectorLastRun");
  const nextEl = document.getElementById("collectorNextRun");
  if (!lastEl || !nextEl) return;
  lastEl.textContent = status.last_run
    ? (formatTimestamp(status.last_run) + (status.last_cancelled ? t("manualStoppedSuffix") : ""))
    : t("neverCollected");
  if (status.busy) nextEl.textContent = t("collecting");
  else nextEl.textContent = status.next_run
    ? (formatTimestamp(status.next_run) + (status.next_run_manual ? t("manualOnceSuffix") : ""))
    : t("neverCollected");
  const manualBtn = document.getElementById("btnManualNextRun");
  if (manualBtn) {
    const hasManual = !!status.next_run_manual;
    const modeEl = document.getElementById("collectorScheduleMode");
    const cron = !!(modeEl && modeEl.value === "cron");
    manualBtn.style.display = (!cron || hasManual) ? "" : "none";
    manualBtn.textContent = t(hasManual ? "cancelManualNextRun" : "manualNextRun");
    manualBtn.className = hasManual ? "btn btn-sm btn-danger" : "btn btn-sm";
  }
  syncCollectButton(status);
}

function collectorProgressText(status) {
  if (!status || !status.busy) return "";
  const total = Number(status.progress_total) || 0;
  const done = Number(status.progress_done) || 0;
  const parts = [];
  if (total > 0) parts.push(t("collectorProgress", { done, total }));
  const diskTotal = Number(status.disk_progress_total) || 0;
  if (diskTotal > 0) {
    parts.push(t("collectorDiskProgress", {
      done: Number(status.disk_progress_done) || 0,
      total: diskTotal
    }));
  }
  if (status.stopping) parts.push(t("stoppingCollection"));
  return parts.join(" · ");
}

function syncCollectButton(status) {
  const btn = document.getElementById("btnCollectNow");
  const busy = !!(status && status.busy);
  if (btn) {
    btn.disabled = busy;
    btn.textContent = t(busy ? "collecting" : "collectNow");
  }
  const stopBtn = document.getElementById("btnStopCollect");
  if (stopBtn) {
    stopBtn.style.display = busy ? "" : "none";
    stopBtn.disabled = busy && !!(status && status.stopping);
    stopBtn.textContent = t(status && status.stopping ? "stoppingCollection" : "stopCollection");
  }
  const progress = document.getElementById("collectorProgress");
  if (progress) progress.textContent = collectorProgressText(status);
}

function stopCollectorPoll() {
  if (window.__collectorPoll) {
    window.clearTimeout(window.__collectorPoll);
    window.__collectorPoll = null;
  }
  window.__collectorWatchToken = (window.__collectorWatchToken || 0) + 1;
}

async function refreshCollectorStatus() {
  const result = await getSystemConfig();
  if (systemConfig) {
    systemConfig.collector = result.collector;
    systemConfig.collector_status = result.collector_status;
    systemConfig.backend_status = result.backend_status;
  } else {
    systemConfig = result;
  }
  updateBackendStatusCells(result.backend_status);
  fillCollectorTimes(result.collector_status);
  return result.collector_status || {};
}

function pollCollectorUntilIdle() {
  startCollectorWatch(true);
}

function startCollectorWatch(force) {
  if (window.__collectorWatch && !force) return;
  stopCollectorPoll();
  const token = window.__collectorWatchToken;
  const tick = async () => {
    let nextDelay = 5000;
    try {
      const status = await refreshCollectorStatus();
      nextDelay = status.busy ? 1000 : 5000;
    } catch (err) {
      nextDelay = 2500;
    }
    if (token !== window.__collectorWatchToken) return;
    window.__collectorPoll = window.setTimeout(tick, nextDelay);
  };
  window.__collectorWatch = true;
  window.__collectorPoll = window.setTimeout(tick, 1000);
}

async function runCollectNow() {
  const btn = document.getElementById("btnCollectNow");
  if (btn && btn.disabled) return;
  syncCollectButton({ busy: true });
  try {
    const result = await collectNow();
    if (systemConfig) systemConfig.collector_status = result.collector_status;
    fillCollectorTimes(result.collector_status);
    if (result.collector_status && result.collector_status.busy) pollCollectorUntilIdle();
  } catch (err) {
    showToast(t("collectFailed"), "bad");
    syncCollectButton({ busy: false });
  }
}

async function runStopCollect() {
  const btn = document.getElementById("btnStopCollect");
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  btn.textContent = t("stoppingCollection");
  try {
    const result = await stopCollect();
    if (systemConfig) systemConfig.collector_status = result.collector_status;
    fillCollectorTimes(result.collector_status);
    pollCollectorUntilIdle();
    showToast(t("collectStopped"));
  } catch (err) {
    showToast(t("collectFailed"), "bad");
    try { await refreshCollectorStatus(); } catch (ignored) {}
  }
}

function fillSmtp() {
  const smtp = systemConfig.smtp || {};
  document.getElementById('smtpHost').value = smtp.host || '';
  document.getElementById('smtpPort').value = smtp.port || 587;
  document.getElementById('smtpUsername').value = smtp.username || '';
  document.getElementById('smtpPassword').value = smtp.password || '';
  document.getElementById('smtpEncryption').value = smtp.encryption || (Number(smtp.port) === 465 ? 'ssl' : 'tls');
  document.getElementById('smtpFromName').value = smtp.from_name || '';
  document.getElementById('smtpFrom').value = smtp.from_address || '';
  document.getElementById('smtpMinInterval').value = smtp.min_interval_seconds ?? 60;
  document.getElementById('smtpRetryCount').value = smtp.retry_count ?? 3;
  document.getElementById('smtpRetryInterval').value = smtp.retry_interval_seconds ?? 5;
  renderRecipientList(document.getElementById('smtpRecipients'), smtp.to_addresses);
}

function ruleStatusText(rule) {
  const recipients = normalizeRecipients(rule.recipients || rule.to);
  if (!recipients.length) return t("ruleIncomplete");
  return rule.enabled ? t("ruleEnabled") : t("ruleDisabled");
}

function renderRules() {
  const wrap = document.getElementById("ruleTableWrap");
  const body = document.getElementById("ruleTableBody");
  if (!body) return;
  const rules = (Array.isArray(systemConfig.mail_rules) ? systemConfig.mail_rules : []).filter((rule) => rule && typeof rule === "object");
  if (!rules.length) {
    body.innerHTML = "<tr><td colspan=\"4\" class=\"muted\">" + t("noMailRules") + "</td></tr>";
    return;
  }
  body.innerHTML = rules.map((rule) => {
    const recipients = normalizeRecipients(rule.recipients || rule.to);
    const incomplete = !recipients.length;
    const cls = incomplete ? "rule-incomplete" : "";
    return "<tr class=\"" + cls + "\" data-rule-id=\"" + escapeAttr(rule.id) + "\">" +
      "<td>" + escapeHtml(rule.name || t("unnamedRule")) + "</td>" +
      "<td>" + ruleStatusText(rule) + "</td>" +
      "<td>" + (recipients.length ? escapeHtml(recipients.join(", ")) : t("noRecipients")) + "</td>" +
      "<td>" +
        "<button class=\"btn btn-sm\" type=\"button\" data-edit-rule=\"" + escapeAttr(rule.id) + "\">" + t("edit") + "</button> " +
        "<button class=\"btn btn-sm\" type=\"button\" data-delete-rule=\"" + escapeAttr(rule.id) + "\">" + t("delete") + "</button>" +
      "</td>" +
    "</tr>";
  }).join("");
  body.querySelectorAll("[data-edit-rule]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      window.location.href = "mail-rule.html?id=" + encodeURIComponent(btn.dataset.editRule);
    });
  });
  body.querySelectorAll("[data-delete-rule]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      deleteMailRule(btn.dataset.deleteRule);
    });
  });
  if (wrap) {
    initTableSort(wrap);
    initColumnResize(wrap, "mailRuleTableWidths");
  }
}

async function deleteMailRule(id) {
  systemConfig.mail_rules = (systemConfig.mail_rules || []).filter((item) => item.id !== id);
  systemConfig = await saveSystemConfig(systemConfig);
  renderRules();
  showToast(t("ruleDeleted"));
}

function openUserDialog(mode, username = '') {
  userDialogMode = mode;
  editingUsername = username;
  const title = document.getElementById('userDialogTitle');
  const nameInput = document.getElementById('dialogUsername');
  const passInput = document.getElementById('dialogPassword');
  const hint = document.getElementById('userDialogHint');
  nameInput.value = '';
  passInput.value = '';
  if (mode === 'admin') {
    title.textContent = t('editAdmin');
    nameInput.value = systemConfig.admin.username;
    hint.textContent = t('adminHint');
  } else if (mode === 'edit') {
    title.textContent = t('editReadonly');
    nameInput.value = username;
    hint.textContent = t('readonlyHint');
  } else {
    title.textContent = t('addReadonly');
    hint.textContent = t('addReadonlyHint');
  }
  document.getElementById('userDialog').style.display = 'flex';
  nameInput.focus();
}

function closeUserDialog() {
  document.getElementById('userDialog').style.display = 'none';
}

async function submitUserDialog(event) {
  event.preventDefault();
  const username = document.getElementById('dialogUsername').value.trim();
  const password = document.getElementById('dialogPassword').value;
  if (!username) {
    showToast(t('usernameRequired'), 'bad');
    return;
  }
  if (userDialogMode === 'create' && !password) {
    showToast(t('passwordRequired'), 'bad');
    return;
  }
  const taken = new Set([
    systemConfig.admin.username,
    ...(systemConfig.readonly_users || []).map((item) => item.username)
  ]);
  if (userDialogMode === 'admin') {
    taken.delete(systemConfig.admin.username);
    if (taken.has(username)) {
      showToast(t('usernameExists'), 'bad');
      return;
    }
    const currentUser = getUser();
    systemConfig.admin.username = username;
    if (password) systemConfig.admin.password = password;
    systemConfig = await saveSystemConfig(systemConfig);
    if (currentUser && currentUser.role === 'admin') {
      setAuth(getToken(), { ...currentUser, username });
      document.getElementById('navUser').textContent = username;
    }
  } else if (userDialogMode === 'edit') {
    taken.delete(editingUsername);
    if (taken.has(username)) {
      showToast(t('usernameExists'), 'bad');
      return;
    }
    const user = (systemConfig.readonly_users || []).find((item) => item.username === editingUsername);
    if (!user) return;
    user.username = username;
    if (password) user.password = password;
    systemConfig = await saveSystemConfig(systemConfig);
  } else {
    if (taken.has(username)) {
      showToast(t('usernameExists'), 'bad');
      return;
    }
    systemConfig.readonly_users = systemConfig.readonly_users || [];
    systemConfig.readonly_users.push({ username, password });
    systemConfig = await saveSystemConfig(systemConfig);
  }
  closeUserDialog();
  renderUsers();
  showToast(t('accountSaved'));
}

function confirmDeleteUser(username) {
  if (!username || username === systemConfig.admin.username) return;
  openConfirmDialog(t("deleteAccountTitle"), t("deleteAccountHint", { name: username }), async () => {
    await deleteReadonlyUser(username);
    closeConfirmDialog();
  });
}

async function deleteReadonlyUser(username) {
  if (username === systemConfig.admin.username) return;
  systemConfig.readonly_users = (systemConfig.readonly_users || []).filter((item) => item.username !== username);
  systemConfig = await saveSystemConfig(systemConfig);
  renderUsers();
  showToast(t('accountDeleted'));
}

function cronAtomNumber(token, minimum, maximum, names) {
  const text = String(token || '').trim().toLowerCase();
  if (!text) return null;
  if (names) {
    const index = names.indexOf(text);
    if (index >= 0) return names.length === 12 ? index + 1 : index;
  }
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value >= minimum && value <= maximum ? value : null;
}

function cronFieldValid(part, minimum, maximum, names) {
  const text = String(part || '').trim().toLowerCase();
  if (!text) return false;
  return text.split(',').every((piece) => {
    const chunks = piece.split('/');
    if (chunks.length > 2) return false;
    const base = chunks[0];
    if (chunks.length === 2) {
      if (!/^\d+$/.test(chunks[1]) || Number(chunks[1]) <= 0) return false;
    }
    if (base === '*' || base === '?') return true;
    if (base.includes('-')) {
      const range = base.split('-');
      if (range.length !== 2) return false;
      const start = cronAtomNumber(range[0], minimum, maximum, names);
      const end = cronAtomNumber(range[1], minimum, maximum, names);
      return start !== null && end !== null && start <= end;
    }
    return cronAtomNumber(base, minimum, maximum, names) !== null;
  });
}

function isCronExpressionValid(expression) {
  const parts = String(expression || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) return false;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  return cronFieldValid(parts[0], 0, 59)
    && cronFieldValid(parts[1], 0, 23)
    && cronFieldValid(parts[2], 1, 31)
    && cronFieldValid(parts[3], 1, 12, months)
    && cronFieldValid(parts[4], 0, 7, weekdays);
}

function formatDateTimeLocal(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function closeManualTimeDialog() {
  const dialog = document.getElementById('manualTimeDialog');
  if (dialog) dialog.style.display = 'none';
}

function openManualTimeDialog() {
  const dialog = document.getElementById('manualTimeDialog');
  const input = document.getElementById('manualNextTime');
  if (!dialog || !input) return;
  const status = (systemConfig && systemConfig.collector_status) || {};
  const now = Date.now();
  const seed = status.next_run && status.next_run > now ? status.next_run : now + 5 * 60 * 1000;
  input.min = formatDateTimeLocal(now + 60 * 1000);
  input.value = formatDateTimeLocal(seed);
  dialog.style.display = 'flex';
}

async function saveManualNextTime() {
  const input = document.getElementById('manualNextTime');
  const raw = input ? input.value : '';
  const nextAt = raw ? new Date(raw).getTime() : NaN;
  if (!Number.isFinite(nextAt) || nextAt <= Date.now()) {
    showToast(t('manualTimeFutureRequired'), 'bad');
    return;
  }
  const previous = systemConfig.collector && typeof systemConfig.collector === 'object' && !Array.isArray(systemConfig.collector)
    ? systemConfig.collector
    : {};
  systemConfig.collector = Object.assign({}, previous, { manual_next_run: nextAt });
  try {
    systemConfig = await saveSystemConfig(systemConfig);
  } catch (err) {
    showToast(t('loadFailed'), 'bad');
    return;
  }
  closeManualTimeDialog();
  fillCollector();
  showToast(t('manualTimeSaved'));
}

async function cancelManualNextTime() {
  const previous = systemConfig.collector && typeof systemConfig.collector === 'object' && !Array.isArray(systemConfig.collector)
    ? systemConfig.collector
    : {};
  systemConfig.collector = Object.assign({}, previous, { manual_next_run: 0 });
  try {
    systemConfig = await saveSystemConfig(systemConfig);
  } catch (err) {
    showToast(t('loadFailed'), 'bad');
    closeConfirmDialog();
    return;
  }
  closeConfirmDialog();
  fillCollector();
  showToast(t('manualTimeCancelled'));
}

function toggleManualNextRun() {
  const status = (systemConfig && systemConfig.collector_status) || {};
  if (status.next_run_manual || status.manual_next_run) {
    openConfirmDialog(t('cancelManualTitle'), t('cancelManualConfirm'), cancelManualNextTime, t('confirm'));
    return;
  }
  openManualTimeDialog();
}

async function saveCollector() {
  const previous = systemConfig.collector && typeof systemConfig.collector === "object" && !Array.isArray(systemConfig.collector)
    ? systemConfig.collector
    : {};
  const modeEl = document.getElementById('collectorScheduleMode');
  const cronEl = document.getElementById('collectorCronExpression');
  const mode = modeEl && modeEl.value === 'cron' ? 'cron' : 'interval';
  const cronExpression = cronEl ? cronEl.value.trim() : '';
  if (mode === 'cron' && !isCronExpressionValid(cronExpression)) {
    if (cronEl) {
      cronEl.classList.add('input-invalid');
      cronEl.focus();
    }
    showToast(t('cronInvalid'), 'bad');
    return;
  }
  const interval = collectorIntervalNumber();
  if (interval === null) {
    const intervalEl = document.getElementById('collectorInterval');
    if (intervalEl) {
      intervalEl.classList.add('input-invalid');
      intervalEl.focus();
    }
    showToast(t('collectorInvalidInterval'), 'bad');
    return;
  }
  systemConfig.collector = Object.assign({}, previous, {
    schedule_mode: mode,
    interval_seconds: interval,
    cron_expression: cronExpression,
    timeout_seconds: readIntField('collectorTimeout', 1, 600, 30),
    retry_count: readIntField('collectorRetryCount', 0, 10, 3),
    retry_interval_seconds: readIntField('collectorRetryInterval', 1, 86400, 5)
  });
  try {
    systemConfig = await saveSystemConfig(systemConfig);
  } catch (err) {
    if (mode === 'cron' && err && err.status === 400) {
      if (cronEl) cronEl.classList.add('input-invalid');
      showToast(t('cronInvalid'), 'bad');
    } else {
      showToast(t('saveFailed'), 'bad');
    }
    return;
  }
  fillCollector();
  showToast(t('collectorSaved'));
}

async function saveSmtp() {
  const from = document.getElementById('smtpFrom').value.trim();
  if (from && !isValidEmail(from)) {
    showToast(t('invalidEmail'), 'bad');
    return;
  }
  const errors = markRecipientValidity(document.getElementById('smtpRecipients'));
  if (errors.length) {
    showToast(t('invalidEmail'), 'bad');
    return;
  }
  const rawPort = Number(document.getElementById('smtpPort').value);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 587;
  const previous = systemConfig.smtp && typeof systemConfig.smtp === "object" && !Array.isArray(systemConfig.smtp)
    ? systemConfig.smtp
    : {};
  systemConfig.smtp = Object.assign({}, previous, {
    host: document.getElementById('smtpHost').value.trim(),
    port: port,
    username: document.getElementById('smtpUsername').value.trim(),
    password: document.getElementById('smtpPassword').value,
    encryption: document.getElementById('smtpEncryption').value || 'tls',
    from_name: document.getElementById('smtpFromName').value.trim(),
    from_address: from,
    to_addresses: collectRecipientList(document.getElementById('smtpRecipients')),
    min_interval_seconds: readIntField('smtpMinInterval', 1, 86400, 60),
    retry_count: readIntField('smtpRetryCount', 0, 10, 3),
    retry_interval_seconds: readIntField('smtpRetryInterval', 1, 86400, 5)
  });
  systemConfig = await saveSystemConfig(systemConfig);
  showToast(t('mailSaved'));
}

function mailStatusText(status) {
  const map = { queued: "mailQueued", retrying: "mailRetrying", sent: "mailSent", failed: "mailFailed" };
  return t(map[status] || "mailQueued");
}

async function sendTestMail() {
  const recipients = collectRecipientList(document.getElementById("smtpRecipients"));
  if (!recipients.length) {
    showToast(t("needTestRecipients"), "bad");
    return;
  }
  await createMail({
    rule_id: "test",
    rule_name: t("sendTestMail"),
    subject: "Scruhuge test {date} {time}",
    body: "Scruhuge test mail\nDate: {date}\nTime: {time}",
    to: recipients,
    triggered_at: Date.now(),
    render: true
  });
  await renderMails();
  showToast(t("testMailQueued"));
}

async function renderMails() {
  const body = document.getElementById("mailTableBody");
  if (!body) return;
  const result = await getMails();
  const mails = (result && Array.isArray(result.mails) ? result.mails : []).filter((item) => item && typeof item === "object");
  if (!mails.length) {
    body.innerHTML = "<tr><td colspan=\"5\" class=\"muted\">" + t("noMails") + "</td></tr>";
    document.getElementById("mailSelectAll").checked = false;
    return;
  }
  body.innerHTML = mails.map((item) => (
    "<tr data-mail-id=\"" + escapeAttr(item.id) + "\">" +
      "<td><input type=\"checkbox\" class=\"mail-check\" data-mail-id=\"" + escapeAttr(item.id) + "\"></td>" +
      "<td>" + escapeHtml(formatTimestamp(item.triggered_at)) + "</td>" +
      "<td>" + escapeHtml(item.subject || "") + "</td>" +
      "<td>" + mailStatusText(item.status) + "</td>" +
      "<td><button class=\"btn btn-sm\" type=\"button\" data-mail-detail=\"" + escapeAttr(item.id) + "\">" + t("detail") + "</button></td>" +
    "</tr>"
  )).join("");
  body.querySelectorAll("[data-mail-detail]").forEach((btn) => {
    btn.addEventListener("click", () => openMailDetail(btn.dataset.mailDetail));
  });
  initColumnResize(document.getElementById("mailTableWrap"), "mailHistoryWidths");
}

function selectedMailIds() {
  return Array.from(document.querySelectorAll(".mail-check:checked")).map((input) => input.dataset.mailId);
}

function toggleMailSelectAll() {
  const checked = document.getElementById("mailSelectAll").checked;
  document.querySelectorAll(".mail-check").forEach((input) => { input.checked = checked; });
}

function confirmDeleteMails() {
  const ids = selectedMailIds();
  if (!ids.length) {
    showToast(t("needMailSelection"), "bad");
    return;
  }
  openConfirmDialog(t("deleteMailsTitle"), t("deleteMailsHint", { n: ids.length }), async () => {
    await deleteMails(ids);
    closeConfirmDialog();
    await renderMails();
    showToast(t("mailsDeleted"));
  });
}

async function openMailDetail(id) {
  const result = await getMail(id);
  const item = result && result.mail && typeof result.mail === "object" && !Array.isArray(result.mail) ? result.mail : {};
  const recipients = normalizeRecipients(item.to);
  document.getElementById("mailDetailBody").innerHTML =
    "<div class=\"form-row\"><label>" + t("triggeredAt") + "</label><div>" + escapeHtml(formatTimestamp(item.triggered_at)) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("status") + "</label><div>" + mailStatusText(item.status) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("recipients") + "</label><div>" + escapeHtml(recipients.join(", ")) + "</div></div>" +
    "<div class=\"form-row\"><label>" + t("subject") + "</label><div>" + escapeHtml(item.subject || "") + "</div></div>" +
    "<div class=\"form-row form-row-stack\"><label>" + t("body") + "</label><pre class=\"mail-body\">" + escapeHtml(item.body || "") + "</pre></div>" +
    (item.error ? ("<div class=\"form-row form-row-stack\"><label>" + t("error") + "</label><div class=\"status-failed\">" + escapeHtml(item.error) + "</div></div>") : "") +
    "<div class=\"form-row\"><label>" + t("attempts") + "</label><div>" + escapeHtml(String(item.attempts || 0)) + "</div></div>";
  document.getElementById("mailDetailDialog").style.display = "flex";
}

function closeMailDetail() {
  document.getElementById("mailDetailDialog").style.display = "none";
}

let confirmAction = null;
function openConfirmDialog(title, message, action, confirmLabel) {
  document.getElementById("confirmTitle").textContent = title;
  document.getElementById("confirmMessage").textContent = message;
  const ok = document.getElementById("btnConfirmOk");
  if (ok) ok.textContent = confirmLabel || t("delete");
  confirmAction = action;
  document.getElementById("confirmDialog").style.display = "flex";
}

function closeConfirmDialog() {
  confirmAction = null;
  document.getElementById("confirmDialog").style.display = "none";
}

async function runConfirmDialog() {
  if (typeof confirmAction === "function") await confirmAction();
}

function initTableSort(root) {
  if (!root || root.dataset.sortBound === "1") return;
  root.dataset.sortBound = "1";
  root.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", (e) => {
      if (e.target.classList.contains("resizer")) return;
      const table = th.closest("table");
      const tbody = table.querySelector("tbody");
      const rows = Array.from(tbody.querySelectorAll("tr"));
      if (!rows.length || rows[0].children.length < 2) return;
      const idx = Array.from(th.parentNode.children).indexOf(th);
      const next = th.dataset.order === "asc" ? "desc" : "asc";
      table.querySelectorAll("th[data-sort]").forEach((item) => {
        item.dataset.order = "";
        item.classList.remove("sorted-asc", "sorted-desc");
      });
      th.dataset.order = next;
      th.classList.add(next === "asc" ? "sorted-asc" : "sorted-desc");
      rows.sort((a, b) => {
        const result = a.children[idx].textContent.trim().localeCompare(b.children[idx].textContent.trim(), "zh-CN", { numeric: true });
        return next === "asc" ? result : -result;
      });
      rows.forEach((row) => tbody.appendChild(row));
    });
  });
}


if (document.body.dataset.page === 'personal') initPersonalPage();
if (document.body.dataset.page === 'system') initSystemPage();
