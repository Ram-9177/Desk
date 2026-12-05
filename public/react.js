// The screens written in React (web/<name>/, built into public/apps/ by `npm run build:web`) are mounted inside
// ONE Desk's own page by reactPage('<name>'): it hands over ONE Desk's API helper (sign-in, campus, offline messages),
// its toast and icons, so sign-in, the menu and the campus picker stay ONE Desk's. Leaving the screen takes it down.
let H = null; // { api, toast, I, me, role, multi, reroute }
let current = null; // { base, unmount }
export const initReact = h => {
  H = h;
};
export const takeDown = () => {
  if (current) {
    current.unmount();
    current = null;
  }
};
addEventListener('hashchange', () => {
  if (current && !location.hash.startsWith(current.base)) takeDown();
});
// mount the screen set <name> into el; it owns every address under base (#/c/<name>, #/d/<campus>/canteen …)
export async function mountReact(name, el, base, title = name) {
  takeDown();
  let app;
  try {
    app = await import(`./apps/${name}-app.js`);
  } catch {
    el.innerHTML = `<p class="err">${title} could not be loaded. Check your connection and open it again.</p>`;
    return;
  }
  el.innerHTML = '';
  current = {
    base,
    unmount: app.mount(el, {
      api: (path, opts) => H.api(path, opts),
      toast: (m, ms) => H.toast(m, ms),
      icon: (n, size) => H.I(n, size),
      me: () => H.me?.() || '',
      role: () => H.role?.() || '',
      multi: () => !!H.multi?.(),
      tenant: () => localStorage.getItem('tid') || '',
      reroute: () => H.reroute?.(),
      desk: () => H.desk?.(),
      bell: () => H.bell?.(),
    }),
  };
}
// a desk screen (#/c/<name>) inside ONE Desk's signed-in page
export const reactPage =
  (name, title = name) =>
  main =>
    mountReact(name, main, '#/c/' + name, title);
