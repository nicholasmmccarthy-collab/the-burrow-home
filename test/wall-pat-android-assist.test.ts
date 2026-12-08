/**
 * Pat's tap on an Android wall tablet (?assist=android): it opens the Home
 * Assistant app's Assist through Fully's JavaScript interface, or by an intent
 * link, and a wall without the setting is unchanged.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANDROID_ASSIST_INTENT, androidAssistWanted, assistMode, openAndroidAssist } from '../client/src/wall/pat-assist.ts';
import { openDb } from '../server/db.ts';
import { HttpError } from '../server/lib/http.ts';
import type { PanelApiCtx } from '../server/module.ts';
import { patAssistPanelApi, patAssistScript } from '../server/modules/map/pat-assist.ts';

describe('Pat opens the tablet assistant', () => {
  test('only ?assist=android asks for it', () => {
    expect(androidAssistWanted('?assist=android')).toBe(true);
    expect(androidAssistWanted('?voice=1&assist=android')).toBe(true);
    expect(androidAssistWanted('')).toBe(false);
    expect(androidAssistWanted('?assist=ios')).toBe(false);
    expect(assistMode('?assist=ha')).toBe('ha');
    expect(assistMode('?assist=android')).toBe('android');
    expect(assistMode('?assist=nope')).toBeNull();
  });

  test('the intent is Android\'s assist action, aimed at the Home Assistant app', () => {
    expect(ANDROID_ASSIST_INTENT).toContain('action=android.intent.action.ASSIST');
    expect(ANDROID_ASSIST_INTENT).toContain('package=io.homeassistant.companion.android');
  });

  test('through Fully when it offers intents, else by the link, and by the link when Fully refuses', () => {
    const sent: string[] = [];
    const viaFully = { fully: { startIntent: (url: string) => { sent.push(url); } }, location: { href: '' } };
    expect(openAndroidAssist(viaFully)).toBe('fully');
    expect(sent).toEqual([ANDROID_ASSIST_INTENT]);
    expect(viaFully.location.href).toBe('');
    const plain = { location: { href: '' } };
    expect(openAndroidAssist(plain)).toBe('link');
    expect(plain.location.href).toBe(ANDROID_ASSIST_INTENT);
    const refusing = { fully: { startIntent: () => { throw new Error('off'); } }, location: { href: '' } };
    expect(openAndroidAssist(refusing)).toBe('link');
    expect(refusing.location.href).toBe(ANDROID_ASSIST_INTENT);
  });

  test('the button uses it only without a voice feed of its own', () => {
    const pat = readFileSync(join(import.meta.dir, '../client/src/wall/pat/Pat.tsx'), 'utf8');
    expect(pat).toContain('if (assist && !state.wanted) {');
    const page = readFileSync(join(import.meta.dir, '../client/src/wall/WallPage.tsx'), 'utf8');
    expect(page).toContain('pat={<PatButton assist={assistTap} />}');
  });
});

describe('Pat opens the tablet assistant through Home Assistant (?assist=ha)', () => {
  const saved = { ...process.env };
  const ctx = (db: ReturnType<typeof openDb>, ip = '127.0.0.1', subPath = '/pat/assist', method = 'POST'): PanelApiCtx => ({
    db, req: new Request('http://wall/api/panel/m/map/pat/assist', { method }), ip, method, subPath, body: (async () => ({})) as PanelApiCtx['body'],
  });

  test('the script must be a plain script id; unset, the route is absent', async () => {
    expect(patAssistScript({ BURROW_PAT_ASSIST_SCRIPT: 'script.open_wall_assist' })).toBe('script.open_wall_assist');
    expect(patAssistScript({ BURROW_PAT_ASSIST_SCRIPT: 'lock.front_door' })).toBeNull();
    expect(patAssistScript({})).toBeNull();
    delete process.env.BURROW_PAT_ASSIST_SCRIPT;
    const db = openDb(':memory:');
    expect(await patAssistPanelApi(ctx(db), db)).toBeNull();
    db.close();
    process.env = { ...saved };
  });

  test('runs only the configured script, momentarily, from the wall nets, and audits it', async () => {
    process.env.BURROW_PAT_ASSIST_SCRIPT = 'script.open_wall_assist';
    process.env.BURROW_WALL_NETS = '10.27.24.0/24';
    const db = openDb(':memory:');
    const calls: unknown[][] = [];
    const client = async () => ({ callService: async (...args: unknown[]) => { calls.push(args); return { ok: true }; } });
    let outside: unknown;
    try { await patAssistPanelApi(ctx(db, '192.168.9.9'), db, { client }); } catch (err) { outside = err; }
    expect((outside as HttpError).status).toBe(404);
    expect(calls).toHaveLength(0);
    const res = await patAssistPanelApi(ctx(db, '10.27.24.50'), db, { client });
    expect(await res!.json()).toEqual({ ok: true });
    expect(calls).toEqual([['panel', 'script.open_wall_assist', 'script', 'turn_on', { momentary: true }]]);
    const rows = db.query<{ action: string; target: string }, []>("SELECT action, target FROM audit_log WHERE action = 'map.pat.assist'").all();
    expect(rows).toEqual([{ action: 'map.pat.assist', target: 'script.open_wall_assist' }]);
    db.close();
    process.env = { ...saved };
  });
});
