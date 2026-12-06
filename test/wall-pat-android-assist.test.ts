/**
 * Pat's tap on an Android wall tablet (?assist=android): it opens the Home
 * Assistant app's Assist through Fully's JavaScript interface, or by an intent
 * link, and a wall without the setting is unchanged.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANDROID_ASSIST_INTENT, androidAssistWanted, openAndroidAssist } from '../client/src/wall/pat/android-assist.ts';

describe('Pat opens the tablet assistant', () => {
  test('only ?assist=android asks for it', () => {
    expect(androidAssistWanted('?assist=android')).toBe(true);
    expect(androidAssistWanted('?voice=1&assist=android')).toBe(true);
    expect(androidAssistWanted('')).toBe(false);
    expect(androidAssistWanted('?assist=ios')).toBe(false);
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
    expect(pat).toContain("!state.wanted && androidAssistWanted(window.location.search)");
  });
});
