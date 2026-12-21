let locales = [];
let messages = {};
let fallback = {};
let i18nReady = null;
let loginAutoLang = null;
let loginLangExplicit = false;

function localeCodeKey(code) {
  return String(code || "").trim().toLowerCase().replace(/_/g, "-");
}

function localeTag(code) {
  const key = localeCodeKey(code || (typeof getLang === "function" ? getLang() : ""));
  return key || "en-us";
}

function englishLocaleCode() {
  const items = Array.isArray(locales) ? locales : [];
  const exact = items.find((item) => localeCodeKey(item.code) === "en-us");
  if (exact) return exact.code;
  const primary = items.find((item) => localeCodeKey(item.code).split("-")[0] === "en");
  return primary ? primary.code : "en_us";
}

function matchLocaleCode(list, raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const items = Array.isArray(list) ? list : [];
  const key = localeCodeKey(text);
  const exact = items.find((item) => localeCodeKey(item.code) === key);
  if (exact) return exact.code;
  const primary = key.split("-")[0];
  const primaryMatch = items.find((item) => {
    const code = localeCodeKey(item.code);
    return code === primary || code.startsWith(primary + "-");
  });
  return primaryMatch ? primaryMatch.code : "";
}

function normalizeLangCode(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const matched = matchLocaleCode(locales, text);
  if (matched) return matched;
  if (!Array.isArray(locales) || !locales.length) {
    const primary = localeCodeKey(text).split("-")[0];
    if (primary === "zh") return "zh_cn";
    if (primary === "en") return "en_us";
  }
  return "";
}

function detectBrowserLanguage() {
  const tags = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language || ""];
  for (const raw of tags) {
    const matched = matchLocaleCode(locales, raw);
    if (matched) return matched;
  }
  return englishLocaleCode();
}

function isLoginPage() {
  const page = document.body && document.body.dataset ? document.body.dataset.page : "";
  return page === "login" || /login\.html$/i.test(window.location.pathname || "");
}

function getLang() {
  if (isLoginPage() && !loginLangExplicit && loginAutoLang) return loginAutoLang;
  const stored = prefGet("lang");
  if (stored) {
    const normalized = normalizeLangCode(stored);
    if (normalized) return normalized;
  }
  return detectBrowserLanguage();
}

function setLang(code, persist) {
  const normalized = normalizeLangCode(code) || englishLocaleCode();
  const loginPage = isLoginPage();
  if (loginPage && persist === false) loginAutoLang = normalized;
  if (persist !== false) {
    prefSet("lang", normalized);
    if (loginPage) loginLangExplicit = true;
    else if (typeof queueUserUiSave === "function") queueUserUiSave();
  }
  return normalized;
}

function getLoginLanguageChoice() {
  const stored = prefGet("lang");
  return {
    explicit: isLoginPage() && loginLangExplicit,
    value: stored && typeof normalizeLangCode === "function" ? normalizeLangCode(stored) : ""
  };
}

function matchNavigatorLocale(list) {
  const tags = Array.isArray(navigator.languages) && navigator.languages.length
    ? navigator.languages
    : [navigator.language || ""];
  for (const raw of tags) {
    const matched = matchLocaleCode(list, raw);
    if (matched) return matched;
  }
  return "";
}

function syncLocaleMessages(code) {
  const wanted = normalizeLangCode(code) || getLang();
  const current = (Array.isArray(locales) ? locales : []).find((item) => item.code === wanted)
    || (Array.isArray(locales) ? locales : []).find((item) => item.code === englishLocaleCode())
    || (Array.isArray(locales) ? locales[0] : null);
  if (current && current.code) setLang(current.code, false);
  messages = current && current.messages && typeof current.messages === "object" && !Array.isArray(current.messages)
    ? current.messages
    : fallback;
  applyStaticI18n();
  populateLangSelects();
}

function escapeI18nMarkup(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function t(key, vars) {
  let value = messages[key] || fallback[key] || key;
  if (vars) {
    Object.keys(vars).forEach((name) => {
      value = String(value).replaceAll("{" + name + "}", String(vars[name]));
    });
  }
  return value;
}

function applyStaticI18n(root) {
  const scope = root || document;
  scope.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  scope.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
  });
  const current = locales.find((item) => item.code === getLang());
  document.documentElement.lang = localeTag((current && current.code) || getLang());
}

