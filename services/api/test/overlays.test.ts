import { describe, expect, it } from 'vitest';
import type { PatchContext } from '../src/core/overlays';
import { applyOverlays, sanitizeBioHtml, validatePatch } from '../src/core/overlays';
import { buildSnapshot, personDetail } from '../src/core/snapshot';
import { applyOverlays as viaTree } from '../src/core/tree';
import type { Overlay, PatchOp } from '../src/core/types';
import { fixturePeople, fixtureRaw, fixtureSources } from './fixtures';

const base = () => ({ people: fixturePeople(), sources: fixtureSources() });
const overlay = (id: string, patch: PatchOp | PatchOp[], approvedAt = `2026-03-0${id.length}T00:00:00.000Z`): Overlay => ({ id, approvedAt, patch });
const byId = <T extends { id: string }>(list: T[], id: string) => list.find((p) => p.id === id)!;

const ctx: PatchContext = (() => {
  const people = fixturePeople();
  const sources = fixtureSources();
  return {
    hasPerson: (id) => people.some((p) => p.id === id),
    hasSource: (n) => sources.some((s) => s.n === n),
    isDescendant: (a, d) => a === 'gus' && ['tom', 'kit', 'wren', 'bea'].includes(d),
  };
})();
const refuse = (patch: unknown) => {
  const r = validatePatch(patch, ctx);
  expect(r.ok, JSON.stringify(patch)).toBe(false);
  return r.ok ? '' : r.message;
};

