const MAIL_TEMPLATES = {
  status: "Scruhuge {status} alert\nDate: {date}\nTime: {time}\nDisk: {disk_name} ({model} / {serial})\nStatus: {status}\nTemperature: {temperature} °C\nArray: {group}\nNote: {note}",
  offline: "Scruhuge offline alert\nDate: {date}\nTime: {time}\nDisk: {disk_name} ({model} / {serial})\nLast update: {last_update}\nPath: {path}",
  delta: "Scruhuge attribute change alert\nDate: {date}\nTime: {time}\nDisk: {disk_name} ({model} / {serial})\nAttribute: {attr_id}\nDelta: {attr_delta}\nWindow: {delta_seconds}s",
  summary: "Scruhuge scheduled summary\nDate: {date}\nTime: {time}"
};

let systemConfig = null;
let currentRuleId = "";
let selectedDisks = [];
let groupDisks = false;
let groupDevices = false;
let groupsMeta = {};
let backendsMeta = {};

function defaultMailRule() {
  return {
    id: "rule" + Date.now(),
    name: "",
    enabled: false,
    trigger: "condition",
    condition: "status_warning",
    temp_threshold: 50,
    attr_id: "194",
    attr_op: "gt",
    attr_value: 0,
    delta_seconds: 3600,
    frequency: "cooldown",
    cooldown_seconds: 3600,
    schedule_every: 86400,
    disks: "all",
    template_key: "status",
    template: MAIL_TEMPLATES.status,
    subject: "Scruhuge alert",
    recipients: []
  };
}

function mailRules() {
  return systemConfig && Array.isArray(systemConfig.mail_rules) ? systemConfig.mail_rules : [];
}

function mailDevices() {
  return window.__mailDevices || [];
}

function groupMeta(key) {
  return groupNameText(key, groupsMeta[key] || {});
}

function refreshRuleLocale() {
  if (!document.getElementById("ruleForm")) return;
  const existing = currentRuleId ? mailRules().find((item) => item.id === currentRuleId) : null;
  document.getElementById("rulePageTitle").textContent = existing ? t("editRule") : t("addRule");
  const select = document.getElementById("ruleTemplate");
  if (select) {
    const current = select.value;
    select.innerHTML = [
      "<option value=\"status\">" + t("tplStatus") + "</option>",
      "<option value=\"offline\">" + t("tplOffline") + "</option>",
      "<option value=\"delta\">" + t("tplDelta") + "</option>",
      "<option value=\"summary\">" + t("tplSummary") + "</option>"
    ].join("");
    select.value = current;
  }
  fillRuleDisks();
  renderPlaceholders();
  updateRuleFormState();
}

function sortedMailDevices(list) {
  const code = String(getLang() || "zh_cn").toLowerCase();
  const loc = code.startsWith("en") ? "en" : "zh-CN";
  return [...(list || [])].sort((a, b) => {
    const left = (a.name || a.model || "") + " " + (a.serial || "");
    const right = (b.name || b.model || "") + " " + (b.serial || "");
    return left.localeCompare(right, loc, { numeric: true });
  });
}

function groupedMailDevices() {
  const groups = {};
  mailDevices().forEach((device) => {
    const key = device.group || "none";
    if (!groups[key]) groups[key] = [];
    groups[key].push(device);
  });
  return Object.keys(groups).map((key) => ({ key, devices: sortedMailDevices(groups[key]) }));
}

function mailBackendKey(device) {
  return String((device && device.backend) || "local");
}

function normalizeMailBackends(source) {
  const out = {};
  const items = Array.isArray(source) ? source : Object.values(source || {});
  items.forEach((item) => {
    if (item && item.key) out[item.key] = item;
  });
  return out;
}

function mailBackendName(key) {
  const meta = backendsMeta[key] || {};
  return meta.custom_name || meta.name || meta.system_name || (key === "local" ? t("thisDevice") : key);
}

function groupedMailDevicesByBackend() {
  const groups = {};
  sortedMailDevices(mailDevices()).forEach((device) => {
    const key = mailBackendKey(device);
    if (!groups[key]) groups[key] = [];
    groups[key].push(device);
  });
  const loc = typeof localeTag === "function" ? localeTag(getLang()) : "en-US";
  return Object.keys(groups)
    .sort((a, b) => mailBackendName(a).localeCompare(mailBackendName(b), loc, { numeric: true }))
    .map((key) => ({ key, devices: groups[key] }));
}

