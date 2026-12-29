/**
 * What the address an assistant cites answers, looked at as the change is sent and before anybody reviews it: whether
 * it opens, and whether the words quoted from it are there. Nothing here refuses a change, and nothing is asked of
 * anybody but the site that the assistant itself named, through the site's one fetcher (core/web-fetch.ts: https only,
 * public addresses only, no cookies) and its reader of pages (core/web-page.ts).
 *
 * The page is not kept here: a source that joins the record gets its saved copy as every other does
 * (core/web-copies.ts), and one that is declined leaves nothing behind. As many addresses are asked for one member in
 * a day as pages are copied for them, and each is noted in the change log first, by its host alone. An answer is
 * remembered for a day under a hash, so that a dry run, the call after it and a retry ask once.
 *
 * An address that holds the name of somebody living is not asked for at all: what an address says, whoever runs that
 * site is told.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../db/types';
import type { KV, KVItem, WebFetcher } from '../ports';
import { WebFetchError } from '../ports';
import { ADMIN_COPIES_PER_DAY, COPIES_PER_DAY, noteWebFetch } from './audit';
import { allowToday } from './rate';
import type { Snapshot } from './snapshot';
import { urlKey } from './story-sources';
import type { SessionUser } from './types';
import type { CopyFailure } from './web-page';
import { MAX_PAGE_BYTES, readWebFile } from './web-page';

export interface SourceCheck {
  /** `opened`: the address answered with what a reader could open. */
  address: 'opened' | 'not-checked';
  /** Why it was not checked, or why the quotation was not looked for. */
  why?: 'refused' | 'not-found' | 'unreachable' | 'limit' | 'names-living' | 'not-text' | 'off';
  /** Only where a quotation was given and the page could be read. */
  quote?: 'found' | 'not-found';
}
/** A source as it is checked: what is seen is written on it (`check`). */
export interface Checkable {
  url?: string;
  quote?: string;
  check?: SourceCheck;
}

/** For all the addresses of a call, which are asked at the same time: a call has 29 seconds in all, and may have pictures to fetch as well. */
export const CHECK_MS = 5000;
/** Addresses one call asks for. */
export const CHECKS_PER_CALL = 8;
const ACCEPT = 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5';

