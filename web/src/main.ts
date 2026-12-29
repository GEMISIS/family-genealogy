/* The one entry of the browser app (bundled to web/dist/main.js by web/build.ts).

   The modules hang their parts on the registry in core.ts as they load, so the order matters: the data
   layer, the shared state and helpers, the people held, the views, and last the router, which draws the header and
   starts the app. places.ts loads the globe itself, when a Places page needs it; account.ts imports the
   QR drawing it needs. */
import './store.ts';
import './ui.ts';
import './people-cache.ts';
import './start.ts';
import './views.ts';
import './service.ts';
import './actions.ts';
import './walls.ts';
import './searches.ts';
import './places.ts';
import './propose.ts';
import './account.ts';
import './invitation.ts';
import './own-sign-in.ts';
import './admin.ts';
import './admin-accounts.ts';
import './admin-log.ts';
import './setup.ts';
import './story.ts';
import './approvals.ts';
import './life.ts';
import './records.ts';
import './admin-record.ts';
import './stories.ts';
import './story-edit.ts';
import './life-story.ts';
import './photos.ts';
import './tree.ts';
import './times.ts';
import './journey.ts';
import './router.ts';
