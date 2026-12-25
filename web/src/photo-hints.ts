/* What a chosen picture says about itself (exif.ts), offered in a picture form: the date it was taken goes into
   the date control when that is still empty, and a position is matched against the record's own places.

   Nothing leaves the browser for this: the position is compared with the places the record already has with
   coordinates (the dated places of living, times-api.ts `residences`, GET /api/places/homes; and the ends and
   stops of journeys, journeys-api.ts `list`, GET /api/journeys), never sent to a map service. The nearest one within NEAR_KM is offered as a question the person answers with one tap; with
   none that near, nothing is said about the place. */
import './ui.ts';
import { u } from './core.ts';
import { readPhotoFacts } from './exif.ts';
import { dateText, dateValueSet, dateValueText } from './datefield.ts';
import { placeSaid } from './places.ts';
import { looksLikeStreetAddress } from './story-api.ts';
import { timesApi } from './times-api.ts';
import { journeysApi } from './journeys-api.ts';
import type { JourneyPlace } from './journeys-api.ts';
import type { DateParts } from './datefield.ts';
import type { PlaceControl } from './placefield.ts';

const esc = u.esc;
/** How far from a known place a picture may have been taken and still be offered that place. */
export const NEAR_KM = 30;
/** A camera date from this year on may be the day an older picture was scanned. */
const SCAN_ERA = 2000;

export const FILLED = 'Filled in from the photo. Change it if it is wrong.';
export const SCAN = 'If this is a scan of an older picture, put the year it was really taken.';

interface Known { name: string; lat: number; lon: number }
let known: Promise<Known[]> | null = null;
/* every place of living and of a journey that has coordinates, once per visit, by name; a list that cannot be read counts as empty */
function places(): Promise<Known[]> {
  if (known) return known;
  const seen: Record<string, Known> = {};
  const add = (place: string, cc: string, rg: string, lat: number | null | undefined, lon: number | null | undefined): void => {
    if (lat == null || lon == null || !place) return;
    const name = placeSaid(place, cc, rg);
    if (name && !seen[name] && name.length <= 120 && !looksLikeStreetAddress(name)) seen[name] = { name, lat, lon };
  };
  const ends = (x: JourneyPlace | null): void => { if (x) add(x.name, x.cc, x.rg, x.lat, x.lon); };
  const p = Promise.all([
    timesApi.residences().then((by) => { Object.keys(by).forEach((id) => { by[id].forEach((h) => { add(h.place, h.cc, h.rg, h.lat, h.lon); }); }); }, () => undefined),
    journeysApi.list().then((list) => { list.forEach((j) => { ends(j.from); ends(j.to); j.via.forEach(ends); }); }, () => undefined),
  ]).then(() => Object.keys(seen).map((k) => seen[k]));
  known = p;
  /* nothing known (or nothing could be read): asked again for the next picture */
  p.then((l) => { if (!l.length) known = null; }, () => { known = null; });
  return p;
}
/** Great-circle distance in kilometres. */
export function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** The record's place nearest a position, if one is within NEAR_KM; null otherwise (or when the places cannot be read). */
export function nearestPlace(lat: number, lon: number): Promise<string | null> {
  return places().then((list) => {
    let best: Known | null = null, gap = NEAR_KM;
    list.forEach((k) => { const d = km(lat, lon, k.lat, k.lon); if (d <= gap) { gap = d; best = k; } });
    return best ? (best as Known).name : null;
  }, () => null);
}

/** A picture form's parts: the date control (the id of its year input), the place control (and the id of its
    fieldset, `<id>-box`), and the ids of the two live notes. */
export interface HintIds { when: string; whenNote: string; place: PlaceControl; placeBox: string; placeNote: string }
export interface PhotoHints {
  /** A file was chosen: read it, and fill in or offer what it says. `still()` says whether it is still the one chosen. */
  chosen(file: File, still: () => boolean): void;
  /** The form was emptied (sent, or the picture dropped): the notes go. */
  clear(): void;
}
/* the note under the date: what was filled in, and the warning about scans when the year could be a scan's */
function whenNote(d: DateParts): string {
  return esc(FILLED) + (Number(d.year) >= SCAN_ERA ? ' ' + esc(SCAN) : '');
}

export function photoHints(ids: HintIds): PhotoHints {
  const wNote = u.el(ids.whenNote), pNote = u.el(ids.placeNote), place = ids.place, placeBox = u.el(ids.placeBox);
  const typedPlace = (): string => place.read().text;
  /* what this module put in, so a later picture may replace it while the person has not changed it */
  let filledWhen = '', filledPlace = '';
  /* the notes are live regions that are always there (one that is hidden is not reliably announced): empty is silent */
  const say = (box: HTMLElement, html: string): void => { box.innerHTML = html; };
  /* once the person changes a value, the note about it is no longer true */
  const whenEdited = (): void => { if (filledWhen && dateValueText(ids.when) !== filledWhen) { filledWhen = ''; say(wNote, ''); } };
  const whenBox = u.$(ids.when + '-box') || u.el(ids.when);
  whenBox.addEventListener('input', whenEdited); whenBox.addEventListener('change', whenEdited);
  const placeEdited = (): void => {
    const now = typedPlace();
    if (filledPlace && now !== filledPlace) { filledPlace = ''; say(pNote, ''); }
    else if (!filledPlace && now && pNote.querySelector('[data-use]')) say(pNote, '');
  };
  placeBox.addEventListener('input', placeEdited); placeBox.addEventListener('change', placeEdited);
  pNote.addEventListener('click', (ev) => {
    const b = u.hit(ev, '[data-use]');
    if (!b) return;
    const name = b.dataset.use || '';
    place.set(name); filledPlace = place.read().text;
    say(pNote, '<p>' + esc(FILLED) + '</p>');
    u.el(place.focusId()).focus();
  });

  return {
    chosen(file, still) {
      /* an offer made for the picture chosen before is not about this one */
      if (pNote.querySelector('[data-use]')) say(pNote, '');
      readPhotoFacts(file).then((facts) => {
        if (!still()) return;
        const t = facts.taken, now = dateValueText(ids.when);
        if (t && (!now || now === filledWhen)) {
          const d: DateParts = { year: String(t.year), month: t.month || 0, day: t.month && t.day ? t.day : 0 };
          dateValueSet(ids.when, dateText(d)); filledWhen = dateValueText(ids.when);
          say(wNote, whenNote(d));
        }
        const at = facts.place, typed = typedPlace();
        if (!at || (typed && typed !== filledPlace)) return;
        nearestPlace(at.lat, at.lon).then((name) => {
          if (!still() || !name) return;
          const typedNow = typedPlace();
          if (typedNow && typedNow !== filledPlace) return;
          if (typedNow === name) return;
          say(pNote, '<p>Taken near <b>' + esc(name) + '</b>? <button type="button" class="btn quiet small" data-use="' + esc(name) + '">Use this<span class="sr">: ' + esc(name) + '</span></button></p>');
        });
      });
    },
    clear() { filledWhen = ''; filledPlace = ''; say(wNote, ''); say(pNote, ''); },
  };
}
