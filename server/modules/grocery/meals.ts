/**
 * FAMILY → Meals on the wall: the week's lunches and dinners from Mealie, the
 * recipe library, and tap-to-plan (approved mockup design/mockups/wall-meals.html).
 *
 * LAN-only panel routes under /api/panel/m/grocery/meals/…:
 *   GET  /meals/week                 seven days from today, lunch + dinner, with entry ids
 *   GET  /meals/recipes?q=&page=&filter=all|quick|stale
 *   GET  /meals/recipe/:slug         one recipe for the sheet
 *   GET  /meals/image/:recipeId      the recipe's photo, proxied (WebP checked by magic bytes)
 *   POST /meals/plan     {date, slot, recipeId}
 *   POST /meals/change   {entryId, recipeId}
 *   POST /meals/clear    {entryId, confirmed: true}
 *   POST /meals/shopping {recipeId}
 *
 * Writes answer only to BURROW_WALL_NETS and are audited as the Kitchen panel.
 * The wall plans meals and adds shopping items; it never deletes or edits a
 * recipe. Mealie's token never leaves the server, and Mealie's own error words
 * never reach a response. With Mealie unset and demo mode on, an in-memory
 * library and plan stand in; nothing here writes to SQLite.
 */
import type { Actor } from '../../auth.ts';
import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { HttpError, badRequest, json, notFound } from '../../lib/http.ts';
import { inNets, wallNets } from '../../lib/nets.ts';
import type { PanelApiCtx } from '../../module.ts';
import { houseDayOf } from './dinner.ts';
import { mealieConfig, mealieWanted, pickList, resetMealieCache, weekDays } from './mealie.ts';

const PANEL_ACTOR = { kind: 'agent', id: 'panel', name: 'Kitchen panel', scopes: [] } as const satisfies Actor;

export type MealSlotName = 'lunch' | 'dinner';
export const MEAL_SLOTS: readonly MealSlotName[] = ['lunch', 'dinner'];
export type MealEntry = { id: string; recipeId: string | null; slug: string | null; name: string; image: boolean };
export type MealsDay = { day: string; lunch: MealEntry[]; dinner: MealEntry[] };
export type MealsWeek = { source: 'mealie' | 'demo'; today: string; days: MealsDay[] };
export type RecipeCard = { id: string; slug: string; name: string; minutes: number | null; time: string | null; image: boolean; lastMade: string | null };
export type RecipeFull = RecipeCard & { servings: string | null; prep: string | null; cook: string | null; ingredients: string[]; steps: string[] };
export type RecipePage = { items: RecipeCard[]; page: number; pages: number; total: number };
export type RecipeFilter = 'all' | 'quick' | 'stale';

/** Six cards a page: the mockup's 3 × 2 grid. */
export const RECIPES_PER_PAGE = 6;
/** "Quick" means a total time under this many minutes. */
export const QUICK_MINUTES = 40;
const TIMEOUT_MS = 4_000;
const LIBRARY_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTRY_ID = /^[A-Za-z0-9-]{1,64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ── shaping (pure; tests hand these raw Mealie JSON) ──

function items(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) return (raw as { items: unknown[] }).items;
  return [];
}

function words(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Minutes from Mealie's free-text times: "1 hour 30 minutes", "1 hr 40", "45 min", "PT1H5M", "40". */
export function parseMinutes(value: unknown): number | null {
  const text = words(value);
  if (!text) return null;
  const iso = /^P(?:T)?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?/i.exec(text);
  if (iso && (iso[1] || iso[2])) return Math.round(Number(iso[1] ?? 0) * 60 + Number(iso[2] ?? 0));
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text));
  const hours = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/i.exec(text);
  const mins = /(\d+)\s*(?:m|min|mins|minute|minutes)\b/i.exec(text);
  let total = (hours ? Number(hours[1]) * 60 : 0) + (mins ? Number(mins[1]) : 0);
  if (hours && !mins) {
    const after = /(?:h|hr|hrs|hour|hours)\s*(\d+)\s*$/i.exec(text);
    if (after) total += Number(after[1]);
  }
  return hours || mins ? Math.round(total) : null;
}

