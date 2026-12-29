/**
 * `AppDeps`: everything a request handler may use. This is the `deps` object the router passes to
 * every route and to `handleMcp(req, deps)` / `handleOAuth(req, deps)`.
 *
 * Extending it (for the MCP and OAuth modules): add the field to `AppDeps`, build it in
 * `createDeps` below, and it is available everywhere. Tests and the local server get it for free
 * because they go through `createDeps` as well.
 */
import type { AdminService } from './core/admin';
import type { NoticeService } from './core/notices';
import { createNoticeService } from './core/notices';
import { createAdminService } from './core/admin';
import type { ActionService } from './core/actions';
import { createActionService } from './core/actions';
import type { SourceCopyService } from './core/web-copies';
import { createSourceChecks } from './core/source-checks';
import { createSourceCopyService, watchSources } from './core/web-copies';
import type { ReviewService } from './core/change-sets';
import { createReviewService } from './core/change-sets';
import type { ProfileEditService } from './core/profile-changes';
import { createProfileEditService } from './core/profile-changes';
import { discardWaitingPicture } from './core/profile-life';
import { waitingPicturesOf } from './core/story-pictures';
import { forgetRegistration } from './core/pending-registration';
import type { ProfileService } from './core/profile';
import { createProfileService, identitySettled, insertAccount, linkStatusOf } from './core/profile';
import { undoOwnDetails } from './core/own-details';
import { reopenOwn } from './core/undo';
import { confirmJoin, joinOf, undoJoin } from './core/joined';
import type { ResearchService } from './core/research';
import { createResearchService } from './core/research';
import type { SessionService } from './core/session';
import type { SetupService } from './core/setup';
import { createSetupService } from './core/setup';
import type { ShareService } from './core/shares';
import { createShareService } from './core/shares';
import type { StoryService } from './core/story';
import { createStoryService } from './core/story';
import type { MemberChanges } from './core/hand';
import { ADMINS_GROUP, createSessionService, endIdTokens } from './core/session';
import type { TreeService } from './core/snapshot';
import { createTreeService } from './core/snapshot';
import type { SuggestionService } from './core/suggestions';
import { createSuggestionService } from './core/suggestions';
import type { FactAdmin } from './core/fact-admin';
import { createFactAdmin } from './core/fact-admin';
import type { TagService } from './core/tags';
import { createTagService } from './core/tags';
import type { TokenService } from './core/tokens';
import { bearerFromRequest, createTokenService } from './core/tokens';
import type { PartSizes } from './core/parts';
import type { PlacesOptions, PlacesSummary } from './core/tree';
import { birthplaces } from './core/tree';
import type { SessionUser } from './core/types';
import type { SearchService } from './core/searches';
import { createSearchService } from './core/searches';
import type { WallService } from './core/walls';
import { createWallService } from './core/walls';
import type { UploadService } from './core/uploads';
import { createUploadService } from './core/uploads';
import type { HttpReq } from './http';
import type { ClientMetadataFetcher } from './oauth/cimd';
import type { DocStore } from './db/documents';
import { createDocStore } from './db/documents';
import type { Db } from './db/types';
import { isDuplicate } from './db/types';
import type { AuthProvider, BlobStore, IdClaims, IdTokenVerifier, ImageProcessor, KV, Mailer, WebFetcher } from './ports';

export interface AppConfig {
  /** The one origin the site is served from, e.g. `https://family.example.org` (no trailing slash). */
  siteOrigin: string;
  /** Further origins accepted by the CSRF check. Empty in production; the local server adds 127.0.0.1. */
  extraOrigins: string[];
  siteTitle: string;
  /** The short name for the page header, when the deployment gives one (else the built data's own, else none). */
  siteShortName?: string;
  /** One line for the foot of the signed-in pages (the deployment's configuration). */
  siteCredit?: string;
  /** The deployment's one line about itself, for link previews (infra's `siteTagline`). */
  siteTagline?: string;
  /** Whether the deployment serves the link-preview card (core/share-tags.ts SHARE_CARD_PATH). */
  shareCard?: boolean;
  /** The deployment sends its mail from its own domain, to anyone (infra's `emailViaSes`): sign-in codes are emailed, and invitations can be. */
  emailCodes?: boolean;
  /** There is no mail at all (a self-hosted site without a mail server): registration codes go back to the page that registers (routes/auth.ts), and nothing else is sent. */
  mailless?: boolean;
  /** Registration codes are counted by invite as well as by address, since they share the day's mail with everybody's sign-in codes (a self-hosted site). */
  codesPerInvite?: boolean;
  /** Files one account may add in a day, where it is not core/uploads.ts's own number. */
  uploadsPerDay?: number;
  /** False only for the local dev server on plain http. */
  secureCookies: boolean;
  /** What CloudFront puts on each request it sends on, so that its word on the viewer's address is believed (core/caller.ts). */
  edgeKey?: string;
  /**
   * What a member changes by hand (core/hand.ts). `at-once` (default): it applies and shows to the family at once.
   * `approve-first`: what a member adds is seen by the family once an administrator has approved it, and a change to
   * somebody else's page, or to what the record holds already, waits for them or for the person it is about.
   */
  memberChanges?: MemberChanges;
}

