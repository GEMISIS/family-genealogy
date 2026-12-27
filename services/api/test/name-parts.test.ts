/** core/name-parts.ts: a name taken into parts and put together again. The names are invented. */
import { describe, expect, it } from 'vitest';
import { composeName, nameAtBirth, parseName, partsOfName } from '../src/core/name-parts';
import { nameWith } from '../src/core/name-fields';

/** [name, birth surname, all the given names together, surname, suffix, nickname] */
type Case = [string, string | null, string | null, string | null, string | null, string | null];

const CASES: Case[] = [
  ['Abel Alder', null, 'Abel', 'Alder', null, null],
  ['William Abel Alder Jr.', null, 'William Abel', 'Alder', 'Jr.', null],
  ['William Alder, Sr.', null, 'William', 'Alder', 'Sr.', null],
  ['Henry Marsh III', null, 'Henry', 'Marsh', 'III', null],
  ['Henry Marsh II', null, 'Henry', 'Marsh', 'II', null],
  ['Henry Alder Marsh V', null, 'Henry Alder', 'Marsh', 'V', null],
  ['Mary V', null, 'Mary', 'V', null, null],
  ['Thomas Quill Esq.', null, 'Thomas', 'Quill', 'Esq.', null],
  ['Clara O. Voss ("Tilly") Marsh', null, 'Clara O. Voss', 'Marsh', null, 'Tilly'],
  ['Clara O. Voss ("Tilly") Marsh', 'Voss', 'Clara O.', 'Marsh', null, 'Tilly'],
  ['William "Bill" Alder', null, 'William', 'Alder', null, 'Bill'],
  ['William “Bill” Alder Jr', null, 'William', 'Alder', 'Jr', 'Bill'],
  ['Elizabeth (Betsy) Marsh', null, 'Elizabeth', 'Marsh', null, 'Betsy'],
  ['Elizabeth [Betsy] Marsh', null, 'Elizabeth', 'Marsh', null, 'Betsy'],
  ["John 'Jack' O'Brien", null, 'John', "O'Brien", null, 'Jack'],
  ['John (1850-1900) Marsh', null, 'John', 'Marsh', null, null],
  ['Mary (twin) Marsh', null, 'Mary', 'Marsh', null, null],
  ['Nora Jane Alder Hale', 'Alder', 'Nora Jane', 'Hale', null, null],
  ['Nora Jane Alder Hale', null, 'Nora Jane Alder', 'Hale', null, null],
  ['Mary Ellen Quill Alder', null, 'Mary Ellen Quill', 'Alder', null, null],
  ['Mary Ellen Quill Alder', 'Quill', 'Mary Ellen', 'Alder', null, null],
  ['Mary Ellen Quill Alder', 'Alder', 'Mary Ellen Quill', 'Alder', null, null],
  ['Nora Hale', 'Alder', 'Nora', 'Hale', null, null],
  ['Anna Maria van der Berg', null, 'Anna Maria', 'van der Berg', null, null],
  ['Maria de la Cruz', null, 'Maria', 'de la Cruz', null, null],
  ['Angus Mac Donald', null, 'Angus', 'Mac Donald', null, null],
  ['John Van Dyke', null, 'John', 'Van Dyke', null, null],
  ['Van Morrison', null, 'Van', 'Morrison', null, null],
  ['Ada St. John', null, 'Ada', 'St. John', null, null],
  ['Mary Della Smith', null, 'Mary Della', 'Smith', null, null],
  ['van der Berg', null, null, 'van der Berg', null, null],
  ['Greta Voss van der Berg', 'Voss', 'Greta', 'van der Berg', null, null],
  ['Greta van der Berg Hale', 'van der Berg', 'Greta', 'Hale', null, null],
  ['Rosalind Hale-Marsh', null, 'Rosalind', 'Hale-Marsh', null, null],
  ['José Ibáñez', null, 'José', 'Ibáñez', null, null],
  ['Capt. Silas Marsh', null, 'Silas', 'Marsh', null, null],
  ['Rev. Dr. Silas Marsh', null, 'Silas', 'Marsh', null, null],
  ['Mrs. Marsh', null, null, 'Marsh', null, null],
  ['Tilly', null, 'Tilly', null, null, null],
  ['Alder', 'Alder', null, 'Alder', null, null],
  ['Unknown', null, null, null, null, null],
  ['Not yet found', null, null, null, null, null],
  ['Mother not yet found', null, null, null, null, null],
  ['Daughter of John Marsh', null, null, null, null, null],
  ['Baby', null, 'Baby', null, null, null],
  ['Baby Alder', null, 'Baby', 'Alder', null, null],
  ['Sarah Unknown', null, 'Sarah', null, null, null],
  ['Sarah ?', null, 'Sarah', null, null, null],
  ['Sarah (surname unknown)', null, 'Sarah', null, null, null],
  ['Mary Marsh (née Quill)', null, 'Mary', 'Marsh', null, null],
  ['Mary Quill Marsh (née Quill)', null, 'Mary', 'Marsh', null, null],
  ['John Marsh the Elder', null, 'John', 'Marsh', 'the Elder', null],
  ['Peter of Harwell', null, 'Peter', null, 'of Harwell', null],
  ['John Marsh, of Leeds', null, 'John', 'Marsh', null, null],
  ['  Ada   O’Dell ', null, 'Ada', 'O’Dell', null, null],
  ['', null, null, null, null, null],
];

