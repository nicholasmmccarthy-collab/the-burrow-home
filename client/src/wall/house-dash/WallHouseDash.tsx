/**
 * THE HOUSE as a plain Home Assistant dashboard (BURROW_HOUSE_VIEW=dash), in
 * place of the Marauder's Map: the front door (doorbell picture, last ring,
 * lock) and up to four aircons. Mockup approved 2026-12-04 (var/mockup-house.html).
 *
 * The wall can change an aircon's target and mode and can lock the door; it
 * never unlocks. The door card says plainly what is not connected yet, so the
 * screen is useful before the doorbell and lock reach Home Assistant.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type HouseAircon, type HouseDash } from '../../api.ts';
import type { WallPanel } from '../contract.ts';
import { WallViewBar } from '../views/WallViewBar.tsx';
import {
  HOUSE_CAMERA_MS, HOUSE_POLL_MS, HOUSE_TARGET_SETTLE_MS,
  airconLine, clockWord, formatDeg, lockWord, modeWord, stepTarget,
} from './houseDash.ts';
import './house-dash.css';

export const HOUSE_CAMERA_SRC = '/api/panel/m/map/house/camera';

/** The doorbell's picture, refreshed every few seconds while shown; says so when it cannot be had. */
export function DoorbellPicture({ big = false }: { big?: boolean }) {
  const [tick, setTick] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), HOUSE_CAMERA_MS);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div className={big ? 'wall-hd-cam is-big' : 'wall-hd-cam'}>
      {failed ? <p className="wall-hd-cam-none">The doorbell's picture is not reachable</p> : null}
      <img
        src={`${HOUSE_CAMERA_SRC}?t=${tick}`}
        alt="The front door, from the doorbell"
        hidden={failed}
        onLoad={() => setFailed(false)}
        onError={() => setFailed(true)}
      />
      {!failed ? <span className="wall-hd-live">LIVE</span> : null}
    </div>
  );
}

export function WallHouseDash({ panel, onHome }: { panel: WallPanel | null; onHome: () => void }) {
  const [dash, setDash] = useState<HouseDash | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [now, setNow] = useState(() => new Date());
  // A run of +/- taps shows at once and is sent once it settles.
  const [pending, setPending] = useState<Record<string, number>>({});
  const timers = useRef(new Map<string, number>());
  const tz = panel?.tz;

  const read = useCallback(async () => {
    try {
      const next = await api.panelHouse();
      setDash(next);
      setNow(new Date());
      setProblem((current) => (current === 'The wall lost the house.' ? null : current));
    } catch {
      setProblem('The wall lost the house.');
    }
  }, []);

  useEffect(() => {
    void read();
    const id = window.setInterval(() => void read(), HOUSE_POLL_MS);
    const pendingTimers = timers.current;
    return () => {
      window.clearInterval(id);
      for (const timer of pendingTimers.values()) window.clearTimeout(timer);
    };
  }, [read]);

  const said = (result: { ok: boolean; message?: string }) => {
    if (!result.ok) setProblem(result.message ?? 'The house said no.');
  };

  const nudge = (ac: HouseAircon, direction: 1 | -1) => {
    const id = ac.id;
    const next = stepTarget(ac, pending[id] ?? ac.target, direction);
    setPending((prev) => ({ ...prev, [id]: next }));
    const old = timers.current.get(id);
    if (old) window.clearTimeout(old);
    timers.current.set(id, window.setTimeout(() => {
      timers.current.delete(id);
      void api.panelHouseAircon(id, { target: next })
        .then(said)
        .catch(() => setProblem('The house did not take that.'))
        .finally(() => {
          void read().then(() => setPending((prev) => {
            const rest = { ...prev };
            delete rest[id];
            return rest;
          }));
        });
    }, HOUSE_TARGET_SETTLE_MS));
  };

  const setMode = (ac: HouseAircon, mode: 'cool' | 'off') => {
    const id = ac.id;
    setDash((prev) => prev && { ...prev, aircons: prev.aircons.map((entry) => (entry.id === id ? { ...entry, mode } : entry)) });
    void api.panelHouseAircon(id, { mode }).then(said).catch(() => setProblem('The house did not take that.')).finally(() => void read());
  };

  const lockNow = () => {
    setDash((prev) => prev && prev.lock ? { ...prev, lock: { ...prev.lock, state: 'locking' } } : prev);
    void api.panelHouseLock().then(said).catch(() => setProblem('The house did not take that.')).finally(() => void read());
  };

  const sub = dash?.source === 'demo' ? 'front door · air con · demo' : 'front door · air con';
  return (
    <>
      <WallViewBar door="house" onHome={onHome} sub={sub} />
      <div className="wall-hd" data-source={dash?.source ?? 'reading'}>
        {problem ? <p className="wall-hd-problem" role="status">{problem}</p> : null}
        <DoorCard dash={dash} tz={tz} now={now} onFull={() => setFull(true)} onLock={lockNow} />
        <div className="wall-hd-acs">
          {dash && dash.aircons.length === 0 ? (
            <section className="wall-card wall-hd-ac wall-hd-empty">
              <h2 className="wall-label">Air conditioning</h2>
              <p>{dash.source === 'none' ? 'Home Assistant is not connected.' : 'No aircons found in Home Assistant.'}</p>
            </section>
          ) : (dash?.aircons ?? []).map((ac) => {
            const target = pending[ac.id] ?? ac.target;
            const off = ac.mode === 'off' || !ac.available;
            return (
              <section key={ac.id} className="wall-card wall-hd-ac" data-off={off ? 'true' : undefined} aria-label={`${ac.name} aircon`}>
                <h2 className="wall-label">{ac.name} <em>{modeWord(ac)}</em></h2>
                <p className="wall-hd-now"><b>{formatDeg(ac.current)}</b><span>in the room</span></p>
                <p className="wall-hd-line">{airconLine({ ...ac, target }, tz, now)}</p>
                <div className="wall-hd-set">
                  <button type="button" className="wall-hd-btn wall-hd-step" aria-label={`${ac.name} cooler`} disabled={!ac.available} onClick={() => nudge(ac, -1)}>−</button>
                  <p className="wall-hd-target"><small>target</small>{formatDeg(target)}</p>
                  <button type="button" className="wall-hd-btn wall-hd-step" aria-label={`${ac.name} warmer`} disabled={!ac.available} onClick={() => nudge(ac, 1)}>+</button>
                </div>
                <div className="wall-hd-modes">
                  <button type="button" className="wall-hd-btn" aria-pressed={ac.mode === 'cool'} disabled={!ac.available} onClick={() => setMode(ac, 'cool')}>Cool</button>
                  <button type="button" className="wall-hd-btn" aria-pressed={ac.mode === 'off'} disabled={!ac.available} onClick={() => setMode(ac, 'off')}>Off</button>
                </div>
              </section>
            );
          })}
        </div>
      </div>
      {full ? (
        <div className="wall-hd-ring" role="dialog" aria-label="The front door">
          <section className="wall-card">
            <h2 className="wall-label">Front door</h2>
            <DoorbellPicture big />
            <div className="wall-hd-ring-row"><button type="button" className="wall-hd-btn is-primary" onClick={() => setFull(false)}>Done</button></div>
          </section>
        </div>
      ) : null}
    </>
  );
}

