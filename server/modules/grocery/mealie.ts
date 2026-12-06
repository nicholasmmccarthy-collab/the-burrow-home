/**
 * Mealie on the wall: the week's lunches and dinners and the family's shopping
 * list, read from a self-hosted Mealie (https://mealie.io) for the week-layout
 * home board (BURROW_WALL_LAYOUT=week).
 *
 * Read-only. The wall never writes to Mealie from here; FAMILY → Meals
 * (./meals.ts) has its own guarded write routes, which drop this cache after
 * each write so the home board catches up.
 *
 *   BURROW_MEALIE_URL            e.g. http://10.27.24.90:9925 (no trailing slash needed)
 *   BURROW_MEALIE_TOKEN          a Mealie API token (user profile → API Tokens)
 *   BURROW_MEALIE_SHOPPING_LIST  optional: a list's name or id; absent, the first list
 *
 * With no URL or token, demo mode serves an in-memory week and list (never
 * written to SQLite, per the demo-provider rule), and outside demo mode the
 * block is simply absent. Answers are cached for a minute so the wall's
 * regular panel reads do not hammer Mealie, and a Mealie that is down leaves
 * the last good answer in place.
 */
import { isDemoMode } from '../../demo/index.ts';

export type MealDay = { day: string; lunch: string | null; dinner: string | null };
export type ShoppingItem = { id: string; text: string; checked: boolean };
export type MealieShopping = { list: string | null; items: ShoppingItem[]; total: number };
export type MealieBlock = {
  source: 'mealie' | 'demo';
  meals: MealDay[];
  shopping: MealieShopping | null;
  /** True when the last read of Mealie failed and these are older answers (or none). */
  stale: boolean;
};

const CACHE_MS = 60_000;
const TIMEOUT_MS = 4_000;

type MealieConfig = { url: string; token: string; list: string | null };

export function mealieConfig(env: Record<string, string | undefined> = process.env): MealieConfig | null {
  const url = env.BURROW_MEALIE_URL?.trim().replace(/\/+$/, '');
  const token = env.BURROW_MEALIE_TOKEN?.trim();
  if (!url || !token) return null;
  const list = env.BURROW_MEALIE_SHOPPING_LIST?.trim() || null;
  return { url, token, list };
}

/** Whether the wall should carry a meals block at all. */
export function mealieWanted(env: Record<string, string | undefined> = process.env): boolean {
  if (mealieConfig(env)) return true;
  return isDemoMode() && env.BURROW_WALL_LAYOUT?.trim().toLowerCase() === 'week';
}

/** YYYY-MM-DD `n` days after `day`, by the calendar alone. */
export function addDay(day: string, n: number): string {
  const at = new Date(`${day}T12:00:00Z`);
  at.setUTCDate(at.getUTCDate() + n);
  return at.toISOString().slice(0, 10);
}

export function weekDays(from: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDay(from, i));
}

// ── shaping Mealie's answers (pure; tests hand these raw JSON) ──

type RawPlanEntry = {
  date?: unknown;
  entryType?: unknown;
  entry_type?: unknown;
  title?: unknown;
  text?: unknown;
  recipe?: { name?: unknown } | null;
};

function itemsOf(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)) {
    return (raw as { items: unknown[] }).items;
  }
  return [];
}

