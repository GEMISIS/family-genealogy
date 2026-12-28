/* npx tsx --test web/src/ui-pill.test.ts   (what a data file says of a person's status is text, never markup: the read-only build draws the research's own words) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* ui.ts takes hold of the page's main part when it is loaded: a page with nothing in it will do */
class Element { addEventListener(): void { /* nothing happens here */ } }
const quiet = () => { };
Object.assign(globalThis, { addEventListener: quiet, HTMLElement: Element, HTMLDialogElement: Element, window: globalThis, location: new URL('http://localhost/'), document: { getElementById: () => new Element(), querySelector: () => null, addEventListener: quiet, querySelectorAll: () => [] } });

test('a status the app has no word for is shown as text', async () => {
  /* (by a name the compiler does not follow: the app's own types are checked by web/tsconfig.json, with all its modules) */
  const load = (file: string): Promise<{ u: { pill(p: { status: string }): string } }> => import(file);
  const { u } = await load('./core.ts');
  await load('./ui.ts');
  assert.equal(u.pill({ status: 'confirmed' }), '<span class="pill confirmed">Confirmed</span>');
  assert.doesNotMatch(u.pill({ status: '"><img src=x onerror=1>' }), /<img/);
});

test('the key of a fact, which holds a person’s id, is escaped where it becomes an attribute', () => {
  const src = readFileSync(new URL('./views.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/ data-fact(?:-v)?="' \+ esc\(r\[3\]\)/g)?.length, 2);
  assert.doesNotMatch(src, / data-fact(?:-v)?="' \+ (?!esc\()/);
});