function normalizeDiskSelection(selected) {
  const devices = mailDevices();
  if (selected === "all") return devices.map((device) => device.id);
  return Array.isArray(selected) ? selected.slice() : [];
}

function selectedSet() {
  return new Set(selectedDisks);
}

function fillRuleDisks() {
  const box = document.getElementById("ruleDisks");
  if (!box) return;
  const selected = selectedSet();
  if (!window.__mailDevicesReady) {
    box.innerHTML = "<div class=\"muted disk-loading\">" + t("loadingDisks") + "</div>";
    return;
  }
  const devices = mailDevices();
  if (!devices.length) {
    box.innerHTML = "<div class=\"muted disk-loading\">" + t("noDisks") + "</div>";
    return;
  }
  const check = (device) => selected.has(device.id) ? " checked" : "";
  const head = "<thead><tr>" +
    "<th></th>" +
    "<th>" + t("name") + "</th>" +
    "<th>" + t("serial") + "</th>" +
    "<th>UUID</th>" +
    "<th>" + t("smartPicker") + "</th>" +
  "</tr></thead>";
  const row = (device) => (
    "<tr>" +
      "<td><input type=\"checkbox\" data-disk-id=\"" + escapeAttr(device.id) + "\"" + check(device) + "></td>" +
      "<td>" + escapeHtml(device.name || device.model || device.id) + "</td>" +
      "<td>" + escapeHtml(device.serial || "-") + "</td>" +
      "<td class=\"uuid-cell\">" + escapeHtml(device.id) + "</td>" +
      "<td><button type=\"button\" class=\"btn btn-sm\" data-smart-picker=\"" + escapeAttr(device.id) + "\">" + t("smartPicker") + "</button></td>" +
    "</tr>"
  );
  const arrayRows = (items, backendKey) => {
    const buckets = {};
    items.forEach((device) => {
      const key = device.group || "none";
      if (!buckets[key]) buckets[key] = [];
      buckets[key].push(device);
    });
    return Object.keys(buckets).map((key) => {
      const backendAttr = backendKey ? (" data-group-backend=\"" + escapeAttr(backendKey) + "\"") : "";
      return "<tr class=\"disk-group-row disk-array-row" + (backendKey ? " is-nested" : "") + "\" data-group=\"" + escapeAttr(key) + "\"><td colspan=\"5\">" +
        escapeHtml(groupMeta(key)) +
        "<span class=\"disk-group-actions\">" +
          "<button type=\"button\" class=\"btn btn-sm\" data-group-all=\"" + escapeAttr(key) + "\"" + backendAttr + ">" + t("selectAll") + "</button>" +
          "<button type=\"button\" class=\"btn btn-sm\" data-group-none=\"" + escapeAttr(key) + "\"" + backendAttr + ">" + t("selectNone") + "</button>" +
        "</span>" +
      "</td></tr>" + sortedMailDevices(buckets[key]).map(row).join("");
    }).join("");
  };
  const deviceRows = (group) => (
    "<tr class=\"disk-group-row disk-device-row\" data-device-group=\"" + escapeAttr(group.key) + "\"><td colspan=\"5\">" +
      escapeHtml(mailBackendName(group.key)) +
      "<span class=\"disk-group-actions\">" +
        "<button type=\"button\" class=\"btn btn-sm\" data-device-all=\"" + escapeAttr(group.key) + "\">" + t("selectAll") + "</button>" +
        "<button type=\"button\" class=\"btn btn-sm\" data-device-none=\"" + escapeAttr(group.key) + "\">" + t("selectNone") + "</button>" +
      "</span>" +
    "</td></tr>"
  );
  let body = "";
  if (!groupDisks && !groupDevices) {
    body = sortedMailDevices(devices).map(row).join("");
  } else if (groupDevices) {
    body = groupedMailDevicesByBackend().map((group) => (
      deviceRows(group) + (groupDisks ? arrayRows(group.devices, group.key) : sortedMailDevices(group.devices).map(row).join(""))
    )).join("");
  } else {
    body = arrayRows(devices, "");
  }
  box.innerHTML = "<table class=\"disk-table\">" + head + "<tbody>" + body + "</tbody></table>";
  bindDiskChecks();
}

