/* YYYY-MM-DD strings, built from local calendar fields only, so nothing shifts across time zones. */

export const pad = (n: number) => String(n).padStart(2, '0');
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
export const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const toDate = (iso: string) => {
  const m = ISO.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(NaN);
};
export const validIso = (iso: string | null | undefined): iso is string => !!iso && ISO.test(iso) && !Number.isNaN(toDate(iso).getTime());
export const todayIso = () => isoOf(new Date());
export const addDays = (iso: string, n: number) => { const d = toDate(iso); return isoOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
export const addMonths = (iso: string, n: number) => {
  const d = toDate(iso);
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return isoOf(new Date(first.getFullYear(), first.getMonth(), Math.min(d.getDate(), last)));
};
export const longDay = (iso: string) => toDate(iso).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

/** First day of the week for the user's locale (0 = Sunday). */
export function weekStartDay(): number {
  try {
    const loc = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    const info = loc.getWeekInfo?.() ?? loc.weekInfo;
    if (info) return info.firstDay % 7;
  } catch { /* engines without Intl.Locale week info fall through to the guess below */ }
  return /^en(-US)?$|-(US|CA|JP|BR|IL|KR|TW|PH|MX)$|^ja|^ko|^he/i.test(navigator.language) ? 0 : 1;
}
