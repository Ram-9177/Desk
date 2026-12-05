// Accounts (#/c/accounts): the screens are written in React (web/accounts/, built into public/accounts-app/ by
// `npm run build:web`). This page loads them and mounts them inside ONE Desk's own page, handing over ONE Desk's API
// helper (sign-in, campus, offline messages), its toast and icons: so sign-in, the menu and the campus picker stay ONE Desk's.
let H; // { api, toast, I, me }
let unmount = null;
export const initAccounts = h => {
  H = h;
};
// leaving Accounts (another screen, another campus) takes the React screens down
addEventListener('hashchange', () => {
  if (unmount && !location.hash.startsWith('#/c/accounts')) {
    unmount();
    unmount = null;
  }
});
export async function accountsPage(main) {
  if (unmount) {
    unmount();
    unmount = null;
  }
  let app;
  try {
    app = await import('./accounts-app/accounts-app.js');
  } catch {
    main.innerHTML = '<p class="err">Accounts could not be loaded. Check your connection and open it again.</p>';
    return;
  }
  main.innerHTML = '';
  unmount = app.mount(main, {
    api: (path, opts) => H.api(path, opts),
    toast: m => H.toast(m),
    icon: (name, size) => H.I(name, size),
    me: () => H.me(),
    tenant: () => localStorage.getItem('tid') || '',
  });
}
