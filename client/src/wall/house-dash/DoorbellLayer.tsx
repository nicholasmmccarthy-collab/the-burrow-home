/**
 * The doorbell pops up over whatever the wall is showing (BURROW_HOUSE_VIEW=dash,
 * with a doorbell configured): a ring newer than the last one seen, and under
 * three minutes old, shows the front door for two minutes or until Done.
 * The wall never unlocks; the card says whether the door is locked.
 */
import { useEffect, useRef, useState } from 'react';
import { api, type HouseDash } from '../../api.ts';
import { DoorbellPicture } from './WallHouseDash.tsx';
import { HOUSE_RING_SHOW_MS, clockWord, freshRing, lockWord } from './houseDash.ts';
import './house-dash.css';

const RING_POLL_MS = 4_000;

export function DoorbellLayer({ tz }: { tz: string | undefined }) {
  const [ring, setRing] = useState<{ at: string; dash: HouseDash } | null>(null);
  // The first read only learns the last ring; an old ring never pops on load.
  const seen = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    let stopped = false;
    const look = async () => {
      try {
        const dash = await api.panelHouse();
        if (stopped || !dash.doorbell) return;
        const last = dash.doorbell.last_rang;
        if (seen.current === undefined) {
          seen.current = last;
          return;
        }
        if (freshRing(last, seen.current, Date.now())) {
          seen.current = last;
          setRing({ at: last!, dash });
        }
      } catch {
        // The house view says when the house is lost; a missed ring poll is retried.
      }
    };
    void look();
    const id = window.setInterval(() => void look(), RING_POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!ring) return;
    const id = window.setTimeout(() => setRing(null), HOUSE_RING_SHOW_MS);
    return () => window.clearTimeout(id);
  }, [ring]);

  if (!ring) return null;
  const lock = ring.dash.lock ? lockWord(ring.dash.lock.state) : null;
  return (
    <div className="wall-hd-ring" role="alertdialog" aria-label="Someone is at the front door">
      <section className="wall-card">
        <h2 className="wall-label">Someone's at the front door <em>{clockWord(ring.at, tz, new Date())}</em></h2>
        {ring.dash.doorbell?.camera ? <DoorbellPicture big /> : null}
        <div className="wall-hd-ring-row">
          <p className="wall-hd-ring-who">Doorbell rang{lock ? <small>{lock.locked ? 'the door is locked' : 'the door is not locked'}</small> : null}</p>
          <button type="button" className="wall-hd-btn is-primary" onClick={() => setRing(null)}>Done</button>
        </div>
      </section>
    </div>
  );
}
