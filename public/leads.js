// Leads (#/c/leads): the screens are written in React (web/leads/, built into public/apps/ by `npm run build:web`).
// This page loads them and mounts them inside ONE Desk's own page, handing over ONE Desk's API helper (sign-in, campus,
// offline messages), its toast and icons: so sign-in, the menu and the campus picker stay ONE Desk's.
let H; // { api, toast, I, me, reroute }
let unmount = null;
export const initLeads = h => {
  H = h;
};
// leaving Leads (another screen, another campus) takes the React screens down
addEventListener('hashchange', () => {
  if (unmount && !location.hash.startsWith('#/c/leads')) {
    unmount();
    unmount = null;
  }
});
export async function leadsPage(main) {
  if (unmount) {
    unmount();
    unmount = null;
  }
  let app;
  try {
    app = await import('./apps/leads-app.js');
  } catch {
    main.innerHTML = '<p class="err">Leads could not be loaded. Check your connection and open it again.</p>';
    return;
  }
  main.innerHTML = '';
  unmount = app.mount(main, {
    api: (path, opts) => H.api(path, opts),
    toast: m => H.toast(m),
    icon: (name, size) => H.I(name, size),
    me: () => H.me?.() || '',
    tenant: () => localStorage.getItem('tid') || '',
    reroute: () => H.reroute?.(),
  });
}
