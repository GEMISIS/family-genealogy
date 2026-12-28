/* What a chosen picture says about itself (exif.ts), offered in a picture form: the date it was taken goes into
   the date control when that is still empty, and a position is matched against the record's own places.

   No map service is asked: the position, rounded to about a kilometre, goes to the family's own site, which answers
   with the few places nearest to it among those the record already has with coordinates (the dated homes, and the
   ends and stops of journeys: POST /api/places/near, place-near.ts). It is sent in the body of the request, never in
   its address: addresses are kept in logs and in a browser's history. The nearest one within NEAR_KM is offered as a
   question the person answers with one tap; with none that near, nothing is said about the place. */
import './ui.ts';
import { A, u } from './core.ts';
import { readPhotoFacts } from './exif.ts';
import { dateText, dateValueSet, dateValueText } from './datefield.ts';
import { NEAR_KM, km } from './place-near.ts';
import { api } from './store.ts';
import type { DateParts } from './datefield.ts';
import type { PlaceControl } from './placefield.ts';

const esc = u.esc;
/** A camera date from this year on may be the day an older picture was scanned. */
const SCAN_ERA = 2000;

export const FILLED = 'Filled in from the photo. Change it if it is wrong.';
export const SCAN = 'If this is a scan of an older picture, put the year it was really taken.';

/** The record's place nearest a position, if one is within NEAR_KM; null otherwise (or when it cannot be asked). `year`:
    when the picture was taken, which says which name to give a town that has had several. */
export function nearestPlace(lat: number, lon: number, year?: number): Promise<string | null> {
  /* (the record is closed to somebody who is still setting up: its places are not asked for) */
  if (A.gated()) return Promise.resolve(null);
  /* two decimals: about a kilometre. The exact position stays here, and picks among the places that come back */
  return api<{ places: { name: string; lat: number; lon: number }[] }>('POST', '/api/places/near', { lat: Number(lat.toFixed(2)), lon: Number(lon.toFixed(2)), ...(year ? { year } : {}) }).then((r) => {
    let best: string | null = null, gap = NEAR_KM;
    r.places.forEach((k) => { const d = km(lat, lon, k.lat, k.lon); if (best === null ? d <= gap : d < gap) { gap = d; best = k.name; } });
    return best;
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
        nearestPlace(at.lat, at.lon, t ? t.year : undefined).then((name) => {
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