function bindDiskChecks() {
  const box = document.getElementById("ruleDisks");
  box.querySelectorAll("input[data-disk-id]").forEach((input) => {
    input.addEventListener("change", () => {
      selectedDisks = Array.from(box.querySelectorAll("input[data-disk-id]:checked")).map((item) => item.dataset.diskId);
    });
  });
  box.querySelectorAll("[data-group-all]").forEach((btn) => {
    btn.addEventListener("click", () => setGroupDisks(btn.dataset.groupAll, true, btn.dataset.groupBackend || ""));
  });
  box.querySelectorAll("[data-group-none]").forEach((btn) => {
    btn.addEventListener("click", () => setGroupDisks(btn.dataset.groupNone, false, btn.dataset.groupBackend || ""));
  });
  box.querySelectorAll("[data-device-all]").forEach((btn) => {
    btn.addEventListener("click", () => setDeviceDisks(btn.dataset.deviceAll, true));
  });
  box.querySelectorAll("[data-device-none]").forEach((btn) => {
    btn.addEventListener("click", () => setDeviceDisks(btn.dataset.deviceNone, false));
  });
  box.querySelectorAll("[data-smart-picker]").forEach((btn) => {
    btn.addEventListener("click", () => openSmartPicker(btn.dataset.smartPicker));
  });
}

function setGroupDisks(key, checked, backendKey) {
  const ids = mailDevices()
    .filter((device) => (device.group || "none") === key && (!backendKey || mailBackendKey(device) === backendKey))
    .map((device) => device.id);
  const set = selectedSet();
  ids.forEach((id) => {
    if (checked) set.add(id);
    else set.delete(id);
  });
  selectedDisks = Array.from(set);
  fillRuleDisks();
}

function setDeviceDisks(backendKey, checked) {
  const ids = mailDevices().filter((device) => mailBackendKey(device) === backendKey).map((device) => device.id);
  const set = selectedSet();
  ids.forEach((id) => {
    if (checked) set.add(id);
    else set.delete(id);
  });
  selectedDisks = Array.from(set);
  fillRuleDisks();
}

function selectedRuleDisks() {
  const devices = mailDevices();
  if (selectedDisks.length && selectedDisks.length === devices.length) return "all";
  return selectedDisks.slice();
}

function placeholderFields() {
  return [
    { key: "date", meaning: t("phDate"), sample: "2026-09-11", global: true },
    { key: "time", meaning: t("phTime"), sample: "10:00:00", global: true },
    { key: "disk_name", meaning: t("phDiskName"), sample: t("phDiskNameSample") },
    { key: "model", meaning: t("phModel"), sample: "Seagate Exos" },
    { key: "serial", meaning: t("phSerial"), sample: "ZA2K88" },
    { key: "uuid", meaning: t("phUuid"), sample: "3ea22b35-682b-49fb-a655-abffed108e48" },
    { key: "status", meaning: t("phStatusDefault"), sample: "Fault" },
    { key: "status_CODE", meaning: t("phStatusLocale"), sample: "{status_zh_cn} / {status_en_us}" },
    { key: "temperature", meaning: t("phTemperature"), sample: "46" },
    { key: "group", meaning: t("phGroup"), sample: "tank" },
    { key: "note", meaning: t("phNote"), sample: t("phNoteSample") },
    { key: "path", meaning: t("phPath"), sample: "/dev/sdc" },
    { key: "last_update", meaning: t("phLastUpdate"), sample: "2026-09-11 10:00:00" },
    { key: "smart_ID", meaning: t("phSmartTransformed"), sample: "{smart_194} / {smart_write_total_uncorrected_errors}" },
    { key: "smart_ID_raw", meaning: t("phSmartRaw"), sample: "{smart_194_raw}" },
    { key: "attr_id", meaning: t("phAttrId"), sample: "194", global: true },
    { key: "attr_delta", meaning: t("phAttrDelta"), sample: "12", global: true },
    { key: "delta_seconds", meaning: t("phDeltaSeconds"), sample: "3600", global: true }
  ];
}

function localeCodes() {
  return (locales || []).map((item) => item.code).filter(Boolean);
}

function diskToken(device) {
  return String((device && (device.id || device.uuid)) || "");
}