/** "35 min", "1 hr", "1 hr 40". */
export function timeWords(minutes: number | null): string | null {
  if (minutes === null || minutes <= 0) return null;
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} hr ${m}` : `${h} hr`;
}

type RawRecipe = {
  id?: unknown; slug?: unknown; name?: unknown; image?: unknown; lastMade?: unknown; last_made?: unknown;
  totalTime?: unknown; total_time?: unknown; prepTime?: unknown; prep_time?: unknown;
  performTime?: unknown; perform_time?: unknown; cookTime?: unknown; cook_time?: unknown;
  recipeServings?: unknown; recipeYield?: unknown; recipe_yield?: unknown;
  recipeIngredient?: unknown; recipe_ingredient?: unknown; recipeInstructions?: unknown; recipe_instructions?: unknown;
};

function totalMinutes(raw: RawRecipe): { minutes: number | null; text: string | null } {
  const total = raw.totalTime ?? raw.total_time;
  const minutes = parseMinutes(total);
  if (minutes !== null) return { minutes, text: timeWords(minutes) };
  const prep = parseMinutes(raw.prepTime ?? raw.prep_time);
  const cook = parseMinutes(raw.performTime ?? raw.perform_time ?? raw.cookTime ?? raw.cook_time);
  if (prep !== null || cook !== null) {
    const sum = (prep ?? 0) + (cook ?? 0);
    return { minutes: sum, text: timeWords(sum) };
  }
  return { minutes: null, text: words(total) };
}

export function shapeRecipeCard(rawValue: unknown): RecipeCard | null {
  const raw = (rawValue ?? {}) as RawRecipe;
  const id = words(raw.id);
  const slug = words(raw.slug);
  const name = words(raw.name);
  if (!id || !slug || !name) return null;
  const { minutes, text } = totalMinutes(raw);
  const last = words(raw.lastMade ?? raw.last_made);
  return { id, slug, name, minutes, time: text, image: Boolean(words(raw.image)), lastMade: last };
}

function ingredientLine(value: unknown): string | null {
  if (typeof value === 'string') return words(value);
  const item = (value ?? {}) as { display?: unknown; note?: unknown; originalText?: unknown; food?: { name?: unknown } | null };
  return words(item.display) ?? words(item.note) ?? words(item.originalText) ?? words(item.food?.name);
}

function stepLine(value: unknown): string | null {
  if (typeof value === 'string') return words(value);
  const step = (value ?? {}) as { text?: unknown; title?: unknown };
  return words(step.text) ?? words(step.title);
}

export function shapeRecipe(rawValue: unknown): RecipeFull | null {
  const card = shapeRecipeCard(rawValue);
  if (!card) return null;
  const raw = (rawValue ?? {}) as RawRecipe;
  const list = (value: unknown, line: (v: unknown) => string | null) =>
    (Array.isArray(value) ? value : []).map(line).filter((v): v is string => v !== null);
  const prep = parseMinutes(raw.prepTime ?? raw.prep_time);
  const cook = parseMinutes(raw.performTime ?? raw.perform_time ?? raw.cookTime ?? raw.cook_time);
  const servings = words(raw.recipeYield ?? raw.recipe_yield) ?? (typeof raw.recipeServings === 'number' && raw.recipeServings > 0 ? `${raw.recipeServings} serves` : null);
  return {
    ...card,
    servings,
    prep: timeWords(prep),
    cook: timeWords(cook),
    ingredients: list(raw.recipeIngredient ?? raw.recipe_ingredient, ingredientLine),
    steps: list(raw.recipeInstructions ?? raw.recipe_instructions, stepLine),
  };
}

type RawPlanEntry = {
  id?: unknown; date?: unknown; entryType?: unknown; entry_type?: unknown; title?: unknown; text?: unknown;
  recipeId?: unknown; recipe_id?: unknown; recipe?: { id?: unknown; slug?: unknown; name?: unknown; image?: unknown } | null;
};

function entryId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  return typeof value === 'string' && ENTRY_ID.test(value) ? value : null;
}

/** Mealie's plan entries, kept per slot with their ids (Change and Clear need them). */
export function foldMealSlots(raw: unknown, days: readonly string[]): MealsDay[] {
  const byDay = new Map<string, MealsDay>(days.map((day) => [day, { day, lunch: [], dinner: [] }]));
  for (const value of items(raw)) {
    const entry = (value ?? {}) as RawPlanEntry;
    const day = byDay.get(typeof entry.date === 'string' ? entry.date.slice(0, 10) : '');
    const slot = String(entry.entryType ?? entry.entry_type ?? '').toLowerCase();
    const id = entryId(entry.id);
    if (!day || !id || (slot !== 'lunch' && slot !== 'dinner')) continue;
    const name = words(entry.recipe?.name) ?? words(entry.title) ?? words(entry.text);
    if (!name) continue;
    const recipeId = words(entry.recipeId ?? entry.recipe_id) ?? words(entry.recipe?.id);
    day[slot].push({ id, recipeId, slug: words(entry.recipe?.slug), name, image: Boolean(words(entry.recipe?.image)) });
  }
  return days.map((day) => byDay.get(day)!);
}

/** One page of the library: searched by name, filtered, ordered, cut to six. */
export function pageRecipes(cards: readonly RecipeCard[], query: { q?: string; page?: number; filter?: RecipeFilter }): RecipePage {
  const q = (query.q ?? '').trim().toLowerCase();
  let list = q ? cards.filter((card) => card.name.toLowerCase().includes(q)) : [...cards];
  if (query.filter === 'quick') list = list.filter((card) => card.minutes !== null && card.minutes > 0 && card.minutes < QUICK_MINUTES);
  if (query.filter === 'stale') {
    // Never made first, then the longest ago.
    list.sort((a, b) => (a.lastMade ?? '').localeCompare(b.lastMade ?? '') || a.name.localeCompare(b.name));
  } else {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }
  const pages = Math.max(1, Math.ceil(list.length / RECIPES_PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.floor(query.page ?? 1)));
  return { items: list.slice((page - 1) * RECIPES_PER_PAGE, page * RECIPES_PER_PAGE), page, pages, total: list.length };
}

/** RIFF....WEBP: the only picture bytes the wall passes on. */
export function isWebp(bytes: Uint8Array): boolean {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  return bytes.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP';
}

// ── talking to Mealie ──

type Config = NonNullable<ReturnType<typeof mealieConfig>>;

/** Mealie's answer, or a plain-words error that never carries the token or Mealie's body. */
class MealieDown extends HttpError {
  constructor(public readonly upstream: number) {
    super(502, "Mealie isn't answering — nothing was changed", 'mealie_unavailable');
  }
}

async function call(config: Config, method: string, path: string, body: unknown, fetcher: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetcher(`${config.url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new MealieDown(0);
  }
  if (!res.ok) throw new MealieDown(res.status);
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