function DoorCard({ dash, tz, now, onFull, onLock }: { dash: HouseDash | null; tz: string | undefined; now: Date; onFull: () => void; onLock: () => void }) {
  const doorbell = dash?.doorbell ?? null;
  const lock = dash?.lock ?? null;
  const rang = clockWord(doorbell?.last_rang ?? null, tz, now);
  const lockState = lock ? lockWord(lock.state) : null;
  const lockSince = clockWord(lock?.since ?? null, tz, now);
  return (
    <section className="wall-card wall-hd-door" aria-label="Front door">
      <h2 className="wall-label">Front door</h2>
      {doorbell?.camera ? (
        <button type="button" className="wall-hd-cam-btn" aria-label="Show the front door full screen" onClick={onFull}>
          <DoorbellPicture />
          <span className="wall-hd-tap">Tap for full screen</span>
        </button>
      ) : (
        <div className="wall-hd-cam wall-hd-cam-off">
          <p className="wall-hd-cam-none">{dash?.source === 'demo' ? 'The doorbell\'s picture shows here' : 'Add the doorbell to Home Assistant to see it here'}</p>
        </div>
      )}
      <div className="wall-hd-tiles">
        <div className="wall-hd-tile">
          <h3>Doorbell</h3>
          {doorbell ? (
            <p className="wall-hd-state">{rang ? 'Quiet' : 'No rings yet'}<small>{rang ? `Last rang ${rang}` : 'Rings show here'}</small></p>
          ) : <p className="wall-hd-state wall-hd-quiet">Not connected<small>Its rings show here once it is in Home Assistant</small></p>}
        </div>
        <div className="wall-hd-tile">
          <h3>Front door lock</h3>
          {lock && lockState ? (
            <>
              <p className="wall-hd-state" data-locked={lockState.locked ? 'true' : 'false'}>{lockState.word}<small>{lockState.locked ? (lockSince ? `Locked ${lockSince}` : 'Locked') : 'Unlock from Apple Home or the keypad'}</small></p>
              {!lockState.locked && lock.state !== 'locking' ? <button type="button" className="wall-hd-btn is-primary" onClick={onLock}>Lock now</button> : null}
            </>
          ) : <p className="wall-hd-state wall-hd-quiet">Not connected<small>The lock shows here once it is in Home Assistant</small></p>}
        </div>
      </div>
    </section>
  );
}
