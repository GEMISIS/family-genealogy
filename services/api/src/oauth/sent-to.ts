/**
 * Where an app sends people back to: the one thing about a self-registered app that is a fact. Its name is
 * whatever it wrote about itself, so a stranger's "Claude" looks exactly like Claude; the redirect address is where
 * the authorization code really goes. It is kept with the connection (core/tokens.ts) and said wherever one is named:
 * the consent page, both lists, the switch for the administrator right, the emails and the change log.
 */
import { redirectTarget } from './redirects';

/**
 * The callback addresses of the assistants the site has steps for (web/src/account-connect.ts PRODUCTS, docs/mcp.md).
 * An app that sends people to one of these, or to an app on their own device, is connected without the extra tick.
 *
 * To add one: the exact host, and how the path of its callback begins, from the vendor's own documentation or from the
 * address the consent page shows when you connect it yourself. The path matters: a host can carry other people's pages
 * too, and Google's is a relay that any Google project may use under a path of its own. Leave out what is not
 * confirmed: the only cost is one tick on the consent page, and one more question before the administrator right.
 * Muse is left out for that reason: its maker does not say where it sends people.
 */
export const KNOWN_CALLBACKS: readonly { host: string; path: string; assistant: string }[] = [
  // https://claude.com/docs/connectors/building/authentication (checked 2026-12-27); claude.com is the maker's other name for the same site
  { host: 'claude.ai', path: '/api/mcp/', assistant: 'Claude' },
  { host: 'claude.com', path: '/api/mcp/', assistant: 'Claude' },
  // https://developers.openai.com/apps-sdk/build/auth (checked 2026-12-27): /connector_platform_oauth_redirect, or /connector/oauth/<id>
  { host: 'chatgpt.com', path: '/connector_platform_oauth_redirect', assistant: 'ChatGPT' },
  { host: 'chatgpt.com', path: '/connector/oauth/', assistant: 'ChatGPT' },
  // https://developers.google.com/connected-apps/mcp/oauth names the relay; the beginning of a custom app's own path is from Google's forum (both 2026-12-27)
  { host: 'oauth-redirect.googleusercontent.com', path: '/r/user_bound_custom-mcp-', assistant: 'Gemini' },
];

/** known: the callback of an assistant on the list. device: an app on the person's own device. other: any address else. unsure: not on record, and the app is gone. */
export type SentToKind = 'known' | 'device' | 'other' | 'unsure';

export interface SentTo {
  /** The host (with a port that is not the usual one). Null when unsure. An international name in its xn-- form, so that a look-alike shows. */
  host: string | null;
  kind: SentToKind;
  /** Of a known one: the assistant whose address it is. */
  assistant: string | null;
  /** false: the connection is from before this was kept, and the host is worked out from what the app registered. */
  recorded: boolean;
}

/** What a redirect address says. */
export function sentTo(redirectUri: string, recorded = true): SentTo {
  const { host, loopback } = redirectTarget(redirectUri);
  if (!host) return { host: null, kind: 'unsure', assistant: null, recorded };
  // (the port of an app on the device is another one each time)
  if (loopback) return { host: host.replace(/:\d+$/, ''), kind: 'device', assistant: null, recorded };
  const { protocol, pathname } = new URL(redirectUri);
  const known = protocol === 'https:' ? KNOWN_CALLBACKS.find((k) => k.host === host && pathname.startsWith(k.path)) : undefined;
  return { host, kind: known ? 'known' : 'other', assistant: known?.assistant ?? null, recorded };
}

/** For a connection without a recorded address: the least trusted of those its app registered, since it may have used any of them. */
export function sentToOneOf(redirectUris: readonly string[]): SentTo {
  const all = redirectUris.map((u) => sentTo(u, false));
  return all.find((s) => s.kind === 'other') ?? all[0] ?? { host: null, kind: 'unsure', assistant: null, recorded: false };
}

/** A host as it may stand in a line of an email or a page: the end is what says whose it is, so a very long one loses its beginning. */
export const shortHost = (host: string): string => (host.length > 60 ? `…${host.slice(-59)}` : host);

/** What follows the host, in words. */
export function hostNote(to: SentTo): string {
  if (to.kind === 'known') return `${to.assistant}’s own address`;
  if (to.kind === 'device') return 'an app on your own device';
  return 'not an address this site knows';
}
