/* On a profile, online only: what the database holds beside a person's own record, each section shown only
   when there is something in it.

     "Also written as"     the other names a person goes by, with where each was found
     "Records disagree"    the rival values on record for a fact: what the family record says (the record keeps
                           no source per fact, so none is shown or looked for), what another source says with
                           that source, and why the record keeps its own when somebody has said. Every rival
                           value is its own line, as the record holds them
     "Other people in …"   ties that are not family: a guardian, a witness, an apprentice
     "People … enslaved"   the records of people a household held in slavery (see the note at enslavedHtml)

   The first three come with the person's answer (life-api.ts, extrasOf); the last is asked for once the page
   is drawn (`GET /api/enslaved?person=`: the records tied to this person, not the whole list). A source the
   profile's own list does not have is named by its title once it has been read by its number. The static site has none of this: views.ts calls v.personRecords in api mode only. */
import './ui.ts';
import { A, st, u, v } from './core.ts';
import { lifeApi } from './life-api.ts';
import { nameSources, sourceLinks } from './life.ts';
import type { AlternateFact, Association, BriefPerson, EnslavedRecord, PersonExtras, PersonName } from './life-api.ts';
import type { Person, Source, StoreError } from './types.ts';

/** What the sections need of the profile they sit on. */
export interface RecordsOptions {
  person: Person;
  extras: PersonExtras;
  /** the sources the profile lists, by number */
  sources: Record<number, Source>;
  cites(list?: number[]): string;
  /** the page being drawn (A.current) */
  seq: number;
}

declare module './core.ts' {
  interface Views {
    /** a profile's sections beside the record itself (api mode): fills the box it is given, which stays empty when there is nothing */
    personRecords(box: HTMLElement, o: RecordsOptions): void;
  }
}

