/* A place as a country, a state or region, a town (and a county where the record's names use one): the
   control of every place a member gives (where they lived, a move, a life event, a picture; the ends and the
   stops of a journey and the place of a rival record, send-dialog.ts).

     Country           a list: the countries the family record's places are in first (the most used one is
                       chosen to begin with), then every country
     State or region   a list where the country has one (US states with "Washington State" and "Washington,
                       D.C.", Canadian provinces, the parts of the UK); a short box elsewhere
     Town or city      a box, offering the record's own towns in that country and region: picking one uses the
                       record's own name for it (and its county)
     County            optional, for the United States, the United Kingdom and Ireland

   The name the parts make, and how a stored name is read back, are place-text.ts. "It was called something
   else then" (a checkbox under it, never ticked to begin with) swaps the town for one box where the place is
   written as it was named at the time ("Province of Massachusetts Bay", a parish, a village that is gone); the
   country and region stay, so the place can still be put on the map. A stored name the parts cannot write
   again letter for letter opens in that box as written, so it is saved unchanged. A street address is refused,
   as the API refuses it.

   The record's own places come from the store (`store.knownPlaces`, place-known.ts): its countries once a visit, and
   its towns for each country and region as one is chosen. Where a country has more towns than one answer holds, what is
   typed is asked for as well. A page that does not hold everyone calls `placesReady()` when it is about to show a
   form (on entering edit mode, say), so that the country a new place starts at is there when the form is drawn.

   To use it: `placeField(id, legend, o)` gives the HTML; `placeWire(id)` once it is on the page gives the
   control (read, set, check). The town box is `id` itself (errors are shown and focused there); the country is
   `<id>-cc`, the region `<id>-rg` (a list) or `<id>-rgt` (a box), the county `<id>-county`, the checkbox
   `<id>-old` and the box for the older name `<id>-then`. */
import './ui.ts';
import { A, st, u } from './core.ts';
import { store } from './store.ts';
import { asTyped } from './as-typed.ts';
import { recordCountries as mostUsed } from './place-known.ts';
import { COUNTRIES, STREET, blankPlace, composePlace, countryNameOf, hasCounty, parsePlace, placeCodes, placeProblem, regionCodeOf, regionTable, regionWord } from './place-text.ts';
import type { PlaceParts, PlacePart, PlaceRules } from './place-text.ts';
import type { KnownPlace, KnownPlacesAnswer } from './place-known.ts';
import type { FormError } from './ui.ts';

export { STREET };
export type { PlaceParts, PlaceRules };
const esc = u.esc;

/* ---------- the record's own places ---------- */

const MOST = 300;
let countries: string[] | null = null, asking: Promise<void> | null = null;
/** What has to be waited for before the record's countries are known; null when nothing has. Asked once a visit. */
export function placesReady(): Promise<void> | null {
  /* an administrator who is in nobody's place yet (setting up a new record): the record is closed to them, so nothing is asked */
  if (countries || A.gated()) return null;
  if (!asking) {
    asking = store.knownPlaces({ limit: 1 }).then((r) => { countries = r.countries.map((c) => c[0]); });
    asking.catch(() => { asking = null; });
  }
  return asking;
}
/* the countries the record's places are in, the most used first. Until they are here, those that everyone was born in, or
   the member and the people at the centre when only some are held: most often the same first one, so that a form drawn
   meanwhile is laid out as it will stay */
function recordCountries(): string[] {
  if (countries) return countries;
  const c: Record<string, number> = {};
  (A.hasEveryone() ? st.index : [A.start(), ...st.ROOTS.map((id) => st.P[id])]).forEach((p) => { if (p && p.bc) c[p.bc] = (c[p.bc] || 0) + 1; });
  return mostUsed(c);
}
/* the record's towns in a country, or in one region of it; `all`: that is every one of them */
interface Towns { known: KnownPlace[]; all: boolean }
const towns = new Map<string, Promise<Towns>>(), here = new Map<string, Towns>();
const partsOf = (r: KnownPlacesAnswer): KnownPlace[] => r.places.map((x) => ({ name: x.name, p: parsePlace(x.name, x.cc ? { cc: x.cc, rg: x.rg } : null) }));
function townsIn(cc: string, rg: string): Promise<Towns> {
  const k = cc + ' ' + rg, had = towns.get(k);
  if (had) return had;
  if (A.gated()) return Promise.resolve({ known: [], all: true });
  const p = store.knownPlaces({ cc, rg, limit: MOST }).then((r) => { const t = { known: partsOf(r), all: r.places.length < MOST }; here.set(k, t); return t; });
  towns.set(k, p);
  p.catch(() => { towns.delete(k); });
  return p;
}
/* as far as they are here: a region's are among its country's */
const townsHere = (cc: string, rg: string): Towns | undefined => { const whole = here.get(cc + ' '); return here.get(cc + ' ' + rg) || (whole && whole.all ? whole : undefined); };
/** The country a new place starts at: the one most of the record's places are in ('' when none is known). */
export function defaultCountry(): string { return recordCountries()[0] || ''; }

