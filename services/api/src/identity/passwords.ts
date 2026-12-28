/**
 * Passwords as they are stored where the site keeps them itself: scrypt (RFC 7914), a memory-hard function, with a salt
 * for each and the cost written beside the result, so that the cost can be raised later: a password stored at an older one is
 * stored anew the next time it is typed in (`Checked.stale`).
 *
 * The cost is one of those OWASP's password storage cheat sheet gives as equal (N=2^15, r=8, p=3), chosen among them for the
 * smallest memory, 32 MiB: a small machine hashes a few at once. How many run together and how many may wait is
 * bounded here, so a flood of sign-ins is refused (`limit`) before it takes the machine's memory. The bound is shared out: one
 * place has a few of the seats, and a flood does not stand before people the site knows (`For`).
 */
import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { AuthError } from '../ports';

export interface Cost {
  /** N = 2^ln. */
  ln: number;
  r: number;
  p: number;
}

export const COST: Cost = { ln: 15, r: 8, p: 3 };
/** For tests and the developers' server, where nothing is kept: the same function, over in no time. */
export const CHEAP: Cost = { ln: 4, r: 1, p: 1 };

const SALT_BYTES = 16;
const KEY_BYTES = 32;
/** At once for the crowd (and one more for the line of those who have shown who they are); waiting, of the crowd, from one place of it, and in that line. */
const AT_ONCE = 2;
const WAITING = 40;
const FROM_ONE_PLACE = 4;
const AHEAD_WAITING = 20;
const FORM = /^\$scrypt\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/;

export interface Checked {
  ok: boolean;
  /** Right, but stored at a lower cost than today's: store it again. */
  stale: boolean;
}

const options = (c: Cost) => ({ N: 2 ** c.ln, r: c.r, p: c.p, maxmem: 256 * 2 ** c.ln * c.r + 1024 * 1024 });
/** One password, whichever way the keyboard writes an accent. */
const bytesOf = (password: string): Buffer => Buffer.from(password.normalize('NFC'), 'utf8');
const written = (c: Cost, salt: Buffer, key: Buffer): string => `$scrypt$ln=${c.ln},r=${c.r},p=${c.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;

/** Who a hash is for. */
export interface For {
  /** Where the request came from. So many from one place wait and no more, and the places take turns. */
  place?: string;
  /** Somebody who has shown more than an address (a session, an invite, a place the account was signed in to from before): they wait in a line of their own, which has a runner of its own. */
  ahead?: boolean;
}

interface Waiter {
  place: string | undefined;
  go: () => void;
  refuse: () => void;
}

export class PasswordHasher {
  private readonly running = { crowd: 0, ahead: 0 };
  private crowd: Waiter[] = [];
  private readonly line: Waiter[] = [];
  /** Places with a hash running for the crowd now. */
  private readonly served: (string | undefined)[] = [];

  constructor(readonly cost: Cost = COST) {}

  /** Lets in whoever is next: the line first, then of the crowd the first whose place is not being served already. */
  private next(): void {
    while (this.line.length && (this.running.crowd < AT_ONCE || this.running.ahead < 1)) this.line.shift()!.go();
    while (this.crowd.length && this.running.crowd < AT_ONCE) {
      const at = Math.max(0, this.crowd.findIndex((w) => !this.served.includes(w.place)));
      this.crowd.splice(at, 1)[0].go();
    }
  }

  /** Waits for a turn; the answer gives it back. Throws `limit` where too many wait. */
  private turn({ place, ahead }: For): Promise<() => void> {
    return new Promise((resolve, reject) => {
      const go = (): void => {
        const lane = ahead && this.running.ahead < 1 ? 'ahead' : 'crowd';
        this.running[lane]++;
        if (lane === 'crowd') this.served.push(place);
        resolve(() => {
          this.running[lane]--;
          if (lane === 'crowd') this.served.splice(this.served.indexOf(place), 1);
          this.next();
        });
      };
      const me: Waiter = { place, go, refuse: () => reject(new AuthError('limit')) };
      if (ahead) {
        if (this.line.length >= AHEAD_WAITING) return me.refuse();
        this.line.push(me);
      } else {
        const waiting = new Map<string, number>();
        for (const w of this.crowd) if (w.place !== undefined) waiting.set(w.place, (waiting.get(w.place) ?? 0) + 1);
        if (place !== undefined && (waiting.get(place) ?? 0) >= FROM_ONE_PLACE) return me.refuse();
        if (this.crowd.length >= WAITING) {
          // room is made by whoever takes the most of it; where everybody waits once, the newcomer goes
          const [most, n] = [...waiting].reduce((x, y) => (y[1] > x[1] ? y : x), ['', 0] as [string, number]);
          if (n < 2 || most === place) return me.refuse();
          const last = this.crowd.map((w) => w.place).lastIndexOf(most);
          this.crowd.splice(last, 1)[0].refuse();
        }
        this.crowd.push(me);
      }
      this.next();
    });
  }

  private async derive(password: string, salt: Buffer, cost: Cost, whose: For): Promise<Buffer> {
    const done = await this.turn(whose);
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        scrypt(bytesOf(password), salt, KEY_BYTES, options(cost), (e, key) => (e ? reject(e) : resolve(key)));
      });
    } finally {
      done();
    }
  }

  /** For a password that is being set: whoever may do that has shown who they are. */
  async hash(password: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    return written(this.cost, salt, await this.derive(password, salt, this.cost, { ahead: true }));
  }

  /** At once, blocking: for making an account at the terminal or in a test. */
  hashSync(password: string): string {
    const salt = randomBytes(SALT_BYTES);
    return written(this.cost, salt, scryptSync(bytesOf(password), salt, KEY_BYTES, options(this.cost)));
  }

  /** `stored` undefined: there is no such account. It takes as long as a wrong password for one there is. */
  async check(password: string, stored: string | undefined, whose: For = {}): Promise<Checked> {
    const m = stored === undefined ? null : FORM.exec(stored);
    const cost = m ? { ln: Number(m[1]), r: Number(m[2]), p: Number(m[3]) } : this.cost;
    const key = await this.derive(password, m ? Buffer.from(m[4], 'base64url') : randomBytes(SALT_BYTES), cost, whose);
    const same = timingSafeEqual(key, m ? Buffer.from(m[5], 'base64url') : randomBytes(KEY_BYTES));
    const ok = same && m !== null;
    return { ok, stale: ok && 2 ** cost.ln * cost.r * cost.p < 2 ** this.cost.ln * this.cost.r * this.cost.p };
  }
}
