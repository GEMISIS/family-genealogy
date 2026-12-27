/* What a search of the list of journeys reads (journey.ts `haystack`), for the API's `GET /api/journeys?q=`
   (services/api/src/core/lookup.ts): a journey's words as the page holds them once journeys-api.ts has read
   them. Pure: no page, so it runs under Node. */
import { placeSaid } from './place-known.ts';

export interface FoundJourney {
  title: string;
  vessel: string;
  from: { name: string; cc: string; rg: string } | null;
  to: { name: string; cc: string; rg: string } | null;
  via: { name: string; cc: string; rg: string }[];
  people: string[];
}

export const foldSearch = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/* a blank that the research wrote out as a word (journeys-api.ts `said`) */
const said = (t: string): string => (/^(unknown|not known|not recorded|unrecorded|n\/a|\?+)\.?$/i.test(t.trim()) ? '' : t.trim());
/** The name of an end or a stop as the page says it; '' for no place. */
export function journeyPlaceName(p: { name: string; cc: string; rg: string }): string { return p.name.trim() ? placeSaid(p.name.trim(), p.cc, p.cc ? p.rg : '') : ''; }
/** Everything a search looks through: the title, the ship, the places and the travellers' names. */
export function journeyHaystack(j: FoundJourney, nameOf: (id: string) => string | undefined): string {
  const place = (p: FoundJourney['from']): string => (p ? journeyPlaceName(p) : '');
  return foldSearch([j.title || 'A journey', said(j.vessel), place(j.from), place(j.to)].concat(j.via.map(place).filter(Boolean), j.people.map((id) => nameOf(id) || '')).join(' | '));
}
