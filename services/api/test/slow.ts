/** Text made to be slow to read, for every test that sends some: what a pattern that starts again at each character stumbles over. */

const UNITS = ['(1', '(', '( 1', ' ', '\t', '\n', ' \n', 'a ', 'a', '1', '1 ', '1-', '-', '- ', 'a-', '.', 'a.', 'a@', ',', 'a,', ', ', '/', '/people/', 'https://a.', '%25', '%', '&lt;', '<b ', '<', '[^', '![', '[[a|', '](', '*a', '> ', '#', '"', "'", '“', 'é', '\u0301', '_', ':', 'about ', 'between 1850 and ', '1850 – ', 'unknown (', 'No. 1 ', '12 High ', 'St. '];

/**
 * Texts of `max` characters. A short text cannot be slow whatever reads it, so it is given fewer. Each unit is given
 * over and over with something else at the end, where a pattern has to give up, and in turn with a word before it.
 */
export function slowTexts(max: number): string[] {
  const units = max <= 500 ? ['(1', ' ', 'a ', '-', '1 ', '[^'] : UNITS;
  return units.flatMap((u, i) => {
    const whole = u.repeat(Math.ceil(max / u.length)).slice(0, max - 1);
    return max > 500 && i % 3 === turn++ % 3 ? [`${whole}\u0001`, `x${whole.slice(0, -1)}x`] : [`${whole}\u0001`];
  });
}
let turn = 0;
