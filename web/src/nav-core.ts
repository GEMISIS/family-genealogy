/* The site's addresses, without the page: the table between the router's route words and the clean paths, and
   the people's readable names in them. nav.ts is the half that touches the browser; this half is what the unit
   tests read (nav.test.ts), so nothing here may touch `window` or `document`.

   A route is the word the router matches, the same in both modes: `photos`, `p-<id>`, `tree-pedigree-<id>/<id>`,
   `account-signin`, `admin-changes?table=person`. The deployed site and the dev server show it as a path
   (`/photos`, `/people/abel-rowan-1915`); the read-only static build keeps it in the fragment (`#photos`). */

/** Turns a person's id into what their address shows (their slug), and back. Unknown ids and words pass through. */
export interface PeopleNames {
  slug(id: string): string;
  id(word: string): string;
}
/** Without the people index (signed out, the static build): ids as they are. */
export const RAW_NAMES: PeopleNames = { slug: (id) => id, id: (w) => w };

/** Old addresses only (router.ts sends them on): the tabs of the former Suggest a change page. Any other word after
    `suggest-` is a person. */
export const SUGGEST_TABS: readonly string[] = ['correction', 'addition', 'photo', 'journey', 'story'];
/** The pages a signed-out visitor may open, by route, with their paths. */
const SIGN_IN: Record<string, string> = {
  login: '/login', register: '/register', forgot: '/forgot-password', reset: '/reset-password', confirm: '/confirm', join: '/join', helped: '/new-password', 'address-back': '/address-back',
  'signin-code': '/login/code', 'signin-setup': '/login/setup', 'signin-password': '/login/password',
};
/** Pages with one fixed path. The old addresses (places, service, gallery, visit, research) are listed too: an
    old link reaches the page it always did, through the router's own redirect where it has one. */
const FIXED: Record<string, string> = {
  home: '/', people: '/people', tree: '/tree', 'tree-pedigree': '/tree/pedigree', times: '/places', places: '/places', service: '/places/wars',
  journeys: '/journeys', stories: '/stories', 'stories-places': '/stories/places', 'stories-write': '/stories/write', visit: '/stories/places',
  photos: '/photos', gallery: '/photos', sources: '/sources', walls: '/trail', research: '/trail', help: '/help', 'help-new': '/help/new',
  account: '/account', 'my-story': '/my-story', mine: '/my-suggestions', authenticator: '/authenticator', 'second-step': '/second-step', 'change-address': '/change-address', approvals: '/changes-to-my-page', 'approvals-agreed': '/changes-to-my-page/agreed', suggest: '/suggest', setup: '/setup', admin: '/admin',
  ...SIGN_IN,
};
/** The admin pages that are one word after `admin-`. */
const ADMIN_WORDS = ['users', 'identity', 'hidden', 'people', 'unsourced', 'contributions', 'invites', 'changes', 'sources'];
/** Words that come straight after a section and are pages of their own: a story with such a slug is written out in full (`/stories/story/<slug>`). */
const STORY_WORDS = ['places', 'write', 'story'];

/** First path segments that are never pages of the app (the API, the assets, the invite page). */
export const RESERVED_PREFIXES: readonly string[] = ['api', 'oauth', 'mcp', '.well-known', 'dist', 'css', 'img', 'js', 'geo', 'data', 'p', 's', 'invite', 'local-media', 'local-archive', 'local-upload'];
/** Words a person's slug may not be on its own: they are pages under the sections a slug appears in. */
export const RESERVED_SLUGS: readonly string[] = ['pedigree', 'of', 'about', 'new', 'write', 'places', 'story', 'wars', 'index', 'edit'];

