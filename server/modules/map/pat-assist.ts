/**
 * Pat's tap on an Android wall tablet, through Home Assistant
 * (`?assist=ha` on the wall's address): the wall asks the Burrow, the Burrow
 * runs one Home Assistant script, and that script tells the tablet's Home
 * Assistant app to open Assist (a notify `command_activity` with Android's
 * ASSIST action). Chrome cannot open Assist from a web page itself.
 *
 *   BURROW_PAT_ASSIST_SCRIPT   e.g. script.open_wall_assist (unset: the route is absent)
 *
 * POST /api/panel/m/map/pat/assist — wall nets only, audited as the Kitchen
 * panel. The wall names nothing: the script is the configured one, run through
 * the client's existing script.turn_on allowlist, with no data.
 */
import type { Actor } from '../../auth.ts';
import { audit } from '../../audit.ts';
import type { DB } from '../../db.ts';
import { sharedHomeAssistant } from '../../ha.ts';
import { json, notFound } from '../../lib/http.ts';
import { inNets, wallNets } from '../../lib/nets.ts';
import type { PanelApiCtx } from '../../module.ts';

const PANEL_ACTOR = { kind: 'agent', id: 'panel', name: 'Kitchen panel', scopes: [] } as const satisfies Actor;
const SCRIPT_ID = /^script\.[a-z0-9_]+$/;

export function patAssistScript(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.BURROW_PAT_ASSIST_SCRIPT?.trim().toLowerCase();
  return raw && SCRIPT_ID.test(raw) ? raw : null;
}

export type PatAssistDeps = { client?: () => Promise<{ callService: (actor: string, entityId: string, domain: string, service: string, opts?: { momentary?: boolean }) => Promise<{ ok: boolean }> } | undefined> };

export async function patAssistPanelApi(ctx: PanelApiCtx, db: DB = ctx.db, deps: PatAssistDeps = {}): Promise<Response | null> {
  if (ctx.subPath !== '/pat/assist' || ctx.method !== 'POST') return null;
  const script = patAssistScript();
  if (!script) return null;
  if (!inNets(ctx.ip || '127.0.0.1', wallNets() ?? '127.0.0.1,::1')) throw notFound();
  const connect = deps.client ?? (async () => {
    try { return await sharedHomeAssistant(AbortSignal.timeout(4_000)); } catch { return undefined; }
  });
  const client = await connect();
  if (!client) {
    audit(db, PANEL_ACTOR, 'map.pat.assist', script, { ok: false, reason: 'no_home_assistant' });
    throw notFound('Home Assistant is not connected');
  }
  const result = await client.callService('panel', script, 'script', 'turn_on', { momentary: true });
  audit(db, PANEL_ACTOR, 'map.pat.assist', script, { ok: result.ok });
  return json({ ok: result.ok });
}
