/**
 * Rewrites the things Kokoro's text reader says wrongly (checked against its G2P output):
 * clock times, am/pm, UK phone numbers and dd/mm/yyyy dates. Prices (£3.50, 85p),
 * percentages and ordinals are already read well, so they are left alone.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ORDINAL = (day: number) =>
  `${day}${day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th'}`;

const ampm = (suffix?: string) => (suffix ? ` ${suffix.toLowerCase().startsWith('a') ? 'a.m.' : 'p.m.'}` : '');

const clock = (hour: string, minutes: string, suffix?: string) => {
  const m = Number(minutes);
  const spoken = m === 0 ? (suffix ? `${Number(hour)}` : `${Number(hour)} o'clock`) : m < 10 ? `${Number(hour)} oh ${m}` : `${Number(hour)} ${m}`;
  return spoken + ampm(suffix);
};

const digits = (number: string) =>
  number
    .trim()
    .split(/\s+/)
    .map((group) => group.split('').map((digit) => (digit === '0' ? 'oh' : digit)).join(' '))
    .join(', ');

export const speakable = (text: string) =>
  text
    // 12/03/2026 → the 12th of March 2026 (UK order)
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (all, d, m, y) =>
      Number(d) >= 1 && Number(d) <= 31 && Number(m) >= 1 && Number(m) <= 12 ? `the ${ORDINAL(Number(d))} of ${MONTHS[Number(m) - 1]} ${y}` : all,
    )
    // UK phone numbers: 07700 900123, 0161 496 0000 → read digit by digit, "oh" for zero
    .replace(/\b0\d{2,4}(?: ?\d{3,4}){1,2}\b/g, (all) => (all.replace(/\s/g, '').length >= 10 ? digits(all) : all))
    // 9:15, 10:05am, 9:00 → nine fifteen, ten oh five a.m., nine o'clock
    .replace(/\b([01]?\d|2[0-3]):([0-5]\d)(?:\s*([ap])\.?m\.?\b)?/gi, (_all, h, m, s) => clock(h, m, s))
    // 5.30pm → five thirty p.m. (a dot only counts as a time when am/pm follows)
    .replace(/\b(1[0-2]|0?\d)\.([0-5]\d)\s*([ap])\.?m\.?\b/gi, (_all, h, m, s) => clock(h, m, s))
    // 9am, 3 pm → nine a.m.
    .replace(/\b(1[0-2]|0?\d)\s*([ap])\.?m\.?(?=[\s,.;:!?)]|$)/gi, (_all, h, s) => `${Number(h)}${ampm(s)}`)
    // "9 a.m." at the end of a sentence keeps one full stop
    .replace(/([ap]\.m\.)\./g, '$1');
