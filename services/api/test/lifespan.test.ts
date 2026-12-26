/** The dates line (`years`) after a birth, a death or the living flag is changed on the site. */
import { describe, expect, it } from 'vitest';
import { lifespanOf, siteYears } from '../src/core/lifespan';
import type { SiteMarks } from '../src/db/site-fields';
import { fixtureRaw, makeApp, reimport, signInAdmin } from './fixtures';

const at = '2026-12-25T00:00:00.000Z';
const mark = (was: unknown) => ({ at, by: 'a', was });

describe('the wording, as the static build composes it', () => {
  it('writes both years, one, or none, with the qualifiers', () => {
    const past = (born?: string, died?: string, fallback?: string) => lifespanOf({ born, died, living: false, fallback });
    expect(past('12 Mar 1934', '1967')).toBe('1934 – 1967');
    expect(past('bef. 1765', 'aft 1805')).toBe('bef. 1765 – aft. 1805');
    expect(past('about 1435')).toBe('b. c. 1435');
    expect(past('bp. 1566', 'by 1600')).toBe('bp. 1566 – bef. 1600');
    expect(past(undefined, '1900')).toBe('d. 1900');
    expect(past(undefined, undefined, 'fl. 1620 · a mason')).toBe('fl. 1620');
    expect(past('spring', undefined, 'of York')).toBe('');
    expect(lifespanOf({ born: 'c. 1992', living: true })).toBe('b. 1992');
    expect(lifespanOf({ living: true, fallback: '1900' })).toBe('');
    expect(lifespanOf({ born: 'Expected Jan 2027', living: true })).toBe('Expected Jan 2027');
  });

  it('leaves someone untouched, and words written by hand since, as they are', () => {
    const p = { born: { d: '1950' }, years: 'born around 1950' };
    expect(siteYears(p, {})).toBe('born around 1950');
    expect(siteYears(p, { 'born.p': mark(null) })).toBe('born around 1950');
    expect(siteYears(p, { 'born.d': mark('1949'), years: { at: '2026-12-26T00:00:00.000Z', by: 'a' } } as SiteMarks)).toBe('born around 1950');
    expect(siteYears({ years: 'b. 1950' }, { 'born.d': mark('1950') })).toBe('');
  });
});

describe('served after a change on the site', () => {
  it('follows born, died and living everywhere, and a later import does not bring the old words back', async () => {
    const t = makeApp();
    const admin = await signInAdmin(t);
    const served = async (id: string) => {
      const index = (await admin.get('/api/index')).body.people.find((p: { id: string }) => p.id === id).years;
      expect((await admin.get(`/api/people/${id}`)).body.person.years).toBe(index);
      expect((await admin.get(`/api/people/${id}/life`)).body.person.years).toBe(index);
      return index as string;
    };
    const set = async (id: string, fields: Record<string, unknown>) => {
      const now = (await admin.get(`/api/people/${id}`)).body.person;
      const was = Object.fromEntries(Object.keys(fields).map((k) => [k, k === 'living' ? now.living === 1 : { d: now[k]?.d ?? null }]));
      const r = await admin.post(`/api/people/${id}/profile/changes`, { op: { op: 'fields', fields, was }, sources: [] });
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    };
    const gus = await served('gus');
    const lee = await served('lee');

    await set('bea', { born: { d: 'Expected Jan 2027' } });
    expect(await served('bea')).toBe('Expected Jan 2027');
    await set('bea', { born: { d: '3 Jan 1992' } });
    expect(await served('bea')).toBe('1992 – now');
    expect((await admin.get('/api/search?q=bea')).body.people[0].years).toBe('1992 – now');
    await set('bea', { died: { d: 'aft. 2020' } });
    expect(await served('bea')).toBe('1992 – aft. 2020');
    await set('bea', { living: false });
    expect(await served('bea')).toBe('1992 – aft. 2020');
    expect(await served('gus')).toBe(gus);
    expect(await served('lee')).toBe(lee);

    const raw = fixtureRaw();
    await reimport(t, { ...raw, people: raw.people!.map((p) => (p.id === 'bea' ? { ...p, years: 'b. 1975', summary: 'Keeps the bees.' } : p)) });
    expect(await served('bea')).toBe('1992 – aft. 2020');
    expect(await served('gus')).toBe(gus);
  });
});