/** Structured log line. Never pass tokens, passwords, cookies, request bodies or search text. */
export type Logger = (event: string, fields?: Record<string, unknown>) => void;

/** What an environment (AWS, memory) has to provide. */
export interface BaseDeps {
  config: AppConfig;
  auth: AuthProvider;
  verifier: IdTokenVerifier;
  kv: KV;
  /** The database of record (Aurora DSQL; PGlite in tests and local development). */
  db: Db;
  blobs: BlobStore;
  /** The archive bucket of saved source copies (`sources/*`). Without it no copy can be opened. */
  archive?: BlobStore;
  /** Re-encodes uploaded pictures (the image function). Without it members cannot add pictures. */
  images?: ImageProcessor;
  /** How long a loaded tree is trusted before the version row is read again (default 10 s). */
  treeRevalidateMs?: number;
  /** How many entries a part of a long list holds, where not core/parts.ts's own (tests). */
  treePartSizes?: Partial<PartSizes>;
  /** Milliseconds since the epoch. Default `Date.now`. */
  now?: () => number;
  log?: Logger;
  /** Replaces the HTTPS fetch of OAuth client metadata documents (tests). Default: oauth/cimd.ts. */
  fetchClientMetadata?: ClientMetadataFetcher;
  /** Sends the security notices (SES in AWS). Without one, notices are logged as not sent. */
  mailer?: Mailer;
  /** Fetches a picture or a cited page from the open web (ports.ts). Without one, nothing is fetched: a picture by its address is refused and no copy of a cited page is saved. */
  web?: WebFetcher;
  /** Asks for the pages cited by newly added sources to be fetched, without waiting for it (the copy function in AWS). Without it they wait for the next scheduled run. */
  startCopies?: () => Promise<void>;
  /** How long a request waits for a notice to be handed to the mailer (default 3000 ms). */
  noticeTimeoutMs?: number;
  /** Waits (an answer whose time must say nothing). Default: a timer. */
  wait?: (ms: number) => Promise<void>;
}

export interface AppDeps {
  config: AppConfig;
  auth: AuthProvider;
  verifier: IdTokenVerifier;
  /** Only what expires by itself: bearer tokens, OAuth codes and clients, one-time form tokens, pending sign-ins, rate counters. */
  kv: KV;
  /** The database of record. Routes go through the services below; the admin routes also write rows through db/. */
  db: Db;
  /** JSON pages beside the tree: the live state of the task list. */
  docs: DocStore;
  blobs: BlobStore;
  /** Re-encodes uploaded pictures; absent where pictures cannot be added. */
  images?: ImageProcessor;
  /** Saved source copies and scans; presigned links (with keys taken from the record), and removal for good by an admin. */
  archive?: BlobStore;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  log: Logger;

