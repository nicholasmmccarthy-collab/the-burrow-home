/**
 * The House dashboard (BURROW_HOUSE_VIEW=dash): Home Assistant states shaped
 * for the wall, the aircon command checks, the services the wall may call
 * (lock yes, unlock never), and the card words. Every entity here is made up.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { airconCommand, houseConfig, houseFromStates, lastRang, pickAircons, shapeAircon } from '../server/modules/map/house-dash.ts';
import { airconLine, freshRing, lockWord, modeWord, stepTarget } from '../client/src/wall/house-dash/houseDash.ts';
import type { HAState } from '../server/ha.ts';

const ac = (id: string, state: string, attributes: Record<string, unknown> = {}): HAState => ({
  entity_id: id, state, attributes: { friendly_name: id.split('.')[1], hvac_modes: ['off', 'cool', 'heat'], current_temperature: 26, temperature: 24, min_temp: 16, max_temp: 30, ...attributes },
  last_changed: '2026-12-04T01:19:00Z',
});

describe('configuration', () => {
  test('listed aircons keep their names and order, capped at four; junk is dropped', () => {
    const config = houseConfig({ BURROW_HOUSE_AIRCONS: 'climate.b=Bedroom, climate.a ,light.x,climate.c,climate.d,climate.e', BURROW_HOUSE_LOCK: 'switch.nope', BURROW_HOUSE_DOORBELL_CAMERA: 'camera.front' });
    expect(config.aircons).toEqual([{ id: 'climate.b', name: 'Bedroom' }, { id: 'climate.a', name: null }, { id: 'climate.c', name: null }, { id: 'climate.d', name: null }]);
    expect(config.lock).toBeNull();
    expect(config.camera).toBe('camera.front');
  });

  test('unlisted, every climate entity is shown by name, first four', () => {
    const states = ['climate.zed', 'climate.alpha', 'light.kitchen', 'climate.mid', 'climate.beta', 'climate.omega'].map((id) => ac(id, 'cool'));
    expect(pickAircons(houseConfig({}), states).map((entry) => entry.id)).toEqual(['climate.alpha', 'climate.beta', 'climate.mid', 'climate.omega']);
  });

  test('a listed aircon Home Assistant does not have reads not reachable', () => {
    const [missing] = pickAircons(houseConfig({ BURROW_HOUSE_AIRCONS: 'climate.gone=Garage' }), []);
    expect(missing).toMatchObject({ name: 'Garage', available: false, mode: 'unavailable' });
    expect(modeWord(missing!)).toBe('not reachable');
  });

  test('the door card carries only what is configured', () => {
    const states = [ac('climate.a', 'cool'), { entity_id: 'lock.front', state: 'unlocked', attributes: {}, last_changed: 'x' }];
    const none = houseFromStates(houseConfig({}), states);
    expect(none.lock).toBeNull();
    expect(none.doorbell).toBeNull();
    const both = houseFromStates(houseConfig({ BURROW_HOUSE_LOCK: 'lock.front', BURROW_HOUSE_DOORBELL_EVENT: 'event.bell' }), [
      ...states, { entity_id: 'event.bell', state: '2026-12-04T03:00:00.000Z', attributes: {} },
    ]);
    expect(both.lock?.state).toBe('unlocked');
    expect(both.doorbell).toMatchObject({ camera: null, last_rang: '2026-12-04T03:00:00.000Z' });
  });

  test('a ring is an event entity\'s time; an unknown event is no ring', () => {
    expect(lastRang({ entity_id: 'event.bell', state: 'unknown', attributes: {} })).toBeNull();
  });
});

describe('aircon commands', () => {
  const living = shapeAircon('climate.living', 'Living', ac('climate.living', 'cool', { target_temp_step: 0.5 }));

  test('a target in range snaps to the step; out of range, an unknown or unoffered mode, or nothing, is refused', () => {
    expect(airconCommand(living, { target: 23.4 })).toEqual({ target: 23.5 });
    expect(airconCommand(living, { mode: 'off' })).toEqual({ mode: 'off' });
    expect(() => airconCommand(living, { target: 99 })).toThrow();
    expect(() => airconCommand(living, { target: '24' })).toThrow();
    expect(() => airconCommand(living, { mode: 'dry' })).toThrow();
    expect(() => airconCommand(living, { mode: 'turbo' })).toThrow();
    expect(() => airconCommand(living, {})).toThrow();
  });

  test('the wall may set climate and lock the door, and the client has no unlock door at all', () => {
    const source = readFileSync(join(import.meta.dir, '../server/ha.ts'), 'utf8');
    const list = source.slice(source.indexOf('const ALLOWED_SERVICES'), source.indexOf(']);', source.indexOf('const ALLOWED_SERVICES')));
    expect(list).toContain("['climate', new Set(['set_temperature', 'set_hvac_mode'])]");
    expect(list).toContain("['lock', new Set(['lock'])]");
    expect(list).not.toContain('unlock');
    expect(list).not.toContain("'open'");
  });
});

describe('card words', () => {
  const living = shapeAircon('climate.living', 'Living', ac('climate.living', 'cool', { fan_mode: 'low' }));
  const now = new Date('2026-12-04T05:00:00Z');

  test('running reads its target and fan; off reads since when', () => {
    expect(airconLine(living, 'Australia/Perth', now)).toBe('Set to 24° · fan low');
    expect(airconLine({ ...living, mode: 'off' }, 'Australia/Perth', now)).toBe('Off since 9:19 AM');
  });

  test('a step stays inside the aircon\'s range', () => {
    expect(stepTarget(living, 30, 1)).toBe(30);
    expect(stepTarget(living, 16, -1)).toBe(16);
    expect(stepTarget(living, null, 1)).toBe(25);
  });

  test('lock words, and only a fresh, new ring pops the card', () => {
    expect(lockWord('locked')).toEqual({ word: 'Locked', locked: true });
    expect(lockWord('weird').word).toBe('Not reachable');
    const t = Date.parse('2026-12-04T05:00:00Z');
    expect(freshRing('2026-12-04T04:59:00Z', null, t)).toBe(true);
    expect(freshRing('2026-12-04T04:59:00Z', '2026-12-04T04:59:00Z', t)).toBe(false);
    expect(freshRing('2026-12-04T04:00:00Z', null, t)).toBe(false);
  });
});