function applyLocale() {
  applyStaticI18n();
  if (typeof updateThemeButton === "function") updateThemeButton();
  const page = document.body && document.body.dataset.page;
  if (page === "dashboard") {
    if (typeof updateToolbar === "function") updateToolbar();
    if (typeof renderDashboard === "function") renderDashboard();
  }
  if (page === "system") {
    if (typeof renderUsers === "function") renderUsers();
    if (typeof renderBackends === "function") renderBackends();
    if (typeof fillCollectorTimes === "function") fillCollectorTimes();
    if (typeof fillDataSummary === "function") fillDataSummary();
    if (typeof fillRetention === "function") fillRetention();
    if (typeof renderRules === "function") renderRules();
    if (typeof renderMails === "function") renderMails();
  }
  if (page === "detail") {
    if (typeof renderDetail === "function") renderDetail();
    if (typeof renderSmartTable === "function") renderSmartTable();
    if (typeof refreshHistoryLocale === "function") refreshHistoryLocale();
  }
  if (page === "mail-rule") {
    if (typeof refreshRuleLocale === "function") refreshRuleLocale();
  }
  if (page === "hidden" || page === "archived" || page === "data") {
    if (typeof renderDeviceList === "function") renderDeviceList();
    if (typeof renderDataSummary === "function") renderDataSummary();
  }
  if (typeof renderRecipientList === "function") {
    const lists = Array.from(document.querySelectorAll(".recipient-list"));
    const drafts = lists.map((el) => {
      const draft = el.querySelector(".recipient-row.is-draft .recipient-input");
      return draft ? draft.value : "";
    });
    lists.forEach((el, index) => {
      renderRecipientList(el, collectRecipientList(el));
      const draft = el.querySelector(".recipient-row.is-draft .recipient-input");
      if (draft && drafts[index]) draft.value = drafts[index];
      if (draft && drafts[index] && typeof markRecipientValidity === "function") markRecipientValidity(el);
    });
  }
}

function populateLangSelects() {
  document.querySelectorAll("#navLang, #selectLang, #loginLang").forEach((select) => {
    const current = getLang();
    select.innerHTML = locales.map((item) => {
      const label = (item.name || item.code) + " (" + item.code + ")";
      return "<option value=\"" + escapeI18nMarkup(item.code) + "\"" + (item.code === current ? " selected" : "") + ">" + escapeI18nMarkup(label) + "</option>";
    }).join("");
    select.value = current;
    select.setAttribute("aria-label", t("language"));
    select.title = t("language");
    select.onchange = async () => {
      setLang(select.value);
      if (!isLoginPage() && typeof flushUserUiSave === "function") flushUserUiSave().catch(() => {});
      const loc = locales.find((item) => item.code === select.value);
      messages = (loc && loc.messages) || fallback;
      applyLocale();
      document.querySelectorAll("#navLang, #selectLang, #loginLang").forEach((other) => {
        other.setAttribute("aria-label", t("language"));
        other.title = t("language");
      });
      document.querySelectorAll("#navLang, #selectLang, #loginLang").forEach((other) => {
        if (other !== select) other.value = select.value;
      });
    };
  });
}

async function ensureI18n() {
  if (!i18nReady) {
    i18nReady = (async () => {
      const response = await fetch("/api/locales", { cache: "no-store" });
      const data = await response.json();
      locales = (data && Array.isArray(data.locales) ? data.locales : []).filter((item) => item && typeof item === "object" && typeof item.code === "string" && item.code);
      const englishCode = englishLocaleCode();
      const english = locales.find((item) => item.code === englishCode) || locales[0] || { messages: {} };
      fallback = english.messages && typeof english.messages === "object" && !Array.isArray(english.messages) ? english.messages : {};
      const stored = prefGet("lang");
      const loginPage = isLoginPage();
      const explicitLoginLang = loginPage && loginLangExplicit;
      let wanted = "";
      if (explicitLoginLang && stored) wanted = normalizeLangCode(stored);
      else if (loginPage) wanted = matchNavigatorLocale(locales);
      else wanted = stored ? normalizeLangCode(stored) : matchNavigatorLocale(locales);
      let current = locales.find((item) => item.code === wanted);
      if (!current) current = locales.find((item) => item.code === englishCode) || english;
      if (loginPage && !explicitLoginLang) loginAutoLang = current && current.code ? current.code : englishCode;
      if (current && current.code) setLang(current.code, false);
      messages = current && current.messages && typeof current.messages === "object" && !Array.isArray(current.messages) ? current.messages : fallback;
      applyStaticI18n();
      populateLangSelects();
      document.documentElement.classList.remove("i18n-pending");
    })();
  }
  return i18nReady;
}

document.documentElement.classList.add("i18n-pending");
ensureI18n().catch((err) => {
  console.error(err);
  document.documentElement.classList.remove("i18n-pending");
});