  /** Tree access: `await deps.tree.get()` is the current snapshot; use the pure functions of core/tree.ts and core/snapshot.ts on it. */
  tree: TreeService;
  /** Profile items (person link, research consent, session controls). */
  profiles: ProfileService;
  /** Session lookup: `deps.sessions.fromRequest(req)` reads the `fh_id` cookie. */
  sessions: SessionService;
  /** Bearer tokens: personal tokens, OAuth access/refresh tokens, `verifyBearer`. */
  tokens: TokenService;
  /** Suggestions service. `create` enforces sources and research scope for every caller. */
  suggestions: SuggestionService;
  /** "Help wanted": the action list with its live state, taking, notes, reports (through `suggestions`) and proposals. */
  actions: ActionService;
  /** "Where the trail stops": a wall with its re-check reports, and filing a re-check (through `suggestions`). */
  walls: WallService;
  searches: SearchService;
  /** Attachments: presigned uploads into quarantine, and who may fetch them. */
  uploads: UploadService;
  /** What an administrator does to the record directly. Only `adminOnly` routes may call it. */
  admin: AdminService;
  /** The first-sign-in setup and "Is this you?". */
  setup: SetupService;
  /** Security notices to an account's own address, sent after the change succeeded. Never throws. */
  notices: NoticeService;
  /** A member's own story: their homes, events and pictures. */
  story: StoryService;
  /** Share links and what their previews show an outsider (core/shares.ts). */
  shares: ShareService;
  /** "Edit profile": a person's page and the changes to it (core/profile-changes.ts). */
  profileEdits: ProfileEditService;
  /** What waits for a decision, set by set, and deciding it (core/change-sets.ts). */
  review: ReviewService;
  /** Picture tags by selection: an administrator's applies at once, a member's waits as a suggestion. */
  tags: TagService;
  /** The structured records beside a person's own (work, milestones, service, names, …): an administrator's list, create, edit and delete. */
  facts: FactAdmin;
  /** Research scope: `scope(personId)` and `open()` (the open-branch list). No admin bypass. */
  research: ResearchService;
  /** Birthplace counts by modern country/region and by historical name (for a `birthplaces` tool). */
  places(opts?: PlacesOptions): Promise<PlacesSummary>;
  /** The user behind a request's `Authorization: Bearer …` header, or null. Only `/mcp` may call this. */
  bearerUser(req: HttpReq): Promise<SessionUser | null>;
  /** Forgets cached account state for a user (after an admin changed it). */
  forgetUser(sub: string): void;
  /** How the OAuth server fetches a Client ID Metadata Document; undefined means the guarded HTTPS fetch in oauth/cimd.ts. */
  fetchClientMetadata?: ClientMetadataFetcher;
  /** Fetches a picture or a cited page from the open web; undefined: nothing is fetched. */
  web?: WebFetcher;
  /** The site's own copies of the pages its sources cite (core/web-copies.ts). The router calls `start` after each request. */
  copies: SourceCopyService;
}

const USER_CACHE_MS = 60_000;

