// ONE Desk service worker: makes the app installable and lets the screens open without a connection.
// Network first, so a new deploy shows up on the next load; the cache is only the offline fallback.
// API calls (tickets, sign-in, files) always go to the server and are never cached.
const CACHE = 'onedesk-v100';
const SHELL = [
  './',
  'index.html',
  'boot.js',
  'app.js',
  'screens/bot.js',
  'screens/email.js',
  'screens/food.js',
  'screens/kitchen.js',
  'screens/new-ticket.js',
  'screens/notices-public.js',
  'screens/notices.js',
  'screens/public.js',
  'screens/queue.js',
  'screens/reports.js',
  'screens/services.js',
  'screens/sla.js',
  'screens/staff.js',
  'screens/tenants.js',
  'screens/users.js',
  'screens/workspace.js',
  'ui/base.js',
  'ui/components.js',
  'ui/nav.js',
  'router.js',
  'shared.js',
  'install.js',
  'canteen.js',
  'canteen/core.js',
  'canteen/print.js',
  'canteen/staff.js',
  'canteen/student.js',
  'canteen/tabs/counter.js',
  'canteen/tabs/inventory.js',
  'canteen/tabs/kitchen.js',
  'canteen/tabs/menu.js',
  'canteen/tabs/orders.js',
  'canteen/tabs/printers.js',
  'canteen/tabs/report.js',
  'canteen/tabs/setup.js',
  'canteen/time-menus.js',
  'leads.js',
  'styles/01-base.css',
  'styles/02-public.css',
  'styles/03-shell.css',
  'styles/04-tickets.css',
  'styles/05-home.css',
  'styles/06-bot-food.css',
  'styles/07-components.css',
  'styles/08-app-shell.css',
  'styles/09-dashboard.css',
  'styles/10-ticket-detail.css',
  'styles/11-ui-pass.css',
  'styles/12-suggestions.css',
  'styles/13-accents.css',
  'styles/14-food-scores.css',
  'styles/15-fair-score.css',
  'styles/16-notices.css',
  'styles/17-canteen.css',
  'styles/18-canteen-counter.css',
  'styles/19-canteen-setup.css',
  'styles/20-mail.css',
  'styles/21-admin-features.css',
  'styles/22-leads.css',
  'styles/23-audit-fixes.css',
  'styles/24-desktop-nav.css',
  'styles/25-canteen-devices.css',
  'styles/26-tenants.css',
  'styles/27-reports-menus-audit.css',
  'logo.png',
  'logo-mark.png',
  'favicon.png',
  'icon-192.png',
  'manifest.webmanifest',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', e => {
  const req = e.request,
    url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? caches.match('index.html') : Response.error())),
  );
});
