// Amounts are bigints in token base units everywhere; these turn them into text and back.
import { formatUnits, parseUnits, type Address } from 'viem';

/** 1234567.5 -> "1,234,567.50": at least `minFraction` decimals, at most `maxFraction`, never rounded up. */
export function formatAmount(value: bigint, decimals: number, minFraction = 2, maxFraction = 6): string {
  const negative = value < 0n;
  const [whole = '0', fraction = ''] = formatUnits(negative ? -value : value, decimals).split('.');
  const min = Math.min(minFraction, decimals);
  let shown = fraction.slice(0, Math.max(min, maxFraction)).replace(/0+$/, '');
  if (shown.length < min) shown = shown.padEnd(min, '0');
  // a non-zero amount below the last shown digit must not read as zero
  if (value !== 0n && /^0*$/.test(shown) && whole === '0' && fraction.replace(/0+$/, '').length > shown.length) {
    shown = fraction.replace(/0+$/, '');
  }
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '−' : ''}${grouped}${shown ? `.${shown}` : ''}`;
}

/** What the user typed ("1,250.5") as base units, or null when it is not an amount of this token. */
export function parseAmount(text: string, decimals: number): bigint | null {
  const t = text.trim().replace(/,/g, '');
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const fraction = t.split('.')[1] ?? '';
  if (fraction.length > decimals) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

/** A whole number (token id, ERC-1155 quantity), or null. */
export function parseWhole(text: string): bigint | null {
  const t = text.trim();
  if (!/^\d{1,78}$/.test(t)) return null;
  const v = BigInt(t);
  return v < 1n << 256n ? v : null;
}

/** Plain decimal text for an input field (no grouping). */
export function inputAmount(value: bigint, decimals: number): string {
  return formatUnits(value, decimals);
}

export function shortAddress(a: string): string {
  return a.startsWith('0x') && a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function isAddressText(text: string): text is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(text.trim());
}

/** 125000 ms -> "2:05". */
export function duration(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

const DAY_MS = 86_400_000;

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function dayLabel(ts: number, now = Date.now()): string {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY_MS);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear();
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
