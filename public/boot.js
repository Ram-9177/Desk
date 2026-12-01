// Catch the browser's one-click install offer even if it comes before the app has loaded (install.js picks it up).
// A file of its own: the site's Content-Security-Policy lets no script written into a page run.
addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault();
  window.__bip = e;
});
