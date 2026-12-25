/* The starting person as the API keeps it (api mode only): the member's choice and their earlier choices,
   so that the choice follows them from one device to the next. The shapes are those of
   services/api/src/routes/me.ts (`GET`/`PUT /api/me/start`; docs/spec.md, "Start from any person").
   A server without the route answers 404: both calls then resolve to null and the browser's own memory
   (localStorage, start.ts) is all there is. */
import { api } from './store.ts';
import type { StoreError } from './types.ts';

/** `PersonBrief` of the API. */
export interface StartBrief {
  id: string;
  name: string;
  years: string;
  sex?: string;
  living?: true;
  photo?: string;
}
export interface StartState {
  /** the person the member chose, else their own person */
  start: StartBrief | null;
  /** true when `start` is a choice rather than the member's own person */
  chosen: boolean;
  own: StartBrief | null;
  /** earlier choices, newest first; the member's own person is never among them */
  recent: StartBrief[];
}

function absent(e: StoreError): null {
  if (e && (e.status === 404 || e.status === 405)) return null;
  throw e;
}
/** What the server remembers, or null when it has no such route. */
export function readStart(): Promise<StartState | null> { return api<StartState>('GET', '/api/me/start').then((r) => r, absent); }
/** Tells the server the choice (null: back to the member's own person). Null when it has no such route. */
export function writeStart(personId: string | null): Promise<StartState | null> { return api<StartState>('PUT', '/api/me/start', { personId }).then((r) => r, absent); }
