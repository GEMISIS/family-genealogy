/* Share links (api mode only): the typed calls, all in one file. A link is `/s/<token>`: for a few hours a messaging
   app can draw a preview of it without signing in; opening the page it leads to always needs a sign-in.

     POST /api/shares {kind, id}      → 201 {id, url, previewUntil, preview}   (429: too many today)
     POST /api/shares/{id}/stop       → {id, previewUntil}                     (the preview ends now)
     GET  /api/shares/{token}         → {kind, id, path}                       (404: leads nowhere now) */
import { api, enc } from './store.ts';
import type { ShareKind, ShareMade, ShareTarget } from './share-core.ts';

export const shareApi = {
  make: (kind: ShareKind, id: string): Promise<ShareMade> => api<ShareMade>('POST', '/api/shares', { kind, id }),
  stop: (shareId: string): Promise<{ id: string; previewUntil: string }> => api<{ id: string; previewUntil: string }>('POST', '/api/shares/' + enc(shareId) + '/stop', {}),
  open: (token: string): Promise<ShareTarget> => api<ShareTarget>('GET', '/api/shares/' + enc(token)),
};
