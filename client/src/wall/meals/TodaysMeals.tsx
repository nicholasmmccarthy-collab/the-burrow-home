/**
 * THE DAY's meals card (in place of Today's Bread when Mealie is on and no
 * reading plan is): today's lunch and dinner from Mealie with their photos,
 * and tomorrow's dinner. Every tap opens the MEALS door, where meals are
 * planned and changed; this card only reads.
 */
import { useCallback, useEffect, useState } from 'react';
import { api, type MealSlotName, type MealsWeek } from '../../api.ts';
import { MEALS_POLL_MS, slotName } from './meals.ts';
import { Photo } from './WallMeals.tsx';
import './meals.css';

const SLOTS: readonly MealSlotName[] = ['lunch', 'dinner'];

export function TodaysMeals({ onOpen }: { onOpen?: () => void }) {
  const [week, setWeek] = useState<MealsWeek | null>(null);
  const [problem, setProblem] = useState(false);

  const read = useCallback(async () => {
    try {
      setWeek(await api.panelMealsWeek());
      setProblem(false);
    } catch {
      setProblem(true);
    }
  }, []);

  useEffect(() => {
    void read();
    const id = window.setInterval(() => { void read(); }, MEALS_POLL_MS);
    return () => window.clearInterval(id);
  }, [read]);

  const today = week?.days[0] ?? null;
  const tomorrow = week?.days[1] ?? null;
  const open = () => onOpen?.();

  return (
    <section className="mm-today" aria-label="Today's meals">
      <p className="mm-label">Today's meals <em>{problem ? "Mealie isn't answering" : 'from Mealie'}</em></p>
      {today ? SLOTS.map((slot, i) => {
        const entries = today[slot];
        const first = entries[0] ?? null;
        return (
          <button type="button" key={slot} className={`mm-today-meal${first ? '' : ' is-empty'}`} onClick={open}
            aria-label={first ? `Today's ${slot}: ${slotName(entries)}. Open Meals` : `No ${slot} planned. Open Meals to plan it`}>
            <Photo id={first?.recipeId ?? null} has={first?.image ?? false} tone={i} className="mm-today-photo" />
            <span className="mm-today-words">
              <b>{slot === 'lunch' ? 'Lunch' : 'Dinner'}</b>
              <span className="mm-today-name">{first ? slotName(entries) : `+ plan ${slot}`}</span>
            </span>
          </button>
        );
      }) : <p className="wall-pane-empty">{problem ? "Mealie isn't answering. Today's meals will show when it's back." : 'Reading today’s meals…'}</p>}
      {tomorrow ? (
        <button type="button" className="mm-today-next" onClick={open}>
          Tomorrow's dinner: <b>{tomorrow.dinner.length ? slotName(tomorrow.dinner) : 'not planned yet'}</b>
        </button>
      ) : null}
    </section>
  );
}