/** A word that is a safe path segment (route words are already escaped where they need to be). */
function seg(s: string): string { return /^[A-Za-z0-9._~%!$&'()*+,;=:@-]+$/.test(s) ? s : encodeURIComponent(s); }

/** The clean path (and query) of a route; null when the word is not a route of the app (an in-page anchor such as
    `main` or `src-3`), or is an invite code, which never goes into a path. */
export function routeToPath(route: string, names: PeopleNames = RAW_NAMES): string | null {
  const r = route;
  if (!r) return null;
  if (Object.prototype.hasOwnProperty.call(FIXED, r)) return FIXED[r];
  let m: RegExpExecArray | null;
  const who = (id: string): string => seg(names.slug(id));
  if ((m = /^p-(.+)$/.exec(r))) return '/people/' + who(m[1]);
  /* "Edit my profile": the member's own page in edit mode */
  if ((m = /^edit-(.+)$/.exec(r))) return '/people/' + who(m[1]) + '/edit';
  if ((m = /^tree-pedigree-([^/]+)(?:\/(.+))?$/.exec(r))) return '/tree/pedigree/' + who(m[1]) + (m[2] ? '/' + who(m[2]) : '');
  if ((m = /^tree-(.+)$/.exec(r))) return '/tree/' + who(m[1]);
  if ((m = /^journey-(.+)$/.exec(r))) return '/journeys/' + seg(m[1]);
  if ((m = /^stories-write-(.+)$/.exec(r))) return '/stories/write/' + seg(m[1]);
  if ((m = /^stories-edit-(.+)$/.exec(r))) return '/stories/' + (STORY_WORDS.indexOf(m[1]) >= 0 ? 'story/' : '') + seg(m[1]) + '/edit';
  if ((m = /^(?:s|story)-(.+)$/.exec(r))) return '/stories/' + (STORY_WORDS.indexOf(m[1]) >= 0 ? 'story/' : '') + seg(m[1]);
  if ((m = /^photos-of-(.+)$/.exec(r))) return '/photos/of/' + who(m[1]);
  if ((m = /^photo-(.+)$/.exec(r))) return '/photos/' + seg(m[1]);
  if ((m = /^wall-(.+)$/.exec(r))) return '/trail/' + seg(m[1]);
  if ((m = /^help-(.+)$/.exec(r))) return '/help/' + seg(m[1]);
  /* where a shared link lands once signed in (share.ts) */
  if ((m = /^shared-([A-Za-z0-9_-]+)$/.exec(r))) return '/shared/' + m[1];
  if ((m = /^account-([a-z]+)$/.exec(r))) return '/account/' + m[1];
  if ((m = /^my-story-([a-z]+)$/.exec(r))) return '/my-story/' + m[1];
  if ((m = /^mine-([a-z]+)$/.exec(r))) return '/my-suggestions/' + m[1];
  if ((m = /^suggest-(.+)$/.exec(r))) return SUGGEST_TABS.indexOf(m[1]) >= 0 ? '/suggest/' + m[1] : '/suggest/about/' + who(m[1]);
  if ((m = /^admin-person-([A-Za-z0-9_-]{1,80})$/.exec(r))) return '/admin/people/' + who(m[1]);
  if ((m = /^admin-(changes|sources)(\?.*)?$/.exec(r))) return '/admin/' + m[1] + (m[2] && m[2].length > 1 ? m[2] : '');
  if ((m = /^admin-([a-z]+)$/.exec(r)) && ADMIN_WORDS.indexOf(m[1]) >= 0) return '/admin/' + m[1];
  return null;
}

/** Whether a fragment word is a route (and so an old address, or a link to rewrite) rather than an in-page anchor. */
export function isRoute(word: string): boolean { return routeToPath(word) !== null; }
/** An invite link's word: `register-<code>` (the code stays in the fragment, never in a path). */
export function isInviteWord(word: string): boolean { return /^register-[A-Za-z0-9-]{8,60}$/.test(word); }

/** Whether a path is one the app shell answers for (not the API, an asset folder, the invite page or a file). */
export function isAppPath(pathname: string): boolean {
  const parts = pathname.split('/').filter(Boolean);
  if (!parts.length) return true;
  if (RESERVED_PREFIXES.indexOf(parts[0]) >= 0) return false;
  // a picture's address ends in its id, which may have a dot (as a file's name does): under /photos all is a page
  if (parts[0] === 'photos') return true;
  return parts[parts.length - 1].indexOf('.') === -1;
}

/** The route a clean path names. `missing`: an app path that names no page (the router shows "not found");
    null: not a path of the app at all (see isAppPath). `search` is location.search ("" or "?…"). */
export const MISSING = '!missing';
export function pathToRoute(pathname: string, search: string, names: PeopleNames = RAW_NAMES): string | null {
  if (pathname === '/index.html') return 'home';
  if (!isAppPath(pathname)) return null;
  const s = pathname.split('/').filter(Boolean), n = s.length, a = s[0], b = s[1], c = s[2];
  const id = (w: string): string => names.id(w);
  const q = search && search.length > 1 ? (search[0] === '?' ? search : '?' + search) : '';
  if (!n) return 'home';
  switch (a) {
    case 'people': return n === 1 ? 'people' : n === 2 ? 'p-' + id(b) : n === 3 && c === 'edit' ? 'edit-' + id(b) : MISSING;
    case 'tree':
      if (n === 1) return 'tree';
      if (b === 'pedigree') return n === 2 ? 'tree-pedigree' : n === 3 ? 'tree-pedigree-' + id(c) : n === 4 ? 'tree-pedigree-' + id(c) + '/' + id(s[3]) : MISSING;
      return n === 2 ? 'tree-' + id(b) : MISSING;
    case 'places': return n === 1 ? 'times' : n === 2 && b === 'wars' ? 'service' : MISSING;
    case 'journeys': return n === 1 ? 'journeys' : n === 2 ? 'journey-' + b : MISSING;
    case 'stories':
      if (n === 1) return 'stories';
      if (n === 2) return b === 'places' ? 'stories-places' : b === 'write' ? 'stories-write' : 's-' + b;
      if (n === 3 && b === 'write') return 'stories-write-' + c;
      if (n === 3 && b === 'story') return 's-' + c;
      if (n === 3 && c === 'edit') return 'stories-edit-' + b;
      if (n === 4 && b === 'story' && s[3] === 'edit') return 'stories-edit-' + c;
      return MISSING;
    case 'photos':
      if (n === 1) return 'photos';
      if (n === 2) return 'photo-' + b;
      return n === 3 && b === 'of' ? 'photos-of-' + id(c) : MISSING;
    case 'sources': return n === 1 ? 'sources' : MISSING;
    case 'trail': return n === 1 ? 'walls' : n === 2 ? 'wall-' + b : MISSING;
    case 'help': return n === 1 ? 'help' : n === 2 ? 'help-' + b : MISSING;
    case 'shared': return n === 2 && /^[A-Za-z0-9_-]+$/.test(b) ? 'shared-' + b : MISSING;
    case 'account': return n === 1 ? 'account' : n === 2 && /^[a-z]+$/.test(b) ? 'account-' + b : MISSING;
    case 'my-story': return n === 1 ? 'my-story' : n === 2 && /^[a-z]+$/.test(b) ? 'my-story-' + b : MISSING;
    case 'changes-to-my-page': return n === 1 ? 'approvals' : n === 2 && b === 'agreed' ? 'approvals-agreed' : MISSING;
    case 'my-suggestions': return n === 1 ? 'mine' : n === 2 && /^[a-z]+$/.test(b) ? 'mine-' + b : MISSING;
    case 'suggest':
      if (n === 1) return 'suggest';
      if (n === 2 && SUGGEST_TABS.indexOf(b) >= 0) return 'suggest-' + b;
      return n === 3 && b === 'about' ? 'suggest-' + id(c) : MISSING;
    case 'setup': return n === 1 ? 'setup' : MISSING;
    case 'admin':
      if (n === 1) return 'admin';
      if (n === 3 && b === 'people') return 'admin-person-' + id(c);
      if (n === 2 && (b === 'changes' || b === 'sources')) return 'admin-' + b + q;
      return n === 2 && ADMIN_WORDS.indexOf(b) >= 0 ? 'admin-' + b : MISSING;
    case 'login':
      if (n === 1) return 'login';
      return n === 2 && (b === 'code' || b === 'setup' || b === 'password') ? 'signin-' + b : MISSING;
    case 'register': return n === 1 ? 'register' : MISSING;
    case 'forgot-password': return n === 1 ? 'forgot' : MISSING;
    case 'reset-password': return n === 1 ? 'reset' : MISSING;
    case 'confirm': return n === 1 ? 'confirm' : MISSING;
    case 'join': return n === 1 ? 'join' : MISSING;
    case 'new-password': return n === 1 ? 'helped' : MISSING;
    case 'authenticator': case 'second-step': case 'change-address': case 'address-back': return n === 1 ? a : MISSING;
    default: return MISSING;
  }
}

/* ---------- people's slugs ---------- */

/** What a slug is made from: the light index has all of it. */
export interface SlugPerson {
  id: string;
  name: string;
  years?: string;
  born?: { d?: string } | null;
}
const FOLD: Record<string, string> = { ß: 'ss', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ø: 'o', Ø: 'o', đ: 'd', Đ: 'd', ł: 'l', Ł: 'l', þ: 'th', Þ: 'th', ð: 'd', Ð: 'd', ı: 'i', ŋ: 'ng' };
/** Lower-case ASCII words joined by hyphens: accents folded (é → e, ß → ss), everything else a break. */
export function slugWords(s: string): string {
  return String(s || '').replace(/['’‘`]/g, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\u0000-\u007f]/g, (ch) => FOLD[ch] || ' ')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
/** The year of birth the record gives (the birth date first, then the lifespan unless it only gives a death). */
export function birthYear(p: SlugPerson): string {
  const d = /\b(1[0-9]\d\d|20\d\d)\b/.exec((p.born && p.born.d) || '');
  if (d) return d[1];
  const y = String(p.years || '').trim();
  if (/^d\./i.test(y)) return '';
  const m = /\b(1[0-9]\d\d|20\d\d)\b/.exec(y);
  return m ? m[1] : '';
}
/** A person's slug before namesakes are told apart: name and year of birth (`abel-rowan-1915`, `clara-linden`). */
export function slugBase(p: SlugPerson): string {
  const base = [slugWords(p.name), birthYear(p)].filter(Boolean).join('-');
  return base || 'person';
}
/** A short word from an id that stays the same for as long as the id does. */
export function idTag(id: string): string {
  const w = slugWords(id).replace(/-/g, '');
  if (w && w.length <= 8) return w;
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ('00000' + h.toString(36)).slice(-6);
}
/** Every person's slug, by id. Namesakes (the same name and year), a slug that is a reserved word, and a slug
    that is someone else's id all get `-<tag of the id>`: so a new person changes no one's address but a
    namesake's (or the rare person whose slug is the new person's id). */
export function buildSlugs(people: readonly SlugPerson[]): Map<string, string> {
  const ids = new Set(people.map((p) => p.id)), count = new Map<string, number>(), base = new Map<string, string>();
  people.forEach((p) => { const b = slugBase(p); base.set(p.id, b); count.set(b, (count.get(b) || 0) + 1); });
  const out = new Map<string, string>(), taken = new Map<string, string>();
  const sorted = people.slice().sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  sorted.forEach((p) => {
    const b = base.get(p.id) || 'person';
    const plain = (count.get(b) || 0) === 1 && RESERVED_SLUGS.indexOf(b) < 0 && !(ids.has(b) && b !== p.id);
    let s = plain ? b : b + '-' + idTag(p.id);
    /* two ids that fold to the same tag (rare): the longer tag, then a number */
    if (taken.has(s) || (ids.has(s) && s !== p.id)) s = b + '-' + idTag(p.id + '#');
    for (let i = 2; taken.has(s) || (ids.has(s) && s !== p.id); i++) s = b + '-' + idTag(p.id) + '-' + i;
    taken.set(s, p.id); out.set(p.id, s);
  });
  return out;
}
/** The two ways round, for the address bar: an unknown id or word passes through unchanged. */
export function namesFor(people: readonly SlugPerson[]): PeopleNames { const n = heldNames(); n.all(buildSlugs(people)); return n; }
/** The same, filled in as people arrive: a slug cannot be made from one person alone (namesakes are told apart), so
    the server says each person's. */
export interface HeldNames extends PeopleNames {
  /** Everyone's at once, in place of what is held. */
  all(slugs: Map<string, string>): void;
  put(id: string, slug: string): void;
  drop(id: string): void;
}
export function heldNames(): HeldNames {
  let slugs = new Map<string, string>(), bySlug = new Map<string, string>();
  /* the addresses people had earlier in this visit (a name or a year of birth was corrected): Back leads to them still */
  const former = new Map<string, string>();
  const drop = (id: string): void => { const s = slugs.get(id); if (s === undefined) return; slugs.delete(id); if (bySlug.get(s) === id) bySlug.delete(s); };
  return {
    slug: (id) => slugs.get(id) || id,
    /* a slug first, then an id (an old /people/<id> address), then the word as it is */
    id: (w) => {
      const at = bySlug.get(w);
      if (at) return at;
      if (slugs.has(w)) return w;
      let d = w; try { d = decodeURIComponent(w); } catch { /* as it is */ }
      return bySlug.get(d) || (slugs.has(d) ? d : former.get(d) || w);
    },
    all: (list) => { if (!list.size) former.clear(); else slugs.forEach((s, id) => { if (list.has(id) && list.get(id) !== s) former.set(s, id); }); slugs = new Map(list); bySlug = new Map(); slugs.forEach((s, id) => { bySlug.set(s, id); }); },
    put: (id, s) => { const was = slugs.get(id); if (was === s) return; if (was) former.set(was, id); drop(id); slugs.set(id, s); bySlug.set(s, id); },
    drop,
  };
}
/** The words of a route that name people (an id, or the word of an address nobody has resolved yet). */
export function peopleIn(route: string): string[] {
  let m = /^tree-pedigree(?:-([^/]+)(?:\/(.+))?)?$/.exec(route);
  if (m) return [m[1], m[2]].filter(Boolean);
  m = /^(?:p|edit|photos-of|admin-person|tree|suggest)-(.+)$/.exec(route);
  return m && !(route.startsWith('suggest-') && SUGGEST_TABS.indexOf(m[1]) >= 0) ? [m[1]] : [];
}
/** The name in a slug that has a year in it (`abel-rowan` of `abel-rowan-1915`), or null: whom an address meant whose
    year of birth has been corrected since. */
export function slugName(word: string): string | null { return /^([a-z0-9-]*[a-z][a-z0-9-]*?)-(?:1\d|20)\d\d(?:-[a-z0-9]{1,8})?$/.exec(word)?.[1] || null; }
/** The words a slug that matched nobody is made of, for the search box of "Not in the record": no year, no tag. */
export function slugSearch(word: string): string {
  let w = word; try { w = decodeURIComponent(word); } catch { /* as it is */ }
  return w.split(/[-_\s]+/).filter((x) => x && !/^\d+$/.test(x) && !/\d/.test(x)).join(' ');
}

/* ---------- links ---------- */

/** What a click on a link should do in API mode: `null` leave it to the browser; otherwise the address to move
    to without loading the page. `href` is the link's attribute; `here` the page's own address. */
export interface ClickFacts {
  href: string | null;
  target?: string | null;
  download?: boolean;
  rel?: string | null;
  button: number;
  mods: boolean;
}
export function clickTarget(f: ClickFacts, here: string): string | null {
  if (f.button !== 0 || f.mods || f.download || f.href == null) return null;
  if (f.target && f.target !== '_self') return null;
  if (f.rel && /(^|\s)external(\s|$)/i.test(f.rel)) return null;
  const raw = f.href.trim();
  if (raw[0] === '#') return isRoute(raw.slice(1)) ? raw : null;
  let url: URL, at: URL;
  try { at = new URL(here); url = new URL(raw, at); } catch { return null; }
  if (url.origin !== at.origin) return null;
  /* the same page with another fragment: a route in the fragment is an old link; anything else is an anchor */
  if (url.pathname === at.pathname && url.search === at.search && url.hash) return isRoute(url.hash.slice(1)) ? url.hash : null;
  if (pathToRoute(url.pathname, url.search) === null) return null;
  return url.pathname + url.search;
}
