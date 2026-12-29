/**
 * What the service needs from the outside world. `aws/` implements it with Cognito, DynamoDB, S3 and the rest; `disk/`
 * with a folder on the machine a self-hosted site runs on (docs/self-hosting.md); `memory/` in-process, for tests and the
 * developers' server.
 */

// ---------------------------------------------------------------------------------------------
// identity
// ---------------------------------------------------------------------------------------------

export interface AuthUser {
  sub: string;
  email: string;
  givenName: string;
  familyName: string;
  birthSurname: string;
  /** Cognito user status, e.g. `CONFIRMED`, `UNCONFIRMED`. */
  status: string;
  enabled: boolean;
  isAdmin: boolean;
  /** ISO timestamp. */
  created: string;
  /**
   * `custom:person_id`: who an administrator said this user is, when the user was made directly in
   * the pool. Only administrators can set it (the app client can neither read nor write it).
   */
  personId?: string;
}

export interface AuthTokens {
  idToken: string;
  /** Present after login; present after refresh only when the provider rotated it. */
  refreshToken?: string;
  /** Seconds until the ID token expires. */
  expiresIn: number;
}

/** A second factor: a code from an authenticator app, or a code sent by email. */
export type MfaFactor = 'totp' | 'email';

/**
 * A sign-in that has passed the password and is waiting for its second factor. It is kept on the
 * server between requests (routes/auth.ts) and never sent to the browser: `session` is the
 * provider's own handle for the next step.
 *
 *   password  the password given was a temporary one (the user was made by an administrator in
 *             the pool): a new password must be chosen before anything else
 *   totp    a code from the authenticator app is expected
 *   email   a code was emailed (to `sentTo`, masked) and is expected
 *   choose  the member has both factors and nothing has been sent yet
 *   setup   no second factor is enrolled yet; `factors` lists what may be set up
 */
export interface PendingSignIn {
  step: 'password' | 'totp' | 'email' | 'choose' | 'setup';
  /** The name the provider wants back in the next call. */
  username: string;
  session: string;
  /** setup: what can be enrolled. choose: what the member has. Otherwise the factor being asked for. */
  factors: MfaFactor[];
  /** email: where the code went, masked by the provider. */
  sentTo?: string;
  /**
   * setup only. `session`: the provider asked for enrolment as part of the sign-in, which completes
   * when the authenticator is verified. `token`: the provider only handed out a one-time token to
   * enrol with, so the member signs in again afterwards.
   */
  via?: 'session' | 'token';
  /** Provider-private details (the exact challenge names it used). */
  raw?: Record<string, string>;
}

export type AuthErrorCode =
  /** wrong email/password, unknown user, disabled user, bad refresh token */
  | 'invalid'
  /** the sign-in being continued is no longer valid (too slow, already used): start again */
  | 'expired'
  /** correct password but the email is not confirmed yet */
  | 'not_confirmed'
  /** wrong or expired confirmation / reset code */
  | 'code'
  /** the password does not meet the policy */
  | 'password'
  /** the sign-up gate (invite) refused */
  | 'gate'
  /** too many attempts */
  | 'limit'
  /** the provider would not make codes by email this user's second factor: nobody gets on without one */
  | 'no_factor'
  /** another user has that address */
  | 'taken'
  | 'unknown';

/** The only error an AuthProvider throws on purpose. Its message is never shown to people. */
export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'AuthError';
  }
}

/** What the site knows of someone who is registering. The password is not part of it: see `confirm`. */
export interface NewUserInput {
  email: string;
  givenName: string;
  familyName: string;
  birthSurname?: string;
}

/**
 * `created`: a user now exists in waiting and a registration code was emailed to them.
 * `pending`: this email already has a registration in waiting (no new code was sent).
 * `exists`: a confirmed user already has this email; nothing was changed.
 * `held`: nobody has this email, but the caller's `maySend` said no; nothing was changed.
 * `code`: only from a provider that has no way to send mail (a self-hosted site without a mail server): the
 * registration code, for whoever is registering (routes/auth.ts, `mailless`).
 */
