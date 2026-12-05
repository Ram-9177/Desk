// Printing from the screens: the vouchers on the paper chosen on this computer (remembered), with the campus's header
import { useBoot } from './api.ts';
import { printPage, vouchersPage, type Printable } from './lib/print.ts';

export const paper = () => {
  try {
    return JSON.parse(localStorage.getItem('acc-paper') || '"a4_single"') as string;
  } catch {
    return 'a4_single';
  }
};
export const setPaper = (p: string) => {
  try {
    localStorage.setItem('acc-paper', JSON.stringify(p));
  } catch {
    /* private mode */
  }
};
export const usePrint = () => {
  const boot = useBoot();
  return (list: Printable[]) => printPage(vouchersPage(list, boot.data?.settings || {}, paper()));
};
