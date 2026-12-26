/* The small pictures beside each line of "A life over time" (life.ts): one per kind of event, all drawn alike
   (a 24-unit square, one thin line in the colour of the text around it, rounded ends and corners, nothing
   filled but a small accent), like the marks of an old engraving. They are decoration only: every line also
   says its kind in words, so each picture is hidden from screen readers.

   KIND_ICON is the one table from what the server calls a kind (services/api/src/core/life.ts: an event's
   kind, a milestone's kind, or the entry's own type) to its picture; anything it does not know is a plain dot.
   iconForEntry picks a nearer picture where the entry says more than its kind: a journey by ship is a voyage,
   a line of the research's that tells of a divorce or a naturalisation has those pictures. */

export type IconName =
  | 'birth' | 'baptism' | 'marriage' | 'divorce' | 'death' | 'burial' | 'residence' | 'move' | 'journey' | 'voyage'
  | 'census' | 'education' | 'work' | 'military' | 'battle' | 'religious' | 'legal' | 'property' | 'office' | 'election'
  | 'honour' | 'membership' | 'immigration' | 'child' | 'picture' | 'other';

/* The drawings: the inside of an <svg viewBox="0 0 24 24">. Lines take the stroke the <svg> sets; an accent
   says fill="currentColor" itself. */