/* ---------- the HTML ---------- */

function countryOptions(cur: string): string {
  const mine = recordCountries(), opt = (c: string, n: string): string => '<option value="' + c + '"' + (c === cur ? ' selected' : '') + '>' + esc(n) + '</option>';
  let seenCur = false;
  const top = mine.map((c) => { const o = opt(c, countryNameOf(c)); if (c === cur) seenCur = true; return o; }).join('');
  /* the country chosen is selected once: in the first group it is in */
  const all = COUNTRIES.map((c) => (c[0] === cur && seenCur ? '<option value="' + c[0] + '">' + esc(c[1]) + '</option>' : opt(c[0], c[1]))).join('');
  return '<option value=""' + (cur ? '' : ' selected') + '>Choose the country</option>' + (top ? '<optgroup label="In the family record">' + top + '</optgroup><optgroup label="Every country">' + all + '</optgroup>' : all);
}
function regionOptions(cc: string, rg: string): string {
  const t = regionTable(cc) || [];
  return '<option value="">' + (cc === 'US' ? 'Choose the state' : 'Not given') + '</option>' + t.map((r) => '<option value="' + r[0] + '"' + (r[0] === rg ? ' selected' : '') + '>' + esc(r[1]) + '</option>').join('');
}
function err(id: string): string { return '<p class="field-err" id="' + id + '-err" hidden></p>'; }

export interface PlaceFieldOptions {
  required?: boolean;
  /** HTML under the legend; by default how the parts are filled and the street-address rule */
  hint?: string;
  /** a stored name, and the codes the record gave it */
  value?: string;
  cc?: string;
  rg?: string;
}
export function placeField(id: string, legend: string, o: PlaceFieldOptions = {}): string {
  const p = o.value ? parsePlace(o.value, o.cc ? { cc: o.cc, rg: o.rg } : null) : blankPlace(defaultCountry());
  const listed = !!regionTable(p.cc), county = hasCounty(p.cc);
  return '<fieldset class="group pf" id="' + id + '-box" data-original="' + esc(o.value || '') + '" aria-describedby="' + id + '-hint">' +
    '<legend>' + esc(legend) + (o.required ? '' : ' <span class="opt">(optional)</span>') + '</legend>' +
    '<p class="hint" id="' + id + '-hint">' + (o.hint || 'Choose the country and the state or region, then type the town or city. Please do not enter a street address.') + '</p>' +
    '<div class="pf-row">' +
    '<div class="field pf-cc"><label for="' + id + '-cc">Country</label><select id="' + id + '-cc" autocomplete="off" aria-describedby="' + id + '-cc-err">' + countryOptions(p.cc) + '</select>' + err(id + '-cc') + '</div>' +
    '<div class="field pf-rg"' + (listed ? '' : ' hidden') + '><label for="' + id + '-rg" id="' + id + '-rg-l">' + esc(regionWord(p.cc)) + '</label><select id="' + id + '-rg" autocomplete="off" aria-describedby="' + id + '-rg-err">' + regionOptions(p.cc, p.rg) + '</select>' + err(id + '-rg') + '</div>' +
    '<div class="field pf-rgt"' + (listed ? ' hidden' : '') + '><label for="' + id + '-rgt">' + esc(regionWord(p.cc)) + ' <span class="opt">(optional)</span></label><input type="text" id="' + id + '-rgt" value="' + esc(p.region) + '" maxlength="80" autocomplete="off" aria-describedby="' + id + '-rgt-err">' + err(id + '-rgt') + '</div></div>' +
    '<div class="pf-row pf-now" id="' + id + '-now"' + (p.older ? ' hidden' : '') + '>' +
    '<div class="field pf-town"><label for="' + id + '">Town or city</label><input type="text" id="' + id + '" name="' + id + '" value="' + esc(p.town) + '" list="' + id + '-list" maxlength="100" autocomplete="off" spellcheck="false" aria-describedby="' + id + '-err">' + err(id) + '</div>' +
    '<div class="field pf-county"' + (county ? '' : ' hidden') + '><label for="' + id + '-county">County <span class="opt">(optional)</span></label><input type="text" id="' + id + '-county" value="' + esc(p.county) + '" maxlength="80" autocomplete="off" spellcheck="false" aria-describedby="' + id + '-county-err">' + err(id + '-county') + '</div></div>' +
    '<datalist id="' + id + '-list"></datalist>' +
    '<p class="ck pf-old"><input type="checkbox" id="' + id + '-old" aria-controls="' + id + '-then-box"' + (p.older ? ' checked' : '') + '><label for="' + id + '-old">It was called something else then</label></p>' +
    '<div class="pf-then" id="' + id + '-then-box"' + (p.older ? '' : ' hidden') + '>' +
    '<div class="field"><label for="' + id + '-then">The place, as it was called then</label><p class="hint" id="' + id + '-then-hint">As a document of the time names it: “Province of Massachusetts Bay”, a parish, a village that is gone. Keep the country and the region above at where it is today, so it can be shown on the map.</p>' +
    '<input type="text" id="' + id + '-then" value="' + esc(p.then) + '" maxlength="240" autocomplete="off" spellcheck="false" aria-describedby="' + id + '-then-hint ' + id + '-then-err">' + err(id + '-then') + '</div></div></fieldset>';
}

