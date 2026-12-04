// Catch the browser's one-click install offer even if it comes before the app has loaded (install.js picks it up).
// A file of its own: the site's Content-Security-Policy lets no script written into a page run.
addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault();
  window.__bip = e;
});

// Light or dark, before anything is drawn (no white flash at night). 'auto' (the default): light from 7 am to 7 pm, dark otherwise,
// checked every minute; or the person's own choice, kept on this device. window.__theme lets the switch change it.
(function () {
  var KEY = 'theme-mode';
  function mode() {
    try {
      var m = (localStorage.getItem(KEY) || '').replace(/"/g, '');
      return m === 'light' || m === 'dark' ? m : 'auto';
    } catch {
      return 'auto';
    }
  }
  function apply() {
    var m = mode(),
      h = new Date().getHours(),
      t = m === 'auto' ? (h >= 7 && h < 19 ? 'light' : 'dark') : m;
    if (document.documentElement.dataset.theme !== t) {
      document.documentElement.dataset.theme = t;
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = t === 'dark' ? '#0f131b' : '#FFFFFF';
    }
  }
  apply();
  setInterval(apply, 60000);
  window.__theme = {
    mode: mode,
    set: function (m) {
      try {
        if (m === 'auto') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, m);
      } catch {}
      apply();
    },
  };
})();