describe('applying overlays', () => {
  it('is exported from core/tree as the spec says', () => {
    expect(viaTree).toBe(applyOverlays);
  });

  it('returns the input untouched when there is nothing to apply', () => {
    const b = base();
    const out = applyOverlays(b, []);
    expect(out.people).toBe(b.people);
    expect(out.applied).toBe(0);
  });

  it('changes born, died and buried part by part: a new date keeps the place, a new place is unplaced until the next build', () => {
    const b = base();
    // gus: born { d: '3 May 1950', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' }, died { d: '2015', p: 'York, England' }
    const dateOnly = applyOverlays(b, [overlay('a', { op: 'set', personId: 'gus', fields: { born: { d: '4 May 1950' }, died: { d: '2 Feb 2015' }, buried: { p: 'York Cemetery' } } })]);
    const gus = byId(dateOnly.people, 'gus');
    expect(gus.born).toEqual({ d: '4 May 1950', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' });
    expect(gus.died).toEqual({ d: '2 Feb 2015', p: 'York, England' });
    expect(gus.buried).toEqual({ p: 'York Cemetery' });
    expect(byId(b.people, 'gus').born).toEqual({ d: '3 May 1950', p: 'Leeds, England', cc: 'GB', rg: 'ENG', then: 'United Kingdom', q: 'exact' });

    // the same place text again keeps where the build put it on the map; a different one does not
    const samePlace = applyOverlays(b, [overlay('a', { op: 'set', personId: 'gus', fields: { born: { p: 'Leeds, England' } } })]);
    expect(byId(samePlace.people, 'gus').born).toMatchObject({ d: '3 May 1950', cc: 'GB', rg: 'ENG' });
    const moved = applyOverlays(b, [overlay('a', { op: 'set', personId: 'gus', fields: { born: { p: 'Brno' } } })]);
    expect(byId(moved.people, 'gus').born).toEqual({ d: '3 May 1950', p: 'Brno' });
    const snap = buildSnapshot(fixtureRaw(), [overlay('a', { op: 'set', personId: 'gus', fields: { born: { p: 'Brno' } } })], 'e');
    const light = snap.index.light[snap.index.pos.get('gus')!];
    expect(light.bp).toBe('Brno');
    expect(light.bc).toBeUndefined();

    // null still removes the whole field
    const gone = applyOverlays(b, [overlay('a', { op: 'set', personId: 'gus', fields: { born: null } })]);
    expect(byId(gone.people, 'gus').born).toBeUndefined();
  });

  it('sets fields, marks the person and never mutates the snapshot', () => {
    const b = base();
    const out = applyOverlays(b, [overlay('a', { op: 'set', personId: 'hal', fields: { born: { d: '4 Jul 1925', p: 'Harwell' }, aka: ['Harold Fenn'], summary: null } })]);
    const hal = byId(out.people, 'hal');
    expect(hal.born).toEqual({ d: '4 Jul 1925', p: 'Harwell' });
    expect(hal.aka).toEqual(['Harold Fenn']);
    expect(hal.overlay).toBe(true);
    expect(byId(b.people, 'hal').born).toBeUndefined();
    expect(byId(b.people, 'hal').overlay).toBeUndefined();
    expect(byId(out.people, 'gus').overlay).toBeUndefined();
    expect(out.applied).toBe(1);
  });

  it('adds a person, links them into the tree and keeps spouse links two-way', () => {
    const out = applyOverlays(base(), [
      overlay('a', { op: 'addPerson', person: { id: 'dot-fenn', name: 'Dot Fenn', sex: 'F', spouses: [{ id: 'hal' }], died: { d: '1990' } } }),
      overlay('bb', { op: 'set', personId: 'fay', fields: { parents: ['hal', 'dot-fenn'] } }),
    ]);
    const dot = byId(out.people, 'dot-fenn');
    expect(dot).toMatchObject({ name: 'Dot Fenn', parents: [], src: [], overlay: true });
    expect(byId(out.people, 'hal').spouses).toEqual([{ id: 'dot-fenn' }]);
    expect(byId(out.people, 'fay').parents).toEqual(['hal', 'dot-fenn']);
  });

  it('adds a source with the next number and cites it', () => {
    const out = applyOverlays(base(), [overlay('a', { op: 'addSource', source: { title: 'Burial register', url: 'https://example.org/burials', quote: 'Hal Fenn, 1995' }, personIds: ['hal'] })]);
    const added = out.sources[out.sources.length - 1];
    expect(added).toMatchObject({ n: 6, title: 'Burial register', url: 'https://example.org/burials', overlay: true, checked: 'suggested' });
    expect(byId(out.people, 'hal').src).toEqual([6]);
    expect(byId(out.people, 'hal').overlay).toBe(true);
  });

  it('appends note text to changes', () => {
    const out = applyOverlays(base(), [
      overlay('a', { op: 'note', personId: 'hal', text: 'Birth year corrected from the register.' }),
      overlay('bb', { op: 'note', personId: 'hal', text: 'Second note.' }),
    ]);
    expect(byId(out.people, 'hal').changes).toBe('Birth year corrected from the register.\nSecond note.');
  });

  it('applies in approval order, whatever order they are stored in', () => {
    const later = overlay('z', { op: 'set', personId: 'hal', fields: { years: 'later' } }, '2026-05-01T00:00:00.000Z');
    const earlier = overlay('a', { op: 'set', personId: 'hal', fields: { years: 'earlier' } }, '2026-04-01T00:00:00.000Z');
    expect(byId(applyOverlays(base(), [later, earlier]).people, 'hal').years).toBe('later');
  });

  it('skips an overlay that no longer fits instead of failing', () => {
    const out = applyOverlays(base(), [
      overlay('a', { op: 'set', personId: 'someone-removed', fields: { years: '1' } }),
      overlay('bb', { op: 'note', personId: 'hal', text: 'Still applied.' }),
    ]);
    expect(out.applied).toBe(1);
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0].id).toBe('a');
    expect(byId(out.people, 'hal').changes).toBe('Still applied.');
  });

  it('applies a multi-step patch whose later steps use a person the first step adds', () => {
    const out = applyOverlays(base(), [
      overlay('a', [
        { op: 'addPerson', person: { id: 'new-child', name: 'New Child', parents: ['hal'], died: { d: '1960' } } },
        { op: 'note', personId: 'new-child', text: 'Found in the census.' },
      ]),
    ]);
    expect(byId(out.people, 'new-child').changes).toBe('Found in the census.');
  });

  it('shows up in the snapshot: person detail, index flag and source list', () => {
    const snap = buildSnapshot(fixtureRaw(), [overlay('a', { op: 'addSource', source: { title: 'Burial register', citation: 'Vol. 3, p. 12' }, personIds: ['hal'] })], 'etag');
    const detail = personDetail(snap, 'hal')!;
    expect(detail.person.overlay).toBe(true);
    expect(detail.sources.map((s) => s.title)).toEqual(['Burial register']);
    expect(snap.index.light[snap.index.pos.get('hal')!].overlay).toBe(true);
    expect(snap.meta.sources).toBe(4);
    expect(snap.overlays).toEqual({ applied: 1, skipped: 0 });
  });
});