export type CreateUserResult = { outcome: 'created' | 'pending'; sub: string; code?: string } | { outcome: 'exists' | 'held' };

export interface AuthProvider {
  /**
   * Creates a user for someone the site has decided to admit (there is no self sign-up: the pool
   * accepts users only from here). The user cannot sign in yet: a registration code is emailed,
   * and `confirm` turns it and a password of their choosing into a working account.
   * `maySend` is asked when nobody has the address yet, before the user is made and the code goes out.
   * Throws AuthError (`limit`, `unknown`).
   */
  createUser(input: NewUserInput, maySend?: () => Promise<boolean>): Promise<CreateUserResult>;
  /**
   * Creates a user who can sign in at once with this password and a code sent to their address: for someone who
   * opened an invitation that the site itself sent there. Nothing is emailed by this. `exists`: anybody has the
   * address, waiting or not; nothing was changed. Throws AuthError (`password`, `limit`, `unknown`), and then no user is left.
   */
  createInvited(input: NewUserInput, password: string): Promise<CreateUserResult>;
  /** Gives a user another password, for whoever the caller has decided may choose one. Nobody is signed in or out by it. Throws AuthError (`password`, `invalid`, `limit`). */
  setPassword(sub: string, password: string): Promise<void>;
  /**
   * Finishes a registration: the emailed code proves the mailbox, `password` becomes the password,
   * and the email is marked verified. Throws AuthError: `code` (wrong or expired code, or nothing
   * waiting), `password` (does not meet the policy), `limit`.
   */
  confirm(email: string, code: string, password: string): Promise<void>;
  /** Emails a fresh registration code to a user still in waiting. Does nothing for anyone else. `sub`: whose registration is meant, for a provider that can tell. A provider that cannot send mail answers with the code instead. */
  resend(email: string, sub?: string): Promise<string | void>;
  /** Deletes a user (a registration that lost its invite, or an account an admin removes for good). Unknown users are fine. */
  deleteUser(sub: string): Promise<void>;
  /**
   * Checks the password. Never returns tokens: two-factor sign-in is required for everyone, so the
   * answer is always what the second step is. Throws AuthError (`invalid`, `not_confirmed`, `limit`).
   * Where sign-in codes can be emailed they are what an account without a second factor gets, there and then: the
   * answer is the `email` step, and `setup` only where they cannot be sent at all. If the provider will not have it for
   * this user the sign-in ends (`no_factor`): the password alone never leads to setting a second factor up.
   */
  login(email: string, password: string): Promise<PendingSignIn>;
  /**
   * Answers a `password` step: the temporary password is replaced by one of the person's choosing.
   * The answer is the next step (two-factor enrolment or a code); never tokens that could be a
   * session. Throws AuthError: `password` (does not meet the policy, the step can be tried again),
   * `expired`, `limit`, `no_factor`. As with `login`, an account without a second factor gets emailed codes.
   */
  newPassword(pending: PendingSignIn, password: string): Promise<PendingSignIn>;
  /** Marks the user's email as verified (they have shown that they receive mail there). */
  markEmailVerified(sub: string): Promise<void>;
  /**
   * Answers a `totp` or `email` step with the code. Tokens mean the sign-in is complete; a further
   * PendingSignIn means the provider wants another step. Throws AuthError: `code` (wrong code, the
   * same step can be tried again), `expired` (start again), `limit`.
   */
  answerCode(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn>;
  /** Turns a `choose` step into a `totp` or `email` step; for email this is what sends the code. */
  chooseFactor(pending: PendingSignIn, factor: MfaFactor): Promise<PendingSignIn>;
  /**
   * Starts enrolling an authenticator app in a `setup` step: a new secret key (base32) and the
   * step to verify it against. The key is shown to the member once and stored nowhere but with
   * the provider.
   */
  beginTotp(pending: PendingSignIn): Promise<{ secret: string; pending: PendingSignIn }>;
  /**
   * Verifies the first code from the newly added authenticator. Tokens: enrolled and signed in.
   * A PendingSignIn: enrolled, one more step. `again`: enrolled, sign in again. Throws AuthError
   * (`code`, `expired`, `limit`).
   */
  finishTotp(pending: PendingSignIn, code: string): Promise<AuthTokens | PendingSignIn | 'again'>;
  /**
   * Starts adding an authenticator app to the account of an open session (its refresh token): a new secret key. Nothing
   * changes until `finishApp` has seen a code made with it. Throws AuthError (`invalid`: the session is over, or is not
   * that of `sub`: this and the next three act only on the account the caller names, whatever the token says; `limit`).
   */
  beginApp(sub: string, refreshToken: string): Promise<{ secret: string }>;
  /** The first code of that app: it is a second factor from now on, in place of any app before, and with `emailBackup` beside emailed codes; without, in place of them. Throws AuthError (`code`, `invalid`, `limit`). */
  finishApp(sub: string, refreshToken: string, code: string, opts: { emailBackup: boolean }): Promise<void>;
  /** Another password for the account of an open session, by whoever knows the one it has. Throws AuthError (`invalid`: the session is over or `current` is wrong, `password`, `limit`). */
  changePassword(sub: string, refreshToken: string, current: string, password: string): Promise<void>;
  /** Whether this is the password of the account of an open session. Nothing is sent and nothing changes. Throws AuthError (`invalid`: the session is over, `limit`). */
  checkPassword(sub: string, refreshToken: string, password: string): Promise<boolean>;
  /** Codes by email become a user's one second factor, and any authenticator is forgotten. Nobody is signed out. Throws AuthError (`no_factor`, and then nothing has changed). */
  useEmailCodes(sub: string): Promise<void>;
  /** Whether anybody, waiting or not, has this address. */
  hasUser(email: string): Promise<boolean>;
  /** Gives a user another address, which they have proved is theirs. They sign in with it, and codes go there, from now on. Throws AuthError (`taken`). */
  setEmail(sub: string, email: string): Promise<void>;
  /** The second factors a user has enrolled (empty before enrolment and after a reset). */
  factorsOf(sub: string): Promise<MfaFactor[]>;
  /**
   * Removes every second factor of a user and signs them out everywhere, so the next sign-in
   * starts enrolment again; where codes can be emailed, those are their second factor from here on.
   * Throws AuthError(`invalid`) for an unknown user, `no_factor` when they cannot be (and then nothing has changed).
   */
  resetMfa(sub: string): Promise<void>;
  refresh(refreshToken: string): Promise<AuthTokens>;
  /** Revokes a refresh token. Never throws for an unknown token. */
  revoke(refreshToken: string): Promise<void>;
  /**
   * Sends a reset code if the user exists. Resolves either way. A member who can sign in with
   * emailed codes gets none: the mailbox must not be both the way to a new password and the second
   * factor, so they ask an administrator to help them sign in again (core/sign-in-help.ts).
   */
  forgot(email: string): Promise<void>;
  /** Sets a new password with the emailed code. Nobody is signed out by it: a session that is open stays open (`signOutEverywhere` ends them). */
  reset(email: string, code: string, password: string): Promise<void>;
  /** Ends every session of a user: no refresh token issued so far works again. ID tokens already issued run on until they expire; core/session.ts refuses those. An unknown user is fine. */
  signOutEverywhere(sub: string): Promise<void>;
  getUser(sub: string): Promise<AuthUser | null>;
  updateUser(sub: string, attrs: { givenName?: string; familyName?: string; birthSurname?: string }): Promise<void>;
  listUsers(opts?: { limit?: number }): Promise<AuthUser[]>;
  setAdmin(sub: string, isAdmin: boolean): Promise<void>;
  /** Disabling also signs the user out everywhere (refresh tokens stop working). */
  setDisabled(sub: string, disabled: boolean): Promise<void>;
}

/** Claims of a verified ID token. */
export interface IdClaims {
  sub: string;
  email: string;
  givenName: string;
  familyName: string;
  birthSurname: string;
  groups: string[];
  /** Seconds since the epoch. */
  iat: number;
  exp: number;
  /** When the holder signed in, password and second factor. A renewed token has the time of its sign-in, not of the renewal. */
  authTime?: number;
}

export class TokenExpiredError extends Error {
  constructor() {
    super('token expired');
    this.name = 'TokenExpiredError';
  }
}

export class TokenInvalidError extends Error {
  constructor() {
    super('token invalid');
    this.name = 'TokenInvalidError';
  }
}

/**
 * Verifies an ID token: signature, issuer, audience, `token_use=id`, expiry.
 * Throws TokenExpiredError for a well-formed, correctly signed but expired token and
 * TokenInvalidError for everything else.
 */
export interface IdTokenVerifier {
  verify(idToken: string): Promise<IdClaims>;
}

// ---------------------------------------------------------------------------------------------
// key-value store (one DynamoDB table: pk/sk, ttl, one index gsi1pk/gsi1sk)
// ---------------------------------------------------------------------------------------------

export interface KVItem {
  pk: string;
  sk: string;
  /** Expiry, seconds since the epoch. Expired items are never returned. */
  ttl?: number;
  gsi1pk?: string;
  gsi1sk?: string;
  [attr: string]: unknown;
}

export interface KVQueryOptions {
  /** Only items whose sort key starts with this. */
  prefix?: string;
  /** Largest number of items to return (default 200, hard cap 1000). */
  limit?: number;
  /** Newest/highest sort key first. */
  reverse?: boolean;
}

export interface KVConsumeOptions {
  /** Numeric attribute to add 1 to. */
  counter: string;
  /** Numeric attribute holding the largest value `counter` may reach. */
  max: string;
  /** Numeric attribute (seconds since the epoch) that must be in the future. */
  expires: string;
  /** Current time, seconds since the epoch. */
  now: number;
  /** Attribute that must not be present (e.g. `revoked`). */
  absent?: string;
}

export interface KV {
  get<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null>;
  /** Writes the item. With `ifNotExists`, returns false (and writes nothing) if the key exists. */
  put(item: KVItem, opts?: { ifNotExists?: boolean }): Promise<boolean>;
  /** Sets attributes on an existing item. Returns false (and creates nothing) if it is missing. */
  update(pk: string, sk: string, attrs: Record<string, unknown>): Promise<boolean>;
  delete(pk: string, sk: string): Promise<void>;
  /** Items of one partition, ordered by sort key. */
  query<T extends KVItem = KVItem>(pk: string, opts?: KVQueryOptions): Promise<T[]>;
  /** Items by index partition (`gsi1pk`), ordered by `gsi1sk`; `prefix` applies to `gsi1sk`. */
  queryIndex<T extends KVItem = KVItem>(gsi1pk: string, opts?: KVQueryOptions): Promise<T[]>;
  /**
   * Atomically counts one use: adds 1 to `counter` only if the item exists, `counter < max`,
   * `expires > now` and `absent` is not set. Returns the updated item, or null if the condition
   * failed. One conditional write.
   */
  consume<T extends KVItem = KVItem>(pk: string, sk: string, opts: KVConsumeOptions): Promise<T | null>;
  /** Atomically deletes the item and returns what it was (null if missing or expired). For one-time codes. */
  take<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null>;
}

// ---------------------------------------------------------------------------------------------
// blobs (the data bucket, and the archive bucket of saved source copies)
// ---------------------------------------------------------------------------------------------

export type BlobJson<T> = { notModified: false; etag: string; data: T } | { notModified: true; etag: string };

export interface PresignOptions {
  /** How long the URL works, in seconds, counted from `signingDate`. */
  expiresIn: number;
  /** The instant the signature is dated. Passing a rounded-down time makes the URL repeatable. */
  signingDate: Date;
  /** `Content-Type` the object is served with, whatever its stored metadata says. Default `image/jpeg` (media). */
  contentType?: string;
  /** `Content-Disposition` the object is served with (saved source copies: `attachment` for HTML). */
  contentDisposition?: string;
  /** `Cache-Control` the object is served with. Default: privately cacheable for a day (media). */
  cacheControl?: string;
}

export interface UploadOptions {
  /** How long the URL works, in seconds. */
  expiresIn: number;
  /** Both are signed into the URL: the upload must carry exactly this `Content-Type` and this many bytes. */
  contentType: string;
  contentLength: number;
}

export interface BlobStore {
  /** Reads and parses a JSON object. With `ifNoneMatch` equal to the current etag, skips the body. Throws if missing. */
  getJson<T>(key: string, ifNoneMatch?: string): Promise<BlobJson<T>>;
  /** A time-limited GET URL for one object. */
  presign(key: string, opts: PresignOptions): Promise<string>;
  /** A time-limited PUT URL for one new object (attachments: the browser uploads straight to the store). */
  presignUpload(key: string, opts: UploadOptions): Promise<string>;
  /** Size of an object, or null when it does not exist. */
  head(key: string): Promise<{ size: number } | null>;
  /** Copies an object within the store (an approved attachment leaves the quarantine prefix). */
  copy(from: string, to: string): Promise<void>;
  /**
   * Deletes an object for good: every stored version and delete marker of exactly this key, so a
   * signed link to it stops working at once. Returns how many versions went (0: there was nothing).
   */
  remove(key: string): Promise<number>;
  /** Copies an object from another store into this one (an approved scan becomes a file of its source). */
  importFrom(source: BlobStore, fromKey: string, toKey: string): Promise<void>;
  /** The bytes of one object (the image function reads an uploaded picture). Throws when it is missing. */
  getBytes(key: string): Promise<Uint8Array>;
  /** Stores one object (the image function writes the re-encoded picture). */
  putBytes(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// pictures members upload of themselves
// ---------------------------------------------------------------------------------------------

/** A square inside a picture, in the picture's own pixels. */
export interface Crop {
  x: number;
  y: number;
  size: number;
}

export interface ImageJob {
  /** The uploaded original in quarantine (`uploads/quarantine/<id>.<ext>`), or, to cut a new portrait, the processed picture itself. */
  sourceKey: string;
  /** Where the re-encoded picture and its square portrait crop go (`media/<name>.jpg`). */
  imageKey: string;
  avatarKey: string;
  /** The portrait square the member chose; default: the middle of the picture. */
  crop?: Crop;
  /** true: only the portrait is cut again, from the processed picture; nothing is deleted. */
  recrop?: boolean;
  /** true: only a JPEG or a PNG is decoded, whatever the upload was announced as. */
  photosOnly?: boolean;
}

export interface ImageResult {
  width: number;
  height: number;
  bytes: number;
  crop: Crop;
}

/** Thrown when what was uploaded cannot be decoded (or rewritten) as a picture. The original has been deleted. */
export class ImageError extends Error {
  constructor(readonly code: 'not_an_image' | 'too_large') {
    super(code);
    this.name = 'ImageError';
  }
}

/**
 * A picture attached to a suggestion or a report, rewritten without its metadata before it is kept
 * (core/images.ts `stripMetadata`). Same pixels, same dimensions, same format.
 */
export interface StripJob {
  kind: 'strip';
  /** The uploaded original: `uploads/quarantine/<id>.<jpg|png|tif>`. Deleted (every version) afterwards. */
  sourceKey: string;
  /** Where the clean copy goes: `uploads/attached/<id>.<same ext>`. */
  targetKey: string;
  /** The type the upload was announced (and signed) with; the clean copy is written in exactly this format. */
  contentType: string;
}

export interface StripResult {
  width: number;
  height: number;
  /** Size of the clean copy. */
  bytes: number;
}

/** The words on the card of a link preview, as the preview itself says them (core/shares.ts): plain, one line each. Never logged. */
export interface CardWords {
  /** The site's name, small above the title. */
  site: string;
  title: string;
  description: string;
}

/** The card of a share link's preview: a picture of the site (null: the target has none) beside these words. Nothing is written. */
export interface PreviewJob {
  kind: 'preview';
  /** `media/<name>.jpg`, or null for a card of words alone. */
  sourceKey: string | null;
  /** Left out: a card with the picture alone. */
  words?: CardWords;
}

/** What the image function answers a PreviewJob: JSON is all an invocation can carry, so the bytes are base64. */
export interface PreviewResult {
  bytes: number;
  /** Lines of text on the card. 0 when words were sent: the fonts were not found (logged as a number; the words never are). */
  lines: number;
  data: string;
}

/**
 * Re-encodes an uploaded picture before it is ever served: decoded, turned upright, every piece of
 * metadata dropped (camera, date, GPS position), made no larger than it needs to be, written as
 * JPEG with a square portrait crop beside it. The uploaded original is deleted afterwards, in every
 * stored version, and also when it could not be decoded.
 *
 * `strip` does the same for a picture attached to a suggestion, without resizing or converting:
 * the original goes, a copy with no metadata takes its place under `uploads/attached/`. Throws
 * ImageError when the file cannot be rewritten (the original is deleted then too).
 */
export interface ImageProcessor {
  process(job: ImageJob): Promise<ImageResult>;
  strip(job: StripJob): Promise<StripResult>;
  /** The card of a link preview (JPEG, 1200×630, no metadata). Nothing is written. */
  preview(job: PreviewJob): Promise<Uint8Array>;
}

// ---------------------------------------------------------------------------------------------
// email the API sends itself (security notices)
// ---------------------------------------------------------------------------------------------

/** One email: a single recipient, an HTML body and its plain-text alternative. */
export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Sends email from the site's own address. `aws/mail.ts` sends through Amazon SES; `memory/mail.ts`
 * keeps what was sent (tests) or prints a line about it (local server). May throw: callers that must
 * not fail because of email (core/notices.ts) catch it themselves.
 */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// files fetched from the open web (a picture or a cited page a family member names by its address)
// ---------------------------------------------------------------------------------------------

/** What came back from one address. */
export interface WebFile {
  /** The address the bytes came from (after any redirect that was followed). */
  url: string;
  /** The `Content-Type` the server gave, lower-case and without parameters, or null. Never trusted for what the file is. */
  contentType: string | null;
  bytes: Uint8Array;
}

export type WebFetchErrorCode = 'bad_url' | 'not_public' | 'unreachable' | 'timeout' | 'too_large' | 'status' | 'redirects';

/** Why an address gave nothing. `status` is the HTTP status when the code is `status`. */
export class WebFetchError extends Error {
  readonly code: WebFetchErrorCode;
  readonly status?: number;
  constructor(code: WebFetchErrorCode, status?: number) {
    super(code);
    this.name = 'WebFetchError';
    this.code = code;
    this.status = status;
  }
}

export interface WebFetchOptions {
  /** The answer is refused (`too_large`) once it passes this many bytes; nothing of it is kept. */
  maxBytes: number;
  /** For the whole exchange, redirects included. */
  timeoutMs: number;
  /** The `Accept` header to send. */
  accept?: string;
}

/**
 * One GET of an https address on the public internet, for a file a family member (or their
 * assistant) named. The real one (`core/web-fetch.ts`) refuses anything that is not https on the default port,
 * refuses every name that resolves to an address that is not public (loopback, private, link-local,
 * the metadata service, CGNAT, multicast, reserved: the same rule as oauth/cimd.ts), checks each
 * redirect the same way and follows only a few, sends no cookies and no credentials, names itself
 * with a generic client name, and stops at `maxBytes` and `timeoutMs`. Rejects with `WebFetchError`.
 * `memory/` answers from a map of addresses (tests, the local server).
 */
export interface WebFetcher {
  get(url: string, opts: WebFetchOptions): Promise<WebFile>;
}