async function readPlan(config: Config, days: readonly string[], fetcher: typeof fetch): Promise<unknown[]> {
  const from = days[0]!;
  const to = days[days.length - 1]!;
  return items(await call(config, 'GET', `/api/households/mealplans?start_date=${from}&end_date=${to}&startDate=${from}&endDate=${to}&perPage=-1`, undefined, fetcher));
}

let library: { key: string; at: number; cards: RecipeCard[] } | null = null;

async function readLibrary(config: Config, fetcher: typeof fetch, nowMs: number): Promise<RecipeCard[]> {
  if (library && library.key === config.url && nowMs - library.at < LIBRARY_MS) return library.cards;
  const raw = await call(config, 'GET', '/api/recipes?page=1&perPage=-1&orderBy=name&orderDirection=asc', undefined, fetcher);
  const cards = items(raw).map(shapeRecipeCard).filter((card): card is RecipeCard => card !== null);
  library = { key: config.url, at: nowMs, cards };
  return cards;
}

// ── demo (in memory only, per the demo-provider rule) ──

const DEMO_NAMES: [string, number, string][] = [
  ['Roast lamb, rosemary potatoes', 100, '2026-10-02'], ['Beef tacos', 30, '2026-11-28'], ['Chicken & leek pie', 70, '2026-09-14'],
  ['Thai green curry', 35, '2026-11-02'], ['Spaghetti bolognese', 45, '2026-11-30'], ['Salmon, greens & rice', 25, '2026-08-20'],
  ['Homemade pizza', 50, '2026-11-21'], ['Chicken wraps', 15, '2026-12-01'], ['Stir fry noodles', 20, '2026-10-30'],
  ['Shepherd\'s pie', 80, '2026-07-11'], ['Fish & chips', 40, '2026-11-15'], ['Pumpkin soup', 45, ''],
];
type DemoState = { recipes: RecipeFull[]; plan: { id: string; date: string; slot: MealSlotName; recipeId: string }[]; next: number };
let demo: DemoState | null = null;