describe('a name in parts', () => {
  it.each(CASES)('%s (birth surname %s)', (name, birth, given, surname, suffix, nickname) => {
    const said = parseName(name, birth);
    expect({ given: said.given, surname: said.surname, suffix: said.suffix, nickname: said.nickname }).toEqual({ given, surname, suffix, nickname });
    // told apart, first and middle names are the same words in the same order (with a surname at birth that stands among them)
    const p = partsOfName(name, birth);
    expect([p.given, p.middle].filter(Boolean).join(' ')).toBe([given, said.inner].filter(Boolean).join(' '));
    expect(p).toMatchObject({ surname, suffix, nickname });
    // and nobody's display name changes while nobody touches it
    expect(nameWith({ name, birthSurname: birth, parts: p }, {})).toBe(name);
  });

  it('is put together again: title, given names, "nickname", surname at birth, surname, suffix', () => {
    for (const name of ['Abel Alder', 'William "Bill" Alder Jr.', 'Capt. Silas Marsh', 'Anna Maria van der Berg', 'Mary Marsh (née Quill)', 'Tilly']) expect(composeName(parseName(name))).toBe(name);
    expect(composeName(parseName('Nora Jane Alder Hale', 'Alder'))).toBe('Nora Jane Alder Hale');
    expect(composeName({ given: 'Abel James', surname: 'Alder', suffix: null, nickname: null })).toBe('Abel James Alder');
    expect(composeName({ given: 'Nora Alder', inner: 'Alder', surname: 'Hale' })).toBe('Nora Alder Hale');
  });

  it('a changed part keeps what the other parts do not hold, and an unchanged name stays as written', () => {
    const now = (name: string, birthSurname: string | null = null) => ({ name, birthSurname, parts: partsOfName(name, birthSurname) });
    expect(nameWith(now('Clara O. Voss ("Tilly") Marsh'), { nickname: 'Tilly' })).toBe('Clara O. Voss ("Tilly") Marsh');
    expect(nameWith(now('Nora Jane Alder Hale', 'Alder'), { middle: 'Jan Alder' })).toBe('Nora Jan Alder Hale');
    expect(nameWith(now('Capt. Silas Marsh'), { surname: 'Quill' })).toBe('Capt. Silas Quill');
    expect(nameWith(now('Sarah Unknown'), { surname: 'Quill' })).toBe('Sarah Quill');
    expect(nameWith(now('John Marsh'), { given: 'John', surname: null })).toBe('John');
  });
});

