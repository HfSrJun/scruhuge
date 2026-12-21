
let currentUser = null;

function getToken() {
  return localStorage.getItem('authToken') || '';
}

function getUser() {
  return currentUser;
}

function setAuth(token, user) {
  currentUser = user && typeof user === 'object' && !Array.isArray(user) ? user : null;
  localStorage.setItem('authToken', token);
  ['authUser', 'authTokenExpires', 'mockUser', 'mockToken', 'mockTokenExpires'].forEach((key) => localStorage.removeItem(key));
}

function clearAuth() {
  currentUser = null;
  localStorage.removeItem('authToken');
  ['authUser', 'authTokenExpires', 'mockUser', 'mockToken', 'mockTokenExpires'].forEach((key) => localStorage.removeItem(key));
}

async function logout() {
  try {
    await api('/api/logout', { method: 'POST', body: '{}' });
  } catch (err) {}
  clearAuth();
  window.location.href = '/login.html';
}

async function api(path, options = {}) {
  const { headers: extraHeaders, ...fetchOptions } = options || {};
  const headers = { 'Content-Type': 'application/json', ...(extraHeaders || {}) };
  if (!headers['X-Scruhuge-Profile'] && typeof window !== 'undefined' && window.SCRUHUGE_PROFILE) {
    headers['X-Scruhuge-Profile'] = window.SCRUHUGE_PROFILE;
  }
  const token = getToken();
  const skipAuth = String(path).includes('/api/login');
  if (token && !headers.Authorization && !skipAuth) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(path, {
    ...fetchOptions,
    headers,
    cache: 'no-store',
  });
  let data = null;
  const raw = await response.text();
  if (raw) {
    try { data = JSON.parse(raw); } catch (e) { data = raw; }
  }
  if (!response.ok) {
    if (response.status === 401 && !String(path).includes("/api/login") && !String(path).includes("/api/logout")) {
      clearAuth();
      if (!/login\.html$/i.test(window.location.pathname)) window.location.replace("/login.html");
    }
    const message = data && typeof data === 'object' && typeof data.error === 'string' && data.error ? data.error : ('HTTP ' + response.status);
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  if (response.status === 204) return null;
  return data;
}

async function login(username, password) {
  return api('/api/login', {
    method: 'POST',
    body: JSON.stringify({ username, password })
  });
}

async function getMe() {
  return api('/api/me');
}

async function getDevices() {
  return api('/api/devices');
}

async function getDevice(id, duration) {
  const query = duration ? `?duration=${encodeURIComponent(duration)}` : "";
  return api(`/api/devices/${encodeURIComponent(id)}${query}`);
}

async function getDeviceSmart(id) {
  return api(`/api/devices/${encodeURIComponent(id)}/smart`);
}

async function updateDevice(id, data) {
  return api(`/api/devices/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(data)
  });
}

async function updateDeviceOrder(orderedIds) {
  return api('/api/devices/order', {
    method: 'PUT',
    body: JSON.stringify({ ids: orderedIds })
  });
}

async function getSystemConfig() {
  return api('/api/system-config');
}

async function saveSystemConfig(data) {
  return api('/api/system-config', {
    method: 'PUT',
    body: JSON.stringify(data)
  });
}

async function getMails() {
  return api('/api/mail');
}

async function getMail(id) {
  return api('/api/mail/' + encodeURIComponent(id));
}

async function createMail(data) {
  return api('/api/mail', {
    method: 'POST',
    body: JSON.stringify(data)
  });
}

async function deleteMails(ids) {
  return api('/api/mail', {
    method: 'DELETE',
    body: JSON.stringify({ ids: ids || [] })
  });
}

function loadGroupOrder() {
  const stored = prefGet('groupOrder');
  if (!stored) return [];
  try {
    const value = JSON.parse(stored);
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : [];
  } catch (e) {
    return [];
  }
}

function saveGroupOrder(order) {
  prefSet('groupOrder', JSON.stringify(order));
}

function loadCardSlots() {
  const stored = prefGet('cardSlots');
  if (!stored) return {};
  try {
    return normalizeCardSlots(JSON.parse(stored));
  } catch (e) {
    return {};
  }
}

function normalizeCardSlots(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  Object.keys(value).forEach((key) => {
    if (Array.isArray(value[key])) out[key] = value[key].map((item) => typeof item === 'string' ? item : '');
  });
  return out;
}

function saveCardSlots(slots) {
  prefSet('cardSlots', JSON.stringify(slots));
}

async function updateGroup(key, data) {
  return api("/api/groups", {
    method: "PUT",
    body: JSON.stringify({ key, ...data })
  });
}

async function updateBackend(key, data) {
  return api("/api/backends", {
    method: "PUT",
    body: JSON.stringify({ key, ...data })
  });
}

function loadWidgets() {
  const stored = prefGet("layoutWidgets");
  if (!stored) return {};
  try {
    return normalizeWidgets(JSON.parse(stored));
  } catch (e) {
    return {};
  }
}

function normalizeWidgets(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  Object.keys(value).forEach((key) => {
    const item = value[key];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const id = typeof item.id === 'string' && item.id ? item.id : key;
    out[key] = Object.assign({}, item, { id, kind: item.kind === 'heading' ? 'heading' : 'text' });
  });
  return out;
}

function saveWidgets(widgets) {
  prefSet("layoutWidgets", JSON.stringify(widgets));
}

async function getMetricHistory(id, metric, options = {}) {
  const params = new URLSearchParams();
  params.set("metric", metric || "");
  if (options.start) params.set("start", options.start);
  if (options.end) params.set("end", options.end);
  if (options.limit) params.set("limit", options.limit);
  return api(`/api/devices/${encodeURIComponent(id)}/history?${params.toString()}`);
}

async function saveThreshold(data) {
  return api("/api/thresholds", {
    method: "PUT",
    body: JSON.stringify(data)
  });
}

async function collectNow() {
  return api("/api/collect", { method: "POST", body: "{}" });
}

async function stopCollect() {
  return api("/api/collect/stop", { method: "POST", body: "{}" });
}

async function getUserPrefs() {
  return api("/api/user-prefs");
}

async function saveUserPrefs(data, options) {
  return api("/api/user-prefs", Object.assign({}, options || {}, {
    method: "PUT",
    body: JSON.stringify(data || {})
  }));
}

async function getDataSummary() {
  return api("/api/data-summary");
}

async function clearDeviceHistory(id) {
  return api(`/api/devices/${encodeURIComponent(id)}/clear-history`, {
    method: "POST",
    body: "{}"
  });
}

async function deleteDeviceData(id) {
  return api(`/api/devices/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
}