/* ---------- the control ---------- */

export interface PlaceValue {
  /** the name as the record writes it ('' when no place is given) */
  text: string;
  /** the modern country and region, for the map ('' each when not known) */
  cc: string;
  rg: string;
}
export interface PlaceControl {
  read(): PlaceValue;
  parts(): PlaceParts;
  /** a stored name (and the codes the record gave it) into the control; '' clears it */
  set(text: string, codes?: { cc?: string; rg?: string } | null): void;
  /** the place, with what is wrong with it pushed onto `errs` at the part it is about */
  check(errs: FormError[], r?: PlaceRules): PlaceValue;
  /** the id a message about the place as a whole is shown at: the town, or the older name */
  focusId(): string;
  /** something has been changed since the control was set */
  dirty(): boolean;
}
/** What a route that takes the map's codes is sent: `{place, cc, rg}`, or the name alone when no country is known. */
export function placeSend(v: PlaceValue): string | { place: string; cc: string; rg?: string } {
  return v.cc ? (v.rg ? { place: v.text, cc: v.cc, rg: v.rg } : { place: v.text, cc: v.cc }) : v.text;
}

export function placeWire(id: string): PlaceControl {
  const box = u.el(id + '-box'), cc = u.el(id + '-cc', HTMLSelectElement), rg = u.el(id + '-rg', HTMLSelectElement), rgt = u.el(id + '-rgt', HTMLInputElement);
  const town = u.el(id, HTMLInputElement), county = u.el(id + '-county', HTMLInputElement), old = u.el(id + '-old', HTMLInputElement), then = u.el(id + '-then', HTMLInputElement);
  const list = u.el(id + '-list'), rgBox = rg.closest<HTMLElement>('.field'), rgtBox = rgt.closest<HTMLElement>('.field'), countyBox = county.closest<HTMLElement>('.field');
  let original = box.dataset.original || '', touched = false;

  function parts(): PlaceParts {
    const c = cc.value, listed = !!regionTable(c);
    return { cc: c, rg: listed ? rg.value : regionCodeOf(c, rgt.value), region: listed ? '' : rgt.value, county: hasCounty(c) ? county.value : '', town: town.value, older: old.checked, then: then.value };
  }
  function read(): PlaceValue {
    const p = parts(), text = composePlace(p), codes = placeCodes(p);
    return text ? { text, cc: codes.cc, rg: codes.rg } : { text: '', cc: '', rg: '' };
  }
  /* the region part and the county follow the country */
  function byCountry(keepRg: string): void {
    const c = cc.value, listed = !!regionTable(c);
    if (rgBox) rgBox.hidden = !listed;
    if (rgtBox) rgtBox.hidden = listed;
    if (countyBox) countyBox.hidden = !hasCounty(c);
    u.el(id + '-rg-l').textContent = regionWord(c);
    const l = rgtBox ? rgtBox.querySelector('label') : null;
    if (l) l.innerHTML = esc(regionWord(c)) + ' <span class="opt">(optional)</span>';
    rg.innerHTML = regionOptions(c, keepRg);
  }
  /* the record's own towns in the country (and region) chosen: those that are here, and the answer to what is typed */
  const chosen = (): { c: string; r: string } => ({ c: cc.value, r: regionTable(cc.value) ? rg.value : '' });
  const ours = (known: KnownPlace[]): KnownPlace[] => { const { c, r } = chosen(); return known.filter((x) => x.p.cc === c && (!r || x.p.rg === r)); };
  let found: KnownPlace[] = [];
  const typing = asTyped<{ c: string; r: string; q: string }, KnownPlace[]>({
    pause: 200, key: (q) => JSON.stringify(q),
    ask: (q) => A.gated() ? Promise.resolve([]) : store.knownPlaces({ q: q.q, cc: q.c, rg: q.r, limit: MOST }).then(partsOf),
    show: (k) => { found = k; options(ours(k)); },
  });
  function options(k: KnownPlace[]): void {
    const names: Record<string, true> = {};
    k.forEach((x) => { names[x.p.town] = true; });
    const html = Object.keys(names).sort((a, b) => a.localeCompare(b)).slice(0, MOST).map((t) => '<option value="' + esc(t) + '"></option>').join('');
    if (list.innerHTML !== html) list.innerHTML = html;
  }
  function suggest(): void {
    const { c, r } = chosen(), t = townsHere(c, r);
    found = []; typing.drop();
    options(t ? ours(t.known) : []);
    if (!t) townsIn(c, r).then(() => { const now = chosen(); if (box.isConnected && now.c === c && now.r === r) { const x = townsHere(c, r); if (x && !found.length) options(ours(x.known)); } }, () => undefined);
  }
  /* more towns than one answer holds: those that hold what is typed */
  function typed(): void {
    const { c, r } = chosen(), t = townsHere(c, r), q = town.value.trim().slice(0, 100);
    if (!t || t.all) return;
    if (q) typing.typed({ c, r, q }); else { typing.drop(); found = []; options(ours(t.known)); }
  }
  /* a town picked from the record's own: its region and county come with it, so the name is the record's */
  function picked(): void {
    if (old.checked) return;
    const { c, r } = chosen(), t = town.value.trim(), at = townsHere(c, r);
    const hits = ours(found.concat(at ? at.known : [])).filter((x) => x.p.town === t);
    if (!hits.length) return;
    const h = hits.find((x) => x.p.county === county.value.trim()) || hits[0];
    if (!r && regionTable(c)) { rg.value = h.p.rg; suggest(); }
    if (!regionTable(c) && !rgt.value.trim() && h.p.region) rgt.value = h.p.region;
    if (!county.value.trim() && h.p.county && hasCounty(c)) county.value = h.p.county;
  }
  function showOld(): void { u.el(id + '-now').hidden = old.checked; u.el(id + '-then-box').hidden = !old.checked; }
  function set(text: string, codes?: { cc?: string; rg?: string } | null): void {
    const p = text ? parsePlace(text, codes || null) : blankPlace(defaultCountry());
    original = text || ''; touched = false;
    cc.innerHTML = countryOptions(p.cc); cc.value = p.cc;
    byCountry(p.rg);
    rgt.value = p.region; town.value = p.town; county.value = p.county; old.checked = p.older; then.value = p.then;
    showOld(); suggest();
  }

  cc.addEventListener('change', () => { touched = true; byCountry(''); rgt.value = ''; county.value = county.value && hasCounty(cc.value) ? county.value : ''; suggest(); });
  rg.addEventListener('change', () => { touched = true; suggest(); });
  town.addEventListener('change', picked);
  town.addEventListener('input', typed);
  [town, county, rgt, then].forEach((x) => { x.addEventListener('input', () => { touched = true; }); });
  old.addEventListener('change', () => {
    touched = true;
    /* the box starts from the name the parts made; unticked, the box is read back into the parts when it can be */
    if (old.checked && !then.value.trim()) { const name = composePlace({ ...parts(), older: false }); then.value = name; }
    if (!old.checked && then.value.trim()) {
      const back = parsePlace(then.value, null);
      if (!back.older) { if (back.cc !== cc.value) { cc.value = back.cc; byCountry(back.rg); } else rg.value = back.rg; rgt.value = back.region; town.value = back.town; county.value = back.county; suggest(); }
    }
    showOld();
    (old.checked ? then : town).focus();
  });

  /* the record's places arrive: the countries it uses go first, and an empty new place starts at the most used one */
  const wait = placesReady();
  if (wait) wait.then(() => {
    if (!box.isConnected) return;
    const fresh = !original && !touched && !town.value && !then.value, want = fresh ? defaultCountry() : cc.value, keep = rg.value;
    cc.innerHTML = countryOptions(want); cc.value = want;
    if (fresh) byCountry(''); else rg.value = keep;
    suggest();
  }, () => { if (box.isConnected) suggest(); });
  /* (with no country chosen only because none is known yet, there is nothing to ask for) */
  if (!wait || cc.value) suggest();

  const partId = (part: PlacePart): string => part === 'country' ? id + '-cc' : part === 'region' ? (regionTable(cc.value) ? id + '-rg' : id + '-rgt') : part === 'county' ? id + '-county' : part === 'then' ? id + '-then' : id;
  return {
    read, parts, set,
    check: (errs, r) => {
      const p = placeProblem(parts(), { ...(r || {}), original });
      if (p) errs.push({ id: partId(p.part), msg: p.msg });
      return read();
    },
    focusId: () => (old.checked ? id + '-then' : id),
    dirty: () => touched && read().text !== original,
  };
}