describe('living people and children are treated like everyone else', () => {
  // docs/spec.md "Living people and children": no restriction by age or by being alive.
  it('accepts the same details for a living adult or a child as for anyone', () => {
    for (const id of ['lee', 'kit']) {
      const r = validatePatch({ op: 'set', personId: id, fields: { born: { d: '1980', p: 'York' }, bio: ['Grew up in York.'], summary: 'x', timeline: [{ d: '1980', t: 'Born', s: [1] }], lived: 'York' } }, ctx);
      expect(r.ok, id).toBe(true);
    }
    expect(validatePatch({ op: 'set', personId: 'lee', fields: { name: 'Lena Alder', spouses: [{ id: 'uma' }] } }, ctx).ok).toBe(true);
  });

  it('adds a living person or a child with their details', () => {
    const patch: PatchOp[] = [
      { op: 'addPerson', person: { id: 'new-living', name: 'New Living', living: 1, born: { d: '1990', p: 'Leeds' }, parents: ['lee', 'uma'] } },
      { op: 'addPerson', person: { id: 'a-child', name: 'A Child', living: 1, minor: 1, born: { d: '2019' }, bio: ['Starts school in 2024.'], parents: ['pip'] } },
    ];
    expect(validatePatch(patch, ctx).ok).toBe(true);
    const out = applyOverlays(base(), [overlay('a', patch)]);
    expect(byId(out.people, 'new-living')).toMatchObject({ living: 1, born: { d: '1990', p: 'Leeds' }, parents: ['lee', 'uma'], overlay: true });
    expect(byId(out.people, 'a-child')).toMatchObject({ living: 1, minor: 1, born: { d: '2019' }, bio: ['Starts school in 2024.'], parents: ['pip'] });
  });

  it('applies details and notes to them, and keeps what was stored when a flag changes', () => {
    const out = applyOverlays(base(), [
      overlay('a', [
        { op: 'set', personId: 'lee', fields: { born: { d: '1980', p: 'York' }, summary: 'A cousin.' } },
        { op: 'note', personId: 'lee', text: 'A remark about a living person.' },
        { op: 'note', personId: 'kit', text: 'A remark about a child.' },
        { op: 'set', personId: 'hal', fields: { living: 1 } },
        { op: 'set', personId: 'kit', fields: { minor: null, summary: 'Came of age.' } },
      ]),
    ]);
    expect(byId(out.people, 'lee')).toMatchObject({ born: { d: '1980', p: 'York' }, summary: 'A cousin.', changes: 'A remark about a living person.', overlay: true });
    expect(byId(out.people, 'kit').changes).toBe('A remark about a child.');
    expect(byId(out.people, 'kit').minor).toBeUndefined();
    expect(byId(out.people, 'kit').summary).toBe('Came of age.');
    // marking someone living is just a label: nothing already on the record is dropped
    const hal = byId(out.people, 'hal');
    expect(hal.living).toBe(1);
    expect(hal.died).toEqual({ d: '1995' });
  });

  it('still validates every field the same way for them', () => {
    expect(refuse({ op: 'set', personId: 'kit', fields: { photo: 'p/x.jpg' } })).toMatch(/cannot be changed/);
    expect(refuse({ op: 'set', personId: 'lee', fields: { parents: ['nobody'] } })).toMatch(/not in the record/);
    expect(refuse({ op: 'addPerson', person: { id: 'a-child', name: '', minor: 1 } })).toMatch(/name/);
  });
});

