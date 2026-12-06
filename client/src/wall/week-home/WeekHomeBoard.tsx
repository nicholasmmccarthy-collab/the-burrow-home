import type { CSSProperties, ReactNode } from 'react';
import type { CalendarCountdown, MealieBlock, TasksBoard } from '../../api.ts';
import type { WallDoor, WallPanel } from '../contract.ts';
import { usePensieveTurn, wallSlides } from '../../screens/PensieveWall.tsx';
import { WallHeader } from '../home/WallHeader.tsx';
import { PhotoCard } from '../home/PhotoCard.tsx';
import { FAMILY_MEALS_SUB } from '../meals/meals.ts';
import { Dock, HOUSE_DASH_SUB } from '../home/Dock.tsx';
import { houseDay } from '../home/header.ts';
import { taskRings } from '../home/tasks.ts';
import { WallPlacesShown, wallPlacesToday, type WallPlaceId } from '../home/places.ts';
import { NoteSlip } from '../note/NoteSlip.tsx';
import { PersonMark } from '../people/PersonMark.tsx';
import { comingCountdowns } from '../countdowns/countdowns.ts';
import { useWallWeek } from '../views/week/WallWeek.tsx';
import { WEEK_HOME_SHOPPING_ROWS, weekHomeDays, type WeekHomeDay } from './weekHome.ts';
import '../wall-places.css';
import './week-home.css';

/**
 * The week layout of the home board (BURROW_WALL_LAYOUT=week; mockup approved
 * 2026-12-04, var/mockup-week.html). Header, note, photo and dock stay where the
 * original board keeps them. Today, Music and Tasks give way to a rolling
 * seven-day week (today plus six) with its own Meals band under the days, a
 * countdown strip, and one slim tasks strip per child; the verse card gives
 * way to the shopping list. Meals and the list come from Mealie (grocery's
 * `mealie` block), falling back to the Burrow's own dinner line.
 */
export function WeekHomeBoard({
  panel, now, lost, onDoor, onRing, onMemories, onNote, under = false, pat, places,
}: {
  panel: WallPanel | null;
  now: Date;
  lost: string | null;
  onDoor: (door: WallDoor) => void;
  onRing: (id: string) => void;
  onMemories?: (src: string) => void;
  onNote?: () => void;
  under?: boolean;
  pat: ReactNode;
  places: readonly WallPlaceId[];
}) {
  const blocks = panel?.blocks;
  const turn = usePensieveTurn(wallSlides(blocks?.pensieve).length);
  const today = houseDay(now);
  // The board's own places: the header's weather and timer, and the note. The
  // classic board's Today/Tasks places are drawn here by the week's own cards.
  const shown = wallPlacesToday(places, blocks?.grocery?.dinner, today, blocks?.map?.weather, now, blocks?.pensieve?.people, blocks?.calendar?.countdowns)
    .filter((id) => id === 'weather' || id === 'timer' || id === 'note');
  const week = useWallWeek(today);
  const mealie = blocks?.grocery?.mealie;
  const days = weekHomeDays({ today, events: week.data?.events, meals: mealie?.meals, dinners: blocks?.grocery?.dinner });
  return (
    <WallPlacesShown.Provider value={shown}>
      <div className="wall-home" data-layout="week" inert={under}>
        <WallHeader now={now} lost={lost} weather={blocks?.map?.weather} places={shown} />
        <WeekCard days={days} loading={!week.data && !week.failed} failed={week.failed} mealie={mealie} />
        <CountdownStrip countdowns={blocks?.calendar?.countdowns} today={today} />
        <KidStrip board={blocks?.tasks} onRing={onRing} />
        {shown.includes('note') ? <div className="wall-place" data-place="note"><NoteSlip note={blocks?.owlery?.note} onOpen={() => onNote?.()} /></div> : null}
        <PhotoCard block={blocks?.pensieve} index={turn} onOpen={onMemories} />
        <ShoppingCard mealie={mealie} />
        <Dock onDoor={onDoor} pat={pat} houseSub={panel?.house_view === 'dash' ? HOUSE_DASH_SUB : undefined} familySub={panel?.meals ? FAMILY_MEALS_SUB : undefined} />
      </div>
    </WallPlacesShown.Provider>
  );
}

