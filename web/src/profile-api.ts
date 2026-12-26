/* "Edit profile" (api mode only): the typed calls. The shapes are profile-core.ts (those of
   services/api/src/core/profile-changes.ts); the routes are services/api/src/routes/profile.ts.

     GET  /api/people/{id}/profile          → the page as its editor reads it (ProfileEdit)
     POST /api/people/{id}/profile/changes  → 200 {applied: true, change, profile} or 202 {applied: false, change}
     POST /api/suggestions/{id}/withdraw     → a waiting change taken back (the route every suggestion uses)
     GET  /api/sources?q=                    → "A source already in the record"
     GET  /api/sources/{n}                   → one source
     GET  /api/me/approvals                  → changes waiting for the member's answer ({waiting, agreed, count})
     POST /api/me/approvals/{id}             → the member agrees, or turns it down with a reason
     GET  /api/me                            → `approvalsWaiting`, the count on the member's menu

   A refusal comes as the store's StoreError ({status, code, message, body}); `body` is the whole
   error answer (`now` of `409 changed_since` holds only the changed fields, so the editor still reads the page again). */
import { api, enc, store } from './store.ts';
import { st } from './core.ts';
import type { ChangeAnswer, ProfileChange, ProfileChangeItem, ProfileEdit } from './profile-core.ts';
import type { Source, SourcesResult } from './types.ts';

export * from './profile-core.ts';

export const profileApi = {
  get: (personId: string): Promise<ProfileEdit> => api<ProfileEdit>('GET', '/api/people/' + enc(personId) + '/profile'),
  send: (personId: string, change: ProfileChange): Promise<ChangeAnswer> => api<ChangeAnswer>('POST', '/api/people/' + enc(personId) + '/profile/changes', change),
  withdraw: (changeId: string): Promise<unknown> => api<unknown>('POST', '/api/suggestions/' + enc(changeId) + '/withdraw'),
  findSources: (q: string): Promise<SourcesResult> => api<SourcesResult>('GET', '/api/sources?q=' + enc(q) + '&limit=8'),
  source: (n: number): Promise<Source | null> => api<{ source?: Source }>('GET', '/api/sources/' + enc(n)).then((j) => (j && j.source ? j.source : null), () => null),
  approvals: (): Promise<Approvals> => api<Approvals>('GET', '/api/me/approvals').then((j) => { setCount(j.count); return j; }),
  answer: (id: string, body: { decision: 'approve' | 'reject'; note?: string; acceptCurrent?: true }): Promise<ProfileChangeItem> =>
    api<{ change: ProfileChangeItem }>('POST', '/api/me/approvals/' + enc(id), body).then((j) => j.change),
  /** How many changes wait for the member's answer (cached for a minute; `fresh` reads it again). */
  waiting(fresh?: boolean): Promise<number> {
    if (!fresh && countAt && Date.now() - countAt < 60000) return Promise.resolve(count);
    if (!fresh && asking) return asking;
    /* the same read tells whether an administrator has confirmed the member's link since the page was loaded */
    asking = store.me().then((user) => {
      asking = null;
      if (st.user && user.sub === st.user.sub && user.linkStatus !== st.user.linkStatus) st.user.linkStatus = user.linkStatus;
      setCount(typeof user.approvalsWaiting === 'number' ? user.approvalsWaiting : 0);
      return count;
    }, () => { asking = null; return count; });
    return asking;
  },
  /** Decisions on suggested changes, several at once: an administrator's (`keep | decline`) or the person's (`approve | reject`). */
  decideAdmin: (decisions: { id: string; decision: 'keep' | 'decline'; note?: string; acceptCurrent?: true }[]): Promise<DecisionResult[]> =>
    api<{ results: DecisionResult[] }>('POST', '/api/admin/profile-changes/decisions', { decisions }).then((j) => j.results || []),
  decideMine: (decisions: { id: string; decision: 'approve' | 'reject'; note?: string; acceptCurrent?: true }[]): Promise<DecisionResult[]> =>
    api<{ results: DecisionResult[] }>('POST', '/api/me/approvals/decisions', { decisions }).then((j) => { profileApiCount(); return j.results || []; }),
  history: (personId: string, cursor?: string | null): Promise<{ changes: ProfileChangeItem[]; next: string | null }> =>
    api<{ changes: ProfileChangeItem[]; next: string | null }>('GET', '/api/people/' + enc(personId) + '/profile/history' + (cursor ? '?cursor=' + enc(cursor) : '')),
  /** The pages with changes waiting, for the administrators' queue. */
  pages: (): Promise<WaitingPage[]> => api<{ pages: WaitingPage[] }>('GET', '/api/admin/profile-changes/pages').then((j) => j.pages || []),
  /** Calls `fn` with the count whenever it is read. */
  onCount(fn: (n: number) => void): void { listeners.push(fn); },
};
export interface DecisionResult { id: string; outcome: 'applied' | 'declined' | 'changed_since' | 'already_decided' | 'refused' | 'waiting'; code?: string; message?: string; now?: unknown }
export interface WaitingPage { personId: string; person: { id: string; name: string; years?: string } | null; waiting: number; from: { name: string; person: { id: string; name: string } | null }[]; oldest: string; deathReport: boolean; newPerson: boolean; forAdmin: number }
function profileApiCount(): void { setTimeout(() => { profileApi.waiting(true); }, 0); }
export interface Approvals { waiting: ProfileChangeItem[]; agreed: ProfileChangeItem[]; count: number }
let count = 0, countAt = 0, asking: Promise<number> | null = null;
const listeners: ((n: number) => void)[] = [];
function setCount(n: number): void { count = Math.max(0, n | 0); countAt = Date.now(); listeners.forEach((f) => { f(count); }); }
