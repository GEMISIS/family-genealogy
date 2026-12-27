/* Development only (`tsx web/build.ts --dev`, which `npm run dev` uses): says when a page reads a person nobody asked
   the server for. Without everyone in memory such a read is a hole in the page, and nothing else would show it:
   `st.P[id]` is undefined, and the page leaves the person out.

   Each is written to the console once for a page, and kept in `window.fhMissed` for a script:
     { count, reads: [{ page, what, id, at }] }
   `what`: "person" (`st.P[id]`), "children" (`st.KIDS[id]`), "words" (`A.rel`, `A.side` and the like: known, but not
   as seen by whoever is looking), "tie" (`A.howRelated`), or a whole list read while only some people are held
   ("everyone": `st.index` or every key of `st.P`; "pictures": `st.media`, `st.M`). `at`: the functions that read it.
   Nothing is said while everyone is held: then a missing person is not in the record. The deployed bundle has none
   of this (tools/no-eval.test.ts looks). */
export interface MissedRead { page: string; what: string; id: string; at: string }
export interface MissedReads { count: number; reads: MissedRead[] }
declare global { interface Window { fhMissed?: MissedReads } }

const said = new Set<string>();
export function missed(page: string, what: string, id: string): void {
  const log = (window.fhMissed ||= { count: 0, reads: [] }), k = page + ' ' + what + ' ' + id;
  if (said.has(k)) return;
  said.add(k);
  /* the functions of the page's own that led to it, innermost first (a development build is not minified) */
  const at = String(new Error().stack || '').split('\n').slice(1).map((l) => (/^\s*at (?:async )?([\w$.]+) \(/.exec(l) || ['', ''])[1]).filter((f) => f && !/^(?:missed|watch|unseen|eye|Object\.\w+|Array\.\w+)$/.test(f)).slice(0, 6).join(' < ');
  log.count++; log.reads.push({ page, what, id, at });
  console.warn('[people] ' + page + ' read ' + what + ' ' + id + ' without asking for it: ' + at);
}

/* `st.P[id]` where there is no id at all */
const NOBODY = /^(?:undefined|null|)$/;
/** `target` as it is, with every read of a key told to `read`, and a walk over all of them to `walk`. */
export function watched<T extends object>(target: T, read: (key: string) => void, walk: () => void): T {
  return new Proxy(target, {
    get: (t, k, r): unknown => { if (typeof k === 'string' && !NOBODY.test(k)) read(k); return Reflect.get(t, k, r); },
    has: (t, k) => { if (typeof k === 'string' && !NOBODY.test(k)) read(k); return Reflect.has(t, k); },
    ownKeys: (t) => { walk(); return Reflect.ownKeys(t); },
  });
}