function placeholderCatalog() {
  const fields = placeholderFields();
  const items = fields.filter((item) => item.global).map((item) => ({ key: "{" + item.key + "}", meaning: item.meaning, sample: item.sample }));
  items.push({ key: "{XXXXX_UUID}", meaning: t("phDiskSelector"), sample: t("phDiskSelectorSample") });
  fields.filter((item) => !item.global).forEach((item) => {
    items.push({ key: "{" + item.key + "}", meaning: item.meaning, sample: item.sample });
  });
  return items;
}

function scheduledSummaryTemplate() {
  return MAIL_TEMPLATES.summary;
}

function renderPlaceholders() {
  const box = document.getElementById("rulePlaceholders");
  if (!box) return;
  box.innerHTML = placeholderCatalog().map((item) => (
    "<div class=\"placeholder-item\">" +
      "<code class=\"placeholder-code\">" + escapeHtml(item.key) + "</code>" +
      "<span>" + escapeHtml(item.meaning) + "</span>" +
      "<span class=\"muted\">" + escapeHtml(item.sample) + "</span>" +
    "</div>"
  )).join("");
}

function fillRuleForm(rule) {
  const current = Object.assign(defaultMailRule(), rule || {});
  if (current.condition === "status_not_ok") current.condition = "status_failed";
  currentRuleId = current.id;
  document.getElementById("rulePageTitle").textContent = rule ? t("editRule") : t("addRule");
  document.getElementById("ruleName").value = current.name || "";
  document.getElementById("ruleSubject").value = current.subject || "Scruhuge alert";
  document.getElementById("ruleEnabled").checked = !!current.enabled;
  document.getElementById("ruleTrigger").value = current.trigger || "condition";
  document.getElementById("ruleCondition").value = current.condition || "status_warning";
  document.getElementById("ruleTempThreshold").value = current.temp_threshold || 50;
  document.getElementById("ruleAttrId").value = current.attr_id || "194";
  document.getElementById("ruleAttrOp").value = current.attr_op || "gt";
  document.getElementById("ruleAttrValue").value = current.attr_value || 0;
  document.getElementById("ruleDeltaSeconds").value = current.delta_seconds || 3600;
  document.getElementById("ruleFreq").value = current.frequency || "cooldown";
  document.getElementById("ruleCooldown").value = current.cooldown_seconds || 3600;
  document.getElementById("ruleScheduleEvery").value = current.schedule_every || 86400;
  document.getElementById("ruleTemplate").innerHTML = [
    "<option value=\"status\">" + t("tplStatus") + "</option>",
    "<option value=\"offline\">" + t("tplOffline") + "</option>",
    "<option value=\"delta\">" + t("tplDelta") + "</option>",
    "<option value=\"summary\">" + t("tplSummary") + "</option>"
  ].join("");
  document.getElementById("ruleTemplate").value = current.template_key || "status";
  document.getElementById("ruleTemplateBody").value = current.template || MAIL_TEMPLATES[current.template_key] || MAIL_TEMPLATES.status;
  const fallback = systemConfig.smtp && systemConfig.smtp.to_addresses;
  renderRecipientList(document.getElementById("ruleRecipients"), current.recipients && current.recipients.length ? current.recipients : fallback);
  selectedDisks = normalizeDiskSelection(current.disks);
  fillRuleDisks();
  renderPlaceholders();
  updateRuleFormState();
}

function updateRuleFormState() {
  const trigger = document.getElementById("ruleTrigger").value;
  document.getElementById("ruleConditionBlock").style.display = trigger === "condition" ? "block" : "none";
  document.getElementById("ruleScheduleBlock").style.display = trigger === "schedule" ? "block" : "none";
  const condition = document.getElementById("ruleCondition").value;
  document.getElementById("ruleTempRow").style.display = condition === "temp_over" ? "flex" : "none";
  document.getElementById("ruleAttrRow").style.display = (condition === "attr_compare" || condition === "attr_delta") ? "block" : "none";
  const deltaRow = document.getElementById("ruleDeltaRow");
  if (deltaRow) deltaRow.style.display = condition === "attr_delta" ? "flex" : "none";
  const opRow = document.getElementById("ruleAttrOp") && document.getElementById("ruleAttrOp").closest(".form-row");
  if (opRow) opRow.style.display = condition === "attr_delta" ? "none" : "flex";
  const deltaHint = document.getElementById("ruleDeltaHint");
  if (deltaHint) {
    const windowSec = Number(document.getElementById("ruleDeltaSeconds").value) || 0;
    const collectSec = Number((systemConfig.collector || {}).interval_seconds || 0);
    const warn = condition === "attr_delta" && collectSec && windowSec && windowSec < collectSec;
    deltaHint.style.display = warn ? "block" : "none";
  }
  document.getElementById("ruleCooldownRow").style.display = document.getElementById("ruleFreq").value === "cooldown" ? "flex" : "none";
  const recipients = collectRecipientList(document.getElementById("ruleRecipients"));
  const errors = markRecipientValidity(document.getElementById("ruleRecipients"));
  document.getElementById("ruleIncompleteHint").style.display = recipients.length ? "none" : "block";
  const emailHint = document.getElementById("ruleEmailHint");
  emailHint.style.display = errors.length ? "block" : "none";
  emailHint.textContent = errors.length ? t("invalidEmail") : "";
  if (!recipients.length || errors.length) document.getElementById("ruleEnabled").checked = false;
}

