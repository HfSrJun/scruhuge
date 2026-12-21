let loginThemeExplicit = false;

function getTheme() {
  return prefGet("theme") || "system";
}

function setTheme(theme) {
  prefSet("theme", theme);
  applyTheme();
  const loginPage = document.body && document.body.dataset && document.body.dataset.page === "login";
  if (loginPage) {
    loginThemeExplicit = true;
  } else if (typeof queueUserUiSave === "function") {
    queueUserUiSave();
  }
}

function getLoginThemeChoice() {
  const loginPage = document.body && document.body.dataset && document.body.dataset.page === "login";
  return { explicit: !!(loginPage && loginThemeExplicit), value: prefGet("theme") || "" };
}

function applyTheme() {
  const theme = getTheme();
  const dark = theme === "system"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : theme === "dark";
  const targets = [document.documentElement, document.body].filter(Boolean);
  targets.forEach((el) => {
    el.classList.toggle("theme-dark", dark);
    el.classList.toggle("theme-light", !dark);
  });
  if (typeof applyCornerTheme === "function") applyCornerTheme();
  updateThemeButton();
}

function updateThemeButton() {
  const btn = document.getElementById("btnTheme");
  if (!btn) return;
  const theme = getTheme();
  const icons = { light: "☀️", dark: "🌙", system: "🖥️" };
  const labels = {
    light: t("themeBtnLight"),
    dark: t("themeBtnDark"),
    system: t("themeBtnSystem")
  };
  btn.innerHTML = "<span class=\"theme-icon\">" + (icons[theme] || icons.light) + "</span> " + (labels[theme] || labels.light);
  btn.title = labels[theme] || labels.light;
  btn.onclick = () => {
    const current = getTheme();
    const next = current === "light" ? "dark" : current === "dark" ? "system" : "light";
    setTheme(next);
  };
  const refresh = document.getElementById("btnRefresh");
  if (refresh) refresh.title = t("refresh");
  const lang = document.getElementById("navLang");
  if (lang) lang.title = t("language");
}


if (window.matchMedia) {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (getTheme() === "system") applyTheme();
  });
}
function initThemeUi() {
  if (typeof ensureI18n !== "function") {
    applyTheme();
    return;
  }
  ensureI18n().then(() => applyTheme()).catch(() => applyTheme());
}

initThemeUi();
