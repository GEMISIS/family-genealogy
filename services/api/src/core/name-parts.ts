/**
 * A name as one string, taken into parts and put together again. Pure, no imports: the API, the
 * import and the data build (tools/build.ts) all read names with this one file.
 *
 * Best effort on the research's many shapes. A birth surname is recognised inside a name when it is
 * given or the name itself says "née …"; otherwise only as `birthSurnameFromParents` allows.
 */

export const NAME_PARTS = ['given', 'surname', 'suffix', 'nickname'] as const;
export type NamePart = (typeof NAME_PARTS)[number];
export type NameParts = Record<NamePart, string | null>;

export interface ParsedName extends NameParts {
  /** A title in front ("Capt.", "Mrs."), kept so that a name put together again keeps it. */
  prefix: string | null;
  /** What stands between the given names and the surname because the birth surname is known ("Alder" in "Nora Jane Alder Hale"). */
  inner: string | null;
  /** A "née …" the name itself says beside the surname, kept the same way. */
  maiden: string | null;
}

const TITLE = /^(dr|rev|revd|reverend|capt|captain|judge|gov|governor|mrs|mr|miss|ms|sgt|cpl|col|colonel|maj|lt|lieut|gen|pvt|ensign|deacon|pastor|fr|sir|dame|hon)\.?$/i;
const SUFFIX = /^(jr|sr|ii|iii|iv|esq|m\.?d|ph\.?d|d\.?d\.?s)\.?$/i;
/** Words that belong to the surname after them ("van der Berg", "de la Cruz", "Mac Donald", "St. John"). */
const PARTICLE = /^(van|von|der|den|de|la|le|du|di|del|dos|das|des|ter|te|vander|mac|st\.?|saint|san|santa|o['’])$/i;
/** Particles that are also common given or middle names ("Della", "Al"): only when written small. */
const SMALL_PARTICLE = /^(della|da|al|el|ten|af|av|zu|zum|bin|ibn|y)$/;
/** A word that stands for a surname nobody knows. */
const NO_SURNAME = /^(unknown|unk\.?|lnu|\?+|_+|[-–—]+)$/i;
/** A whole name that names nobody. */
const PLACEHOLDER = /^(unknown|unnamed|unidentified|not (yet )?(found|known|named)|name (unknown|not (yet )?(found|known))|private|living|n\/a|\?+)$/i;
const RELATION_OF = /^(daughter|dau|son|wife|husband|widow|child|infant|mother|father|sister|brother)( \S+)? of\b/i;
/** Notes in brackets that are not nicknames. */
const NOTE = /\b(unknown|unnamed|infant|twin|living|deceased|stillborn|maiden|surname|name|adopted|possibly|probably|or)\b/i;

const lower = (s: string): string => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/’/g, "'");
/** Whether two words or surnames are the same, whatever their case and accents. */
export const sameName = (a: string | null | undefined, b: string | null | undefined): boolean => lower(a ?? '').trim() === lower(b ?? '').trim();

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const joined = (w: readonly string[]): string | null => (w.length ? w.join(' ') : null);
const isParticle = (w: string): boolean => PARTICLE.test(w) || SMALL_PARTICLE.test(w);

/** Where the surname begins in words that end with it: the last word and the particles before it, never the first word. */
function surnameStart(w: readonly string[]): number {
  let at = w.length - 1;
  while (at > 1 && isParticle(w[at - 1])) at--;
  return at;
}

export function parseName(displayName: string, birthSurname?: string | null): ParsedName {
  const nicknames: string[] = [];
  const suffixes: string[] = [];
  let nee: string | null = null;
  const nickname = (s: string) => {
    const t = s.replace(/["“”]/g, '').replace(/^['‘]|['’]$/g, '').trim();
    if (t && !nicknames.includes(t)) nicknames.push(t);
  };

  let text = displayName.replace(/\s+/g, ' ').trim();
  // bracketed: a nickname, "née …", a suffix, or a note (dates, "twin", "?")
  text = text.replace(/\(([^()]*(?:\([^()]*\))?[^()]*)\)|\[([^\]]*)\]/g, (_m, a: string | undefined, b: string | undefined) => {
    const inside = (a ?? b ?? '').trim();
    const born = /^(?:née|nee|born)\s+(\D+)$/i.exec(inside);
    if (born) {
      nee = born[1].trim();
    } else if (SUFFIX.test(inside)) suffixes.push(inside);
    else if (!/[\d?]/.test(inside) && !NOTE.test(inside)) nickname(inside);
    return ' ';
  });
  text = text.replace(/"([^"]*)"|“([^”]*)”/g, (_m, a: string | undefined, b: string | undefined) => {
    nickname(a ?? b ?? '');
    return ' ';
  });
  // single quotes only around whole words: the apostrophe of O'Brien is not one
  text = text.replace(/(^|\s)['‘]([^'’]{1,30})['’](?=\s|,|$)/g, (_m, before: string, inside: string) => {
    nickname(inside);
    return before;
  });

  // after a comma: a suffix, or a description that is no part of the name
  const [head, ...tail] = text.split(',');
  for (const t of tail) {
    const w = words(t);
    if (w.length && w.every((x) => SUFFIX.test(x) || /^v$/i.test(x))) suffixes.push(...w);
  }
  let w = words(head);
  const neeAt = w.findIndex((x, i) => i > 0 && /^(née|nee)$/i.test(x));
  if (neeAt > 0) {
    nee ??= joined(w.slice(neeAt + 1));
    w = w.slice(0, neeAt);
  }

  const out: ParsedName = { prefix: null, given: null, inner: null, surname: null, maiden: null, suffix: null, nickname: null };
  const done = (): ParsedName => {
    out.suffix = joined(suffixes);
    out.nickname = nicknames.length ? nicknames.join(', ') : null;
    return out;
  };

  const whole = w.join(' ');
  if (!w.length || PLACEHOLDER.test(whole) || RELATION_OF.test(whole) || /\bnot (yet )?(found|known)\b/i.test(whole)) return done();

  const titles: string[] = [];
  while (w.length > 1 && TITLE.test(w[0])) titles.push(w.shift() as string);
  out.prefix = joined(titles);

  const trailing: string[] = [];
  // "V" alone is a suffix only after a given name and a surname: otherwise it is an initial
  while (w.length > 1 && (SUFFIX.test(w[w.length - 1]) || (w.length > 2 && w[w.length - 1] === 'V'))) trailing.unshift(w.pop() as string);
  suffixes.unshift(...trailing);
  // "the younger", "of Harwell": kept after the name, not read as a surname
  const epithet = w.findIndex((x, i) => i > 0 && i < w.length - 1 && (x === 'of' || /^the$/i.test(x)));
  if (epithet > 0) suffixes.push(w.splice(epithet).join(' '));

  let unknownSurname = false;
  while (w.length > 1 && NO_SURNAME.test(w[w.length - 1])) {
    w.pop();
    unknownSurname = true;
  }

  // the birth surname, where it is known, found inside the name
  const birth = words(birthSurname?.trim() || nee || '');
  let found = -1;
  for (let i = w.length - birth.length; birth.length && i >= 0; i--) {
    if (birth.every((b, k) => sameName(b, w[i + k]))) {
      found = i;
      break;
    }
  }
  if (found >= 0 && found + birth.length === w.length) {
    // the name ends with it: it is the surname
    out.given = joined(w.slice(0, found));
    out.surname = joined(w.slice(found));
    return done();
  }
  if (found > 0) {
    const rest = w.slice(found + birth.length);
    let at = rest.length - 1;
    while (at > 0 && isParticle(rest[at - 1])) at--;
    out.given = joined(w.slice(0, found));
    out.inner = joined([...w.slice(found, found + birth.length), ...rest.slice(0, at)]);
    out.surname = unknownSurname ? null : joined(rest.slice(at));
    return done();
  }
  // "Nora Hale (née Alder)": no part, and kept when the name is put together again
  out.maiden = nee;

  // nothing but particles before the last word: all of it is the surname ("van der Berg", "Mrs. Van Dyke")
  const allSurname = w.length > 1 && w.slice(0, -1).every(isParticle) && (w.length > 2 || titles.length > 0 || w[0] === w[0].toLowerCase());
  if (unknownSurname) out.given = joined(w);
  else if (allSurname) out.surname = joined(w);
  else if (w.length === 1) {
    // one word: a given name, unless a title stands before it ("Capt. Rowan") or it is the birth surname
    if (NO_SURNAME.test(w[0])) return done();
    if (titles.length) out.surname = w[0];
    else out.given = w[0];
  } else {
    const at = surnameStart(w);
    out.given = joined(w.slice(0, at));
    out.surname = joined(w.slice(at));
  }
  return done();
}

