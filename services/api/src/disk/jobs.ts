/**
 * The work nobody waits for, which functions of their own do on AWS (copyHandler.ts, exportHandler.ts, the buckets' and
 * the table's expiry): on timers in this process. Each job runs one at a time, a request for one that is running is
 * remembered, and one that fails says its name in the log and is tried again at its next time.
 */
import { randomUUID } from 'node:crypto';
import type { State } from './state';

export type Log = (event: string, fields?: Record<string, unknown>) => void;

export class Job {
  private running: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly name: string, private readonly work: () => Promise<unknown>, private readonly log: Log) {}

  /** First after `first`, then every `every` milliseconds. */
  start(first: number, every: number): this {
    this.timer = setTimeout(() => {
      void this.ask();
      this.timer = setInterval(() => void this.ask(), every);
      this.timer.unref();
    }, first);
    this.timer.unref();
    return this;
  }

  /** Runs it now, or once more when the one that is running is done. */
  ask(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        try {
          await this.work();
        } catch (e) {
          this.log('job_failed', { job: this.name, name: e instanceof Error ? e.name : 'unknown' });
        }
      } while (this.again && !this.stopped);
      this.running = null;
    })();
    return this.running;
  }

  /** No more of it; resolves when what is running is done. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}

// ---------------------------------------------------------------------------------------------
// what a script beside the running site asks of it
// ---------------------------------------------------------------------------------------------

/**
 * The database is open in one process, so a backup of a running site is made by the site. The script writes what it wants into
 * `state.sqlite`, which both may open, and reads the answer there: whoever may write in the data folder may ask, and nothing
 * listens on the network for it.
 */
export interface Request {
  id: string;
  kind: 'backup';
  arg: string;
}

const STALE_MS = 60_000;

/** Takes the oldest request that is waiting. One that waited while the site was down is not carried out any more. */
export function takeRequest(state: State, now: number): Request | null {
  return state.tx(() => {
    state.run("DELETE FROM request WHERE asked < ? AND state <> 'running'", now - 24 * 3600_000);
    const r = state.get<Request & { asked: number }>("SELECT id, kind, arg, asked FROM request WHERE state = 'waiting' ORDER BY asked LIMIT 1");
    if (!r) return null;
    const stale = now - r.asked > STALE_MS;
    // (what it says is not kept: the key of one backup may be in it)
    state.run("UPDATE request SET state = ?, answer = ?, arg = '' WHERE id = ?", stale ? 'failed' : 'running', stale ? 'the site did not take it in time' : null, r.id);
    return stale ? null : { id: r.id, kind: r.kind, arg: r.arg };
  });
}

export function answerRequest(state: State, id: string, ok: boolean, answer: string): void {
  state.run('UPDATE request SET state = ?, answer = ? WHERE id = ?', ok ? 'done' : 'failed', answer, id);
}

/** Asks the running site for something and waits for its answer. Throws what it said when it could not. */
export async function askSite(state: State, kind: Request['kind'], arg: string, opts: { patienceMs?: number; pollMs?: number } = {}): Promise<string> {
  const id = randomUUID(), asked = Date.now();
  state.run("INSERT INTO request (id, kind, arg, asked, state) VALUES (?, ?, ?, ?, 'waiting')", id, kind, arg, asked);
  for (;;) {
    await new Promise((go) => setTimeout(go, opts.pollMs ?? 500));
    const r = state.get<{ state: string; answer: string | null }>('SELECT state, answer FROM request WHERE id = ?', id);
    if (r?.state === 'done') return r.answer ?? '';
    if (!r || r.state === 'failed') throw new Error(r?.answer ?? 'the site did not answer');
    if (r.state === 'waiting' && Date.now() - asked > (opts.patienceMs ?? 30_000)) {
      state.run("DELETE FROM request WHERE id = ? AND state = 'waiting'", id);
      throw new Error('the running site did not take the request');
    }
  }
}
