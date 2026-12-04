/**
 * The House dashboard (BURROW_HOUSE_VIEW=dash): a plain Home Assistant panel
 * the wall shows in place of the Marauder's Map, for a house with too few
 * devices to want a floorplan. Mockup approved 2026-12-04 (var/mockup-house.html).
 *
 *   BURROW_HOUSE_VIEW=dash                 swap the Map for this view on the wall
 *   BURROW_HOUSE_AIRCONS=climate.a=Living,climate.b
 *                                          which aircons (name optional); unset: every
 *                                          climate.* entity Home Assistant has, first 4
 *   BURROW_HOUSE_LOCK=lock.front_door      optional; the card shows only when set
 *   BURROW_HOUSE_DOORBELL_CAMERA=camera.x  optional; the card shows only when set
 *   BURROW_HOUSE_DOORBELL_EVENT=event.x    optional; an event.* or binary_sensor.* for rings
 *
 * The wall may change an aircon's target and mode, and may LOCK the door.
 * Unlocking is deliberately not offered from the wall. Writes and the camera
 * picture answer only to BURROW_WALL_NETS, every write is audited, and the
 * demo provider keeps its aircons in memory only (never SQLite).
 */
import type { DB } from '../../db.ts';
import type { Actor } from '../../auth.ts';
import { audit } from '../../audit.ts';
import { badRequest, json, notFound } from '../../lib/http.ts';
import { inNets, wallNets } from '../../lib/nets.ts';
import { isDemoMode } from '../../demo/index.ts';
import type { PanelApiCtx } from '../../module.ts';
import { sharedHomeAssistant, type HAState, type HomeAssistantClient } from '../../ha.ts';

export const HOUSE_AIRCON_MAX = 4;
export const HOUSE_MODES = ['off', 'cool', 'heat', 'auto', 'heat_cool', 'dry', 'fan_only'] as const;
export type HouseMode = (typeof HOUSE_MODES)[number];

export type HouseAircon = {
  id: string;
  name: string;
  available: boolean;
  mode: string;
  /** What it is doing right now when HA says (cooling, idle…), else null. */
  action: string | null;
  current: number | null;
  target: number | null;
  min: number;
  max: number;
  step: number;
  modes: string[];
  fan: string | null;
  since: string | null;
};
export type HouseLock = { id: string; name: string; state: string; since: string | null };
export type HouseDoorbell = { camera: string | null; name: string; last_rang: string | null; rings_today: number | null };
export type HouseDash = {
  source: 'home-assistant' | 'demo' | 'none';
  aircons: HouseAircon[];
  lock: HouseLock | null;
  doorbell: HouseDoorbell | null;
};

const ENTITY = /^[a-z0-9_]+\.[a-z0-9_]+$/;
/** Same actor as the Map's own wall commands (modules/map/index.ts). */
const PANEL_ACTOR = { kind: 'agent', id: 'panel', name: 'Kitchen panel', scopes: [] } as const satisfies Actor;

export function houseViewOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.BURROW_HOUSE_VIEW?.trim().toLowerCase() === 'dash';
}

export type HouseConfig = {
  aircons: { id: string; name: string | null }[] | null;
  lock: string | null;
  camera: string | null;
  event: string | null;
};

function oneEntity(raw: string | undefined, domains: readonly string[]): string | null {
  const id = raw?.trim().toLowerCase() ?? '';
  return ENTITY.test(id) && domains.includes(id.split('.')[0]!) ? id : null;
}

export function houseConfig(env: Record<string, string | undefined> = process.env): HouseConfig {
  const listed = (env.BURROW_HOUSE_AIRCONS ?? '').split(',').map((part) => {
    const [id = '', ...name] = part.split('=');
    return { id: id.trim().toLowerCase(), name: name.join('=').trim() || null };
  }).filter((entry) => ENTITY.test(entry.id) && entry.id.startsWith('climate.')).slice(0, HOUSE_AIRCON_MAX);
  return {
    aircons: listed.length ? listed : null,
    lock: oneEntity(env.BURROW_HOUSE_LOCK, ['lock']),
    camera: oneEntity(env.BURROW_HOUSE_DOORBELL_CAMERA, ['camera']),
    event: oneEntity(env.BURROW_HOUSE_DOORBELL_EVENT, ['event', 'binary_sensor']),
  };
}

