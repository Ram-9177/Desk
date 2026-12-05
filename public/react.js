// The screens written in React (web/<name>/, built into public/apps/ by `npm run build:web`) are mounted inside
// ONE Desk's own page by reactPage('<name>'): it hands over ONE Desk's API helper (sign-in, campus, offline messages),
// its toast and icons, so sign-in, the menu and the campus picker stay ONE Desk's. Leaving the screen takes it down.
let H = null; // { api, toast, I, me, role, multi, reroute }
let current = null; // { name, unmount }
export const initReact = h => {
  H = h;
};
const takeDown = () => {
  if (current) {
    current.unmount();
    current = null;
  }
};
addEventListener('hashchange', () => {
  if (current && !location.hash.startsWith('#/c/' + current.name)) takeDown();
});
export const reactPage =
  (name, title = name) =>
  async main => {
    takeDown();
    let app;
    try {
      app = await import(`./apps/${name}-app.js`);
    } catch {
      main.innerHTML = `<p class="err">${title} could not be loaded. Check your connection and open it again.</p>`;
      return;
    }
    main.innerHTML = '';
    current = {
      name,
      unmount: app.mount(main, {
        api: (path, opts) => H.api(path, opts),
        toast: (m, ms) => H.toast(m, ms),
        icon: (n, size) => H.I(n, size),
        me: () => H.me?.() || '',
        role: () => H.role?.() || '',
        multi: () => !!H.multi?.(),
        tenant: () => localStorage.getItem('tid') || '',
        reroute: () => H.reroute?.(),
      }),
    };
  };
