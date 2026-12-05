// A small bottom sheet of actions (phones): rows of [icon, label, action]. Tapping a row closes the sheet, then acts.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Tile } from './desk.tsx';

export type SheetRow = [icon: string, label: string, act: () => void];
export function ActionSheet({ title, rows, onClose }: { title: string; rows: SheetRow[]; onClose: () => void }) {
  const x = useRef<HTMLButtonElement>(null);
  useEffect(() => x.current?.focus(), []);
  return createPortal(
    <>
      <div className="msheet-back asheet-back" onClick={onClose}></div>
      <div className="msheet asheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="grab"></div>
        <div className="msheet-h">
          <h2>{title}</h2>
          <button type="button" className="msheet-x" aria-label="Close" ref={x} onClick={onClose}>
            <Icon name="x" size={20} />
          </button>
        </div>
        {rows.map(([ic, l, act], i) => (
          <button
            key={i}
            type="button"
            className="mrow"
            data-i={i}
            onClick={() => {
              onClose();
              act();
            }}
          >
            <Tile icon={ic} size={18} />
            <span className="l">{l}</span>
            <span className="chv">
              <Icon name="chev" size={18} />
            </span>
          </button>
        ))}
      </div>
    </>,
    document.body,
  );
}
