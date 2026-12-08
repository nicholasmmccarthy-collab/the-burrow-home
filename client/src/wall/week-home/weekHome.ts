/**
 * The week layout's pure pieces (BURROW_WALL_LAYOUT=week): which seven days,
 * which events fall on each, and the meals band's lines. No React here, so a
 * test can pin them without a DOM.
 */
import type { CalendarEvent, GroceryDinner, MealDay } from '../../api.ts';
import { addDays, compactClock } from '../views/month.ts';

/** A column holds four two-line events and a "+N more" line inside the card's 657px (no scroll). */
export const WEEK_HOME_EVENTS_PER_DAY = 4;
/** Two columns of seven rows down to the dock; past that, twelve and a "+N more" line. */
export const WEEK_HOME_SHOPPING_ROWS = 14;

const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

export type WeekHomeDay = {
  day: string;
  name: string;
  date: number;
  today: boolean;
  events: { id: string; feed: CalendarEvent['feed']; time: string; title: string }[];
  more: number;
  lunch: string | null;
  dinner: string | null;
};

/** Today and the next six days: the week rolls forward, it never starts on Sunday. */
export function rollingDays(today: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(today, i));
}

function dayParts(day: string): { name: string; date: number } {
  const at = new Date(`${day}T12:00:00Z`);
  return { name: DAY_NAMES[at.getUTCDay()]!, date: at.getUTCDate() };
}

/** All-day events first, then by start; a day keeps at most `limit` and counts the rest. */
export function eventsOn(events: readonly CalendarEvent[], day: string, limit = WEEK_HOME_EVENTS_PER_DAY): Pick<WeekHomeDay, 'events' | 'more'> {
  const on = events
    .filter((event) => Array.isArray(event.days) && event.days.includes(day))
    .sort((a, b) => Number(b.all_day) - Number(a.all_day) || (a.start ?? '').localeCompare(b.start ?? ''));
  const kept = on.slice(0, limit).map((event) => ({
    id: event.id,
    feed: event.feed,
    // A long event's later days read "all day", not its first day's clock. A
    // timed event carries no start_date, so its first day is days[0].
    time: event.all_day || (event.start_date ?? event.days[0]) !== day ? 'All day' : compactClock(event.start_label),
    title: event.title,
  }));
  return { events: kept, more: on.length - kept.length };
}

/**
 * The seven columns. Meals come from Mealie when the block is there; a day
 * Mealie leaves without a dinner falls back to the Burrow's own dinner line.
 */
export function weekHomeDays(input: {
  today: string;
  events: readonly CalendarEvent[] | null | undefined;
  meals: readonly MealDay[] | null | undefined;
  dinners: readonly GroceryDinner[] | null | undefined;
}): WeekHomeDay[] {
  const meals = new Map((input.meals ?? []).map((meal) => [meal.day, meal]));
  const dinners = new Map((input.dinners ?? []).map((entry) => [entry.day, entry.dish]));
  return rollingDays(input.today).map((day) => {
    const meal = meals.get(day);
    return {
      day,
      ...dayParts(day),
      today: day === input.today,
      ...eventsOn(input.events ?? [], day),
      lunch: meal?.lunch ?? null,
      dinner: meal?.dinner ?? dinners.get(day) ?? null,
    };
  });
}