function demoState(today: string): DemoState {
  if (demo) return demo;
  const recipes = DEMO_NAMES.map(([name, minutes, last], i): RecipeFull => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    name, minutes, time: timeWords(minutes), image: false, lastMade: last || null,
    servings: '4 serves', prep: timeWords(Math.round(minutes / 3)), cook: timeWords(minutes - Math.round(minutes / 3)),
    ingredients: ['500 g main ingredient', '1 brown onion, diced', '2 cloves garlic', '1 tbsp olive oil', 'Salt and pepper'],
    steps: ['Get everything out and ready.', 'Cook the onion and garlic in the oil until soft.', 'Add the main ingredient and cook through.', 'Season, taste and serve.'],
  }));
  const plan: DemoState['plan'] = [];
  const days = weekDays(today);
  const pick = [[7, 6], [10, 1], [null, 0], [8, 3], [null, 4], [null, null], [null, null]] as const;
  let next = 1;
  days.forEach((date, i) => {
    const [lunch, dinner] = pick[i]!;
    if (lunch !== null) plan.push({ id: String(next++), date, slot: 'lunch', recipeId: recipes[lunch]!.id });
    if (dinner !== null) plan.push({ id: String(next++), date, slot: 'dinner', recipeId: recipes[dinner]!.id });
  });
  demo = { recipes, plan, next };
  return demo;
}

export function resetMealsDemo(): void {
  demo = null;
  library = null;
}

function demoWeek(today: string): MealsWeek {
  const state = demoState(today);
  const days = weekDays(today).map((day): MealsDay => {
    const of = (slot: MealSlotName) => state.plan.filter((e) => e.date === day && e.slot === slot).map((e): MealEntry => {
      const recipe = state.recipes.find((r) => r.id === e.recipeId)!;
      return { id: e.id, recipeId: recipe.id, slug: recipe.slug, name: recipe.name, image: false };
    });
    return { day, lunch: of('lunch'), dinner: of('dinner') };
  });
  return { source: 'demo', today, days };
}

// ── checks ──

function wallOnly(ctx: PanelApiCtx): void {
  if (!inNets(ctx.ip || '127.0.0.1', wallNets() ?? '127.0.0.1,::1')) throw notFound();
}

function slotOf(value: unknown): MealSlotName {
  if (value === 'lunch' || value === 'dinner') return value;
  throw badRequest('slot must be lunch or dinner');
}

function uuidOf(value: unknown, what: string): string {
  if (typeof value === 'string' && UUID.test(value)) return value.toLowerCase();
  throw badRequest(`${what} must be a recipe id`);
}

function entryOf(value: unknown): string {
  const id = entryId(value);
  if (id) return id;
  throw badRequest('entryId must be a meal plan entry id');
}

/** A day within today … today+6 in the house's time zone. */
export function dayInWeek(value: unknown, today: string): string {
  if (typeof value !== 'string' || !DAY.test(value) || !weekDays(today).includes(value)) throw badRequest('date must be within the coming week');
  return value;
}

async function objectBody(ctx: PanelApiCtx): Promise<Record<string, unknown>> {
  const value = await ctx.body();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('expected a JSON object');
  return value as Record<string, unknown>;
}

const conflict = (message: string) => new HttpError(409, message, 'conflict');

// ── the routes ──

export type MealsDeps = { fetcher?: typeof fetch; now?: () => Date };

