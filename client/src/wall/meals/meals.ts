/**
 * FAMILY → Meals: the page's pure pieces (week rows, slot states, labels,
 * paging), so tests can pin them without a DOM.
 */
import type { MealEntry, MealSlotName, MealsDay } from '../../api.ts';

/** The week re-reads this often while the page is shown. */
export const MEALS_POLL_MS = 60_000;
/** Search waits this long after the last key. */
export const MEALS_SEARCH_MS = 400;
/** The "Planned" note shows this long. */
export const MEALS_NOTE_MS = 3_000;
/** Method steps per page in the recipe sheet, and ingredients per page. */
export const MEALS_STEPS_PER_PAGE = 4;
export const MEALS_INGREDIENTS_PER_PAGE = 12;
/** FAMILY's sub-line on the dock and the bar when Meals replaces verses. */
export const FAMILY_MEALS_SUB = 'meals · tasks';
/** FAMILY's name on the dock and the bar when Meals is its first page. */
export const FAMILY_MEALS_TITLE = 'MEALS';
export const MEALS_PHOTO = '/api/panel/m/grocery/meals/image/';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parts(day: string): { weekday: number; date: number } {
  const at = new Date(`${day}T12:00:00Z`);
  return { weekday: at.getUTCDay(), date: at.getUTCDate() };
}

/** "Sun 6". */
export function shortDay(day: string): string {
  const { weekday, date } = parts(day);
  return `${WEEKDAY[weekday]} ${date}`;
}

/** "Wednesday 9", or "today". */
export function longDay(day: string, today: string): string {
  if (day === today) return 'today';
  const { weekday, date } = parts(day);
  return `${WEEKDAY_LONG[weekday]} ${date}`;
}

/** "Wednesday dinner", "today's lunch". */
export function slotWords(day: string, slot: MealSlotName, today: string): string {
  return day === today ? `today's ${slot}` : `${longDay(day, today)} ${slot}`;
}

export type SlotState = 'empty' | 'planned' | 'choosing';

export function slotState(entries: readonly MealEntry[], choosing: boolean): SlotState {
  if (choosing) return 'choosing';
  return entries.length ? 'planned' : 'empty';
}

/** What a slot reads: its meals joined with " · ". */
export function slotName(entries: readonly MealEntry[]): string {
  return entries.map((entry) => entry.name).join(' · ');
}

/** The slot's entry for Change, Clear and Replace: the first. */
export function slotEntry(days: readonly MealsDay[], day: string, slot: MealSlotName): MealEntry | null {
  return days.find((d) => d.day === day)?.[slot][0] ?? null;
}

/** One page of a list: the items, which page, how many pages. */
export function pageOf<T>(list: readonly T[], page: number, size: number): { items: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const at = Math.min(pages, Math.max(1, page));
  return { items: list.slice((at - 1) * size, at * size), page: at, pages };
}

/** The sheet's plan button: plan an empty slot, or replace what is there. */
export function planLabel(day: string, slot: MealSlotName, today: string, current: MealEntry | null): string {
  if (current) return `Replace ${current.name}`;
  return day === today ? `Plan for today's ${slot}` : `Plan for ${longDay(day, today)} ${slot}`;
}

/** An error in words the family can act on. */
export function problemWords(error: unknown): string {
  const status = (error as { status?: number })?.status;
  if (status === 409) return 'That meal is already planned — tap it to change it.';
  if (status === 404) return 'That meal or recipe is not there any more.';
  return "Mealie isn't answering — nothing was changed.";
}
