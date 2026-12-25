/* A place as a country, a state or region, a town (and a county where the record's names use one): the
   control of every place a member gives (where they lived, a move, a life event, a picture; the ends and the
   stops of a journey and the place of a fact on the Suggest a change page).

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

   The record's own places come from GET /api/places/homes and GET /api/journeys (as photo-hints.ts reads them)
   and the birthplaces of the people in the light index; nothing is sent anywhere.

   To use it: `placeField(id, legend, o)` gives the HTML; `placeWire(id)` once it is on the page gives the
   control (read, set, check). The town box is `id` itself (errors are shown and focused there); the country is
   `<id>-cc`, the region `<id>-rg` (a list) or `<id>-rgt` (a box), the county `<id>-county`, the checkbox
   `<id>-old` and the box for the older name `<id>-then`. */
import './ui.ts';
import { st, u } from './core.ts';
import { timesApi } from './times-api.ts';
import { journeysApi } from './journeys-api.ts';
import { COUNTRIES, STREET, blankPlace, composePlace, countryNameOf, hasCounty, parsePlace, placeCodes, placeProblem, regionCodeOf, regionTable, regionWord } from './place-text.ts';
import type { PlaceParts, PlacePart, PlaceRules } from './place-text.ts';
import type { JourneyPlace } from './journeys-api.ts';
import type { FormError } from './ui.ts';

export { STREET };
export type { PlaceParts, PlaceRules };
const esc = u.esc;

/* ---------- the record's own places ---------- */

interface Known { name: string; p: PlaceParts }
interface PlaceData { known: Known[]; count: Record<string, number> }
let data: Promise<PlaceData> | null = null, ready: PlaceData | null = null;
/* the birthplaces of the light index, at once (the index may not be loaded yet: then nothing) */
function indexCounts(): Record<string, number> {
  const c: Record<string, number> = {};
  (st.index || []).forEach((p) => { if (p.bc) c[p.bc] = (c[p.bc] || 0) + 1; });
  return c;
}
function loadPlaces(): Promise<PlaceData> {
  if (data) return data;
  const seen: Record<string, Known> = {}, count = indexCounts();
  const add = (name: string, cc: string, rg: string): void => {
    if (!name || seen[name]) return;
    if (cc) count[cc] = (count[cc] || 0) + 1;
    const p = parsePlace(name, cc ? { cc, rg } : null);
    if (!p.older && p.town) seen[name] = { name, p };
  };
  (st.index || []).forEach((x) => { if (x.bp) add(x.bp, x.bc || '', x.br || ''); });
  const ends = (x: JourneyPlace | null): void => { if (x) add(x.name, x.cc, x.rg); };
  const p = Promise.all([
    timesApi.residences().then((by) => { Object.keys(by).forEach((id) => { by[id].forEach((h) => { add(h.place, h.cc, h.rg); }); }); }, () => undefined),
    journeysApi.list().then((list) => { list.forEach((j) => { ends(j.from); ends(j.to); j.via.forEach(ends); }); }, () => undefined),
  ]).then((): PlaceData => ({ known: Object.keys(seen).map((k) => seen[k]), count }));
  data = p;
  p.then((d) => { ready = d; }, () => { data = null; });
  return p;
}
/* the countries the record's places are in, the most used first */
function recordCountries(): string[] {
  const c = ready ? ready.count : indexCounts();
  return Object.keys(c).filter((cc) => countryNameOf(cc)).sort((a, b) => c[b] - c[a] || countryNameOf(a).localeCompare(countryNameOf(b)));
}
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
  /* the record's own towns in the country (and region) chosen */
  function suggest(): void {
    const k = ready ? ready.known : [], c = cc.value, r = regionTable(c) ? rg.value : '';
    const towns: Record<string, true> = {};
    k.forEach((x) => { if (x.p.cc === c && (!r || x.p.rg === r)) towns[x.p.town] = true; });
    list.innerHTML = Object.keys(towns).sort((a, b) => a.localeCompare(b)).slice(0, 300).map((t) => '<option value="' + esc(t) + '"></option>').join('');
  }
  /* a town picked from the record's own: its region and county come with it, so the name is the record's */
  function picked(): void {
    if (!ready || old.checked) return;
    const c = cc.value, r = regionTable(c) ? rg.value : '', t = town.value.trim();
    const hits = ready.known.filter((x) => x.p.cc === c && x.p.town === t && (!r || x.p.rg === r));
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
  loadPlaces().then(() => {
    if (!box.isConnected) return;
    const fresh = !original && !touched && !town.value && !then.value, want = fresh ? defaultCountry() : cc.value, keep = rg.value;
    cc.innerHTML = countryOptions(want); cc.value = want;
    if (fresh) byCountry(''); else rg.value = keep;
    suggest();
  }, () => undefined);
  suggest();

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
