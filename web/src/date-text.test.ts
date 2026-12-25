/* npx tsx --test web/src/date-text.test.ts   (the text the date control writes and reads back: web/src/date-text.ts)

   Every "How sure" choice is written as the text the API reads (services/api/src/db/records.ts, `parseDate`), and
   read back into the same parts; a text the parts cannot write again opens as written and is sent unchanged. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { blankDate, composeDate, dateProblem, parseDate } from './date-text.ts';
import type { DateParts, DateValue, Sure } from './date-text.ts';

const d = (year: string, month = 0, day = 0): DateParts => ({ year, month, day });
const v = (sure: Sure, from: DateParts, to: DateParts = d(''), asis = ''): DateValue => ({ sure, from, to, asis });

/* the cases of the report: the value, the text it writes */
const CASES: [string, DateValue, string][] = [
  ['exact, a year', v('exact', d('1950')), '1950'],
  ['exact, a month', v('exact', d('1950', 3)), 'March 1950'],
  ['exact, a day', v('exact', d('1950', 3, 14)), '14 March 1950'],
  ['about', v('about', d('1850')), 'about 1850'],
  ['about, with a month', v('about', d('1850', 6)), 'about June 1850'],
  ['before', v('before', d('1900', 5, 12)), 'before 12 May 1900'],
  ['after', v('after', d('1850')), 'after 1850'],
  ['between two years', v('between', d('1848'), d('1850')), 'between 1848 and 1850'],
  ['between two days', v('between', d('1848', 3), d('1850', 6, 2)), 'between March 1848 and 2 June 1850'],
  ['written another way (a double date)', v('asis', d(''), d(''), '9 March 1636/7'), '9 March 1636/7'],
];

test('each "How sure" writes the text the API reads, and reads back into the same parts', () => {
  for (const [name, value, text] of CASES) {
    assert.equal(composeDate(value), text, name);
    const back = parseDate(text);
    assert.equal(back.sure, value.sure, name + ': sure');
    assert.equal(composeDate(back), text, name + ': written again');
    if (value.sure !== 'asis') {
      assert.deepEqual(back.from, value.from, name + ': first date');
      if (value.sure === 'between') assert.deepEqual(back.to, value.to, name + ': second date');
    } else assert.equal(back.asis, value.asis, name + ': the words');
  }
});

test('nothing given writes nothing; an empty text opens as an empty exact date', () => {
  assert.equal(composeDate(blankDate()), '');
  assert.equal(composeDate(v('about', d(''))), '');
  assert.deepEqual(parseDate(''), blankDate());
  assert.deepEqual(parseDate('   '), blankDate());
});

test('a text the parts cannot write again opens as written, unchanged', () => {
  for (const old of ['c. 1850', 'abt 1850', 'About 1850', '2001-05-03', 'summer 1998', 'Lady Day 1700', 'bef. 1790', '1849–50', '14 Feb 1736/7', 'between 1850 and 1848', '30 February 1900', '3 May 2001 ', 'about 98']) {
    const back = parseDate(old);
    assert.equal(back.sure, 'asis', old);
    assert.equal(back.asis, old, old + ': kept exactly');
    /* sent back as it was: the original is let through even where the rules would refuse it now */
    assert.equal(dateProblem(back, { original: old }), null, old + ': unchanged passes');
  }
});

test('the rules: four-digit years within bounds, a later second date, plain words', () => {
  assert.equal(dateProblem(blankDate()), null, 'an empty optional date');
  assert.equal(dateProblem(blankDate(), { required: true })?.part, 'from');
  assert.match(dateProblem(v('exact', d('', 3)))!.msg, /Add the year/);
  assert.match(dateProblem(v('exact', d('98')))!.msg, /four digits/);
  assert.match(dateProblem(v('exact', d('1820')), { min: 1826 })!.msg, /from 1826/);
  assert.equal(dateProblem(v('exact', d('3000')))?.part, 'from');
  assert.equal(dateProblem(v('between', d('1850'), d('')))?.part, 'to');
  assert.equal(dateProblem(v('between', d('1850'), d('1848')))?.part, 'to');
  assert.equal(dateProblem(v('between', d('1848'), d('1850'))), null);
  assert.equal(dateProblem(v('asis', d(''), d(''), '9 March 1636/7')), null);
  assert.equal(dateProblem(v('asis', d(''), d(''), 'a <b>date</b>'))?.part, 'asis');
  assert.equal(dateProblem(v('asis', d(''), d(''), 'x'.repeat(81)), { maxLen: 80 })?.part, 'asis');
  assert.equal(dateProblem(v('asis', d(''), d(''), ''), { required: true })?.part, 'asis');
});
