// The Auto / Light / Dark switch. boot.js applies the theme (window.__theme); this only draws the buttons and saves the choice.
const MODES = [
  ['auto', 'Auto', 'Light by day (7 am – 7 pm), dark at night'],
  ['light', 'Light', 'Always light'],
  ['dark', 'Dark', 'Always dark'],
];
export const themeSwitch = () => {
  const m = window.__theme?.mode() || 'auto';
  return `<div class="th-sw" role="group" aria-label="Theme">${MODES.map(([k, l, t]) => `<button type="button" data-theme-mode="${k}" aria-pressed="${m === k}" title="${t}">${l}</button>`).join('')}</div>`;
};
export const wireTheme = root =>
  root.querySelectorAll('[data-theme-mode]').forEach(
    b =>
      (b.onclick = () => {
        window.__theme?.set(b.dataset.themeMode);
        root.querySelectorAll('[data-theme-mode]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      }),
  );
