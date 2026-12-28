/* What the app keeps in the browser's own storage, and what of it goes when somebody signs out or their session is
   found ended: on a shared computer the next person at the keyboard can read all of it. Everything the app wrote goes,
   except the keys listed here; so a key somebody adds is taken away until it is put on the list.

   Taken away (family content, or ids of people):
     session  fh-story:<account>:<slug>   the whole text of a story that is being written
     session  fh-tree:<account>           whose tree was looked at
     session  ple-born                    the person whose page opens at "Add a birth"
     local    fh-start:<account>          the starting person and the recent ones (the server remembers them too)
     local    fh-tag-recent:<account>     the people last named in a photograph
   No DOM here: kept-keys.test.ts. */

/* Kept: choices about how things look, marks without content, and what somebody signing in or registering is in the
   middle of. A key ending in ":" stands for that key with an account's id after it. */
const HARMLESS: readonly string[] = [
  'fh-assistant', /* which assistant's steps the account page shows */
  'fh-who', /* names shown on photographs, or not */
  'fh-leads', 'fh-leads:', /* unproven leads shown, or not */
  'fh.tl', /* the filters of the timeline and its open decades */
  'fh-t3-grown', /* the tree on Home has grown once in this tab */
  'fh-reloaded-for', /* the build of the site this tab was reloaded for */
  'fh-tag-declined-seen', /* which turned-down requests were put away: the requests' own random ids */
  'fh-setup-skipped', /* the account that chose "Skip for now": it is to outlast a sign-out (setup-api.ts) */
  'fh-oauth-at', /* when the app last went back to a connection request */
  'fh-reg', 'fh-invite', 'fh-help', 'fh-back', 'fh-email', /* a registration that waits for its code, an invite code being entered, the links for a new password and for the old address while their pages are open, and the address typed on these pages (at a sign-out router.ts takes that one away too) */
  'fh-next', /* the page a signed-out visit was heading for: an address, which the browser's history has as well */
  'fh-said', /* the sentence the sign-in page is to show, one of the app's own (router.ts) */
];

type Kept = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/** Whether a key goes at the end of a session. Only the app's own: another page of this address may keep things too. */
export function goes(key: string): boolean {
  if (!/^(?:fh|ple)[-.]/.test(key)) return false;
  return !HARMLESS.some((k) => (k.endsWith(':') ? key.startsWith(k) : key === k));
}

/** Takes away everything that goes. A store that cannot be read is passed over. */
export function wipe(stores: (() => Kept)[] = [() => sessionStorage, () => localStorage]): void {
  stores.forEach((open) => {
    try {
      const s = open(), keys: string[] = [];
      for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k !== null && goes(k)) keys.push(k); }
      keys.forEach((k) => { s.removeItem(k); });
    } catch (e) { /* private mode, or storage switched off: nothing was kept */ }
  });
}
