/** The passphrase of the backups, from its file: the first line. */
import { readFileSync, statSync } from 'node:fs';
import { LEAST_PASSPHRASE } from './seal';

export function readPassphrase(file: string): string {
  let line: string;
  try {
    if (process.platform !== 'win32' && statSync(file).mode & 0o077) throw new Error(`${file} can be read by other users of this machine: chmod 600 it, and think of whether somebody has.`);
    line = readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
  } catch (e) {
    throw (e as NodeJS.ErrnoException).code ? new Error(`The passphrase of the backups cannot be read from ${file}.`) : e;
  }
  if (line.length < LEAST_PASSPHRASE) throw new Error(`The passphrase in ${file} has to have at least ${LEAST_PASSPHRASE} characters, in the first line.`);
  return line;
}