/** [name, surname at birth, first name, middle names, surname, middle names at birth, name at birth] */
type Split = [string, string | null, string | null, string | null, string | null, string | null, string | null];
const SPLITS: Split[] = [
  // the plain shapes
  ['Abel Rowan', null, 'Abel', null, 'Rowan', null, null],
  ['Abel James Rowan', null, 'Abel', 'James', 'Rowan', null, null],
  ['Abel James Silas Rowan', null, 'Abel', 'James Silas', 'Rowan', null, null],
  ['Tilly', null, 'Tilly', null, null, null, null],
  ['Sarah Jane Unknown', null, 'Sarah', 'Jane', null, null, null],
  ['Mary-Ann Rowan', null, 'Mary-Ann', null, 'Rowan', null, null],
  // initials
  ['Abel J. Rowan', null, 'Abel', 'J.', 'Rowan', null, null],
  ['A. James Rowan', null, 'A.', 'James', 'Rowan', null, null],
  ['A. J. Rowan', null, 'A.', 'J.', 'Rowan', null, null],
  ['A.J. Rowan', null, 'A.J.', null, 'Rowan', null, null],
  // nicknames, titles and suffixes are neither
  ['Abel "Bo" James Rowan', null, 'Abel', 'James', 'Rowan', null, null],
  ['Abel James "Bo" Rowan', null, 'Abel', 'James', 'Rowan', null, null],
  ['Abel (Bo) James Rowan', null, 'Abel', 'James', 'Rowan', null, null],
  ['Abel James Rowan Jr.', null, 'Abel', 'James', 'Rowan', null, null],
  ['Abel James Rowan III', null, 'Abel', 'James', 'Rowan', null, null],
  ['Abel James Rowan, Sr.', null, 'Abel', 'James', 'Rowan', null, null],
  ['Capt. Abel James Rowan', null, 'Abel', 'James', 'Rowan', null, null],
  ['Rev. Dr. Abel J. Rowan', null, 'Abel', 'J.', 'Rowan', null, null],
  ['Mrs. Rowan', null, null, null, 'Rowan', null, null],
  // particles: of the surname, of a middle name, of a first name
  ['Pieter van der Linden', null, 'Pieter', null, 'van der Linden', null, null],
  ['Pieter Jan van der Linden', null, 'Pieter', 'Jan', 'van der Linden', null, null],
  ['Maria de la Voss', null, 'Maria', null, 'de la Voss', null, null],
  ['Angus Mac Thorne', null, 'Angus', null, 'Mac Thorne', null, null],
  ['Angus Ian McThorne', null, 'Angus', 'Ian', 'McThorne', null, null],
  ['Ada Rose St. Alder', null, 'Ada', 'Rose', 'St. Alder', null, null],
  ['Maria del Carmen Voss', null, 'Maria', 'del Carmen', 'Voss', null, null],
  ['La Verne Rose Voss', null, 'La Verne', 'Rose', 'Voss', null, null],
  ['De Witt Alder', null, 'De Witt', null, 'Alder', null, null],
  ['St. Clair James Voss', null, 'St. Clair', 'James', 'Voss', null, null],
  ['Van James Alder', null, 'Van', 'James', 'Alder', null, null],
  ['van der Linden', null, null, null, 'van der Linden', null, null],
  // children nobody named, and two readings of one name
  ['Infant Son Rowan', null, 'Infant Son', null, 'Rowan', null, null],
  ['Baby Rowan', null, 'Baby', null, 'Rowan', null, null],
  ['Ann or Anna Rose Voss', null, 'Ann or Anna', 'Rose', 'Voss', null, null],
  ['Unknown', null, null, null, null, null, null],
  ['Mother not yet found', null, null, null, null, null, null],
  // a surname at birth kept as a middle name: those before it are the middle names at birth
  ['Mary Ann Sedge Rowan', 'Sedge', 'Mary', 'Ann Sedge', 'Rowan', 'Ann', 'Mary Ann Sedge'],
  ['Mary Sedge Rowan', 'Sedge', 'Mary', 'Sedge', 'Rowan', null, 'Mary Sedge'],
  ['Mary A. Sedge Rowan', 'Sedge', 'Mary', 'A. Sedge', 'Rowan', 'A.', 'Mary A. Sedge'],
  ['Mary Ann SEDGE Rowan', 'Sedge', 'Mary', 'Ann SEDGE', 'Rowan', 'Ann', 'Mary Ann Sedge'],
  ['Mary Ann "Polly" Sedge Rowan', 'Sedge', 'Mary', 'Ann Sedge', 'Rowan', 'Ann', 'Mary Ann Sedge'],
  ['Greta Ann van der Linden Voss', 'van der Linden', 'Greta', 'Ann van der Linden', 'Voss', 'Ann', 'Greta Ann van der Linden'],
  ['Mary Ann Sedge van Thorne', 'Sedge', 'Mary', 'Ann Sedge', 'van Thorne', 'Ann', 'Mary Ann Sedge'],
  ['Mary Rowan', 'Sedge', 'Mary', null, 'Rowan', null, 'Mary Sedge'],
  // not said plainly: nothing is supposed, and no name at birth is shown
  ['Mary Ann Sedge Rowan', null, 'Mary', 'Ann Sedge', 'Rowan', null, null],
  ['Mary Ann Rowan', 'Sedge', 'Mary', 'Ann', 'Rowan', null, null],
  ['Mary Ann Sedge Thorne Rowan', 'Sedge', 'Mary', 'Ann Sedge Thorne', 'Rowan', null, null],
  ['Mary Ann Sedge', 'Sedge', 'Mary', 'Ann', 'Sedge', null, null],
];