export interface SourceChecks {
  /** Looks at the address of each source that has one, and writes what it saw on it. Never throws for what an address answers. */
  look(user: SessionUser, snap: Snapshot, sources: readonly Checkable[]): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// the quotation
// ---------------------------------------------------------------------------------------------

/** Text as it is compared: one kind of quotation mark, dash and space, no case, no marks between the cells of a table. */
const level = (s: string): string =>
  s
    .replace(/[\u00ad\u200b-\u200d\ufeff]/g, '')
    .replace(/[‘’‚‛′`´]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/\|/g, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Whether the words stand on the page, in order. What a quotation leaves out ("…", "[…]") may be anything; the marks around it are not part of it. */
export function quoteFound(page: string, quote: string): boolean {
  const text = level(page);
  const parts = level(quote).split(/\s*(?:\[\s*\.\.\.\s*\]|\(\s*\.\.\.\s*\)|\.\.\.+)\s*/).map((p) => p.replace(/^["'\s]+|["'\s]+$/g, '')).filter(Boolean);
  let at = 0;
  for (const p of parts) {
    const found = text.indexOf(p, at);
    if (found < 0) return false;
    at = found + p.length;
  }
  return parts.length > 0;
}

// ---------------------------------------------------------------------------------------------
// the address
// ---------------------------------------------------------------------------------------------

const wordsOf = (s: string): string[] => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);

/** Whether an address holds the first and the last name of anybody the record has living. */
export function namesLiving(snap: Snapshot, url: string): boolean {
  let told = url;
  try {
    told = decodeURIComponent(url.replace(/\+/g, ' '));
  } catch {
    // read as it stands
  }
  const words = new Set(wordsOf(told));
  return snap.index.people.some((p) => {
    if (p.living !== 1 && p.minor !== 1) return false;
    return [p.name, ...(p.aka ?? [])].some((name) => {
      const own = typeof name === 'string' ? wordsOf(name) : [];
      return own.length > 1 && words.has(own[0] as string) && words.has(own[own.length - 1] as string);
    });
  });
}

const WHY: Partial<Record<CopyFailure, SourceCheck['why']>> = { 'not-found': 'not-found', status: 'refused', blocked: 'refused', consent: 'refused', login: 'refused', unsupported: 'not-text' };

type Seen = { opened: true; text: string | null } | { opened: false; why: NonNullable<SourceCheck['why']> };

interface Kept extends KVItem {
  opened: boolean;
  why?: SourceCheck['why'];
  quote?: SourceCheck['quote'];
}

export function createSourceChecks(deps: { db: Db; kv: KV; web?: WebFetcher; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): SourceChecks {
  const { db, kv, web, now } = deps;

  async function open(fetcher: WebFetcher, user: SessionUser, url: string): Promise<Seen> {
    const asked = url.replace(/^http:\/\//i, 'https://');
    const host = new URL(asked).hostname;
    const outcome = await noteWebFetch(db, now(), user, host);
    try {
      const got = await fetcher.get(asked, { maxBytes: MAX_PAGE_BYTES, timeoutMs: CHECK_MS, accept: ACCEPT });
      await outcome('fetched', new URL(got.url).hostname);
      const read = readWebFile(got.bytes, url, got.url);
      // (a page with next to nothing on it did open)
      if (!read.ok) return read.reason === 'empty' ? { opened: true, text: '' } : { opened: false, why: WHY[read.reason] ?? 'unreachable' };
      return { opened: true, text: read.text ?? null };
    } catch (e) {
      const code = e instanceof WebFetchError ? e.code : 'unreachable';
      await outcome(`fetch_${code}`);
      const status = e instanceof WebFetchError ? e.status : undefined;
      return { opened: false, why: code === 'status' ? (status === 404 || status === 410 ? 'not-found' : 'refused') : 'unreachable' };
    }
  }

  const checkOf = (seen: Seen, quote: string | undefined): SourceCheck =>
    !seen.opened ? { address: 'not-checked', why: seen.why } : seen.text === null ? { address: 'opened', ...(quote ? { why: 'not-text' as const } : {}) } : { address: 'opened', ...(quote ? { quote: quoteFound(seen.text, quote) ? ('found' as const) : ('not-found' as const) } : {}) };

  return {
    async look(user, snap, sources) {
      const groups = new Map<string, Checkable[]>();
      for (const s of sources) if (s.url && !s.check) groups.set(urlKey(s.url), [...(groups.get(urlKey(s.url)) ?? []), s]);
      const counts: Record<string, number> = {};
      const perDay = user.isAdmin || user.assistantAdmin ? ADMIN_COPIES_PER_DAY : COPIES_PER_DAY;
      const pk = `CHECKED#${user.sub}`;
      const ttl = Math.floor(now() / 1000) + 86_400;
      const keyOf = (s: Checkable) => createHash('sha256').update(`${urlKey(s.url as string)}\n${s.quote ?? ''}`).digest('hex');
      let begun = 0;
      await Promise.all(
        [...groups.values()].map(async (group) => {
          const url = group[0]!.url as string;
          const left: Checkable[] = [];
          for (const s of group) {
            const kept = await kv.get<Kept>(pk, keyOf(s));
            if (kept && Number(kept.ttl) > now() / 1000) s.check = { address: kept.opened ? 'opened' : 'not-checked', ...(kept.why ? { why: kept.why } : {}), ...(kept.quote ? { quote: kept.quote } : {}) };
            else left.push(s);
          }
          if (!left.length) return;
          let seen: Seen;
          let keep = true;
          if (!web) seen = { opened: false, why: 'off' };
          else if (namesLiving(snap, url)) seen = { opened: false, why: 'names-living' };
          // (an allowance that is used up is there again tomorrow: not remembered)
          else if (++begun > CHECKS_PER_CALL || !(await allowToday(kv, user.sub, 'source-check', perDay, now()))) [seen, keep] = [{ opened: false, why: 'limit' }, false];
          else seen = await open(web, user, url);
          for (const s of left) {
            const check = checkOf(seen, s.quote);
            s.check = check;
            if (keep) await kv.put({ pk, sk: keyOf(s), type: 'source-check', opened: check.address === 'opened', ...(check.why ? { why: check.why } : {}), ...(check.quote ? { quote: check.quote } : {}), ttl });
          }
        }),
      );
      for (const s of sources) if (s.check) { const said = s.check.quote ? `quote-${s.check.quote}` : (s.check.why ?? 'opened'); counts[said] = (counts[said] ?? 0) + 1; }
      if (Object.keys(counts).length) deps.log?.('sources_checked', counts);
    },
  };
}
