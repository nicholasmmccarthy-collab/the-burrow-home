import type { ReactNode } from 'react';
import { WALL_DOCK, type WallDoor } from '../contract.ts';
import { FAMILY_MEALS_SUB, FAMILY_MEALS_TITLE } from '../meals/meals.ts';

const ICONS: Record<WallDoor, ReactNode> = {
  day: <svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="10" width="34" height="31" rx="4" /><path d="M7 19h34M16 6v8M32 6v8M15 27h6M27 27h6M15 34h6" /></svg>,
  family: <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 40S7 30 7 18a9 9 0 0 1 17-4 9 9 0 0 1 17 4c0 12-17 22-17 22z" /><path d="M17 22l5 5 9-10" /></svg>,
  house: <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M6 23L24 8l18 15M11 20v20h26V20M20 40V29h8v11" /><path d="M33 12V8" /></svg>,
};

/** FAMILY as the Meals door (Mealie on): a bowl and fork. */
export function MealsDoorIcon({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M10 26h28a14 14 0 0 1-28 0z" /><path d="M7 26h34M18 8v10M24 8v10M30 8v10M18 18c0 3 12 3 12 0" /></svg>;
}

/**
 * The dock: four big doors, left to right, each with a word label (ISC-28).
 * The third is Pat's own button, which the pat lane draws; the dock gives it
 * its slot and its wider share of the row.
 */
export const HOUSE_DASH_SUB = 'front door · air con';

export function Dock({ onDoor, pat, houseSub, familyMeals = false }: { onDoor: (door: WallDoor) => void; pat: ReactNode; houseSub?: string; familyMeals?: boolean }) {
  return (
    <nav className="wall-dock" data-wall-card="dock" aria-label="The wall's doors">
      {WALL_DOCK.map((door) => door.id === 'pat'
        ? <div key={door.id} className="wall-door-slot wall-door-slot-pat">{pat}</div>
        : (
          <div key={door.id} className="wall-door-slot">
            <button type="button" className="wall-door" data-wall-door={door.id} onClick={() => onDoor(door.id)}>
              {door.id === 'family' && familyMeals ? <MealsDoorIcon /> : ICONS[door.id]}
              <span className="wall-door-words"><b>{door.id === 'family' && familyMeals ? FAMILY_MEALS_TITLE : door.label}</b><span>{door.id === 'house' && houseSub ? houseSub : door.id === 'family' && familyMeals ? FAMILY_MEALS_SUB : door.sub}</span></span>
            </button>
          </div>
        ))}
    </nav>
  );
}
