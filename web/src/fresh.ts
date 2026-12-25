/* A page that was opened before the site was last updated.

   The app loads some of its parts only when they are first needed (the globe, the home page's tree). Their
   files are named after their contents, and a deploy replaces them, so a page opened before the deploy can
   no longer fetch them: the map would simply not appear. When a part fails to load, this asks the site which
   build it is now (dist/version.json, written by web/build.ts); if it is not the build this page came from,
   the page is loaded again, once for each new build, and the visitor carries on with the current site. */
import { nav } from './nav.ts';

declare const __FH_BUILD__: string | undefined;
const BUILD = typeof __FH_BUILD__ === 'string' ? __FH_BUILD__ : '';
const KEY = 'fh-reloaded-for';

/** Call when a lazily loaded part of the app failed to load. Does nothing when the site has not changed, or offline. */
export function reloadIfUpdated(): void {
  if (!BUILD) return;
  fetch(nav.asset('dist/version.json'), { cache: 'no-store' })
    .then((r) => (r.ok ? (r.json() as Promise<unknown>) : null))
    .then((j) => {
      const v = j && typeof j === 'object' && typeof (j as { v?: unknown }).v === 'string' ? (j as { v: string }).v : '';
      if (!v || v === BUILD) return;
      try {
        if (sessionStorage.getItem(KEY) === v) return; /* already tried for this build: do not loop */
        sessionStorage.setItem(KEY, v);
      } catch { return; }
      location.reload();
    }, () => undefined);
}
