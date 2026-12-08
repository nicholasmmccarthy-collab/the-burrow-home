/**
 * FAMILY → Meals (approved mockup design/mockups/wall-meals.html): this week's
 * lunches and dinners from Mealie on the left, the recipe library on the
 * right, and tap-to-plan both ways. Shown in place of the verses page when the
 * panel says `meals: true` (Mealie, or its demo, is on).
 *
 * Nothing here is optimistic: a write shows only once Mealie has said yes, and
 * a refusal leaves the screen as it was with a sentence saying what happened.
 * No scroll containers: the week is seven rows, the library pages six cards,
 * the sheet pages its ingredients and method.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type MealEntry, type MealSlotName, type MealsWeek, type Recipe, type RecipeCard, type RecipeFilter, type RecipePage } from '../../api.ts';
import {
  MEALS_INGREDIENTS_PER_PAGE, MEALS_NOTE_MS, MEALS_PHOTO, MEALS_POLL_MS, MEALS_SEARCH_MS, MEALS_STEPS_PER_PAGE,
  pageOf, planLabel, problemWords, shortDay, slotEntry, slotName, slotState, slotWords,
} from './meals.ts';
import './meals.css';

const SLOTS: readonly MealSlotName[] = ['lunch', 'dinner'];
const FILTERS: readonly { id: RecipeFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'quick', label: 'Quick' },
  { id: 'stale', label: 'Not made lately' },
];

type Choosing = { day: string; slot: MealSlotName; entry: MealEntry | null };
type Menu = { day: string; slot: MealSlotName; entry: MealEntry; confirm: boolean };

/** A recipe's photo through the wall's proxy, or a warm placeholder when there is none. Mealie's picture, never a Pensieve memory. */
export function Photo({ id, has, tone = 0, className = '' }: { id: string | null; has: boolean; tone?: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  const shade = ['', ' mm-ph-b', ' mm-ph-c'][tone % 3];
  if (!id || !has || failed) return <span className={`mm-ph${shade} ${className}`} aria-hidden="true" />;
  return <img className={`mm-photo ${className}`} src={`${MEALS_PHOTO}${id}`} alt="" onError={() => setFailed(true)} draggable={false} />;
}

export function WallMeals({ active }: { active: boolean }) {
  const [week, setWeek] = useState<MealsWeek | null>(null);
  const [weekProblem, setWeekProblem] = useState(false);
  const [recipes, setRecipes] = useState<RecipePage | null>(null);
  const [query, setQuery] = useState('');
  const [typed, setTyped] = useState('');
  const [filter, setFilter] = useState<RecipeFilter>('all');
  const [page, setPage] = useState(1);
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [sheet, setSheet] = useState<Recipe | null>(null);
  const [planDay, setPlanDay] = useState<string | null>(null);
  const [planSlot, setPlanSlot] = useState<MealSlotName>('dinner');
  const [stepPage, setStepPage] = useState(1);
  const [ingPage, setIngPage] = useState(1);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const noteTimer = useRef<number | null>(null);

  const say = useCallback((words: string) => {
    setNote(words);
    if (noteTimer.current !== null) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), MEALS_NOTE_MS);
  }, []);
  useEffect(() => () => { if (noteTimer.current !== null) window.clearTimeout(noteTimer.current); }, []);

  const readWeek = useCallback(async () => {
    try {
      setWeek(await api.panelMealsWeek());
      setWeekProblem(false);
    } catch {
      setWeekProblem(true);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void readWeek();
    const id = window.setInterval(() => { void readWeek(); }, MEALS_POLL_MS);
    return () => window.clearInterval(id);
  }, [active, readWeek]);

  // The search settles before it asks.
  useEffect(() => {
    const id = window.setTimeout(() => { setQuery(typed.trim()); setPage(1); }, MEALS_SEARCH_MS);
    return () => window.clearTimeout(id);
  }, [typed]);

  useEffect(() => {
    if (!active) return;
    let gone = false;
    api.panelMealsRecipes(query, page, filter)
      .then((next) => { if (!gone) setRecipes(next); })
      .catch(() => { if (!gone) setRecipes((current) => current ?? { items: [], page: 1, pages: 1, total: 0 }); });
    return () => { gone = true; };
  }, [active, query, page, filter]);

  // Leaving the page puts every half-done choice down.
  useEffect(() => {
    if (active) return;
    setChoosing(null);
    setMenu(null);
    setSheet(null);
  }, [active]);

  const today = week?.today ?? '';
  const days = week?.days ?? [];

  const write = useCallback(async (run: () => Promise<unknown>, done: string) => {
    if (busy) return false;
    setBusy(true);
    try {
      await run();
      await readWeek();
      say(done);
      return true;
    } catch (error) {
      say(problemWords(error));
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, readWeek, say]);

  const openRecipe = useCallback(async (slug: string | null, day?: string, slot?: MealSlotName) => {
    if (!slug) { say('That meal has no recipe in Mealie.'); return; }
    try {
      const recipe = await api.panelMealsRecipe(slug);
      setSheet(recipe);
      setStepPage(1);
      setIngPage(1);
      setPlanDay(day ?? today);
      setPlanSlot(slot ?? 'dinner');
      setMenu(null);
    } catch (error) {
      say(problemWords(error));
    }
  }, [say, today]);

  const tapSlot = (day: string, slot: MealSlotName) => {
    const entry = slotEntry(days, day, slot);
    if (entry) { setChoosing(null); setMenu({ day, slot, entry, confirm: false }); return; }
    setMenu(null);
    setChoosing((current) => (current && current.day === day && current.slot === slot ? null : { day, slot, entry: null }));
  };

  const tapCard = async (card: RecipeCard) => {
    if (!choosing) { await openRecipe(card.slug); return; }
    const { day, slot, entry } = choosing;
    const ok = await write(
      () => (entry ? api.panelMealsChange(entry.id, card.id) : api.panelMealsPlan(day, slot, card.id)),
      `Planned ${card.name} for ${slotWords(day, slot, today)}`,
    );
    if (ok) setChoosing(null);
  };

  const planFromSheet = async () => {
    if (!sheet || !planDay) return;
    const current = slotEntry(days, planDay, planSlot);
    const ok = await write(
      () => (current ? api.panelMealsChange(current.id, sheet.id) : api.panelMealsPlan(planDay, planSlot, sheet.id)),
      `Planned ${sheet.name} for ${slotWords(planDay, planSlot, today)}`,
    );
    if (ok) setSheet(null);
  };

  const addToList = async () => {
    if (!sheet || busy) return;
    setBusy(true);
    try {
      const result = await api.panelMealsShopping(sheet.id);
      say(result.added ? `Added ${result.added} things to the shopping list` : 'Added to the shopping list');
    } catch (error) {
      say(problemWords(error));
    } finally {
      setBusy(false);
    }
  };

  const clearMeal = async (target: Menu) => {
    const ok = await write(() => api.panelMealsClear(target.entry.id), `Cleared ${slotWords(target.day, target.slot, today)}`);
    if (ok) setMenu(null);
  };

  const ingredients = sheet ? pageOf(sheet.ingredients, ingPage, MEALS_INGREDIENTS_PER_PAGE) : null;
  const steps = sheet ? pageOf(sheet.steps, stepPage, MEALS_STEPS_PER_PAGE) : null;
  const sheetCurrent = sheet && planDay ? slotEntry(days, planDay, planSlot) : null;

  return (
    <div className="mm">
      <section className="mm-pane mm-week" aria-label="This week's meals">
        <p className="mm-label">This week <em>{weekProblem ? "Mealie isn't answering" : week?.source === 'demo' ? 'demo meals · tap a meal to change it' : 'from Mealie · tap a meal to change it'}</em></p>
        <div className="mm-head" aria-hidden="true"><span /><span>Lunch</span><span>Dinner</span></div>
        <div className="mm-rows">
          {days.map((d, row) => (
            <div className="mm-row" key={d.day} data-today={d.day === today ? '' : undefined}>
              <div className="mm-day"><b>{d.day === today ? 'TODAY' : shortDay(d.day).split(' ')[0]!.toUpperCase()}</b><span>{shortDay(d.day)}</span></div>
              {SLOTS.map((slot, col) => {
                const entries = d[slot];
                const state = slotState(entries, choosing?.day === d.day && choosing.slot === slot);
                const first = entries[0] ?? null;
                return (
                  <button
                    type="button"
                    key={slot}
                    className={`mm-slot${state === 'empty' ? ' is-empty' : ''}${state === 'choosing' ? ' is-pick' : ''}`}
                    aria-label={entries.length ? `${slotWords(d.day, slot, today)}: ${slotName(entries)}` : `Add ${slotWords(d.day, slot, today)}`}
                    onClick={() => tapSlot(d.day, slot)}
                  >
                    {state === 'choosing' ? <span className="mm-nm">Choosing…</span>
                      : first ? <><Photo id={first.recipeId} has={first.image} tone={row + col} /><span className="mm-nm">{slotName(entries)}</span></>
                      : <span>+ add</span>}
                  </button>
                );
              })}
            </div>
          ))}
          {days.length === 0 ? <p className="wall-pane-empty">{weekProblem ? "Mealie isn't answering. The week will show when it's back." : 'Reading the week…'}</p> : null}
        </div>
      </section>

      <section className="mm-pane mm-recipes" aria-label="Recipes">
        <p className="mm-label">Recipes <em>{recipes ? `${recipes.total} in Mealie` : ''}</em></p>
        {choosing ? (
          <div className="mm-banner" role="status">
            <span>Choosing <b>{slotWords(choosing.day, choosing.slot, today)}</b> · tap a recipe</span>
            <button type="button" className="mm-btn" onClick={() => setChoosing(null)}>Cancel</button>
          </div>
        ) : null}
        <div className="mm-search">
          <input
            className="mm-input"
            type="search"
            inputMode="search"
            placeholder="Search recipes…"
            aria-label="Search recipes"
            value={typed}
            onChange={(event) => { const value = event.currentTarget.value; setTyped(value); }}
          />
          {FILTERS.map((f) => (
            <button type="button" key={f.id} className="mm-chip" aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); setPage(1); }}>{f.label}</button>
          ))}
        </div>
        <div className="mm-grid">
          {(recipes?.items ?? []).map((card, i) => (
            <button type="button" key={card.id} className="mm-card" onClick={() => { void tapCard(card); }} disabled={busy}>
              <Photo id={card.id} has={card.image} tone={i} />
              <div><b>{card.name}</b><span>{card.time ?? ' '}</span></div>
            </button>
          ))}
          {recipes && recipes.items.length === 0 ? <p className="wall-pane-empty mm-none">{query ? `No recipes match "${query}".` : 'No recipes here yet.'}</p> : null}
        </div>
        <div className="mm-foot">
          <span>{recipes ? `Page ${recipes.page} of ${recipes.pages} · tap a recipe to ${choosing ? 'plan it' : 'open it'}` : 'Reading recipes…'}</span>
          <div className="mm-pager">
            <button type="button" className="mm-btn" aria-label="Previous recipes" disabled={!recipes || recipes.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>‹</button>
            <button type="button" className="mm-btn" aria-label="Next recipes" disabled={!recipes || recipes.page >= recipes.pages} onClick={() => setPage((p) => p + 1)}>›</button>
          </div>
        </div>
      </section>

      {menu ? (
        <div className="mm-veil" onClick={() => setMenu(null)}>
          <div className="mm-menu" role="dialog" aria-label={slotWords(menu.day, menu.slot, today)} onClick={(event) => event.stopPropagation()}>
            <p className="mm-label">{slotWords(menu.day, menu.slot, today)}</p>
            <p className="mm-menu-name">{menu.entry.name}</p>
            {menu.confirm ? (
              <>
                <p className="mm-menu-ask">Clear {slotWords(menu.day, menu.slot, today)}?</p>
                <div className="mm-actions">
                  <button type="button" className="mm-btn" onClick={() => setMenu({ ...menu, confirm: false })}>No</button>
                  <button type="button" className="mm-btn is-primary" disabled={busy} onClick={() => { void clearMeal(menu); }}>Yes, clear it</button>
                </div>
              </>
            ) : (
              <div className="mm-actions">
                <button type="button" className="mm-btn" onClick={() => { void openRecipe(menu.entry.slug, menu.day, menu.slot); }}>Open recipe</button>
                <button type="button" className="mm-btn" onClick={() => { setChoosing({ day: menu.day, slot: menu.slot, entry: menu.entry }); setMenu(null); }}>Change</button>
                <button type="button" className="mm-btn" onClick={() => setMenu({ ...menu, confirm: true })}>Clear</button>
                <button type="button" className="mm-btn" onClick={() => setMenu(null)}>Close</button>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {sheet && ingredients && steps ? (
        <div className="mm-veil">
          <div className="mm-sheet" role="dialog" aria-label={sheet.name}>
            <div className="mm-left">
              <Photo id={sheet.id} has={sheet.image} className="mm-hero" />
              <h2 className="mm-title">{sheet.name}</h2>
              <div className="mm-meta">
                {sheet.servings ? <span>{sheet.servings}</span> : null}
                {sheet.prep ? <span>Prep {sheet.prep}</span> : null}
                {sheet.cook ? <span>Cook {sheet.cook}</span> : null}
                {!sheet.prep && !sheet.cook && sheet.time ? <span>{sheet.time}</span> : null}
              </div>
              <div className="mm-actions">
                <button type="button" className="mm-btn" disabled={busy} onClick={() => { void addToList(); }}>Add to shopping list</button>
                <button type="button" className="mm-btn" onClick={() => setSheet(null)}>Close</button>
              </div>
            </div>
            <div className="mm-right">
              <div className="mm-cols">
                <div>
                  <p className="mm-label">Ingredients {ingredients.pages > 1 ? <em>{ingredients.page} of {ingredients.pages}</em> : null}</p>
                  {ingredients.items.length ? <ul>{ingredients.items.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p className="mm-quiet">No ingredients listed.</p>}
                  {ingredients.pages > 1 ? (
                    <div className="mm-pager">
                      <button type="button" className="mm-btn" aria-label="Previous ingredients" disabled={ingredients.page <= 1} onClick={() => setIngPage((p) => p - 1)}>‹</button>
                      <button type="button" className="mm-btn" aria-label="More ingredients" disabled={ingredients.page >= ingredients.pages} onClick={() => setIngPage((p) => p + 1)}>›</button>
                    </div>
                  ) : null}
                </div>
                <div>
                  <p className="mm-label">Method {steps.pages > 1 ? <em>{steps.page} of {steps.pages}</em> : null}</p>
                  {steps.items.length ? (
                    <ol start={(steps.page - 1) * MEALS_STEPS_PER_PAGE + 1}>{steps.items.map((line, i) => <li key={i}><span className="mm-step">{line}</span></li>)}</ol>
                  ) : <p className="mm-quiet">No method in Mealie.</p>}
                  {steps.pages > 1 ? (
                    <div className="mm-pager">
                      <button type="button" className="mm-btn" aria-label="Previous steps" disabled={steps.page <= 1} onClick={() => setStepPage((p) => p - 1)}>‹</button>
                      <button type="button" className="mm-btn" aria-label="More steps" disabled={steps.page >= steps.pages} onClick={() => setStepPage((p) => p + 1)}>›</button>
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="mm-plan">
                <p>Plan this for…</p>
                <div className="mm-days">
                  {days.map((d) => (
                    <button type="button" key={d.day} className={`mm-btn${planDay === d.day ? ' is-on' : ''}`} aria-pressed={planDay === d.day} onClick={() => setPlanDay(d.day)}>
                      {d.day === today ? 'Today' : shortDay(d.day).split(' ')[0]}<small>{shortDay(d.day).split(' ')[1]}</small>
                    </button>
                  ))}
                </div>
                <div className="mm-plan-row">
                  {(['lunch', 'dinner'] as const).map((slot) => (
                    <button type="button" key={slot} className="mm-btn" aria-pressed={planSlot === slot} onClick={() => setPlanSlot(slot)}>{slot === 'lunch' ? 'Lunch' : 'Dinner'}</button>
                  ))}
                  <span className="mm-grow" />
                  <button type="button" className="mm-btn is-primary" disabled={busy || !planDay} onClick={() => { void planFromSheet(); }}>
                    {planDay ? planLabel(planDay, planSlot, today, sheetCurrent) : 'Choose a day'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {note ? <div className="mm-note" role="status">{note}</div> : null}
    </div>
  );
}