describe('patch validation', () => {
  it('refuses unknown operations, fields and people', () => {
    refuse({ op: 'delete', personId: 'hal' });
    refuse({ op: 'set', personId: 'nobody', fields: { years: '1' } });
    refuse({ op: 'set', personId: 'hal', fields: { id: 'other' } });
    refuse({ op: 'set', personId: 'hal', fields: { photo: 'p/x.jpg' } });
    refuse({ op: 'set', personId: 'hal', fields: { madeUp: 1 } });
    refuse({ op: 'set', personId: 'hal', fields: {} });
    refuse({ op: 'set', personId: 'hal', fields: { name: null } });
    refuse({ op: 'note', personId: 'hal', text: '' });
    refuse('set');
    refuse([]);
    refuse(new Array(21).fill({ op: 'note', personId: 'hal', text: 'x' }));
  });

  it('refuses links to people or sources that do not exist, and loops', () => {
    refuse({ op: 'set', personId: 'hal', fields: { parents: ['nobody'] } });
    refuse({ op: 'set', personId: 'hal', fields: { parents: ['hal'] } });
    refuse({ op: 'set', personId: 'hal', fields: { parents: ['gus', 'ivy', 'ned'] } });
    refuse({ op: 'set', personId: 'hal', fields: { spouses: [{ id: 'nobody' }] } });
    refuse({ op: 'set', personId: 'hal', fields: { src: [999] } });
    refuse({ op: 'set', personId: 'gus', fields: { parents: ['tom'] } }); // his own son
    refuse({ op: 'addSource', source: { title: 'T', url: 'https://example.org' }, personIds: ['nobody'] });
  });

  it('refuses a new person with a bad or taken id', () => {
    refuse({ op: 'addPerson', person: { id: 'gus', name: 'Another Gus' } });
    refuse({ op: 'addPerson', person: { id: 'Has Spaces', name: 'X' } });
    refuse({ op: 'addPerson', person: { id: '../x', name: 'X' } });
    refuse({ op: 'addPerson', person: { id: 'ok-id' } });
  });

  it('refuses sources without a title, without a locator, or with a script link', () => {
    refuse({ op: 'addSource', source: { url: 'https://example.org' }, personIds: [] });
    refuse({ op: 'addSource', source: { title: 'T' }, personIds: [] });
    refuse({ op: 'addSource', source: { title: 'T', url: 'javascript:alert(1)' }, personIds: [] });
    refuse({ op: 'addSource', source: { title: 'T', url: 'https://example.org', n: 1 }, personIds: [] });
    refuse({ op: 'set', personId: 'hal', fields: { buried: { p: 'Harwell', u: 'javascript:alert(1)' } } });
  });

  it('strips markup from text and keeps only <b>, <i>, <em> in a bio', () => {
    const r = validatePatch(
      {
        op: 'set',
        personId: 'hal',
        fields: { summary: 'A <script>alert(1)</script> man', bio: ['<b>Bold</b> & <i>it</i> <img src=x onerror=alert(1)> <a href="x">l</a> &amp; &lt;'], lived: '<u>Harwell</u>' },
      },
      ctx,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fields = (r.ops[0] as Extract<PatchOp, { op: 'set' }>).fields;
    expect(fields.summary).not.toMatch(/[<>]/);
    expect(fields.lived).not.toMatch(/[<>]/);
    expect(fields.bio).toEqual(['<b>Bold</b> &amp; <i>it</i> &lt;img src=x onerror=alert(1)&gt; &lt;a href="x"&gt;l&lt;/a&gt; &amp; &lt;']);
    expect(sanitizeBioHtml('<B>x</B><em>y</em><script>')).toBe('<b>x</b><em>y</em>&lt;script&gt;');
    expect(refuse({ op: 'set', personId: 'hal', fields: { name: 'Hal <b>Fenn</b>' } })).toMatch(/name/);
  });
});
