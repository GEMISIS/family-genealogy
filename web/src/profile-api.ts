/* "Edit profile" (api mode only): the typed calls. The shapes are profile-core.ts (those of
   services/api/src/core/profile-changes.ts); the routes are services/api/src/routes/profile.ts.

     GET  /api/people/{id}/profile          → the page as its editor reads it (ProfileEdit)
     POST /api/people/{id}/profile/changes  → 200 {applied: true, change, profile} or 202 {applied: false, change}
     POST /api/suggestions/{id}/withdraw     → a waiting change taken back (the route every suggestion uses)
     GET  /api/sources?q=                    → "A source already in the record"
     GET  /api/sources/{n}                   → one source (a field's sources are not in a person's answer)

   A refusal comes as the store's StoreError ({status, code, message, body}); `body` is the whole
   error answer (`now` of `409 changed_since` holds only the changed fields, so the editor still reads the page again). */
import { api, enc } from './store.ts';
import type { ChangeAnswer, ProfileChange, ProfileEdit } from './profile-core.ts';
import type { Source, SourcesResult } from './types.ts';

export * from './profile-core.ts';

export const profileApi = {
  get: (personId: string): Promise<ProfileEdit> => api<ProfileEdit>('GET', '/api/people/' + enc(personId) + '/profile'),
  send: (personId: string, change: ProfileChange): Promise<ChangeAnswer> => api<ChangeAnswer>('POST', '/api/people/' + enc(personId) + '/profile/changes', change),
  withdraw: (changeId: string): Promise<unknown> => api<unknown>('POST', '/api/suggestions/' + enc(changeId) + '/withdraw'),
  findSources: (q: string): Promise<SourcesResult> => api<SourcesResult>('GET', '/api/sources?q=' + enc(q) + '&limit=8'),
  source: (n: number): Promise<Source | null> => api<{ source?: Source }>('GET', '/api/sources/' + enc(n)).then((j) => (j && j.source ? j.source : null), () => null),
};
