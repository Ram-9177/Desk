// The Auto / Light / Dark switch. boot.js applies the theme (window.__theme); this draws the buttons and saves the choice.
import { useState } from 'react';

declare global {
  interface Window {
    __theme?: { mode: () => string; set: (m: string) => void };
  }
}
const MODES = [
  ['auto', 'Auto', 'Light by day (7 am – 7 pm), dark at night'],
  ['light', 'Light', 'Always light'],
  ['dark', 'Dark', 'Always dark'],
];
export function ThemeSwitch() {
  const [m, setM] = useState(() => window.__theme?.mode() || 'auto');
  return (
    <div className="th-sw" role="group" aria-label="Theme">
      {MODES.map(([k, l, t]) => (
        <button
          key={k}
          type="button"
          data-theme-mode={k}
          aria-pressed={m === k}
          title={t}
          onClick={() => {
            window.__theme?.set(k);
            setM(k);
          }}
        >
          {l}
        </button>
      ))}
    </div>
  );
}