describe('first and middle names, now and at birth', () => {
  it.each(SPLITS)('%s (born %s)', (name, birth, given, middle, surname, birthMiddle, atBirth) => {
    const p = partsOfName(name, birth);
    expect([p.given, p.middle, p.surname, p.birthMiddle]).toEqual([given, middle, surname, birthMiddle]);
    expect(nameAtBirth(p, birth, false)).toBe(atBirth);
    expect(nameWith({ name, birthSurname: birth, parts: p }, {})).toBe(name);
  });

  it('middle names at birth that were set say the name at birth whatever the name in use now holds', () => {
    const born = (name: string, birth: string | null, birthMiddle: string | null) => nameAtBirth({ ...partsOfName(name, birth), birthMiddle }, birth, true);
    expect(born('Mary Sedge Rowan', 'Sedge', 'Ann')).toBe('Mary Ann Sedge');
    expect(born('Mary Ann Rowan', 'Sedge', 'Ann')).toBe('Mary Ann Sedge');
    expect(born('Mary A. Sedge Rowan', 'Sedge', 'Ann')).toBe('Mary Ann Sedge');
    expect(born('Mary Ann Sedge Rowan', 'Sedge', null)).toBe('Mary Sedge');
    // a middle name changed without a marriage
    expect(born('Abel James Rowan', null, 'Silas')).toBe('Abel Silas Rowan');
    expect(born('Abel James Rowan', null, 'James')).toBeNull();
  });

  it('a changed middle name makes the display name, the surname at birth said once and a nickname where it stood', () => {
    const now = (name: string, birthSurname: string | null = null) => ({ name, birthSurname, parts: partsOfName(name, birthSurname) });
    expect(nameWith(now('Mary Ann Sedge Rowan', 'Sedge'), { middle: 'Sedge' })).toBe('Mary Sedge Rowan');
    expect(nameWith(now('Mary Ann Sedge Rowan', 'Sedge'), { middle: 'Ann' })).toBe('Mary Ann Rowan');
    expect(nameWith(now('Mary Ann Sedge Rowan', 'Sedge'), { middle: null })).toBe('Mary Rowan');
    expect(nameWith(now('Mary Ann "Polly" Sedge Rowan', 'Sedge'), { middle: 'A. Sedge' })).toBe('Mary A. "Polly" Sedge Rowan');
    expect(nameWith(now('Mary "Polly" Rowan', 'Sedge'), { middle: 'Ann Sedge' })).toBe('Mary Ann "Polly" Sedge Rowan');
    expect(nameWith(now('Mary Rowan (née Sedge)'), { middle: 'Sedge' })).toBe('Mary Sedge Rowan');
    // the middle names at birth are no part of it
    expect(nameWith(now('Mary Rowan', 'Sedge'), { birthMiddle: 'Ann' })).toBe('Mary Rowan');
    // words moved by hand into the first name are not said twice
    expect(nameWith(now('Mary Ann Rowan'), { given: 'Mary Ann' })).toBe('Mary Ann Rowan');
    expect(nameWith(now('Mary Ann Rowan'), { given: 'Marie' })).toBe('Marie Ann Rowan');
  });
});
