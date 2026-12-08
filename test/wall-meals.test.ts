/**
 * FAMILY → Meals (server/modules/grocery/meals.ts, client/src/wall/meals/):
 * shaping Mealie's answers, the wall routes' guards (wall nets, dates, slots,
 * ids, occupied slots, confirmation, audit), the photo proxy's magic bytes,
 * the demo, and the page's pure helpers. Every recipe here is made up.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../server/db.ts';
import { HttpError } from '../server/lib/http.ts';
import type { PanelApiCtx } from '../server/module.ts';
import { houseDayOf } from '../server/modules/grocery/dinner.ts';
import { weekDays } from '../server/modules/grocery/mealie.ts';
import {
  dayInWeek, foldMealSlots, isWebp, mealsPanelApi, pageRecipes, parseMinutes, resetMealsDemo, shapeRecipe, shapeRecipeCard, timeWords,
  type RecipeCard,
} from '../server/modules/grocery/meals.ts';
import { longDay, pageOf, planLabel, problemWords, shortDay, slotName, slotState, slotWords } from '../client/src/wall/meals/meals.ts';

const TOKEN = 'secret-mealie-token-123';
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-06T02:00:00Z');
const TODAY = houseDayOf(NOW);
const DAYS = weekDays(TODAY);

describe('shaping Mealie', () => {
  test('free-text times read as minutes, and minutes as words', () => {
    expect(parseMinutes('1 hour 30 minutes')).toBe(90);
    expect(parseMinutes('1 hr 40')).toBe(100);
    expect(parseMinutes('45 min')).toBe(45);
    expect(parseMinutes('PT1H5M')).toBe(65);
    expect(parseMinutes('40')).toBe(40);
    expect(parseMinutes('a while')).toBeNull();
    expect(parseMinutes(null)).toBeNull();
    expect(timeWords(35)).toBe('35 min');
    expect(timeWords(60)).toBe('1 hr');
    expect(timeWords(100)).toBe('1 hr 40');
    expect(timeWords(null)).toBeNull();
  });

  test('a recipe card needs an id, slug and name; time falls back to prep + cook', () => {
    expect(shapeRecipeCard({ id: R1, slug: 'tacos', name: 'Tacos', totalTime: '30 minutes', image: 'abc', lastMade: '2026-11-01' }))
      .toEqual({ id: R1, slug: 'tacos', name: 'Tacos', minutes: 30, time: '30 min', image: true, lastMade: '2026-11-01' });
    expect(shapeRecipeCard({ id: R1, slug: 'pie', name: 'Pie', prepTime: '20 min', performTime: '50 min' })?.minutes).toBe(70);
    expect(shapeRecipeCard({ id: R1, name: 'No slug' })).toBeNull();
  });

  test('a full recipe takes ingredients from display, then note, then the food; steps from their text', () => {
    const recipe = shapeRecipe({
      id: R1, slug: 'tacos', name: 'Tacos', recipeYield: '4 serves', prepTime: '10 min', performTime: '20 min',
      recipeIngredient: [{ display: '500 g mince' }, { note: 'taco shells' }, { food: { name: 'cheese' } }, {}],
      recipeInstructions: [{ text: 'Brown the mince.' }, { title: 'Serve' }, {}],
    });
    expect(recipe).toMatchObject({ servings: '4 serves', prep: '10 min', cook: '20 min', ingredients: ['500 g mince', 'taco shells', 'cheese'], steps: ['Brown the mince.', 'Serve'] });
  });

  test('the week keeps entry and recipe ids per slot, and drops what is outside it', () => {
    const days = ['2026-12-06', '2026-12-07'];
    const week = foldMealSlots({ items: [
      { id: 7, date: '2026-12-06', entryType: 'dinner', recipeId: R1, recipe: { id: R1, slug: 'tacos', name: 'Tacos', image: 'x' } },
      { id: 8, date: '2026-12-06', entryType: 'dinner', title: 'Salad' },
      { id: 9, date: '2026-12-07', entryType: 'lunch', text: 'Leftovers' },
      { id: 10, date: '2026-12-07', entryType: 'breakfast', title: 'Toast' },
      { id: 11, date: '2026-12-20', entryType: 'dinner', title: 'Later' },
    ] }, days);
    expect(week[0]!.dinner).toEqual([
      { id: '7', recipeId: R1, slug: 'tacos', name: 'Tacos', image: true },
      { id: '8', recipeId: null, slug: null, name: 'Salad', image: false },
    ]);
    expect(slotName(week[0]!.dinner)).toBe('Tacos · Salad');
    expect(week[1]!.lunch.map((e) => e.name)).toEqual(['Leftovers']);
    expect(week[1]!.dinner).toEqual([]);
  });

  test('the library searches, filters quick under 40 minutes, puts never-made first, and pages six', () => {
    const card = (name: string, minutes: number | null, lastMade: string | null): RecipeCard => ({ id: name, slug: name, name, minutes, time: timeWords(minutes), image: false, lastMade });
    const cards = [card('B tacos', 30, '2026-11-01'), card('A pie', 70, null), card('C soup', 39, '2026-01-01'), card('D curry', 40, '2025-01-01')];
    expect(pageRecipes(cards, {}).items.map((c) => c.name)).toEqual(['A pie', 'B tacos', 'C soup', 'D curry']);
    expect(pageRecipes(cards, { filter: 'quick' }).items.map((c) => c.name)).toEqual(['B tacos', 'C soup']);
    expect(pageRecipes(cards, { filter: 'stale' }).items.map((c) => c.name)).toEqual(['A pie', 'D curry', 'C soup', 'B tacos']);
    expect(pageRecipes(cards, { q: 'TAC' }).items.map((c) => c.name)).toEqual(['B tacos']);
    const many = Array.from({ length: 13 }, (_, i) => card(`R${String(i).padStart(2, '0')}`, 10, null));
    expect(pageRecipes(many, { page: 3 })).toMatchObject({ page: 3, pages: 3, total: 13 });
    expect(pageRecipes(many, { page: 99 }).page).toBe(3);
  });

  test('only RIFF…WEBP bytes count as a photo', () => {
    expect(isWebp(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe(true);
    expect(isWebp(new TextEncoder().encode('\x89PNG\r\n\x1a\n0000'))).toBe(false);
    expect(isWebp(new Uint8Array(3))).toBe(false);
  });

  test('a plan date must be today or the next six days', () => {
    expect(dayInWeek(DAYS[6], TODAY)).toBe(DAYS[6]!);
    expect(() => dayInWeek('2020-01-01', TODAY)).toThrow();
    expect(() => dayInWeek('nope', TODAY)).toThrow();
  });
});

// ── the routes, with a fake Mealie ──

type Sent = { method: string; path: string; body: unknown; auth: string | null };

function fakeMealie(plan: unknown[], extra: Record<string, () => Response> = {}) {
  const sent: Sent[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const auth = new Headers(init?.headers).get('authorization');
    sent.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth });
    const key = `${method} ${url.pathname}`;
    if (extra[key]) return extra[key]!();
    if (key === 'GET /api/households/mealplans') return Response.json({ items: plan });
    if (method !== 'GET') return Response.json({ ok: true });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { fetcher, sent };
}

function ctxFor(db: DB, method: string, subPath: string, body?: unknown, ip = '127.0.0.1'): PanelApiCtx {
  return {
    db,
    req: new Request(`http://wall/api/panel/m/grocery${subPath}`, { method }),
    ip,
    method,
    subPath: subPath.split('?')[0]!,
    body: (async () => body) as PanelApiCtx['body'],
  };
}

async function answer(run: Promise<Response | null>): Promise<{ status: number; text: string }> {
  try {
    const res = await run;
    return { status: res?.status ?? 404, text: res ? await res.text() : '' };
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, text: err.message };
    throw err;
  }
}

function auditRows(db: DB): { action: string; target: string | null; meta: string | null }[] {
  return db.query<{ action: string; target: string | null; meta: string | null }, []>("SELECT action, target, meta FROM audit_log WHERE action LIKE 'grocery.meals.%' ORDER BY id").all();
}

describe('the wall routes, with Mealie', () => {
  const saved = { ...process.env };
  let db: DB;
  beforeEach(() => {
    process.env.BURROW_MEALIE_URL = 'http://mealie.test';
    process.env.BURROW_MEALIE_TOKEN = TOKEN;
    delete process.env.BURROW_WALL_NETS;
    db = openDb(':memory:');
    resetMealsDemo();
  });
  afterEach(() => {
    process.env = { ...saved };
    db.close();
  });

  const occupied = [{ id: 5, date: DAYS[1], entryType: 'dinner', groupId: 'g', userId: 'u', recipeId: R1, recipe: { id: R1, slug: 'tacos', name: 'Tacos' } }];

  test('the week carries entry ids and the token goes only to Mealie', async () => {
    const mealie = fakeMealie(occupied);
    const res = await answer(mealsPanelApi(ctxFor(db, 'GET', '/meals/week'), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(res.status).toBe(200);
    const week = JSON.parse(res.text);
    expect(week.today).toBe(TODAY);
    expect(week.days).toHaveLength(7);
    expect(week.days[1].dinner[0]).toMatchObject({ id: '5', recipeId: R1 });
    expect(res.text).not.toContain(TOKEN);
    expect(mealie.sent.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
  });

  test('planning an empty slot posts to Mealie and is audited', async () => {
    const mealie = fakeMealie(occupied);
    const res = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/plan', { date: DAYS[2], slot: 'lunch', recipeId: R2 }), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(res.status).toBe(200);
    const post = mealie.sent.find((s) => s.method === 'POST')!;
    expect(post.path).toBe('/api/households/mealplans');
    expect(post.body).toMatchObject({ date: DAYS[2], entryType: 'lunch', recipeId: R2 });
    expect(auditRows(db)).toEqual([{ action: 'grocery.meals.plan', target: R2, meta: JSON.stringify({ date: DAYS[2], slot: 'lunch', ok: true }) }]);
  });

  test('planning an occupied slot is refused before Mealie is written', async () => {
    const mealie = fakeMealie(occupied);
    const res = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/plan', { date: DAYS[1], slot: 'dinner', recipeId: R2 }), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(res.status).toBe(409);
    expect(mealie.sent.some((s) => s.method === 'POST')).toBe(false);
    expect(auditRows(db)[0]!.action).toBe('grocery.meals.plan');
  });

  test('bad slots, dates and ids are 400 and never reach Mealie', async () => {
    for (const body of [
      { date: DAYS[0], slot: 'breakfast', recipeId: R2 },
      { date: '2020-01-01', slot: 'dinner', recipeId: R2 },
      { date: DAYS[0], slot: 'dinner', recipeId: '../../etc' },
    ]) {
      const mealie = fakeMealie(occupied);
      const res = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/plan', body), db, { fetcher: mealie.fetcher, now: () => NOW }));
      expect(res.status).toBe(400);
      expect(mealie.sent).toHaveLength(0);
    }
  });

  test('writes from outside the wall nets are 404', async () => {
    process.env.BURROW_WALL_NETS = '10.27.24.0/24';
    const mealie = fakeMealie(occupied);
    const res = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/plan', { date: DAYS[2], slot: 'lunch', recipeId: R2 }, '192.168.9.9'), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(res.status).toBe(404);
    expect(mealie.sent).toHaveLength(0);
  });

  test('change replaces the recipe on an entry in this week; an entry outside it is refused', async () => {
    const mealie = fakeMealie(occupied);
    const ok = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/change', { entryId: '5', recipeId: R2 }), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(ok.status).toBe(200);
    const put = mealie.sent.find((s) => s.method === 'PUT')!;
    expect(put.path).toBe('/api/households/mealplans/5');
    expect(put.body).toMatchObject({ id: 5, recipeId: R2, groupId: 'g', userId: 'u', entryType: 'dinner' });
    expect((put.body as Record<string, unknown>).recipe).toBeUndefined();
    const missing = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/change', { entryId: '99', recipeId: R2 }), db, { fetcher: fakeMealie(occupied).fetcher, now: () => NOW }));
    expect(missing.status).toBe(404);
  });

  test('clear needs confirmed: true and an entry in this week', async () => {
    const without = fakeMealie(occupied);
    expect((await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/clear', { entryId: '5' }), db, { fetcher: without.fetcher, now: () => NOW }))).status).toBe(400);
    expect(without.sent).toHaveLength(0);
    const other = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/clear', { entryId: '6', confirmed: true }), db, { fetcher: fakeMealie(occupied).fetcher, now: () => NOW }));
    expect(other.status).toBe(404);
    const mealie = fakeMealie(occupied);
    const ok = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/clear', { entryId: '5', confirmed: true }), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(ok.status).toBe(200);
    expect(mealie.sent.find((s) => s.method === 'DELETE')?.path).toBe('/api/households/mealplans/5');
    expect(auditRows(db).map((r) => r.action)).toEqual(['grocery.meals.clear']);
  });

  test('a Mealie that refuses says so in plain words, without its body or the token', async () => {
    const mealie = fakeMealie(occupied, { 'POST /api/households/mealplans': () => new Response(`boom ${TOKEN}`, { status: 500 }) });
    const res = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/plan', { date: DAYS[3], slot: 'dinner', recipeId: R2 }), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(res.status).toBe(502);
    expect(res.text).toContain("Mealie isn't answering");
    expect(res.text).not.toContain(TOKEN);
    expect(res.text).not.toContain('boom');
    expect(auditRows(db)[0]!.meta).toContain('"ok":false');
  });

  test('adding to the shopping list falls back to the per-recipe path on an older Mealie', async () => {
    const mealie = fakeMealie(occupied, {
      'GET /api/households/shopping/lists': () => Response.json({ items: [{ id: 'list-1', name: 'Groceries' }] }),
      'GET /api/recipes': () => Response.json({ items: [{ id: R1, slug: 'tacos', name: 'Tacos' }] }),
      'GET /api/recipes/tacos': () => Response.json({ id: R1, slug: 'tacos', name: 'Tacos', recipeIngredient: [{ display: 'a' }, { display: 'b' }] }),
      'POST /api/households/shopping/lists/list-1/recipe': () => new Response('', { status: 404 }),
    });
    const res = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/shopping', { recipeId: R1 }), db, { fetcher: mealie.fetcher, now: () => NOW }));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ ok: true, added: 2 });
    expect(mealie.sent.some((s) => s.method === 'POST' && s.path === `/api/households/shopping/lists/list-1/recipe/${R1}`)).toBe(true);
    expect(auditRows(db).map((r) => r.action)).toEqual(['grocery.meals.shopping']);
  });

  test('the photo proxy refuses a non-UUID id and bytes that are not WebP', async () => {
    const png = fakeMealie([], { [`GET /api/media/recipes/${R1}/images/min-original.webp`]: () => new Response(new TextEncoder().encode('\x89PNG\r\n\x1a\n0000')) });
    expect((await answer(mealsPanelApi(ctxFor(db, 'GET', '/meals/image/not-a-uuid'), db, { fetcher: png.fetcher, now: () => NOW }))).status).toBe(400);
    expect((await answer(mealsPanelApi(ctxFor(db, 'GET', `/meals/image/${R1}`), db, { fetcher: png.fetcher, now: () => NOW }))).status).toBe(404);
    const webp = fakeMealie([], { [`GET /api/media/recipes/${R1}/images/min-original.webp`]: () => new Response(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')) });
    const res = await mealsPanelApi(ctxFor(db, 'GET', `/meals/image/${R1}`), db, { fetcher: webp.fetcher, now: () => NOW });
    expect(res?.headers.get('content-type')).toBe('image/webp');
  });
});

describe('the wall routes, demo and off', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; resetMealsDemo(); });

  test('with no Mealie and no demo the routes are absent', async () => {
    delete process.env.BURROW_MEALIE_URL;
    delete process.env.BURROW_MEALIE_TOKEN;
    process.env.BURROW_DEMO_MODE = 'off';
    const db = openDb(':memory:');
    expect(await mealsPanelApi(ctxFor(db, 'GET', '/meals/week'), db, { now: () => NOW })).toBeNull();
    db.close();
  });

  test('the demo plans in memory and writes nothing but the audit row', async () => {
    delete process.env.BURROW_MEALIE_URL;
    delete process.env.BURROW_MEALIE_TOKEN;
    process.env.BURROW_DEMO_MODE = 'on';
    process.env.BURROW_WALL_LAYOUT = 'week';
    const db = openDb(':memory:');
    const fetcher = (() => { throw new Error('the demo never calls out'); }) as unknown as typeof fetch;
    const deps = { fetcher, now: () => NOW };
    const week = JSON.parse(await (await mealsPanelApi(ctxFor(db, 'GET', '/meals/week'), db, deps))!.text());
    expect(week.source).toBe('demo');
    const emptyDay = week.days.find((d: { lunch: unknown[] }) => d.lunch.length === 0).day;
    const recipes = JSON.parse(await (await mealsPanelApi(ctxFor(db, 'GET', '/meals/recipes?filter=quick'), db, deps))!.text());
    expect(recipes.items.length).toBeGreaterThan(0);
    expect(recipes.items.every((c: RecipeCard) => (c.minutes ?? 99) < 40)).toBe(true);
    const plan = await answer(mealsPanelApi(ctxFor(db, 'POST', '/meals/plan', { date: emptyDay, slot: 'lunch', recipeId: recipes.items[0].id }), db, deps));
    expect(plan.status).toBe(200);
    const again = JSON.parse(await (await mealsPanelApi(ctxFor(db, 'GET', '/meals/week'), db, deps))!.text());
    expect(again.days.find((d: { day: string }) => d.day === emptyDay).lunch[0].recipeId).toBe(recipes.items[0].id);
    expect(auditRows(db)[0]!.meta).toContain('"demo":true');
    db.close();
  });
});

describe('the page helpers', () => {
  test('day words', () => {
    expect(shortDay('2026-12-09')).toBe('Wed 9');
    expect(longDay('2026-12-09', '2026-12-06')).toBe('Wednesday 9');
    expect(slotWords('2026-12-09', 'dinner', '2026-12-06')).toBe('Wednesday 9 dinner');
    expect(slotWords('2026-12-06', 'lunch', '2026-12-06')).toBe("today's lunch");
    expect(shortDay('2026-12-31')).toBe('Thu 31');
    expect(shortDay('2027-01-01')).toBe('Fri 1');
  });

  test('slot states, paging and the plan button', () => {
    const entry = { id: '5', recipeId: R1, slug: 'tacos', name: 'Tacos', image: false };
    expect(slotState([], false)).toBe('empty');
    expect(slotState([entry], false)).toBe('planned');
    expect(slotState([entry], true)).toBe('choosing');
    expect(pageOf([1, 2, 3, 4, 5], 2, 4)).toEqual({ items: [5], page: 2, pages: 2 });
    expect(pageOf([], 3, 4)).toEqual({ items: [], page: 1, pages: 1 });
    expect(planLabel('2026-12-09', 'dinner', '2026-12-06', null)).toBe('Plan for Wednesday 9 dinner');
    expect(planLabel('2026-12-09', 'dinner', '2026-12-06', entry)).toBe('Replace Tacos');
  });

  test('errors become plain words', () => {
    expect(problemWords({ status: 409 })).toContain('already planned');
    expect(problemWords(new Error('x'))).toContain("Mealie isn't answering");
  });

  test('the page is shown only when the panel says meals, and never scrolls', () => {
    const family = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallFamily.tsx'), 'utf8');
    expect(family).toContain("const meals = panel.meals === true;");
    // With Mealie on the door is MEALS, opens on Meals, and lists it first.
    expect(family).toContain("const chosen = page ?? (meals ? 'meals' : 'tasks');");
    expect(family).toMatch(/FAMILY_MEALS_PAGES[^=]*= \[\s*\{ id: 'meals', label: 'Meals' \},\s*\{ id: 'tasks', label: 'Tasks' \}/);
    const dock = readFileSync(join(import.meta.dir, '../client/src/wall/home/Dock.tsx'), 'utf8');
    expect(dock).toContain("door.id === 'family' && familyMeals ? FAMILY_MEALS_TITLE : door.label");
    const css = readFileSync(join(import.meta.dir, '../client/src/wall/meals/meals.css'), 'utf8');
    expect(css).not.toMatch(/overflow(-y)?:\s*(auto|scroll)/);
    expect(css).not.toMatch(/transition:[^;]*background/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  test("THE DAY's second card is today's meals when Mealie is on and no reading plan is, and a tap opens MEALS", () => {
    const day = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallDay.tsx'), 'utf8');
    expect(day).toContain("panel.meals === true && !blocks.devotions ?");
    expect(day).toContain('<TodaysMeals onOpen={onMeals} />');
    expect(day).toContain("Today's Bread is not on the wall.");
    const host = readFileSync(join(import.meta.dir, '../client/src/wall/views/WallViewHost.tsx'), 'utf8');
    expect(host).toContain("onMeals={onDoor ? () => onDoor('family') : undefined}");
    const card = readFileSync(join(import.meta.dir, '../client/src/wall/meals/TodaysMeals.tsx'), 'utf8');
    expect(card).not.toMatch(/panelMeals(Plan|Change|Clear|Shopping)/);
  });
});