function collectRuleFromForm() {
  const recipients = collectRecipientList(document.getElementById("ruleRecipients"));
  const templateKey = document.getElementById("ruleTemplate").value;
  return {
    id: currentRuleId,
    name: document.getElementById("ruleName").value.trim(),
    subject: document.getElementById("ruleSubject").value.trim() || "Scruhuge alert",
    enabled: !!document.getElementById("ruleEnabled").checked && !!recipients.length,
    trigger: document.getElementById("ruleTrigger").value,
    condition: document.getElementById("ruleCondition").value,
    temp_threshold: Number(document.getElementById("ruleTempThreshold").value) || 50,
    attr_id: document.getElementById("ruleAttrId").value.trim(),
    attr_op: document.getElementById("ruleAttrOp").value,
    attr_value: Number(document.getElementById("ruleAttrValue").value) || 0,
    delta_seconds: readIntField("ruleDeltaSeconds", 1, 2592000, 3600),
    frequency: document.getElementById("ruleFreq").value,
    cooldown_seconds: readIntField("ruleCooldown", 1, 2592000, 3600),
    schedule_every: readIntField("ruleScheduleEvery", 1, 2592000, 86400),
    disks: selectedRuleDisks(),
    template_key: templateKey,
    template: document.getElementById("ruleTemplateBody").value,
    recipients: recipients
  };
}

function isKnownField(name) {
  if (name === "smart_ID" || name === "smart_ID_raw") return false;
  const base = new Set(placeholderFields().map((item) => item.key));
  if (base.has(name) || name === "attr_id" || name === "attr_delta" || name === "delta_seconds") return true;
  if (/^smart_[A-Za-z0-9_]+$/.test(name) || /^smart_[A-Za-z0-9_]+_raw$/.test(name)) return true;
  return localeCodes().some((code) => name === "status_" + code);
}

function parsePlaceholderName(name) {
  const text = String(name || "");
  if (isKnownField(text)) return { field: text, token: "" };
  const uuid = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  if (uuid) {
    const field = text.slice(0, -(uuid[0].length + 1));
    if (isKnownField(field)) return { field: field, token: uuid[0].toLowerCase() };
  }
  return null;
}

function unknownPlaceholders(template) {
  const found = String(template || "").match(/\{[A-Za-z0-9_-]+\}/g) || [];
  return found.filter((item) => !parsePlaceholderName(item.slice(1, -1)));
}

function isDiskField(name) {
  if (name === "smart_ID" || name === "smart_ID_raw") return false;
  if (/^smart_[A-Za-z0-9_]+$/.test(name) || /^smart_[A-Za-z0-9_]+_raw$/.test(name)) return true;
  if (String(name || "").startsWith("status_")) return true;
  const field = placeholderFields().find((item) => item.key === name);
  return !!(field && !field.global);
}

function unscopedDiskPlaceholders(template) {
  const found = String(template || "").match(/\{[A-Za-z0-9_-]+\}/g) || [];
  return found.filter((item) => {
    const parsed = parsePlaceholderName(item.slice(1, -1));
    return parsed && isDiskField(parsed.field) && !parsed.token;
  });
}

function duplicateRuleName(name, ruleId) {
  const target = String(name || "").trim().toLowerCase();
  return mailRules().some((item) => item.id !== ruleId && String(item.name || "").trim().toLowerCase() === target);
}