const DRAW: Record<IconName, string> = {
  /* a hooded cradle on its rockers */
  birth: '<path d="M5 12.5A7 7 0 0 1 12 5.5v7"/><path d="M3.5 12.5h17"/><path d="M5.5 12.5v1a4.5 4.5 0 0 0 4.5 4.5h4a4.5 4.5 0 0 0 4.5-4.5v-1"/><path d="M8.5 18 7.5 20.5M15.5 18l1 2.5"/><path d="M4.5 20c4.8 1.6 10.2 1.6 15 0"/>',
  /* a drop of water with a small cross */
  baptism: '<path d="M12 3c3.2 4.3 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 2.8-6.7 6-11z"/><path d="M12 11v6M9.8 13.2h4.4"/>',
  /* two rings, one with a stone */
  marriage: '<circle cx="9" cy="14.5" r="5"/><circle cx="15" cy="14.5" r="5"/><path d="M15 9.5 13.6 7.7 15 5.9l1.4 1.8z" fill="currentColor"/>',
  /* two rings apart, a break between them */
  divorce: '<circle cx="6.5" cy="14" r="4"/><circle cx="17.5" cy="14" r="4"/><path d="M12.4 7.5 11 11.2l2 1.6-1.4 3.7"/>',
  /* the genealogist's cross for a death */
  death: '<path d="M12 3v18M7.5 8.5h9"/>',
  /* a headstone on the ground */
  burial: '<path d="M6.5 20.5V10a5.5 5.5 0 0 1 11 0v10.5"/><path d="M3.5 20.5h17"/><path d="M10 11.5h4M10 14.5h4"/>',
  /* a house */
  residence: '<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
  /* from one place to another: a dot and a swept arrow */
  move: '<circle cx="5" cy="17.5" r="1.6" fill="currentColor" stroke="none"/><path d="M6.8 16c2.4-5 7.2-7.6 12.2-6"/><path d="M15.6 7.2 19 10l-2.8 3.2"/>',
  /* a dotted way to a pin */
  journey: '<path d="M16.5 3.5a4 4 0 0 0-4 4c0 3 4 7 4 7s4-4 4-7a4 4 0 0 0-4-4z"/><circle cx="16.5" cy="7.5" r="1.2" fill="currentColor" stroke="none"/><path d="M4 20.5c2.6-.4 4.4-1.6 6-3.2S13 14.6 15 15" stroke-dasharray="1.6 2.4"/>',
  /* a sailing ship */
  voyage: '<path d="M3 15.5h18l-2.6 4.5H5.6z"/><path d="M12 3v12.5"/><path d="M12 4.5l6.5 9H12"/><path d="M11 7 6 13.5h5"/>',
  /* a list of names on a board */
  census: '<rect x="5" y="4.5" width="14" height="16.5" rx="1.5"/><rect x="9" y="3" width="6" height="3" rx="1"/><path d="M8 10.5h.5M11 10.5h5M8 14h.5M11 14h5M8 17.5h.5M11 17.5h3"/>',
  /* a scholar's cap */
  education: '<path d="M2.5 9.5 12 5.5l9.5 4-9.5 4z"/><path d="M6.5 11.3v4.4c1.6 1.4 3.5 2 5.5 2s3.9-.6 5.5-2v-4.4"/><path d="M21.5 9.5v5"/>',
  /* a case for work */
  work: '<rect x="3.5" y="7.5" width="17" height="12" rx="1.5"/><path d="M9 7.5V5.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M3.5 12.5h17"/><path d="M10.8 11.5v2.5h2.4v-2.5"/>',
  /* a sword upright */
  military: '<path d="M12 2.5 13.5 5v10h-3V5z"/><path d="M7.5 15h9"/><path d="M12 15v4"/><circle cx="12" cy="20.3" r="1.2"/>',
  /* two swords crossed */
  battle: '<path d="M4 4l12 12M14.4 17.6l3.2-3.2M16 16l3.5 3.5"/><path d="M20 4 8 16M9.6 17.6l-3.2-3.2M8 16l-3.5 3.5"/>',
  /* a chapel with its cross */
  religious: '<path d="M12 2v3.5M10.5 3.3h3"/><path d="M5 20.5V11l7-5.5 7 5.5v9.5z"/><path d="M10 20.5v-3a2 2 0 0 1 4 0v3"/><circle cx="12" cy="11.5" r="1.3"/>',
  /* the scales of a court */
  legal: '<path d="M12 4v16.5M8.5 20.5h7M5 7h14"/><path d="M5 7 2.5 13.5M5 7l2.5 6.5M19 7l-2.5 6.5M19 7l2.5 6.5"/><path d="M2 13.5h6a3 3 0 0 1-6 0zM16 13.5h6a3 3 0 0 1-6 0z"/>',
  /* a fence round a piece of land */
  property: '<path d="M4.5 20.5V9L6 7l1.5 2v11.5zM10.5 20.5V9L12 7l1.5 2v11.5zM16.5 20.5V9L18 7l1.5 2v11.5z"/><path d="M7.5 12h3M13.5 12h3M7.5 16.5h3M13.5 16.5h3"/>',
  /* a hall of government: pediment and columns */
  office: '<path d="M3 9.5 12 4.5l9 5z"/><path d="M6 11.5v6M10 11.5v6M14 11.5v6M18 11.5v6"/><path d="M4 17.5h16M3 20.5h18"/>',
  /* a ballot going into its box */
  election: '<path d="M8.5 12.5V4h7v8.5"/><path d="M10.3 8.2l1.3 1.3 2.4-2.6"/><path d="M4 12.5h16v8H4z"/><path d="M7.5 15.5h9"/>',
  /* a medal on its ribbon */
  honour: '<path d="M8.5 3.5h7M8.5 3.5l2.6 7M15.5 3.5l-2.6 7"/><circle cx="12" cy="15.5" r="5"/><path d="m12 12.9.8 1.6 1.7.2-1.3 1.2.4 1.7-1.6-.9-1.6.9.4-1.7-1.3-1.2 1.7-.2z" fill="currentColor"/>',
  /* a member's card */
  membership: '<rect x="3" y="5.5" width="18" height="13" rx="1.5"/><circle cx="8.5" cy="10.3" r="1.8"/><path d="M5.5 15.5a3 3 0 0 1 6 0"/><path d="M14 10h4M14 13h4M14 16h2.5"/>',
  /* a passport with the globe on it */
  immigration: '<rect x="5.5" y="3" width="13" height="18" rx="1.5"/><circle cx="12" cy="10.5" r="3.5"/><path d="M8.5 10.5h7M12 7c-1.4 1.2-1.4 5.8 0 7M12 7c1.4 1.2 1.4 5.8 0 7"/><path d="M9.5 17.5h5"/>',
  /* a grown-up and a small child */
  child: '<circle cx="8.5" cy="6.5" r="2.5"/><path d="M4.5 20.5V15a4 4 0 0 1 8 0v5.5"/><circle cx="16.5" cy="11.5" r="1.9"/><path d="M13.7 20.5v-2.7a2.8 2.8 0 0 1 5.6 0v2.7"/>',
  /* a picture in its frame */
  picture: '<rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M3.5 16.5 8.5 11.5l4.5 4.5 2.5-2.5 5 5"/><circle cx="15.5" cy="9.5" r="1.5"/>',
  /* anything else: a plain dot */
  other: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
};

