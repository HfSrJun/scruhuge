applyStaticI18n();

async function persistLoginPreferences() {
  if (typeof getUserPrefs !== "function" || typeof saveUserPrefs !== "function") return;
  try {
    const result = await getUserPrefs();
    const prefs = result && typeof result === "object" && result.prefs && typeof result.prefs === "object" && !Array.isArray(result.prefs) ? result.prefs : {};
    const serverUi = prefs.ui && typeof prefs.ui === "object" && !Array.isArray(prefs.ui) ? prefs.ui : {};
    const nextUi = Object.assign({}, serverUi);
    const langChoice = typeof getLoginLanguageChoice === "function" ? getLoginLanguageChoice() : { explicit: false, value: "" };
    const themeChoice = typeof getLoginThemeChoice === "function" ? getLoginThemeChoice() : { explicit: false, value: "" };
    const storedLang = serverUi.lang == null ? "" : String(serverUi.lang).trim();
    if (langChoice.explicit && langChoice.value) {
      nextUi.lang = langChoice.value;
    } else if (!storedLang) {
      const detected = typeof detectBrowserLanguage === "function" ? detectBrowserLanguage() : "";
      const fallback = typeof englishLocaleCode === "function" ? englishLocaleCode() : "en_us";
      nextUi.lang = detected || fallback;
    } else if (typeof normalizeLangCode === "function") {
      nextUi.lang = normalizeLangCode(storedLang) || (typeof englishLocaleCode === "function" ? englishLocaleCode() : "en_us");
    }
    if (themeChoice.explicit && themeChoice.value) nextUi.theme = themeChoice.value;
    if (JSON.stringify(nextUi) !== JSON.stringify(serverUi)) await saveUserPrefs({ ui: nextUi });
  } catch (err) {}
}

async function submitLogin() {
  const button = document.getElementById('loginButton');
  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;
  const errorDiv = document.getElementById('loginError');
  errorDiv.style.display = 'none';
  if (!username || !password) {
    errorDiv.textContent = t('loginFailed');
    errorDiv.style.display = 'block';
    return;
  }
  if (button) button.disabled = true;
  try {
    const result = await login(username, password);
    if (!result || !result.token || !result.user) throw new Error('invalid login payload');
    setAuth(result.token, result.user);
    await persistLoginPreferences();
    window.location.replace('/dashboard.html');
  } catch (error) {
    errorDiv.textContent = t('loginFailed');
    errorDiv.style.display = 'block';
  } finally {
    if (button) button.disabled = false;
  }
}

const button = document.getElementById('loginButton');
if (button) button.addEventListener('click', (e) => {
  e.preventDefault();
  submitLogin();
});
['username', 'password'].forEach((id) => {
  const input = document.getElementById(id);
  if (!input) return;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitLogin();
    }
  });
});