export async function mealsPanelApi(ctx: PanelApiCtx, db: DB = ctx.db, deps: MealsDeps = {}): Promise<Response | null> {
  if (!ctx.subPath.startsWith('/meals/')) return null;
  if (!mealieWanted()) return null;
  const fetcher = deps.fetcher ?? fetch;
  const at = deps.now?.() ?? new Date();
  const today = houseDayOf(at);
  const days = weekDays(today);
  const config = mealieConfig();
  const path = ctx.subPath;

  if (ctx.method === 'GET' && path === '/meals/week') {
    if (!config) return json(demoWeek(today));
    const week: MealsWeek = { source: 'mealie', today, days: foldMealSlots(await readPlan(config, days, fetcher), days) };
    return json(week);
  }

  if (ctx.method === 'GET' && path === '/meals/recipes') {
    const url = new URL(ctx.req.url);
    const filterRaw = url.searchParams.get('filter') ?? 'all';
    const filter: RecipeFilter = filterRaw === 'quick' || filterRaw === 'stale' ? filterRaw : 'all';
    const page = Number(url.searchParams.get('page') ?? '1');
    const q = (url.searchParams.get('q') ?? '').slice(0, 80);
    const cards = config ? await readLibrary(config, fetcher, at.getTime()) : demoState(today).recipes;
    return json(pageRecipes(cards, { q, page: Number.isFinite(page) ? page : 1, filter }));
  }

  const recipeMatch = /^\/meals\/recipe\/([^/]+)$/.exec(path);
  if (ctx.method === 'GET' && recipeMatch) {
    const slug = decodeURIComponent(recipeMatch[1]!);
    if (!SLUG.test(slug)) throw badRequest('no such recipe');
    if (!config) {
      const found = demoState(today).recipes.find((r) => r.slug === slug);
      if (!found) throw notFound('no such recipe');
      return json(found);
    }
    const recipe = shapeRecipe(await call(config, 'GET', `/api/recipes/${encodeURIComponent(slug)}`, undefined, fetcher));
    if (!recipe) throw notFound('no such recipe');
    return json(recipe);
  }

  const imageMatch = /^\/meals\/image\/([^/]+)$/.exec(path);
  if (ctx.method === 'GET' && imageMatch) {
    wallOnly(ctx);
    const id = uuidOf(decodeURIComponent(imageMatch[1]!), 'image');
    if (!config) throw notFound('no picture');
    let res: Response;
    try {
      res = await fetcher(`${config.url}/api/media/recipes/${id}/images/min-original.webp`, {
        headers: { Authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw notFound('no picture');
    }
    if (!res.ok) throw notFound('no picture');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!isWebp(bytes)) throw notFound('no picture');
    return new Response(bytes, { headers: { 'content-type': 'image/webp', 'cache-control': 'private, max-age=86400' } });
  }

  if (ctx.method !== 'POST') return null;

  if (path === '/meals/plan') {
    wallOnly(ctx);
    const body = await objectBody(ctx);
    const date = dayInWeek(body.date, today);
    const slot = slotOf(body.slot);
    const recipeId = uuidOf(body.recipeId, 'recipeId');
    if (!config) {
      const state = demoState(today);
      if (!state.recipes.some((r) => r.id === recipeId)) throw notFound('no such recipe');
      if (state.plan.some((e) => e.date === date && e.slot === slot)) throw conflict('that meal is already planned — change it instead');
      state.plan.push({ id: String(state.next++), date, slot, recipeId });
      audit(db, PANEL_ACTOR, 'grocery.meals.plan', recipeId, { date, slot, ok: true, demo: true });
      return json({ ok: true });
    }
    const week = foldMealSlots(await readPlan(config, days, fetcher), days);
    if (week.find((d) => d.day === date)![slot].length > 0) {
      audit(db, PANEL_ACTOR, 'grocery.meals.plan', recipeId, { date, slot, ok: false, reason: 'occupied' });
      throw conflict('that meal is already planned — change it instead');
    }
    try {
      await call(config, 'POST', '/api/households/mealplans', { date, entryType: slot, title: '', text: '', recipeId }, fetcher);
    } catch (err) {
      audit(db, PANEL_ACTOR, 'grocery.meals.plan', recipeId, { date, slot, ok: false });
      throw err;
    }
    resetMealieCache();
    audit(db, PANEL_ACTOR, 'grocery.meals.plan', recipeId, { date, slot, ok: true });
    return json({ ok: true });
  }

  if (path === '/meals/change') {
    wallOnly(ctx);
    const body = await objectBody(ctx);
    const id = entryOf(body.entryId);
    const recipeId = uuidOf(body.recipeId, 'recipeId');
    if (!config) {
      const state = demoState(today);
      const entry = state.plan.find((e) => e.id === id && days.includes(e.date));
      if (!entry) throw notFound('that meal is not in this week');
      if (!state.recipes.some((r) => r.id === recipeId)) throw notFound('no such recipe');
      entry.recipeId = recipeId;
      audit(db, PANEL_ACTOR, 'grocery.meals.change', recipeId, { entryId: id, ok: true, demo: true });
      return json({ ok: true });
    }
    const raw = (await readPlan(config, days, fetcher)).find((e) => entryId((e as RawPlanEntry)?.id) === id) as Record<string, unknown> | undefined;
    if (!raw) throw notFound('that meal is not in this week');
    const { recipe: _recipe, ...kept } = raw;
    try {
      await call(config, 'PUT', `/api/households/mealplans/${encodeURIComponent(id)}`, { ...kept, recipeId, title: '', text: '' }, fetcher);
    } catch (err) {
      audit(db, PANEL_ACTOR, 'grocery.meals.change', recipeId, { entryId: id, ok: false });
      throw err;
    }
    resetMealieCache();
    audit(db, PANEL_ACTOR, 'grocery.meals.change', recipeId, { entryId: id, ok: true });
    return json({ ok: true });
  }

  if (path === '/meals/clear') {
    wallOnly(ctx);
    const body = await objectBody(ctx);
    const id = entryOf(body.entryId);
    if (body.confirmed !== true) throw badRequest('clearing a meal needs confirmed: true');
    if (!config) {
      const state = demoState(today);
      const at2 = state.plan.findIndex((e) => e.id === id && days.includes(e.date));
      if (at2 < 0) throw notFound('that meal is not in this week');
      state.plan.splice(at2, 1);
      audit(db, PANEL_ACTOR, 'grocery.meals.clear', id, { ok: true, demo: true });
      return json({ ok: true });
    }
    const known = (await readPlan(config, days, fetcher)).some((e) => entryId((e as RawPlanEntry)?.id) === id);
    if (!known) throw notFound('that meal is not in this week');
    try {
      await call(config, 'DELETE', `/api/households/mealplans/${encodeURIComponent(id)}`, undefined, fetcher);
    } catch (err) {
      audit(db, PANEL_ACTOR, 'grocery.meals.clear', id, { ok: false });
      throw err;
    }
    resetMealieCache();
    audit(db, PANEL_ACTOR, 'grocery.meals.clear', id, { ok: true });
    return json({ ok: true });
  }

  if (path === '/meals/shopping') {
    wallOnly(ctx);
    const body = await objectBody(ctx);
    const recipeId = uuidOf(body.recipeId, 'recipeId');
    if (!config) {
      const recipe = demoState(today).recipes.find((r) => r.id === recipeId);
      if (!recipe) throw notFound('no such recipe');
      audit(db, PANEL_ACTOR, 'grocery.meals.shopping', recipeId, { ok: true, added: recipe.ingredients.length, demo: true });
      return json({ ok: true, added: recipe.ingredients.length });
    }
    const chosen = pickList(await call(config, 'GET', '/api/households/shopping/lists?perPage=-1', undefined, fetcher), config.list);
    if (!chosen) throw notFound('Mealie has no shopping list');
    const slug = (await readLibrary(config, fetcher, at.getTime()).catch(() => [] as RecipeCard[])).find((card) => card.id === recipeId)?.slug;
    const recipe = slug ? shapeRecipe(await call(config, 'GET', `/api/recipes/${encodeURIComponent(slug)}`, undefined, fetcher).catch(() => null)) : null;
    const list = encodeURIComponent(chosen.id);
    try {
      // Mealie 2.x takes a list of recipes; older 2.x builds only the per-recipe path.
      await call(config, 'POST', `/api/households/shopping/lists/${list}/recipe`, [{ recipeId, recipeIncrementQuantity: 1 }], fetcher).catch(async (err) => {
        if (err instanceof MealieDown && [404, 405, 422].includes(err.upstream)) {
          return await call(config, 'POST', `/api/households/shopping/lists/${list}/recipe/${recipeId}`, { recipeIncrementQuantity: 1 }, fetcher);
        }
        throw err;
      });
    } catch (err) {
      audit(db, PANEL_ACTOR, 'grocery.meals.shopping', recipeId, { ok: false });
      throw err;
    }
    resetMealieCache();
    const added = recipe?.ingredients.length ?? null;
    audit(db, PANEL_ACTOR, 'grocery.meals.shopping', recipeId, { ok: true, added });
    return json({ ok: true, added });
  }

  return null;
}
