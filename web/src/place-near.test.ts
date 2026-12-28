import assert from 'node:assert/strict';
import { test } from 'node:test';
import { km, nearPlaces, placedNames } from './place-near.ts';

const at = (name: string, lat: number | null, lon: number | null, from?: number, to?: number) => ({ name, cc: '', rg: '', lat, lon, from, to });
const names = (l: { name: string }[]): string[] => l.map((p) => p.name);

test('a place is known once by name, where it was first said to be; without coordinates, or as a street address, not at all', () => {
  const l = placedNames([at('Millbrook', 10, 20, 1900, 1910), at('Millbrook', 50, 60, 1950), at('Harwell', null, 1), at('', 1, 1), at('12 Mill Street, Harwell', 1, 1), at('x'.repeat(121), 1, 1)]);
  assert.deepEqual(l, [{ name: 'Millbrook', lat: 10, lon: 20, used: [[1900, 1910], [1950, 1950]] }]);
});

test('the nearest come first, none beyond the distance asked, no more than the limit', () => {
  const l = placedNames([at('Tarrow', 10, 20.2), at('Millbrook', 10, 20), at('Dunmere', 10, 21), at('Harwell', 10.1, 20)]);
  assert.deepEqual(names(nearPlaces(l, 10, 20, { limit: 5 })), ['Millbrook', 'Harwell', 'Tarrow']);
  assert.deepEqual(names(nearPlaces(l, 10, 20, { limit: 2 })), ['Millbrook', 'Harwell']);
  assert.deepEqual(names(nearPlaces(l, 10, 20, { limit: 5, within: 200 })), ['Millbrook', 'Harwell', 'Tarrow', 'Dunmere']);
  assert.deepEqual(nearPlaces(l, -10, 20, { limit: 5 }), []);
});

test('of two names for one spot, the one used nearest to the year; without a year, the later in the record', () => {
  const l = placedNames([at('Millbrook, Old Shire', 10, 20, 1880, 1900), at('Millbrook, New Shire', 10, 20, 1920)]);
  assert.deepEqual(names(nearPlaces(l, 10, 20, { limit: 1, year: 1905 })), ['Millbrook, Old Shire']);
  assert.deepEqual(names(nearPlaces(l, 10, 20, { limit: 1, year: 1915 })), ['Millbrook, New Shire']);
  assert.deepEqual(names(nearPlaces(l, 10, 20, { limit: 1 })), ['Millbrook, New Shire']);
});

test('distances are great circles, over the date line too', () => {
  assert.ok(Math.abs(km(0, 0, 0, 1) - 111.19) < 0.1);
  assert.ok(km(0, 179.9, 0, -179.9) < 23);
});