const esc = u.esc;
function firstName(name: string): string { return name.replace(/[“"(][^”")]*[”")]\s*/g, '').replace(/^(Dr\.|Rev\.|Capt\.|Judge|Gov\.)\s+/i, '').trim().split(/\s+/)[0] || name; }
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
function personLink(b: BriefPerson): string { return '<a href="#p-' + esc(b.id) + '">' + esc(b.name) + '</a>'; }
function section(id: string, title: string, lede: string, items: string[]): string {
  return items.length ? '<section class="rec" aria-labelledby="' + id + '"><h2 class="h3" id="' + id + '">' + esc(title) + '</h2>' + (lede ? '<p class="note rec-lede">' + lede + '</p>' : '') + '<ul class="rec-list">' + items.join('') + '</ul></section>' : '';
}
/* a source by its title, with the numbered link to it: "Federal census, 1900 [7]" */
function named(ns: number[], o: RecordsOptions, about: string): { text: string; files: string; n: number } {
  const seen = ns.filter((n, i) => ns.indexOf(n) === i), files: string[] = [];
  const parts = seen.map((n) => {
    const s = o.sources[n], l = sourceLinks([n], about, o.cites);
    if (l.files) files.push(l.files);
    return '<span class="rec-src">' + (s ? '<cite>' + esc(s.title) + '</cite>' : '<cite data-src-title="' + esc(n) + '">Source ' + esc(n) + '</cite>') + l.links + '</span>';
  });
  return { text: parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1], files: files.join(''), n: seen.length };
}

/* ---------- also written as ---------- */
const NAME_KIND: Record<string, string> = { birth: 'Name at birth', married: 'Married name', alias: 'Also known as', spelling: 'A spelling in a record', nickname: 'Nickname', title: 'Title' };
function namesHtml(o: RecordsOptions): string {
  /* the one place of a profile's other names (the heading lists none), so one added on the site stands with the rest */
  const list = o.extras.names;
  return section('rec-names', 'Also written as', 'Other names and spellings ' + esc(firstName(o.person.name)) + ' is found under, and where each one was found.', list.map((n: PersonName) => {
    const src = named(n.src, o, 'the name ' + n.full);
    return '<li class="rec-item"><span class="rec-main"><b>' + esc(n.full) + '</b></span><span class="rec-k">' + esc([NAME_KIND[n.kind] || '', n.fromYear != null ? 'from ' + n.fromYear : ''].filter(Boolean).join(' · ')) + '</span>' +
      '<span class="rec-found">' + (src.n ? 'Found in ' + src.text : 'Where it was found is not on record.') + '</span>' + src.files + '</li>';
  }));
}

/* ---------- records disagree ---------- */
/* which fact a rival value is about, as the research names it ("birth_date", "born.p"), and how a sentence says it */
interface FactWord { say: string; now(p: Person): string | undefined }
function factWord(field: string): FactWord | null {
  const f = field.trim().toLowerCase().replace(/[.\s_-]+/g, '_');
  if (/^(birth|born)(_date|_d|_year)?$/.test(f)) return { say: 'was born', now: (p) => p.born && p.born.d };
  if (/^(birth|born)_(place|p)$/.test(f)) return { say: 'was born in', now: (p) => p.born && p.born.p };
  if (/^(death|died)(_date|_d|_year)?$/.test(f)) return { say: 'died', now: (p) => p.died && p.died.d };
  if (/^(death|died)_(place|p)$/.test(f)) return { say: 'died in', now: (p) => p.died && p.died.p };
  if (/^(burial|buried)(_place|_p)?$/.test(f)) return { say: 'was buried at', now: (p) => p.buried && p.buried.p };
  return null;
}
function isName(field: string): boolean { return /^(name|full_?name|display_?name)$/i.test(field.trim()); }
function alternatesHtml(o: RecordsOptions): string {
  return section('rec-alt', 'Records disagree', 'Where a source says something other than the family record does, its version is kept beside the record’s, with the source it comes from, so you can judge for yourself.', o.extras.alternates.map((a: AlternateFact) => {
    const w = factWord(a.field), src = named(a.src, o, 'this other version'), other = src.n ? src.text : 'Another record';
    const says = src.n > 1 ? 'say' : 'says';
    let mine: string, theirs: string;
    if (isName(a.field)) {
      mine = 'The family record gives the name as <b>' + esc(o.person.name) + '</b>.';
      theirs = other + ' ' + (src.n > 1 ? 'give' : 'gives') + ' it as <b>' + esc(a.value) + '</b>.';
    } else if (w) {
      /* what the record holds now; `preferred` is what it held when the rival was written down (the API fills it from the record when nobody said) */
      const now = w.now(o.person) || a.preferred;
      /* a whole sentence: "… says Abel was born 12 Feb 1915." */
      mine = now ? 'The family record says ' + esc(firstName(o.person.name)) + ' ' + w.say + ' <b>' + esc(now) + '</b>.' : 'The family record does not say.';
      theirs = other + ' ' + says + ' <b>' + esc(a.value) + '</b>.';
    } else {
      const what = a.field.replace(/[._-]+/g, ' ').trim();
      mine = a.preferred ? 'For ' + esc(what || 'this') + ', the family record says <b>' + esc(a.preferred) + '</b>.' : 'About ' + esc(what || 'this') + ':';
      theirs = other + ' ' + says + ' <b>' + esc(a.value) + '</b>.';
    }
    const judged = a.grade === 'rejected' ? 'The other version has been looked into and set aside.' : a.grade === 'lead' ? 'The other version is a lead that nobody has looked into yet.' : '';
    return '<li class="rec-item"><span class="rec-main">' + mine + ' ' + theirs + '</span>' +
      (a.note ? '<span class="rec-why"><span class="rec-why-k">Why the record says what it does</span> ' + esc(a.note) + '</span>' : '') +
      (judged ? '<span class="rec-k">' + judged + '</span>' : '') + src.files + '</li>';
  }));
}

/* ---------- other ties between people ---------- */
/* `of`: what the other was to this person; `to`: what this person was to the other */
const TIE_OF: Record<string, string> = { guardian: 'Guardian', godparent: 'Godparent', witness: 'Witness', bondsman: 'Bondsman', executor: 'Executor of the will', administrator: 'Administrator of the estate', apprentice: 'Apprentice', master: 'Master', neighbour: 'Neighbour', comrade: 'Served alongside', other: 'Connected with' };
const TIE_TO: Record<string, string> = { guardian: 'Guardian of', godparent: 'Godparent of', witness: 'Witness for', bondsman: 'Bondsman for', executor: 'Executor of the will of', administrator: 'Administrator of the estate of', apprentice: 'Apprentice of', master: 'Master of', neighbour: 'Neighbour of', comrade: 'Served alongside', other: 'Connected with' };
function tiesHtml(o: RecordsOptions): string {
  const first = firstName(o.person.name);
  return section('rec-ties', 'Other people in ' + first + '’s life', 'People the records tie to ' + esc(first) + ' in some way other than family.', o.extras.associations.map((a: Association) => {
    const who = a.other ? personLink(a.other) : esc(a.otherName), src = sourceLinks(a.src, 'this tie', o.cites);
    const label = a.direction === 'of' ? (TIE_OF[a.kind] || TIE_OF.other) : (TIE_TO[a.kind] || TIE_TO.other);
    /* "Guardian: X" is X as this person's guardian; "Guardian of X" is this person as X's */
    const plain = a.kind === 'comrade' || a.kind === 'other' || !TIE_OF[a.kind];
    const main = '<span class="rec-tie">' + esc(label) + (a.direction === 'of' && !plain ? ':' : '') + '</span> ' + who;
    const sub = a.direction === 'of' && !plain ? esc(a.other ? firstName(a.other.name) : a.otherName) + ' was ' + esc(first) + '’s ' + esc(a.kind === 'executor' ? 'executor' : a.kind === 'administrator' ? 'administrator' : label.toLowerCase()) + '.' : '';
    return '<li class="rec-item"><span class="rec-main">' + main + src.links + '</span>' + (a.date.text ? '<span class="rec-k">' + esc(a.date.text) + '</span>' : '') + (sub ? '<span class="rec-k">' + sub + '</span>' : '') + (a.note ? '<span class="rec-note">' + esc(a.note) + '</span>' : '') + src.files + '</li>';
  }));
}

/* ---------- the people a household enslaved ----------
   The spec (docs/spec.md, "Work, wars and battles…", and docs/database.md, `enslaved_record`) calls these "people
   a family enslaved, as records in their own right": one record for each time a document names or describes
   someone. It gives no wording for the page beyond that, so the page keeps to it: the person comes first, by the
   name as the record writes it (or the record's description when it names nobody); what a document says happened
   is given in the document's own words, in quotation marks; nothing is softened and nothing is added. Everyone
   signed in sees them (the API serves them to every member); a holder an administrator has hidden is not named. */
const DISPOSITION: Record<string, string> = { allotted: 'Allotted to an heir', sold: 'Sold', bequeathed: 'Left to someone in a will', given: 'Given to someone', 'hired-out': 'Hired out', freed: 'Freed', listed: 'Listed' };
const SEX: Record<string, string> = { F: 'female', M: 'male' };
function enslavedHtml(o: RecordsOptions, list: EnslavedRecord[]): string {
  const id = o.person.id, first = firstName(o.person.name);
  const held = list.filter((r) => r.heldBy && r.heldBy.id === id), got = list.filter((r) => r.receivedBy && r.receivedBy.id === id && !(r.heldBy && r.heldBy.id === id)), own = list.filter((r) => r.linkedPerson && r.linkedPerson.id === id);
  const row = (r: EnslavedRecord, mode: 'held' | 'got' | 'own'): string => {
    const src = sourceLinks(r.src, 'this record', o.cites);
    const who = [r.description, SEX[r.sex] && r.description.toLowerCase().indexOf(r.sex === 'F' ? 'woman' : 'man') < 0 && !/\b(girl|boy|female|male)\b/i.test(r.description) ? SEX[r.sex] : '', r.age && r.description.indexOf(r.age) < 0 ? 'age given as ' + r.age : '', r.estBirthYear != null ? 'born about ' + r.estBirthYear : ''].filter(Boolean).join(' · ');
    const doc = [r.record, r.date.text && r.record.indexOf(r.date.text) < 0 ? r.date.text : '', r.placeText || (r.place ? r.place.name : '')].filter(Boolean).join(' · ');
    const to = r.receivedBy && r.receivedBy.id !== id ? personLink(r.receivedBy) : !r.receivedBy && r.receivedByName ? esc(r.receivedByName) : '';
    const happened = r.dispositionText ? 'The record says: “' + esc(r.dispositionText) + '”' : r.disposition && DISPOSITION[r.disposition] ? esc(DISPOSITION[r.disposition]) : '';
    return '<li class="rec-item rec-person"><span class="rec-main">' + (r.name ? '<b>' + esc(r.name) + '</b>' : '<b>Not named in the record</b>') + (r.linkedPerson && r.linkedPerson.id !== id ? ' <span class="rec-k">in the tree as ' + personLink(r.linkedPerson) + '</span>' : '') + src.links + '</span>' +
      (who ? '<span class="rec-note">' + esc(cap(who)) + '</span>' : '') +
      (doc ? '<span class="rec-k">' + esc(doc) + '</span>' : '') +
      (mode !== 'held' && r.heldBy ? '<span class="rec-k">Held by ' + personLink(r.heldBy) + '</span>' : '') +
      (happened ? '<span class="rec-note">' + happened + '</span>' : '') + (to ? '<span class="rec-k">Named as receiving: ' + to + '</span>' : '') +
      (r.valuation ? '<span class="rec-k">Value written in the record: ' + esc(r.valuation) + '</span>' : '') +
      (r.note ? '<span class="rec-note">' + esc(r.note) + '</span>' : '') + src.files + '</li>';
  };
  return section('rec-ens', 'People ' + first + ' enslaved', 'These people were held in slavery by ' + esc(first) + '. Each entry is one document that names or describes a person; they are recorded here in their own right, under the name the record gives them. Words in quotation marks are the document’s own.', held.map((r) => row(r, 'held'))) +
    section('rec-ens-got', 'Enslaved people passed to ' + first, 'Records of other households that name ' + esc(first) + ' as receiving a person held in slavery. Words in quotation marks are the document’s own.', got.map((r) => row(r, 'got'))) +
    section('rec-ens-own', 'Records of ' + first + '’s enslavement', 'Documents that name or describe ' + esc(first) + ' while held in slavery. Words in quotation marks are the document’s own.', own.map((r) => row(r, 'own')));
}

v.personRecords = (box, o) => {
  /* drawn again after a change of the names (profile-edit.ts): the records under them stay as they are */
  const had = box.querySelector<HTMLElement>('#rec-ens-slot');
  box.innerHTML = namesHtml(o) + alternatesHtml(o) + tiesHtml(o) + '<div id="rec-ens-slot"></div>';
  nameSources(box);
  if (had) { const s = box.querySelector('#rec-ens-slot'); if (s) s.replaceWith(had); return; }
  const slot = box.querySelector<HTMLElement>('#rec-ens-slot');
  /* no indicator: most profiles have none of these records, and a line that came and went would move the sections under it */
  const named = (list: EnslavedRecord[]): string[] => list.flatMap((r) => [r.heldBy, r.receivedBy, r.linkedPerson].flatMap((b) => (b ? [b.id] : [])));
  /* (whoever they link to is asked for first: the link has the readable address then) */
  lifeApi.enslaved(o.person.id).then((list) => A.need(named(list)).catch(() => undefined).then(() => list)).then((list) => { if (slot && slot.isConnected && A.current(o.seq)) slot.innerHTML = enslavedHtml(o, list); }, (e: StoreError) => {
    /* said only where it matters: a profile with no such records loses nothing when the list cannot be read */
    if (slot && slot.isConnected && A.current(o.seq) && st.user && st.user.isAdmin) slot.innerHTML = '<p class="note" role="alert">The records of enslaved people could not be read. ' + esc(e.message) + '</p>';
  });
};