function selectedTemplateBody() {
  const key = document.getElementById("ruleTemplate").value;
  if (key === "summary") return scheduledSummaryTemplate();
  return MAIL_TEMPLATES[key] || MAIL_TEMPLATES.status;
}

function applySelectedTemplate() {
  const box = document.getElementById("ruleTemplateBody");
  if (!box.value.trim()) {
    box.value = selectedTemplateBody();
    return;
  }
  openConfirmDialog(() => {
    box.value = selectedTemplateBody();
    closeConfirmDialog();
  });
}

function openConfirmDialog(action) {
  window.__templateConfirm = action;
  document.getElementById("confirmDialog").style.display = "flex";
}

function closeConfirmDialog() {
  window.__templateConfirm = null;
  document.getElementById("confirmDialog").style.display = "none";
}

async function saveRuleForm(event) {
  event.preventDefault();
  const rule = collectRuleFromForm();
  if (!rule.name) {
    showToast(t("needRuleName"), "bad");
    return;
  }
  if (duplicateRuleName(rule.name, rule.id)) {
    showToast(t("duplicateRuleName"), "bad");
    return;
  }
  const errors = recipientErrors(document.getElementById("ruleRecipients"));
  if (errors.length) {
    showToast(t("invalidEmail"), "bad");
    return;
  }
  const unknown = Array.from(new Set([
    ...unknownPlaceholders(rule.subject),
    ...unknownPlaceholders(rule.template)
  ]));
  if (unknown.length) {
    showToast(t("unknownPlaceholder") + ": " + unknown.join(" "), "bad");
    return;
  }
  if (rule.trigger === "schedule") {
    const missing = Array.from(new Set([
      ...unscopedDiskPlaceholders(rule.subject),
      ...unscopedDiskPlaceholders(rule.template)
    ]));
    if (missing.length) {
      showToast(t("scheduleNeedsSerial") + ": " + missing.join(" "), "bad");
      return;
    }
  }
  systemConfig.mail_rules = mailRules();
  const index = systemConfig.mail_rules.findIndex((item) => item.id === rule.id);
  if (index >= 0) systemConfig.mail_rules[index] = rule;
  else systemConfig.mail_rules.push(rule);
  await saveSystemConfig(systemConfig);
  showToast(t("ruleSaved"));
  window.setTimeout(() => { window.location.href = "system.html"; }, 400);
}

function showToast(message, type) {
  const toast = document.getElementById("settingsToast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = "settings-toast " + (type || "ok");
  toast.style.display = "block";
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => { toast.style.display = "none"; }, 1800);
}

async function initMailRulePage() {
  await ensureI18n();
  const user = await requireUser();
  if (!user) return;
  if (user.role !== "admin") {
    window.location.replace("personal.html");
    return;
  }
  systemConfig = await getSystemConfig();
  window.__mailDevices = [];
  window.__mailDevicesReady = false;
  groupsMeta = {};
  const params = new URLSearchParams(window.location.search);
  const ruleId = params.get("id");
  const existing = ruleId ? mailRules().find((item) => item.id === ruleId) : null;
  fillRuleForm(existing || null);
  loadMailDevices();
  document.getElementById("ruleForm").addEventListener("submit", saveRuleForm);
  document.getElementById("btnApplyTemplate").addEventListener("click", applySelectedTemplate);
  document.getElementById("btnConfirmCancel").addEventListener("click", closeConfirmDialog);
  document.getElementById("btnConfirmOk").addEventListener("click", () => {
    if (typeof window.__templateConfirm === "function") window.__templateConfirm();
  });
  document.getElementById("btnSelectAllDisks").addEventListener("click", () => {
    selectedDisks = mailDevices().map((device) => device.id);
    fillRuleDisks();
  });
  document.getElementById("btnSelectNoneDisks").addEventListener("click", () => {
    selectedDisks = [];
    fillRuleDisks();
  });
  document.getElementById("chkGroupDisks").addEventListener("change", () => {
    groupDisks = document.getElementById("chkGroupDisks").checked;
    fillRuleDisks();
  });
  document.getElementById("chkGroupDevices").addEventListener("change", () => {
    groupDevices = document.getElementById("chkGroupDevices").checked;
    fillRuleDisks();
  });
  const deltaInput = document.getElementById("ruleDeltaSeconds");
  if (deltaInput) deltaInput.addEventListener("input", updateRuleFormState);
  ["ruleTrigger", "ruleCondition", "ruleFreq"].forEach((id) => {
    document.getElementById(id).addEventListener("change", () => {
      if (id === "ruleTrigger") renderPlaceholders();
      updateRuleFormState();
    });
  });
  document.getElementById("ruleRecipients").addEventListener("input", updateRuleFormState);
  const closeSmart = document.getElementById("btnCloseSmartPicker");
  if (closeSmart) closeSmart.addEventListener("click", () => {
    document.getElementById("smartPickerDialog").style.display = "none";
  });
}

