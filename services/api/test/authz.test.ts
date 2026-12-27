/**
 * Ways past an approval that a security review found, each closed: "My story" changing what the family
 * already sees, an approval publishing what was not on screen, a proposal writing over someone else's
 * record, and what a decided or a waiting change says to people it is not for.
 */
import { describe, expect, it } from 'vitest';
import type { Client } from './fixtures';
import { goodSources, inviteFor, makeApp, signInAdmin, signUpRelative } from './fixtures';

const doc = [{ kind: 'link', url: 'https://example.org/register-7', title: 'A register' }];
const change = (c: Client, person: string, op: Record<string, unknown>, extra: Record<string, unknown> = {}) => c.post(`/api/people/${person}/profile/changes`, { op, ...extra });
const fields = (f: Record<string, unknown>, was: Record<string, unknown>) => ({ op: 'fields', fields: f, was });

async function world(o: Parameters<typeof makeApp>[0] = {}) {
  const t = makeApp({ extras: true, ...o });
  const admin = await signInAdmin(t);
  const bea = await signUpRelative(t, await inviteFor(t, 'bea'), 'bea@family.test', 'Bea', 'Alder');
  const lee = await signUpRelative(t, await inviteFor(t, 'lee'), 'lee@family.test', 'Lee', 'Alder');
  return { t, admin, bea, lee };
}
describe('long texts', () => {
  it('are measured before anything is looked for in them', async () => {
    const { bea } = await world();
    const quick = async (run: () => Promise<{ status: number; body: { error?: string } }>, error: string) => {
      const at = performance.now();
      const r = await run();
      expect([r.status, r.body.error]).toEqual([400, error]);
      expect(performance.now() - at).toBeLessThan(1500);
    };
    const marks = '[^'.repeat(61_000);
    await quick(() => bea.post('/api/stories', { title: 'x', summary: 'abc', sources: goodSources, markdown: marks }), 'invalid_story');
    await quick(() => change(bea, 'bea', fields({ narrative: 'Hello.' }, { narrative: marks }), { sources: doc }), 'invalid_change');
    // and what the page showed is held to a size whatever it is of
    await quick(() => change(bea, 'bea', fields({ sex: 'F' }, { sex: 'U', more: new Array(30_000).fill('abc') })), 'invalid_change');
    await quick(() => change(bea, 'bea', { op: 'paragraph-edit', index: 0, text: 'Hello.', was: marks }, { sources: doc }), 'invalid_change');
  });
});