/** Every kind the server can send (and the page's own `child`), to its picture. */
export const KIND_ICON: Readonly<Record<string, IconName>> = {
  /* an event's kind */
  birth: 'birth', baptism: 'baptism', christening: 'baptism', marriage: 'marriage', divorce: 'divorce', 'marriage-end': 'divorce', separation: 'divorce',
  death: 'death', burial: 'burial', residence: 'residence', work: 'work', military: 'military', migration: 'move', other: 'other',
  /* a milestone's kind */
  education: 'education', election: 'election', office: 'office', religious: 'religious', legal: 'legal', property: 'property',
  honour: 'honour', honor: 'honour', census: 'census', membership: 'membership',
  immigration: 'immigration', emigration: 'immigration', naturalisation: 'immigration', naturalization: 'immigration',
  /* the entry's own type, which is its kind for these */
  picture: 'picture', journey: 'journey', occupation: 'work', service: 'military', home: 'residence',
  /* drawn here: a battle in a service record, a voyage, and the birth of one of the person's children */
  battle: 'battle', voyage: 'voyage', child: 'child',
};

/** The picture for a kind; a kind it does not know is a plain dot. */
export function iconFor(kind: string): IconName {
  return Object.prototype.hasOwnProperty.call(KIND_ICON, kind) ? KIND_ICON[kind] : 'other';
}

/** What an entry says beside its kind that can choose a nearer picture. */
export interface IconClues {
  kind: string;
  /** the entry's own words (a research line, a milestone's title) */
  text?: string;
  /** a journey's means (`ship` …) and kind (`emigration` …) */
  means?: string;
  journeyKind?: string;
}
/** The picture for one entry of a life: its kind's, unless it plainly says more. */
export function iconForEntry(c: IconClues): IconName {
  if (c.kind === 'journey') return c.means === 'ship' || c.journeyKind === 'voyage' ? 'voyage' : 'journey';
  const words = (c.text || '').toLowerCase();
  if (c.kind === 'marriage' || c.kind === 'legal' || c.kind === 'other') {
    if (/\b(divorc|separat|annul)/.test(words)) return 'divorce';
  }
  if (c.kind === 'legal' || c.kind === 'other' || c.kind === 'migration') {
    if (/\b(naturali[sz]|citizenship|immigra)/.test(words)) return 'immigration';
  }
  if (c.kind === 'other' && /\b(enlist|drafted|mustered)/.test(words)) return 'military';
  return iconFor(c.kind);
}

/** The <svg> for a picture, `size` pixels square, hidden from screen readers. */
export function lifeIcon(name: IconName, size = 22): string {
  return '<svg class="lf-ico" viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (DRAW[name] || DRAW.other) + '</svg>';
}

/** Every picture, for a sheet of them (and the test). */
export const ICON_NAMES = Object.keys(DRAW) as IconName[];

/** The small sprig that marks the child a reader descends through. */
export function lineMark(size = 14): string {
  return '<svg class="lf-line-i" viewBox="0 0 16 16" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2.5 13.5C3 7.5 7 3 13.5 2.5 13 9 8.5 13 2.5 13.5z"/><path d="M2.5 13.5 9.5 6.5"/></svg>';
}
