/**
 * The week layout (BURROW_WALL_LAYOUT=week): Mealie's answers shaped into the
 * meals band and the shopping list, the read-through cache, and the rolling
 * seven days. Every dish, item and day here is made up.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  foldMealPlan, mealieConfig, mealieWeek, pickList, readMealie, resetMealieCache, shapeList, weekDays,
} from '../server/modules/grocery/mealie.ts';
import { eventsOn, rollingDays, weekHomeDays } from '../client/src/wall/week-home/weekHome.ts';
import type { CalendarEvent } from '../client/src/api.ts';

const KEYS = ['BURROW_MEALIE_URL', 'BURROW_MEALIE_TOKEN', 'BURROW_MEALIE_SHOPPING_LIST', 'BURROW_WALL_LAYOUT'] as const;
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetMealieCache();
});

describe('Mealie shaping', () => {
  test('config needs both a URL and a token, and drops a trailing slash', () => {
    expect(mealieConfig({ BURROW_MEALIE_URL: 'http://m:9925/' })).toBeNull();
    expect(mealieConfig({ BURROW_MEALIE_URL: 'http://m:9925/', BURROW_MEALIE_TOKEN: 't' }))
      .toEqual({ url: 'http://m:9925', token: 't', list: null });
  });

  test('the plan folds to one lunch and one dinner a day, paginated or plain', () => {
    const days = weekDays('2026-12-04');
    const entries = [
      { date: '2026-12-04', entryType: 'lunch', title: 'Wraps' },
      { date: '2026-12-04', entryType: 'dinner', recipe: { name: 'Pizza' } },
      { date: '2026-12-04', entryType: 'dinner', text: 'Salad' },
      { date: '2026-12-05', entryType: 'breakfast', title: 'Eggs' },
      { date: '2026-12-20', entryType: 'dinner', title: 'Out of range' },
    ];
    const folded = foldMealPlan({ items: entries }, days);
    expect(folded).toHaveLength(7);
    expect(folded[0]).toEqual({ day: '2026-12-04', lunch: 'Wraps', dinner: 'Pizza · Salad' });
    expect(folded[1]).toEqual({ day: '2026-12-05', lunch: null, dinner: null });
    expect(foldMealPlan(entries, days)[0]!.dinner).toBe('Pizza · Salad');
  });

  test('a list puts unticked items first and counts only those', () => {
    const list = shapeList({
      name: 'Groceries',
      listItems: [
        { id: 'a', display: 'Milk', checked: true },
        { id: 'b', note: 'Bread' },
        { id: 'c', food: { name: 'Eggs' }, checked: false },
        { id: 'd' },
      ],
    });
    expect(list).toEqual({
      list: 'Groceries',
      items: [{ id: 'b', text: 'Bread', checked: false }, { id: 'c', text: 'Eggs', checked: false }, { id: 'a', text: 'Milk', checked: true }],
      total: 2,
    });
  });

  test('the list is picked by name or id, else the first', () => {
    const lists = { items: [{ id: '1', name: 'Hardware' }, { id: '2', name: 'Groceries' }] };
    expect(pickList(lists, 'groceries')).toMatchObject({ id: '2' });
    expect(pickList(lists, '1')).toMatchObject({ id: '1' });
    expect(pickList(lists, 'nope')).toMatchObject({ id: '1' });
    expect(pickList({ items: [] }, null)).toBeNull();
  });
});

describe('reading Mealie', () => {
  const answers: Record<string, unknown> = {
    '/api/households/mealplans': [{ date: '2026-12-04', entryType: 'dinner', title: 'Tacos' }],
    '/api/households/shopping/lists': { items: [{ id: 'L1', name: 'Groceries' }] },
    '/api/households/shopping/lists/L1': { name: 'Groceries', listItems: [{ id: 'x', display: 'Limes' }] },
  };
  function fakeFetch(calls: string[], fail = false): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok');
      if (fail) throw new Error('down');
      return new Response(JSON.stringify(answers[url.pathname] ?? null), { status: answers[url.pathname] ? 200 : 404 });
    }) as typeof fetch;
  }

  test('reads the plan with both date spellings, then the chosen list', async () => {
    const calls: string[] = [];
    const seen: string[] = [];
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(String(input));
      return fakeFetch(calls)(input, init);
    }) as typeof fetch;
    const block = await readMealie({ url: 'http://m', token: 'tok', list: null }, '2026-12-04', fetcher);
    expect(seen[0]).toContain('start_date=2026-12-04&end_date=2026-12-10&startDate=2026-12-04&endDate=2026-12-10');
    expect(block.meals[0]!.dinner).toBe('Tacos');
    expect(block.shopping?.items.map((item) => item.text)).toEqual(['Limes']);
  });

  test('caches for a minute, and keeps the last answer when Mealie goes down', async () => {
    process.env.BURROW_MEALIE_URL = 'http://m';
    process.env.BURROW_MEALIE_TOKEN = 'tok';
    const calls: string[] = [];
    const first = await mealieWeek('2026-12-04', 1_000, fakeFetch(calls));
    expect(first?.stale).toBe(false);
    const count = calls.length;
    await mealieWeek('2026-12-04', 30_000, fakeFetch(calls));
    expect(calls.length).toBe(count);
    const later = await mealieWeek('2026-12-04', 120_000, fakeFetch(calls, true));
    expect(later?.stale).toBe(true);
    expect(later?.meals[0]!.dinner).toBe('Tacos');
  });

  test('with no Mealie and demo off, there is no block', async () => {
    delete process.env.BURROW_MEALIE_URL;
    delete process.env.BURROW_MEALIE_TOKEN;
    expect(await mealieWeek('2026-12-04')).toBeNull();
  });
});

describe('the rolling week', () => {
  const ev = (id: string, days: string[], extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id, feed: 'family', title: id, location: null, all_day: false, start: `${days[0]}T09:00:00Z`, end: null,
    start_date: days[0]!, end_date: days[days.length - 1]!, days, start_label: '9:00 AM', end_label: null, ...extra,
  } as CalendarEvent);

  test('starts today and runs seven days, across a month end', () => {
    expect(rollingDays('2026-12-28')).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  });

  test('all-day first, long events read "All day" after their first day, and a day keeps three', () => {
    const events = [
      ev('late', ['2026-12-04'], { start: '2026-12-04T18:00:00Z', start_label: '6:00 PM' }),
      ev('camp', ['2026-12-03', '2026-12-04']),
      ev('holiday', ['2026-12-04'], { all_day: true }),
      ...['a', 'b', 'c', 'd'].map((id) => ev(id, ['2026-12-04'])),
    ];
    const on = eventsOn(events, '2026-12-04');
    expect(on.events[0]!.title).toBe('holiday');
    expect(on.events.find((event) => event.id === 'camp')!.time).toBe('All day');
    expect(on.events).toHaveLength(3);
    expect(on.more).toBe(4);
    const timed = eventsOn([ev('lesson', ['2026-12-04'], { start_date: null as unknown as string, start_label: '3:30 PM' })], '2026-12-04');
    expect(timed.events[0]!.time).toBe('3:30 PM');
  });

  test("Mealie's dinner wins; a day it leaves empty takes the Burrow's own dinner", () => {
    const days = weekHomeDays({
      today: '2026-12-04',
      events: [],
      meals: [{ day: '2026-12-04', lunch: 'Wraps', dinner: 'Pizza' }, { day: '2026-12-05', lunch: null, dinner: null }],
      dinners: [{ day: '2026-12-04', dish: 'Soup' }, { day: '2026-12-05', dish: 'Curry' }],
    });
    expect(days[0]).toMatchObject({ today: true, name: 'FRI', date: 4, lunch: 'Wraps', dinner: 'Pizza' });
    expect(days[1]).toMatchObject({ today: false, lunch: null, dinner: 'Curry' });
  });
});