function WeekCard({ days, loading, failed, mealie }: { days: WeekHomeDay[]; loading: boolean; failed: boolean; mealie: MealieBlock | undefined }) {
  const source = mealie?.source === 'mealie' ? 'from Mealie' : mealie?.source === 'demo' ? 'demo meals' : 'from the Burrow';
  return (
    <section className="wall-card wall-wk" data-wall-card="week" aria-label="The next seven days">
      <h2 className="wall-label">The week {failed ? <em>calendar not reachable</em> : loading ? <em>reading…</em> : null}</h2>
      <div className="wall-wk-cols">
        {days.map((day) => (
          <div key={day.day} className="wall-wk-col" data-today={day.today ? 'true' : undefined}>
            <div className="wall-wk-head"><span>{day.today ? 'TODAY' : day.name}</span><b>{day.date}</b></div>
            <div className="wall-wk-evs">
              {day.events.length === 0 && !loading ? <p className="wall-wk-none">Free</p> : null}
              {day.events.map((event) => (
                <div key={event.id} className="wall-wk-ev" data-feed={event.feed}>
                  <time>{event.time}</time>
                  <span>{event.title}</span>
                </div>
              ))}
              {day.more > 0 ? <p className="wall-wk-more">+{day.more} more</p> : null}
            </div>
          </div>
        ))}
      </div>
      <h3 className="wall-wk-mealhead">Meals <em>{source}{mealie?.stale ? ' · not reachable, showing last' : ''}</em></h3>
      <div className="wall-wk-meals">
        {days.map((day) => (
          <div key={day.day} className="wall-wk-meal" data-today={day.today ? 'true' : undefined}>
            <i>Lunch</i><span>{day.lunch ?? '—'}</span>
            <i>Dinner</i><span>{day.dinner ?? '—'}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function CountdownStrip({ countdowns, today }: { countdowns: readonly CalendarCountdown[] | undefined; today: string }) {
  const coming = comingCountdowns(countdowns, today).slice(0, 2);
  return (
    <section className="wall-card wall-wk-strip wall-wk-countdowns" data-wall-card="countdowns" aria-label="Coming up">
      {coming.length === 0
        ? <span className="wall-wk-quiet">Nothing counted down in the next 60 days</span>
        : coming.map((entry, i) => (
          <span key={entry.id} className="wall-wk-count">
            {i > 0 ? <span className="wall-wk-sep" aria-hidden="true" /> : null}
            <b>{entry.label}</b> {entry.words}
          </span>
        ))}
    </section>
  );
}

function KidStrip({ board, onRing }: { board: TasksBoard | null | undefined; onRing: (id: string) => void }) {
  const rings = board ? taskRings(board) : [];
  return (
    <section className="wall-card wall-wk-strip wall-wk-kids" data-wall-card="tasks" aria-label="Tasks">
      {rings.length === 0 ? <span className="wall-wk-quiet">No task lists today</span> : rings.map((ring) => {
        const koin = board?.lists.find((list) => list.id === ring.id)?.koin;
        return (
          <button
            key={ring.id}
            type="button"
            className="wall-wk-kid"
            data-wall-ring={ring.id}
            data-done={ring.finished ? 'true' : 'false'}
            aria-label={`${ring.name}: ${ring.words}. Open the list with the PIN`}
            onClick={() => onRing(ring.id)}
          >
            <span className="wall-ring" style={{ '--p': ring.finished ? 100 : ring.pct } as CSSProperties}><PersonMark shape="ring" id={ring.id} initial={ring.initial} /></span>
            <b>{ring.name}</b>
            <span className="wall-wk-jobs">{ring.total === 0 ? 'nothing today' : ring.finished ? 'all done!' : `${ring.done} of ${ring.total} jobs`}</span>
            {koin ? <span className="wall-wk-koin">{koin.balance} koin</span> : null}
          </button>
        );
      })}
    </section>
  );
}

function ShoppingCard({ mealie }: { mealie: MealieBlock | undefined }) {
  const shopping = mealie?.shopping;
  const open = shopping?.items.filter((item) => !item.checked) ?? [];
  const shown = open.length > WEEK_HOME_SHOPPING_ROWS ? open.slice(0, WEEK_HOME_SHOPPING_ROWS - 2) : open;
  return (
    <section className="wall-card wall-wk-shop" data-wall-card="shopping" aria-label="Shopping list">
      <h2 className="wall-label">Shopping list {shopping ? <em>{shopping.total} {shopping.total === 1 ? 'item' : 'items'}</em> : null}</h2>
      {!mealie ? <p className="wall-wk-quiet">Connect Mealie to show the list here</p>
        : !shopping ? <p className="wall-wk-quiet">{mealie.stale ? 'Mealie is not reachable' : 'No shopping list in Mealie yet'}</p>
          : open.length === 0 ? <p className="wall-wk-quiet">Nothing to buy</p>
            : <ul>{shown.map((item) => <li key={item.id}>{item.text}</li>)}</ul>}
      {open.length > shown.length ? <p className="wall-wk-shop-more">+{open.length - shown.length} more in Mealie</p> : null}
    </section>
  );
}