async function loadMailDevices() {
  fillRuleDisks();
  try {
    const result = await getDevices();
    window.__mailDevices = (result && Array.isArray(result.devices) ? result.devices : []).filter((device) => device && typeof device === "object" && device.id != null && String(device.id) !== "");
    groupsMeta = result && result.groups && typeof result.groups === "object" && !Array.isArray(result.groups) ? result.groups : {};
    backendsMeta = normalizeMailBackends(result && result.backends);
  } catch (e) {
    window.__mailDevices = [];
    groupsMeta = {};
    backendsMeta = {};
  }
  window.__mailDevicesReady = true;
  const existing = currentRuleId ? mailRules().find((item) => item.id === currentRuleId) : null;
  selectedDisks = normalizeDiskSelection(existing ? existing.disks : "all");
  fillRuleDisks();
}

let smartPickerSort = { key: "id", dir: "asc" };

async function openSmartPicker(deviceId) {
  const device = mailDevices().find((item) => item.id === deviceId);
  const dialog = document.getElementById("smartPickerDialog");
  document.getElementById("smartPickerTitle").textContent = t("smartPicker") + " · " + ((device && (device.name || device.model)) || deviceId);
  document.getElementById("smartPickerBody").innerHTML = "<tr><td colspan=\"3\" class=\"muted\">" + t("loading") + "</td></tr>";
  dialog.style.display = "flex";
  let attrs = [];
  try {
    const result = await getDeviceSmart(deviceId);
    attrs = (result && Array.isArray(result.smart) ? result.smart : []).filter((item) => item && typeof item === "object" && item.id != null && String(item.id) !== "");
  } catch (e) {
    document.getElementById("smartPickerBody").innerHTML = "<tr><td colspan=\"3\" class=\"muted\">" + t("noDisks") + "</td></tr>";
    return;
  }
  const wrap = document.getElementById("smartPickerWrap");
  wrap.querySelectorAll("th[data-sort]").forEach((th) => {
    th.onclick = (e) => {
      if (e.target.classList.contains("resizer")) return;
      const key = th.dataset.sort;
      if (smartPickerSort.key === key) smartPickerSort.dir = smartPickerSort.dir === "asc" ? "desc" : "asc";
      else { smartPickerSort.key = key; smartPickerSort.dir = "asc"; }
      renderSmartPicker(deviceId, attrs);
    };
  });
  initColumnResize(wrap, "smartPickerWidths");
  renderSmartPicker(deviceId, attrs);
}

function renderSmartPicker(deviceId, attrs) {
  const rows = (Array.isArray(attrs) ? attrs : []).filter((item) => item && typeof item === "object" && item.id != null && String(item.id) !== "").slice().sort((a, b) => {
    const key = smartPickerSort.key;
    const av = String(a[key] || "");
    const bv = String(b[key] || "");
    const result = av.localeCompare(bv, undefined, { numeric: true });
    return smartPickerSort.dir === "asc" ? result : -result;
  });
  document.getElementById("smartPickerBody").innerHTML = rows.map((item) => {
    const ph = "{smart_" + item.id + "_" + deviceId + "}";
    return "<tr><td><code>" + escapeHtml(item.id) + "</code></td><td>" + escapeHtml(item.name || "") + "</td><td><button type=\"button\" class=\"btn btn-sm\" data-copy=\"" + escapeAttr(ph) + "\">" + t("copyPlaceholder") + "</button></td></tr>";
  }).join("") || ("<tr><td colspan=\"3\" class=\"muted\">" + t("noDisks") + "</td></tr>");
  document.getElementById("smartPickerBody").querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        showToast(t("copied"));
      } catch (e) {
        showToast(btn.dataset.copy);
      }
    });
  });
}

if (document.body.dataset.page === "mail-rule") initMailRulePage();
