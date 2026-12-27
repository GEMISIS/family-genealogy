import { describe, expect, it } from 'vitest';
import { SuggestionError, validateDecisionInput, validateSuggestionInput } from '../src/core/suggestions';

const base = { personId: 'hal', kind: 'correction', summary: 'Birth year is wrong', details: 'The register says 1924.' };
const src = { title: 'Parish register', url: 'https://example.org/r/1' };

function refusal(body: unknown): SuggestionError {
  try {
    validateSuggestionInput(body);
  } catch (e) {
    expect(e).toBeInstanceOf(SuggestionError);
    return e as SuggestionError;
  }
  throw new Error('expected a refusal for ' + JSON.stringify(body));
}

describe('suggestion validation', () => {
  it('accepts a suggestion with a titled source that has a link', () => {
    const s = validateSuggestionInput({ ...base, sources: [src] });
    expect(s).toEqual({ ...base, sources: [src] });
  });

  it('accepts a citation instead of a link, and keeps quotes', () => {
    const s = validateSuggestionInput({ ...base, sources: [{ title: 'Family bible', citation: 'Flyleaf, in the hand of Hal', quote: 'Hal b. 1924' }] });
    expect(s.sources).toEqual([{ title: 'Family bible', citation: 'Flyleaf, in the hand of Hal', quote: 'Hal b. 1924' }]);
  });

  it('requires at least one source with a title and a link or citation', () => {
    for (const sources of [undefined, null, [], 'a book', [{}], [{ title: 'Only a title' }], [{ url: 'https://example.org' }], [{ title: '', url: 'https://example.org' }], [{ title: 'T', quote: 'only a quote' }]]) {
      const e = refusal({ ...base, sources });
      expect(e.status).toBe(400);
      expect(e.code).toBe('invalid_suggestion');
    }
  });

  it('is satisfied by one good source among several, but every listed source needs a title', () => {
    expect(validateSuggestionInput({ ...base, sources: [{ title: 'Hearsay' }, src] }).sources).toHaveLength(2);
    expect(validateSuggestionInput({ ...base, sources: [{ title: '', url: '', citation: '' }, src] }).sources).toHaveLength(1); // blank form row
    refusal({ ...base, sources: [{ url: 'https://example.org/untitled' }, src] });
  });

  it('only accepts http(s) links', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.org/x', '/relative', 'https://user:pw@example.org/', 'not a url']) {
      refusal({ ...base, sources: [{ title: 'T', url }] });
    }
  });

  it('checks kind, summary, details and personId', () => {
    refusal({ ...base, kind: 'rumour', sources: [src] });
    refusal({ ...base, kind: undefined, sources: [src] });
    refusal({ ...base, summary: '', sources: [src] });
    refusal({ ...base, summary: 'x'.repeat(301), sources: [src] });
    refusal({ ...base, details: 'x'.repeat(10001), sources: [src] });
    refusal({ ...base, details: 42, sources: [src] });
    refusal({ ...base, personId: '../etc/passwd', sources: [src] });
    refusal({ ...base, personId: { $ne: '' }, sources: [src] });
    refusal([base]);
    refusal('text');
    expect(validateSuggestionInput({ ...base, details: undefined, sources: [src] }).details).toBe('');
  });

  it('needs an anchor person except for a story idea or a general note that proposes nothing', () => {
    for (const kind of ['correction', 'addition', 'new-person', 'photo']) {
      const e = refusal({ ...base, personId: undefined, kind, sources: [src] });
      expect(e).toMatchObject({ status: 400, code: 'anchor_required' });
    }
    expect(validateSuggestionInput({ ...base, personId: null, kind: 'story', sources: [src] }).personId).toBeNull();
    expect(validateSuggestionInput({ ...base, personId: '', kind: 'other', sources: [src] }).personId).toBeNull();
    expect(refusal({ ...base, personId: null, kind: 'other', proposed: { name: 'A New Cousin' }, sources: [src] }).code).toBe('anchor_required');
    expect(validateSuggestionInput({ ...base, personId: null, kind: 'other', proposed: {}, sources: [src] }).proposed).toBeUndefined();
  });

  it('keeps the values proposed for a person but bounds them', () => {
    const proposed = { born: { d: '1924', p: 'Harwell' }, aka: ['Harold'], minor: 3, living: true, note: null };
    expect(validateSuggestionInput({ ...base, proposed, sources: [src] }).proposed).toEqual(proposed);
    refusal({ ...base, proposed: 'born 1924', sources: [src] });
    refusal({ ...base, proposed: { note: 'x'.repeat(9000) }, sources: [src] });
    refusal({ ...base, proposed: { born: { b: { c: { d: { e: { f: 1 } } } } } }, sources: [src] });
    refusal({ ...base, proposed: { aka: new Array(101).fill(1) }, sources: [src] });
    const cleaned = validateSuggestionInput({ ...base, proposed: JSON.parse('{"__proto__": {"x": 1}, "note": 1}'), sources: [src] }).proposed!;
    expect(Object.keys(cleaned)).toEqual(['note']);
  });

  it('makes a suggestion that adds a parent say which kind of parent', () => {
    for (const key of ['parent', 'parents', 'parentId']) {
      expect(refusal({ ...base, proposed: { [key]: 'Dot Fenn' }, sources: [src] }).message).toMatch(/kind of parent/);
    }
    for (const relation of ['parent', 'step-parent', 'adoptive-parent']) {
      expect(validateSuggestionInput({ ...base, proposed: { parent: 'Dot Fenn', relation }, sources: [src] }).proposed).toEqual({ parent: 'Dot Fenn', relation });
    }
    refusal({ ...base, proposed: { parent: 'Dot Fenn', relation: 'godparent' }, sources: [src] });
    refusal({ ...base, proposed: { relation: 7 }, sources: [src] });
    expect(validateSuggestionInput({ ...base, proposed: { spouse: 'Dot Fenn' }, sources: [src] }).proposed).toEqual({ spouse: 'Dot Fenn' });
  });

  it('limits the number of sources and strips control characters', () => {
    refusal({ ...base, sources: new Array(21).fill(src) });
    const s = validateSuggestionInput({ ...base, summary: 'Birth\u0000 year\u202e is wrong', sources: [src] });
    expect(s.summary).toBe('Birth year is wrong');
  });
});

describe('decision validation', () => {
  it('accepts approve and reject, with an optional note', () => {
    expect(validateDecisionInput({ decision: 'approve' })).toEqual({ decision: 'approve' });
    expect(validateDecisionInput({ decision: 'reject', note: ' Not enough evidence. ' })).toEqual({ decision: 'reject', note: 'Not enough evidence.' });
    expect(validateDecisionInput({ decision: 'approve', patch: { op: 'note', personId: 'hal', text: 'x' } }).patch).toBeDefined();
  });

  it('refuses anything else, and a patch on a rejection', () => {
    for (const body of [{}, { decision: 'maybe' }, { decision: 'approve', note: 'x'.repeat(2001) }, { decision: 'reject', patch: { op: 'note', personId: 'hal', text: 'x' } }, 'approve', null]) {
      expect(() => validateDecisionInput(body)).toThrow(SuggestionError);
    }
  });
});
