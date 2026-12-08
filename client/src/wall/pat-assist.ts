/**
 * Pat on an Android wall tablet with no voice satellite of its own: a tap on
 * her button opens the Home Assistant app's Assist (the tablet's default
 * assistant), which listens, answers aloud and closes. Opt-in per screen:
 *
 * - `?assist=ha`: the Burrow runs BURROW_PAT_ASSIST_SCRIPT, a Home Assistant
 *   script that tells the tablet's app to open Assist. Works in any browser.
 * - `?assist=android`: the page asks Android itself, through Fully Kiosk's
 *   JavaScript interface (or an intent link, which Chrome sends to the Play
 *   Store instead, since Assist is not openable from the web).
 *
 * A wall with its own feed (`?voice=1`) or neither setting is unchanged.
 * Nothing said is heard, stored or sent by the Burrow.
 */
import { api } from '../api.ts';

/** Android's "open the assistant" request, aimed at the Home Assistant app. */
export const ANDROID_ASSIST_INTENT =
  'intent:#Intent;action=android.intent.action.ASSIST;package=io.homeassistant.companion.android;end';

export type AssistMode = 'android' | 'ha';

/**
 * How a tap on Pat opens the tablet's assistant: `?assist=ha` asks Home
 * Assistant to open it (BURROW_PAT_ASSIST_SCRIPT on the server; works from any
 * browser), `?assist=android` asks Android from the page (needs Fully's
 * JavaScript interface; Chrome cannot). Anything else: Pat is unchanged.
 */
export function assistMode(search: string): AssistMode | null {
  const value = new URLSearchParams(search).get('assist');
  return value === 'android' || value === 'ha' ? value : null;
}

export function androidAssistWanted(search: string): boolean {
  return assistMode(search) !== null;
}


type FullyLike = { startIntent?: (url: string) => void };
type WindowLike = { fully?: FullyLike; location: { href: string } };

/** Opens the tablet's assistant: through Fully when it offers intents, else by the intent link. Returns how. */
export function openAndroidAssist(win: WindowLike): 'fully' | 'link' {
  const fully = win.fully;
  if (fully && typeof fully.startIntent === 'function') {
    try {
      fully.startIntent(ANDROID_ASSIST_INTENT);
      return 'fully';
    } catch {
      // Fully refused (its JavaScript interface is off or too old): fall back to the link.
    }
  }
  win.location.href = ANDROID_ASSIST_INTENT;
  return 'link';
}


/**
 * The tap the wall hands Pat's button when this screen opens its assistant
 * (`?assist=`), or null. It lives outside Pat's own files, which never reach
 * the Burrow server (ISC-95): the only thing sent is "open Assist here", never
 * anything said.
 */
export function wallAssistTap(search: string, win: WindowLike): (() => Promise<void>) | null {
  const mode = assistMode(search);
  if (mode === 'android') return async () => { openAndroidAssist(win); };
  if (mode === 'ha') return async () => { await api.panelPatAssist(); };
  return null;
}