// ── shaping Home Assistant states (pure) ──

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function friendly(state: HAState | undefined, fallback: string): string {
  const name = state?.attributes.friendly_name;
  return typeof name === 'string' && name.trim() ? name.trim() : fallback;
}
function titleOf(id: string): string {
  const words = id.split('.')[1]!.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function shapeAircon(id: string, name: string | null, state: HAState | undefined): HouseAircon {
  const a = state?.attributes ?? {};
  const modes = Array.isArray(a.hvac_modes) ? a.hvac_modes.filter((m): m is string => typeof m === 'string') : [];
  return {
    id,
    name: name ?? friendly(state, titleOf(id)),
    available: Boolean(state) && state!.state !== 'unavailable' && state!.state !== 'unknown',
    mode: state?.state ?? 'unavailable',
    action: typeof a.hvac_action === 'string' ? a.hvac_action : null,
    current: num(a.current_temperature),
    target: num(a.temperature),
    min: num(a.min_temp) ?? 16,
    max: num(a.max_temp) ?? 30,
    step: num(a.target_temp_step) ?? 1,
    modes,
    fan: typeof a.fan_mode === 'string' ? a.fan_mode : null,
    since: state?.last_changed ?? null,
  };
}

/** Which aircons: those listed, else every climate.* HA has, by name, first four. */
export function pickAircons(config: HouseConfig, states: readonly HAState[]): HouseAircon[] {
  const byId = new Map(states.map((state) => [state.entity_id, state]));
  if (config.aircons) return config.aircons.map(({ id, name }) => shapeAircon(id, name, byId.get(id)));
  return states
    .filter((state) => state.entity_id.startsWith('climate.'))
    .map((state) => shapeAircon(state.entity_id, null, state))
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .slice(0, HOUSE_AIRCON_MAX);
}

/** A ring: an event.* entity's state is the time it last fired; a binary_sensor's last turn to on. */
export function lastRang(state: HAState | undefined): string | null {
  if (!state) return null;
  if (state.entity_id.startsWith('event.')) return Number.isNaN(Date.parse(state.state)) ? null : state.state;
  return state.state === 'on' || state.last_changed ? state.last_changed ?? null : null;
}

export function houseFromStates(config: HouseConfig, states: readonly HAState[]): HouseDash {
  const byId = new Map(states.map((state) => [state.entity_id, state]));
  const lockState = config.lock ? byId.get(config.lock) : undefined;
  return {
    source: 'home-assistant',
    aircons: pickAircons(config, states),
    lock: config.lock ? { id: config.lock, name: friendly(lockState, 'Front door'), state: lockState?.state ?? 'unavailable', since: lockState?.last_changed ?? null } : null,
    doorbell: config.camera || config.event
      ? { camera: config.camera, name: friendly(config.camera ? byId.get(config.camera) : undefined, 'Front door'), last_rang: lastRang(config.event ? byId.get(config.event) : undefined), rings_today: null }
      : null,
  };
}

// ── demo (in memory only) ──

type DemoAircon = { id: string; name: string; mode: string; current: number; target: number };
let demo: DemoAircon[] | null = null;
function demoAircons(): DemoAircon[] {
  demo ??= [
    { id: 'climate.living', name: 'Living', mode: 'cool', current: 26, target: 24 },
    { id: 'climate.main_bedroom', name: 'Main bedroom', mode: 'cool', current: 25, target: 23 },
    { id: 'climate.kids_room', name: "Kid's room", mode: 'off', current: 27, target: 24 },
    { id: 'climate.study', name: 'Study', mode: 'off', current: 28, target: 24 },
  ];
  return demo;
}
let demoLock = 'locked';
export function resetHouseDemo(): void {
  demo = null;
  demoLock = 'locked';
}

function demoHouse(now: Date): HouseDash {
  const morning = new Date(now.getTime() - 3 * 3600_000).toISOString();
  return {
    source: 'demo',
    aircons: demoAircons().map((ac) => ({
      id: ac.id, name: ac.name, available: true, mode: ac.mode, action: ac.mode === 'off' ? 'off' : 'cooling',
      current: ac.current, target: ac.target, min: 16, max: 30, step: 1, modes: ['off', 'cool', 'heat', 'auto'], fan: 'auto', since: morning,
    })),
    lock: { id: 'lock.front_door', name: 'Front door', state: demoLock, since: morning },
    doorbell: { camera: null, name: 'Front door', last_rang: new Date(now.getTime() - 2.5 * 3600_000).toISOString(), rings_today: 1 },
  };
}

// ── the state the wall reads ──

async function houseClient(): Promise<HomeAssistantClient | undefined> {
  try {
    return await sharedHomeAssistant(AbortSignal.timeout(4_000));
  } catch {
    return undefined;
  }
}

export async function houseDash(now = new Date()): Promise<HouseDash> {
  const client = await houseClient();
  if (client) return houseFromStates(houseConfig(), client.getStates());
  if (isDemoMode()) return demoHouse(now);
  return { source: 'none', aircons: [], lock: null, doorbell: null };
}

// ── the wall's routes (/api/panel/m/map/house*) ──

function wallOnly(ctx: PanelApiCtx): void {
  if (!inNets(ctx.ip || '127.0.0.1', wallNets() ?? '127.0.0.1,::1')) throw notFound();
}

async function objectBody(ctx: PanelApiCtx): Promise<Record<string, unknown>> {
  const value = await ctx.body();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('expected a JSON object');
  return value as Record<string, unknown>;
}

/** An aircon command: a target in range on its step, and/or a mode it offers. */
export function airconCommand(ac: HouseAircon, body: Record<string, unknown>): { target?: number; mode?: HouseMode } {
  const out: { target?: number; mode?: HouseMode } = {};
  if (body.target !== undefined) {
    const t = body.target;
    if (typeof t !== 'number' || !Number.isFinite(t) || t < ac.min || t > ac.max) throw badRequest('target out of range');
    out.target = Math.round(t / ac.step) * ac.step;
  }
  if (body.mode !== undefined) {
    const m = body.mode;
    if (typeof m !== 'string' || !(HOUSE_MODES as readonly string[]).includes(m)) throw badRequest('unknown mode');
    if (ac.modes.length > 0 && !ac.modes.includes(m)) throw badRequest('that aircon has no such mode');
    out.mode = m as HouseMode;
  }
  if (out.target === undefined && out.mode === undefined) throw badRequest('nothing to change');
  return out;
}

export async function houseDashPanelApi(ctx: PanelApiCtx, db: DB = ctx.db): Promise<Response | null> {
  if (!houseViewOn()) return null;

  if (ctx.method === 'GET' && ctx.subPath === '/house') return json(await houseDash());

  if (ctx.method === 'POST' && ctx.subPath === '/house/aircon') {
    wallOnly(ctx);
    const body = await objectBody(ctx);
    const dash = await houseDash();
    const ac = dash.aircons.find((entry) => entry.id === body.entity_id);
    if (!ac) throw notFound('no such aircon on the wall');
    const command = airconCommand(ac, body);
    if (dash.source === 'demo') {
      const kept = demoAircons().find((entry) => entry.id === ac.id)!;
      if (command.mode) kept.mode = command.mode;
      if (command.target !== undefined) kept.target = command.target;
      audit(db, PANEL_ACTOR, 'map.house.aircon', ac.id, { ...command, demo: true });
      return json({ ok: true });
    }
    const client = await houseClient();
    if (!client) throw notFound('Home Assistant is not connected');
    let result = command.mode
      ? await client.callService('panel', ac.id, 'climate', 'set_hvac_mode', { data: { hvac_mode: command.mode } })
      : { ok: true as const };
    if (result.ok && command.target !== undefined) {
      result = await client.callService('panel', ac.id, 'climate', 'set_temperature', { data: { temperature: command.target } });
    }
    audit(db, PANEL_ACTOR, 'map.house.aircon', ac.id, { ...command, ok: result.ok });
    return json(result);
  }

  if (ctx.method === 'POST' && ctx.subPath === '/house/lock') {
    wallOnly(ctx);
    const dash = await houseDash();
    if (!dash.lock) throw notFound('no lock on the wall');
    if (dash.source === 'demo') {
      demoLock = 'locked';
      audit(db, PANEL_ACTOR, 'map.house.lock', dash.lock.id, { demo: true });
      return json({ ok: true });
    }
    const client = await houseClient();
    if (!client) throw notFound('Home Assistant is not connected');
    const result = await client.callService('panel', dash.lock.id, 'lock', 'lock');
    audit(db, PANEL_ACTOR, 'map.house.lock', dash.lock.id, { ok: result.ok });
    return json(result);
  }

  if (ctx.method === 'GET' && ctx.subPath === '/house/camera') {
    wallOnly(ctx);
    const camera = houseConfig().camera;
    const client = camera ? await houseClient() : undefined;
    if (!camera || !client) throw notFound('no doorbell camera');
    const picture = await client.snapshot(camera);
    picture.headers.set('cache-control', 'no-store');
    return picture;
  }

  return null;
}
