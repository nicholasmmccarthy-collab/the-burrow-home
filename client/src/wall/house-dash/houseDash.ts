/**
 * The House dashboard's pure pieces (BURROW_HOUSE_VIEW=dash): the words each
 * card shows, so a test can pin them without a DOM.
 */
import type { HouseAircon } from '../../api.ts';

/** How often the wall reads the house, and how often the doorbell's picture refreshes. */
export const HOUSE_POLL_MS = 10_000;
export const HOUSE_CAMERA_MS = 5_000;
/** A ring newer than this when first seen pops the doorbell card; it closes itself after HOUSE_RING_SHOW_MS. */
export const HOUSE_RING_FRESH_MS = 3 * 60_000;
export const HOUSE_RING_SHOW_MS = 2 * 60_000;
/** A run of +/- taps is sent once, this long after the last tap (HA refuses commands 1.5 s apart). */
export const HOUSE_TARGET_SETTLE_MS = 900;

const MODE_WORDS: Record<string, string> = {
  off: 'off', cool: 'cooling', heat: 'heating', auto: 'auto', heat_cool: 'auto', dry: 'drying', fan_only: 'fan only',
  unavailable: 'not reachable', unknown: 'not reachable',
};

export function modeWord(ac: Pick<HouseAircon, 'mode' | 'available'>): string {
  if (!ac.available) return 'not reachable';
  return MODE_WORDS[ac.mode] ?? ac.mode.replace(/_/g, ' ');
}

export function clockWord(iso: string | null, tz: string | undefined, now: Date): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const opts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz };
  const day: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: tz };
  const time = new Intl.DateTimeFormat('en-US', opts).format(at);
  const sameDay = new Intl.DateTimeFormat('en-CA', day).format(at) === new Intl.DateTimeFormat('en-CA', day).format(now);
  if (sameDay) return time;
  const yesterday = new Intl.DateTimeFormat('en-CA', day).format(new Date(now.getTime() - 86_400_000));
  if (new Intl.DateTimeFormat('en-CA', day).format(at) === yesterday) return 'yesterday';
  return new Intl.DateTimeFormat('en-AU', { weekday: 'long', timeZone: tz }).format(at);
}

/** The line under the room's temperature. */
export function airconLine(ac: HouseAircon, tz: string | undefined, now: Date): string {
  if (!ac.available) return 'Home Assistant cannot reach it';
  if (ac.mode === 'off') {
    const since = clockWord(ac.since, tz, now);
    return since ? `Off since ${since}` : 'Off';
  }
  const parts = [ac.target !== null ? `Set to ${formatDeg(ac.target)}` : null, ac.fan ? `fan ${ac.fan.replace(/_/g, ' ')}` : null];
  return parts.filter(Boolean).join(' · ') || modeWord(ac);
}

export function formatDeg(value: number | null): string {
  if (value === null) return '—';
  return `${Number.isInteger(value) ? value : value.toFixed(1)}°`;
}

/** One step up or down, kept inside the aircon's own range. */
export function stepTarget(ac: HouseAircon, current: number | null, direction: 1 | -1): number {
  const from = current ?? ac.target ?? Math.round((ac.min + ac.max) / 2);
  const next = Math.round((from + direction * ac.step) / ac.step) * ac.step;
  return Math.min(ac.max, Math.max(ac.min, next));
}

export function lockWord(state: string): { word: string; locked: boolean } {
  if (state === 'locked') return { word: 'Locked', locked: true };
  if (state === 'unlocked') return { word: 'Unlocked', locked: false };
  if (state === 'locking') return { word: 'Locking…', locked: false };
  if (state === 'unlocking') return { word: 'Unlocking…', locked: false };
  if (state === 'jammed') return { word: 'Jammed', locked: false };
  if (state === 'open') return { word: 'Open', locked: false };
  return { word: 'Not reachable', locked: false };
}

/** Whether a ring just seen should pop the doorbell card: newer than the last seen, and fresh. */
export function freshRing(lastRang: string | null, seen: string | null, now: number): boolean {
  if (!lastRang || lastRang === seen) return false;
  const at = Date.parse(lastRang);
  return Number.isFinite(at) && now - at >= 0 && now - at < HOUSE_RING_FRESH_MS;
}