export function createDeps(base: BaseDeps): AppDeps {
  const now = base.now ?? Date.now;
  const log: Logger = base.log ?? (() => undefined);
  const { kv, auth } = base;
  // whoever writes a source with an address, and by whatever way, has asked for a copy of the page
  const db = watchSources(base.db, () => copies.noteWanted());
  const copies = createSourceCopyService({ db, archive: base.archive, web: base.web, startRun: base.startCopies, now, log });

  const docs = createDocStore(db, now);
  const memberChanges = base.config.memberChanges ?? 'at-once';
  const profiles = createProfileService({ db, now, memberChanges, ends: { undoOwnDetails, reopenOwn, joinOf, confirmJoin, undoJoin } });
  const tree = createTreeService({ db, now, log, revalidateMs: base.treeRevalidateMs, partSizes: base.treePartSizes });
  /**
   * The account row of an identity that has just completed a sign-in and has none: a user an
   * administrator made directly in the user pool. `custom:person_id` (which only an administrator
   * can set there) links it, when it names someone in the record who can hold an account and has
   * none; otherwise the account is unlinked and waits for an administrator. Also makes active the
   * waiting account of an invited person who signed in with their emailed code.
   */
  const provision = async (claims: IdClaims): Promise<boolean> => {
    const nowIso = new Date(now()).toISOString();
    const existing = await profiles.get(claims.sub, { fresh: true });
    if (existing.exists === true) {
      if (existing.status !== 'pending') return true;
      await db.execute("UPDATE fh.account SET status = 'active', updated_at = $2 WHERE id = $1 AND status = 'pending'", [claims.sub, nowIso]);
      await auth.markEmailVerified(claims.sub);
      profiles.forget(claims.sub);
      return true;
    }
    const user = await auth.getUser(claims.sub);
    if (!user || !user.enabled) return false;
    let personId: string | null = null;
    let reason = 'no person given';
    if (user.personId) {
      const snap = await tree.get();
      const i = snap.index.pos.get(user.personId);
      const person = i === undefined ? undefined : snap.index.people[i];
      if (!person) reason = 'person not in the record';
      else if (person.died || person.minor === 1) reason = 'person cannot hold an account';
      else if ((await db.query('SELECT 1 FROM fh.account WHERE person_id = $1', [person.id])).length) reason = 'person already has an account';
      else personId = person.id;
    }
    const account = { id: claims.sub, email: user.email || claims.email, givenName: user.givenName, familyName: user.familyName, birthSurname: user.birthSurname, role: claims.groups.includes(ADMINS_GROUP) ? ('admin' as const) : ('member' as const), status: 'active' as const, invitedBy: 'user-pool' };
    try {
      await insertAccount(db, { ...account, personId }, nowIso);
    } catch (e) {
      if (!isDuplicate(e)) throw e;
      // two sign-ins at once, or the person was taken in the meantime: the row is there, or it goes in unlinked
      if ((await profiles.get(claims.sub, { fresh: true })).exists !== true) {
        personId = null;
        reason = 'person already has an account';
        await insertAccount(db, { ...account, personId: null }, nowIso).catch((again: unknown) => {
          if (!isDuplicate(again)) throw again;
        });
      }
    }
    profiles.forget(claims.sub);
    log('account_provisioned', { sub: claims.sub, linked: personId !== null, ...(personId === null ? { reason } : { personId }) });
    return true;
  };
  const sessions = createSessionService({ verifier: base.verifier, profiles, provision, kv, now, renew: (token) => auth.refresh(token), adminRoleGone: (sub) => tokens.clearAdminRights(sub) });
  const research = createResearchService({ tree, profiles, now });

  // Accounts behind bearer tokens are re-read from the identity provider, briefly cached.
  // `admin`: the account is in the admins group. It is never the user's `isAdmin` here (a token carries no
  // admin rights): it only lets `assistantAdmin` be true, for a connection that has the right of its own
  // (core/tokens.ts `verifyBearer`, the one caller that hands this user on).
  const accounts = new Map<string, { at: number; admin: boolean; user: Omit<SessionUser, 'personId' | 'linkStatus' | 'assistantAdmin' | 'researchConsent' | 'researchConsentAt'> | null }>();
  const loadUser = async (sub: string, opts?: { fresh?: boolean }): Promise<SessionUser | null> => {
    let hit = accounts.get(sub);
    if (!hit || now() - hit.at >= USER_CACHE_MS) {
      const u = await auth.getUser(sub);
      const ok = u !== null && u.enabled && u.status === 'CONFIRMED';
      hit = {
        at: now(),
        admin: ok && u.isAdmin,
        user: ok ? { sub: u.sub, email: u.email, givenName: u.givenName, familyName: u.familyName, birthSurname: u.birthSurname, isAdmin: false } : null,
      };
      if (accounts.size > 5000) accounts.clear();
      accounts.set(sub, hit);
    }
    if (!hit.user) return null;
    const profile = await profiles.get(sub, opts);
    // no access by token for an account that is disabled, still waiting, or whose identity is not settled
    if (profile.exists !== true || profile.disabled === true || profile.status === 'pending' || !identitySettled(profile)) return null;
    return {
      ...hit.user,
      givenName: profile.givenName ?? hit.user.givenName,
      familyName: profile.familyName ?? hit.user.familyName,
      birthSurname: profile.birthSurname ?? hit.user.birthSurname,
      personId: typeof profile.personId === 'string' && profile.personId ? profile.personId : null,
      linkStatus: linkStatusOf(profile),
      isAdmin: false,
      assistantAdmin: hit.admin,
      researchConsent: profile.researchConsent === true,
      researchConsentAt: profile.researchConsentAt ?? null,
    };
  };

  const tokens = createTokenService({ kv, now, loadUser, changesHold: memberChanges !== 'approve-first' });
  const uploads = createUploadService({ db, kv, blobs: base.blobs, images: base.images, web: base.web, perDay: base.config.uploadsPerDay, now, log });
  // an approved record's scans are filed under its source exactly as an administrator files one by hand
  // (`admin` is made below; this is only called once a decision is being made)
  // (`notices` is made below too; a turned-down picture tag is only told once a decision is being made)
  const checks = createSourceChecks({ db, kv, web: base.web, now, log });
  const suggestions = createSuggestionService({ db, kv, memberChanges, asked: (approvers, who, line) => profileEdits.tellAsked(approvers, who, line), askInPicture: (user, who) => profileEdits.askInPicture(user, who), tree, research, uploads, now, log, checks, pictureDiscarded: (mediaId) => discardWaitingPicture(db, base.blobs, mediaId), profileDiscarded: async (change) => { for (const id of waitingPicturesOf(change)) await discardWaitingPicture(db, base.blobs, id); }, fileUnderSource: (user, n, uploadId) => admin.addSourceFile(user, n, { uploadId }), tagDeclined: (sub, what) => notices.tagDeclined(sub, what), profileDecided: (sub, what) => profileEdits.tell(sub, what.approved ? { kind: 'approved', line: what.line } : { kind: 'declined', line: what.line, reason: what.reason ?? '', by: what.by }) });
  const tags = createTagService({ db, kv, memberChanges, asked: (approvers, who, line) => profileEdits.tellAsked(approvers, who, line), tree, suggestions, research, now, log });
  const facts = createFactAdmin({ db, tree, now, log });
  const actions = createActionService({ kv, docs, tree, suggestions, now, log });
  const walls = createWallService({ tree, suggestions, log });
  const searches = createSearchService({ db, kv, tree, research, walls, now, log });

  const forgetUser = (sub: string): void => {
    accounts.delete(sub);
    profiles.forget(sub);
  };
  const notices = createNoticeService({
    site: { siteTitle: base.config.siteTitle, siteOrigin: base.config.siteOrigin },
    mailer: base.mailer,
    // the identity provider holds the address an account signs in with; the row is the fallback
    addressOf: async (sub) => (await auth.getUser(sub).catch(() => null))?.email || (await profiles.get(sub, { fresh: true })).email,
    now,
    log,
    timeoutMs: base.noticeTimeoutMs,
  });
  const admin = createAdminService({ db, kv, tree, auth, tokens, endSessions: (sub) => endIdTokens(kv, sub, now()), registrationGone: (email) => forgetRegistration(kv, email), settled: (refId) => setup.resolved(refId), uploads, removeAttachment: (user, id, body) => suggestions.removeAttachment(user, id, body), blobs: base.blobs, archive: base.archive, now, log, forgetUser, notices });

  // (what the setup and My story say of it, in their own words)
  const mode = memberChanges === 'approve-first' ? 'approve-first' : 'publish-then-review';
  const setup = createSetupService({ db, kv, docs, tree, profiles, admin, mode, now, log, forgetUser, declined: async (sub) => { await endIdTokens(kv, sub, now()); await tokens.revokeAllForUser(sub); } });
  const profileEdits = createProfileEditService({ memberChanges, tags, db, tree, research, suggestions, docs, kv, now, log, notices, blobs: base.blobs, images: base.images, checks });
  const review = createReviewService({ memberChanges, db, tree, suggestions, profileEdits, log });
  const story = createStoryService({ db, tree, blobs: base.blobs, images: base.images, edits: profileEdits, tags, mode, kv, notify: (n) => setup.notify(n), resolved: (refId) => setup.resolved(refId), now, log });

  const shares = createShareService({ db, kv, tree, images: base.images, config: base.config, now, log });

  return {
    config: base.config,
    auth,
    verifier: base.verifier,
    kv,
    db,
    docs,
    blobs: base.blobs,
    images: base.images,
    archive: base.archive,
    now,
    wait: base.wait ?? ((ms) => new Promise((go) => { setTimeout(go, ms); })),
    log,
    tree,
    profiles,
    sessions,
    tokens,
    suggestions,
    actions,
    walls,
    searches,
    uploads,
    admin,
    setup,
    notices,
    story,
    shares,
    profileEdits,
    review,
    tags,
    facts,
    research,
    async places(opts) {
      return birthplaces((await tree.get()).index, opts);
    },
    bearerUser(req) {
      return tokens.verifyBearer(bearerFromRequest(req));
    },
    forgetUser,
    fetchClientMetadata: base.fetchClientMetadata,
    web: base.web,
    copies,
  };
}