/** The parts of a name, without what is kept only to put it together again. */
export function partsOfName(displayName: string, birthSurname?: string | null): NameParts {
  const p = parseName(displayName, birthSurname);
  return { given: p.given, surname: p.surname, suffix: p.suffix, nickname: p.nickname };
}

/** The display name of these parts: title, given names, "nickname", birth surname, surname, suffix, "(née …)". */
export function composeName(parts: Partial<ParsedName>): string {
  const given = words(parts.given ?? '');
  // not twice: a surname at birth that the given names or the surname hold already
  const held = (s: string) => sameName(s, parts.surname) || sameName(s, given.slice(-words(s).length).join(' '));
  const inner = parts.inner && !held(parts.inner) ? parts.inner : null;
  const maiden = parts.maiden && !held(parts.maiden) ? `(née ${parts.maiden})` : null;
  return [parts.prefix, parts.given, parts.nickname ? `"${parts.nickname}"` : null, inner, parts.surname, parts.suffix, maiden]
    .map((x) => (x ?? '').trim())
    .filter(Boolean)
    .join(' ');
}

export interface ParentNames {
  sex?: string | null;
  status?: string | null;
  surname?: string | null;
  /** Recorded only. */
  birthSurname?: string | null;
}

/** A person, or a parent of theirs, whose place in the tree is not proven. */
const unproven = (status: string | null | undefined): boolean => status === 'lead' || status === 'rejected';

