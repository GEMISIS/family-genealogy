import { randomInt } from 'node:crypto';

/**
 * A registration code: twelve letters and digits that are easy to tell apart, always with an upper
 * case letter, a lower case letter and a digit, so it meets the password policy (it travels
 * as a temporary password). About 68 bits.
 */
export function registrationCode(): string {
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const digit = '23456789';
  const all = upper + lower + digit;
  for (;;) {
    let out = '';
    for (let i = 0; i < 12; i++) out += all[randomInt(all.length)];
    if (/[A-Z]/.test(out) && /[a-z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}
