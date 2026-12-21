(function () {
  function detectMobileProfile() {
    var ua = String(navigator.userAgent || "");
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua)) return true;
    if (/Macintosh/i.test(ua) && Number(navigator.maxTouchPoints) > 1) return true;
    var coarse = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    var noHover = !!(window.matchMedia && !window.matchMedia("(hover: hover)").matches);
    if (Number(navigator.maxTouchPoints) > 0 && coarse && noHover) return true;
    return false;
  }
  var profile = detectMobileProfile() ? "mobile" : "desktop";
  window.SCRUHUGE_PROFILE = profile;
  window.isMobileProfile = profile === "mobile";
  document.documentElement.classList.toggle("profile-mobile", profile === "mobile");
  document.documentElement.classList.toggle("profile-desktop", profile !== "mobile");
  function removeLegacyConfig() {
    try {
      var keys = [];
      for (var i = 0; i < localStorage.length; i += 1) keys.push(localStorage.key(i));
      keys.forEach(function (key) {
        if (key !== "authToken") localStorage.removeItem(key);
      });
    } catch (err) {}
    try { sessionStorage.clear(); } catch (err) {}
  }
  removeLegacyConfig();
  var memoryPrefs = Object.create(null);
  window.prefStorageKey = function (key) {
    return String(key);
  };
  window.prefGet = function (key, fallback) {
    var name = window.prefStorageKey(key);
    var value = Object.prototype.hasOwnProperty.call(memoryPrefs, name) ? memoryPrefs[name] : null;
    if (value === null) return fallback === undefined ? null : fallback;
    return value;
  };
  window.prefSet = function (key, value) {
    memoryPrefs[window.prefStorageKey(key)] = String(value);
  };
  window.prefRemove = function (key) {
    delete memoryPrefs[window.prefStorageKey(key)];
  };
})();
