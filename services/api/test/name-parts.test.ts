/** core/name-parts.ts: a name taken into parts and put together again. The names are invented. */
import { describe, expect, it } from 'vitest';
import { composeName, parseName, partsOfName } from '../src/core/name-parts';
import { nameWith } from '../src/core/name-fields';

/** [name, birth surname, given, surname, suffix, nickname] */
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
    expect(partsOfName(name, birth)).toEqual({ given, surname, suffix, nickname });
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
    expect(nameWith(now('Nora Jane Alder Hale', 'Alder'), { given: 'Nora Jan' })).toBe('Nora Jan Alder Hale');
    expect(nameWith(now('Capt. Silas Marsh'), { surname: 'Quill' })).toBe('Capt. Silas Quill');
    expect(nameWith(now('Sarah Unknown'), { surname: 'Quill' })).toBe('Sarah Quill');
    expect(nameWith(now('John Marsh'), { given: 'John', surname: null })).toBe('John');
  });
});
