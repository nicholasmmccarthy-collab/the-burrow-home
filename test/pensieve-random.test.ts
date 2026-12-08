/**
 * The random photo mode (BURROW_PENSIEVE_MODE=random): a random handful from
 * the whole library, stored in the day's shape, captioned by its own dates,
 * and on the front page stills fill in behind too few Live Photos. The default
 * (on this day) is unchanged. Every photo here is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keptRandomSet, pensieveMode, randomPayload, RANDOM_SIZE } from '../server/modules/pensieve/sync.ts';
import type { StoredItem } from '../server/modules/pensieve/items.ts';
import { leadCaption, leadHeadline, leadOrder, LEAD_FILL } from '../client/src/wall/front/front.ts';
import { photoCard } from '../client/src/wall/home/photo.ts';
import type { PensievePanelBlock, PensieveSlide } from '../client/src/api.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, takenAt: string, extra: Partial<StoredItem> = {}): StoredItem => ({
  id: id(n), kind: 'image', year: Number(takenAt.slice(0, 4)), takenAt, people: [], place: null, durationSec: null, w: 4, h: 3, ...extra,
});

describe('the mode', () => {
  test('random only when asked; on this day otherwise', () => {
    expect(pensieveMode({})).toBe('today');
    expect(pensieveMode({ BURROW_PENSIEVE_MODE: 'today' })).toBe('today');
    expect(pensieveMode({ BURROW_PENSIEVE_MODE: ' Random ' })).toBe('random');
    expect(RANDOM_SIZE).toBeGreaterThanOrEqual(100);
  });

  test('a random answer is laid out by year, newest first, stills and Live Photos kept, videos and the future dropped', () => {
    const payload = randomPayload([
      item(1, '2019-03-02T10:00:00'),
      item(2, '2023-07-14T09:00:00', { livePhotoVideoId: id(90) }),
      item(3, '2019-11-30T18:00:00'),
      item(4, '2021-01-01T00:00:00', { kind: 'video', durationSec: 5 }),
      item(5, '2031-01-01T00:00:00'),
    ], [{ year: 2023, count: 10 }], 2026);
    expect(payload.years.map((year) => year.year)).toEqual([2023, 2019]);
    expect(payload.years[0]!.live?.map((entry) => entry.id)).toEqual([id(2)]);
    expect(payload.years[1]!.count).toBe(2);
    expect(payload.total).toBe(3);
    expect(payload.library).toEqual([{ year: 2023, count: 10 }]);
  });
});

describe('the wall in random mode', () => {
  const slide = (n: number, year: number, taken?: string): PensieveSlide => ({
    year, ago: 'x', people: [], place: 'Como', src: `/api/panel/m/pensieve/asset/${id(n)}/preview`, ...(taken ? { taken } : {}),
  });
  const now = new Date('2026-12-05T04:00:00Z');

  test('headline drops "today" only in random mode', () => {
    expect(leadHeadline(2019, now)).toMatch(/Years Ago Today$/);
    expect(leadHeadline(2019, now, true)).toMatch(/Years Ago$/);
    expect(leadHeadline(2025, now, true)).toBe('One Year Ago');
  });

  test("the caption uses the photo's own date when the server sends it", () => {
    expect(leadCaption(slide(1, 2019, '2019-03-02'), now).when).toContain('March 2, 2019');
    expect(leadCaption(slide(1, 2019), now).when).not.toContain('March');
  });

  test('stills fill the front page behind too few Live Photos only when the server says so', () => {
    const slides = Array.from({ length: 20 }, (_, n) => slide(n + 1, 2020));
    const live = [{ src: slides[3]!.src, motion: `/api/panel/m/pensieve/motion/${id(4)}` }];
    const rest = { from: '21:00', to: '06:00' };
    expect(leadOrder(slides, { rest, live: [] })).toEqual([]);
    const filled = leadOrder(slides, { rest, live, stills: true });
    expect(filled).toHaveLength(LEAD_FILL);
    expect(filled[0]).toEqual({ slide: slides[3], motion: live[0]!.motion });
    expect(filled.slice(1).every((entry) => entry.motion === null)).toBe(true);
    expect(new Set(filled.map((entry) => entry.slide.src)).size).toBe(LEAD_FILL);
  });

  test('the photo card says where the photo is from, not "on this day"', () => {
    const block: PensievePanelBlock = { status: 'ok', asOf: '2026-12-05T03:00:00Z', slides: [slide(1, 2019)], mode: 'random' } as PensievePanelBlock;
    const view = photoCard(block, 0);
    expect(view.kind === 'photo' && view.caption).toBe('From 2019');
    const today = photoCard({ ...block, mode: undefined }, 0);
    expect(today.kind === 'photo' && today.caption).toBe('On this day, 2019');
  });
});

describe('the front page calendar', () => {
  test('a feed the house never set up does not hide a healthy family calendar', async () => {
    const { calendarHeard } = await import('../client/src/wall/front/front.ts');
    const { houseDay } = await import('../client/src/wall/home/header.ts');
    const now = new Date('2026-12-05T04:00:00Z');
    const feed = (id: string, state: string, stale: boolean) => ({ id, label: id, person: null, state, account_email: null, last_synced_at: null, last_error: null, stale });
    const view = (feeds: ReturnType<typeof feed>[]) => ({ date: houseDay(now), stale: true, synced_at: null, feeds }) as never;
    expect(calendarHeard(view([feed('family', 'connected', false), feed('work', 'not_connected', true)]), now)).toBe(true);
    expect(calendarHeard(view([feed('family', 'connected', true), feed('work', 'not_connected', true)]), now)).toBe(false);
    expect(calendarHeard(view([feed('family', 'connected', false), feed('work', 'error', true)]), now)).toBe(false);
    expect(calendarHeard(view([feed('family', 'not_connected', true), feed('work', 'not_connected', true)]), now)).toBe(false);
  });
});

test('an overall stale view with no feed to blame still holds the calendar', async () => {
  const { calendarHeard } = await import('../client/src/wall/front/front.ts');
  const { houseDay } = await import('../client/src/wall/home/header.ts');
  const now = new Date('2026-12-05T04:00:00Z');
  const family = { id: 'family', label: 'Family', person: null, state: 'connected', account_email: null, last_synced_at: null, last_error: null, stale: false };
  expect(calendarHeard({ date: houseDay(now), stale: true, synced_at: null, feeds: [family] } as never, now)).toBe(false);
  expect(calendarHeard({ date: houseDay(now), stale: false, synced_at: null, feeds: [family] } as never, now)).toBe(true);
});

describe('random mode shows each photograph whole on the screen saver', () => {
  test('the lead is marked whole only in random mode, and whole means contain, not cover', () => {
    const view = readFileSync(join(import.meta.dir, '../client/src/wall/front/FrontPageView.tsx'), 'utf8');
    expect(view).toContain("whole={blocks?.pensieve?.mode === 'random'}");
    const lead = readFileSync(join(import.meta.dir, '../client/src/wall/front/LeadPhoto.tsx'), 'utf8');
    expect(lead).toContain("data-fit={whole ? 'whole' : undefined}");
    const css = readFileSync(join(import.meta.dir, '../client/src/wall/front/wall-front.css'), 'utf8');
    expect(css).toMatch(/\.wall-front-lead\[data-fit="whole"\] \.wall-front-plate img,\s*\.wall-front-lead\[data-fit="whole"\] \.wall-front-clip \{ object-fit: contain;/);
  });
});

describe('random mode keeps one set a day', () => {
  const set = { total: 1, years: [], mode: 'random' };
  test("today's stored random set is kept; another day's, an on-this-day set, or none is not", () => {
    expect(keptRandomSet({ day: '2026-12-06', payload: JSON.stringify(set) }, '2026-12-06')).toEqual(set as never);
    expect(keptRandomSet({ day: '2026-12-05', payload: JSON.stringify(set) }, '2026-12-06')).toBeNull();
    expect(keptRandomSet({ day: '2026-12-06', payload: JSON.stringify({ total: 1, years: [] }) }, '2026-12-06')).toBeNull();
    expect(keptRandomSet({ day: '2026-12-06', payload: 'not json' }, '2026-12-06')).toBeNull();
    expect(keptRandomSet(null, '2026-12-06')).toBeNull();
  });
});