function words(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** One line for a plan entry: the recipe's name, else its title, else its note. */
export function entryName(entry: RawPlanEntry): string | null {
  return words(entry.recipe?.name) ?? words(entry.title) ?? words(entry.text);
}

/** Mealie's plan entries, folded to one lunch and one dinner line per day; several join with " · ". */
export function foldMealPlan(raw: unknown, days: readonly string[]): MealDay[] {
  const byDay = new Map<string, { lunch: string[]; dinner: string[] }>();
  for (const day of days) byDay.set(day, { lunch: [], dinner: [] });
  for (const item of itemsOf(raw)) {
    const entry = (item ?? {}) as RawPlanEntry;
    const day = typeof entry.date === 'string' ? entry.date.slice(0, 10) : '';
    const slot = byDay.get(day);
    if (!slot) continue;
    const kind = String(entry.entryType ?? entry.entry_type ?? '').toLowerCase();
    const name = entryName(entry);
    if (!name) continue;
    if (kind === 'lunch') slot.lunch.push(name);
    else if (kind === 'dinner') slot.dinner.push(name);
  }
  return days.map((day) => {
    const slot = byDay.get(day)!;
    return {
      day,
      lunch: slot.lunch.length ? slot.lunch.join(' · ') : null,
      dinner: slot.dinner.length ? slot.dinner.join(' · ') : null,
    };
  });
}

type RawListItem = {
  id?: unknown;
  display?: unknown;
  note?: unknown;
  food?: { name?: unknown } | null;
  checked?: unknown;
};

export function itemText(item: RawListItem): string | null {
  return words(item.display) ?? words(item.food?.name) ?? words(item.note);
}

/** A list's unticked items first (in Mealie's order), then the ticked. */
export function shapeList(raw: unknown): MealieShopping {
  const list = (raw ?? {}) as { name?: unknown; listItems?: unknown; list_items?: unknown };
  const rawItems = Array.isArray(list.listItems) ? list.listItems : Array.isArray(list.list_items) ? list.list_items : [];
  const items: ShoppingItem[] = [];
  rawItems.forEach((value, index) => {
    const item = (value ?? {}) as RawListItem;
    const text = itemText(item);
    if (!text) return;
    items.push({ id: typeof item.id === 'string' ? item.id : `item-${index}`, text, checked: item.checked === true });
  });
  const open = items.filter((item) => !item.checked);
  return { list: words(list.name), items: [...open, ...items.filter((item) => item.checked)], total: open.length };
}

/** Which list to show: the one named or id'd by BURROW_MEALIE_SHOPPING_LIST, else the first. */
export function pickList(raw: unknown, wanted: string | null): { id: string } | null {
  const lists = itemsOf(raw).filter((entry): entry is { id: string; name?: string } =>
    Boolean(entry && typeof (entry as { id?: unknown }).id === 'string'));
  if (lists.length === 0) return null;
  if (wanted) {
    const lower = wanted.toLowerCase();
    const match = lists.find((entry) => entry.id === wanted || (typeof entry.name === 'string' && entry.name.toLowerCase() === lower));
    if (match) return match;
  }
  return lists[0]!;
}

// ── reading Mealie ──

async function getJson(config: MealieConfig, path: string, fetcher: typeof fetch): Promise<unknown> {
  const res = await fetcher(`${config.url}${path}`, {
    headers: { Authorization: `Bearer ${config.token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Mealie answered ${res.status} for ${path.split('?')[0]}`);
  return await res.json();
}

export async function readMealie(config: MealieConfig, from: string, fetcher: typeof fetch = fetch): Promise<Omit<MealieBlock, 'stale'>> {
  const days = weekDays(from);
  const to = days[days.length - 1]!;
  // Mealie has taken both spellings across versions; send both.
  const query = `start_date=${from}&end_date=${to}&startDate=${from}&endDate=${to}&perPage=-1`;
  const [plan, lists] = await Promise.all([
    getJson(config, `/api/households/mealplans?${query}`, fetcher),
    getJson(config, '/api/households/shopping/lists?perPage=-1', fetcher).catch(() => null),
  ]);
  let shopping: MealieShopping | null = null;
  const chosen = lists ? pickList(lists, config.list) : null;
  if (chosen) {
    shopping = shapeList(await getJson(config, `/api/households/shopping/lists/${encodeURIComponent(chosen.id)}`, fetcher));
  }
  return { source: 'mealie', meals: foldMealPlan(plan, days), shopping };
}

// ── demo (in memory only) ──

const DEMO_LUNCH = ['Chicken wraps', 'Sausage sizzle', 'Fish & chips', 'Leftover roast', 'Pasta salad', 'Toasties', 'Sushi'];
const DEMO_DINNER = ['Homemade pizza', 'Beef tacos', 'Roast lamb', 'Stir fry', 'Fish & veg', 'Spag bol', null];
const DEMO_SHOPPING = ['Milk (2L)', 'Bread rolls', 'Chicken thighs', 'Taco shells', 'Bananas', 'Cheddar', 'Tinned tomatoes', 'Rice', 'Yoghurt'];

export function demoMealie(from: string): Omit<MealieBlock, 'stale'> {
  const meals = weekDays(from).map((day, i) => ({ day, lunch: DEMO_LUNCH[i] ?? null, dinner: DEMO_DINNER[i] ?? null }));
  const items = DEMO_SHOPPING.map((text, i) => ({ id: `demo-${i}`, text, checked: false }));
  return { source: 'demo', meals, shopping: { list: 'Groceries', items, total: items.length } };
}

// ── the cache the panel reads through ──

type Cached = { key: string; at: number; value: Omit<MealieBlock, 'stale'> };
let cached: Cached | null = null;

export function resetMealieCache(): void {
  cached = null;
}

/** The week from `from`: Mealie's (cached), the demo's, or null when neither applies. */
export async function mealieWeek(from: string, nowMs = Date.now(), fetcher: typeof fetch = fetch): Promise<MealieBlock | null> {
  const config = mealieConfig();
  if (!config) return mealieWanted() ? { ...demoMealie(from), stale: false } : null;
  const key = `${config.url}|${config.list ?? ''}|${from}`;
  if (cached && cached.key === key && nowMs - cached.at < CACHE_MS) return { ...cached.value, stale: false };
  try {
    const value = await readMealie(config, from, fetcher);
    cached = { key, at: nowMs, value };
    return { ...value, stale: false };
  } catch {
    if (cached && cached.key === key) return { ...cached.value, stale: true };
    return { source: 'mealie', meals: weekDays(from).map((day) => ({ day, lunch: null, dinner: null })), shopping: null, stale: true };
  }
}