/**
 * The surname at birth of someone with none recorded, where a parent's surname stands inside their
 * own name before the final surname ("First Maiden Married", a parent being "… Maiden"): father
 * first, then mother. Derived each time it is read and never stored as recorded. Nothing is read from
 * a parent's surname that the name does not hold. Null also for a man (a parent's surname inside his
 * name is a middle name), where the final surname is a parent's own (born with it), and for leads.
 * `parents`: birth parents only; possible parents are left out by the caller. The spelling returned
 * is the name's.
 */
export function birthSurnameFromParents(name: string, person: { sex?: string | null; status?: string | null }, parents: readonly ParentNames[]): string | null {
  if (person.sex === 'M' || unproven(person.status)) return null;
  const said = parseName(name);
  if (!said.given || !said.surname || said.maiden) return null;
  const rank = (p: ParentNames) => (p.sex === 'M' ? 0 : p.sex === 'F' ? 1 : 2);
  const proven = parents.filter((p) => !unproven(p.status)).sort((a, b) => rank(a) - rank(b));
  if (proven.some((p) => sameName(p.surname, said.surname) || sameName(p.birthSurname, said.surname))) return null;
  const given = words(said.given);
  for (const p of proven) {
    for (const surname of [p.birthSurname, p.surname]) {
      const w = words(surname ?? '');
      if (!w.length || w.join('').length < 2) continue;
      // never the first word, and never a piece of a longer surname ("Berg" out of "van der Berg")
      for (let i = given.length - w.length; i >= 1; i--) {
        if (!isParticle(given[i - 1]) && w.every((x, k) => sameName(x, given[i + k]))) return given.slice(i, i + w.length).join(' ');
      }
    }
  }
  return null;
}
