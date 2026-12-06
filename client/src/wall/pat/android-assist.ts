/**
 * Pat on an Android wall tablet with no voice satellite of its own: a tap on
 * her button opens the Home Assistant app's Assist (the tablet's default
 * assistant), which listens, answers aloud and closes. Opt-in per screen with
 * `?assist=android` on the wall's address, so a wall with its own feed
 * (`?voice=1`) or no assistant at all is unchanged.
 *
 * The page asks Android through Fully Kiosk's JavaScript interface when it is
 * there (Fully → Advanced Web Settings → Enable JavaScript Interface), and
 * otherwise follows an intent link, which Chrome opens on a tap. Nothing is
 * heard, stored or sent by the Burrow itself.
 */

/** Android's "open the assistant" request, aimed at the Home Assistant app. */
export const ANDROID_ASSIST_INTENT =
  'intent:#Intent;action=android.intent.action.ASSIST;package=io.homeassistant.companion.android;end';

/** The line under PAT on her button when a tap opens the tablet's assistant. */
export const ANDROID_ASSIST_LINE = 'tap to talk';

export function androidAssistWanted(search: string): boolean {
  return new URLSearchParams(search).get('assist') === 'android';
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
