/* What the reader's own hand may change on the site, and what becomes of it (services/api/src/core/hand.ts decides; this
   is for what the pages draw and say before anything is sent):

   - an administrator, and a member whose place in the tree one has confirmed, change any page, at once;
   - a member nobody has confirmed yet changes their own page, at once, and nothing else: on every other page there is
     no control to change it;
   - what would put a picture on the page of somebody with an account waits for them.

   A site may be set to have an administrator approve first (`meta.approveFirst`): then the pages say so. */
import { st } from './core.ts';

/** What members change waits for an administrator on this site. */
export const approveFirst = (): boolean => !!(st.meta && st.meta.approveFirst) && !(st.user && st.user.isAdmin);
/** The reader may change pages other than their own. */
export const anyPage = (): boolean => !!(st.api && st.user && (st.user.isAdmin || (st.user.personId && st.user.linkStatus === 'confirmed')));
/** What a change made at once says of itself. */
export const AT_ONCE = 'Shows straight away. It is kept in the change log.';
/** Why there is nothing to change on other pages yet. */
export const NOT_YET = 'You can change other pages once an administrator has confirmed who you are in the tree.';
